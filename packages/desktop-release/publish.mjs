// Release hochladen: Pakete aus `release-out/<version>/` nach Cloudflare R2 (Bucket aus release.config.json `publish`,
// ausgeliefert über https://updates.bergwork.app), danach `latest.json` – erst dann sehen installierte Apps das Update.
// Ältere Versionen des Kanals werden gelöscht (Kostenschutz: R2 bleibt im Gratisrahmen). Herkunft:
// apps/bergwork-projects/scripts/release-publish.mjs, derselbe Ablauf mit der App als Parameter.
//
//   node apps/<app>/scripts/release-publish.mjs [version] [--channel test|stable] [--keep 5] [--out release-out]
//                                               [--dry-run] [--untested] [--allow-downgrade "<Begründung>"]
//
// Kanäle: Jede Version geht zuerst nach `test`. Danach wandern dieselben Pakete mit `--channel stable` in den Kanal aller
// anderen – ohne neu zu bauen, das Manifest zeigt dann auf `stable/<version>/`. `stable` verlangt, dass die Version schon
// in `test` liegt (`--untested` übergeht das, nur im Notfall).
// Rückweg: Vor dem neuen `latest.json` wird das bisher ausgelieferte als `previous.json` abgelegt (wenn es eine ältere
// Version nennt). Aufräumen: Pakete, auf die irgendein Manifest zeigt (latest oder previous, jeder Kanal, jeder Feed), bleiben immer.
// Feeds und Schlüssel (feeds.mjs): Jede Signatur wird vor dem Hochladen gegen den Schlüssel des Manifests geprüft, in das sie kommt.
// Beim Schlüsselwechsel steht das Übergangs-Release im alten und im neuen Feed; für den neuen liegen `<paket>.<feed>.sig` daneben, auch
// für die Version davor (Rückweg), die dafür unter `--out` liegen muss.
// Sperre gegen Zurückstufen (Rückmeldung 21.12.2026): Ist die Version nicht neuer als das ausgelieferte latest.json des
// Kanals (älter oder gleich), bricht das Skript vor jedem Hochladen ab, auch im Probelauf. Nur mit
// `--allow-downgrade "<Begründung>"` geht es weiter; die Begründung steht im Protokoll. Der Rückweg für installierte Apps
// ist previous.json („Zurück auf …“ in der App), nicht ein älteres latest.json.
//
// Zugang: Cloudflare-Schlüssel außerhalb des Repos (`~/.config/cloudflare/global-api-key` + `email`) oder
// `CLOUDFLARE_API_TOKEN` (Token mit R2-Schreibrecht).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPathProblems } from "./build-paths.mjs";
import { feedsFor, feedsOf, isManifest, isVersion, manifestPath, referencedVersions, signatureFiles, signatureProblem } from "./feeds.mjs";
import { CHANNELS, compareVersions, forChannel, nextPrevious, retainedVersions } from "./lib.mjs";
import { ReleaseError } from "./release.mjs";

const OPTIONS = new Set(["--channel", "--keep", "--out", "--allow-downgrade"]);

/** Cloudflare-Zugang aus der Umgebung oder ~/.config/cloudflare/ (nie aus dem Repo) */
export function cloudflareAuth(env = process.env, home = os.homedir()) {
  if (env.CLOUDFLARE_API_TOKEN) return { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };
  const dir = path.join(home, ".config/cloudflare");
  if (existsSync(path.join(dir, "global-api-key"))) {
    return { "X-Auth-Email": readFileSync(path.join(dir, "email"), "utf8").trim(), "X-Auth-Key": readFileSync(path.join(dir, "global-api-key"), "utf8").trim() };
  }
  return null;
}

/**
 * Kontonummer bei Cloudflare, nie aus dem Repo (es wird öffentlich): `CLOUDFLARE_ACCOUNT_ID`, sonst die Datei
 * `~/.config/cloudflare/account-id` neben dem Zugang. Fehlt beides, bricht das Release ab, bevor etwas gebaut oder
 * hochgeladen wird. Die Meldung nennt die Nummer nicht.
 */
export function cloudflareAccount(env = process.env, home = os.homedir()) {
  const file = path.join(home, ".config/cloudflare/account-id");
  const id = (env.CLOUDFLARE_ACCOUNT_ID || (existsSync(file) ? readFileSync(file, "utf8") : "")).trim();
  if (/^[0-9a-f]{32}$/.test(id)) return id;
  throw new ReleaseError(`Cloudflare-Kontonummer ${id ? "ungültig (erwartet: 32 Zeichen, 0-9 und a-f)" : "fehlt"}: CLOUDFLARE_ACCOUNT_ID setzen oder ~/.config/cloudflare/account-id anlegen. Nichts gebaut, nichts hochgeladen.`);
}

/**
 * Eine Version hochladen. `product`: `{ name, app }` (App-Ordner mit release.config.json und release-out/), dazu
 * `config(release.config.json)` für einen eigenen Pfad auf dem Server (mac.mjs).
 * `deps` (Tests): `fetch`, `auth`, `log`, `sleep`, `env`, `home`, `paths`.
 */
export async function runPublish(product, argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console.log;
  const http = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const fail = (message) => {
    throw new ReleaseError(message);
  };
  const { app } = product;
  const accountId = cloudflareAccount(deps.env, deps.home);
  const option = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const positional = argv.filter((a, i) => !a.startsWith("--") && !OPTIONS.has(argv[i - 1]));
  const dryRun = argv.includes("--dry-run");
  const noRollback = argv.includes("--no-rollback");
  const untested = argv.includes("--untested");
  const downgradeReason = argv.includes("--allow-downgrade") ? option("--allow-downgrade", "") : null;
  if (downgradeReason !== null && !downgradeReason.trim()) fail("--allow-downgrade braucht eine Begründung: --allow-downgrade \"<warum>\"");
  const raw = JSON.parse(readFileSync(path.join(app, "release.config.json"), "utf8"));
  const config = product.config?.(raw) ?? raw;
  const { bucket, prefix } = config.publish ?? {};
  const channel = option("--channel", config.channel ?? "test");
  const keep = Math.max(2, Number(option("--keep", config.publish?.keep ?? 5)));
  const outRoot = path.resolve(app, option("--out", "release-out"));

  if (!bucket || !prefix) fail("release.config.json: `publish.bucket` und `publish.prefix` fehlen.");
  if (!CHANNELS.includes(channel)) fail(`Unbekannter Kanal ${channel} (${CHANNELS.join(", ")}).`);

  const versions = existsSync(outRoot) ? readdirSync(outRoot).filter((v) => /^\d+\.\d+\.\d+/.test(v)).sort(compareVersions) : [];
  const version = positional[0] ?? versions.at(-1);
  if (!version) fail(`Kein Release in ${path.relative(app, outRoot)}/ – erst scripts/release.mjs.`);
  const dir = path.join(outRoot, version);
  const latestFile = path.join(dir, "latest.json");
  if (!existsSync(latestFile)) fail(`${path.relative(app, latestFile)} fehlt.`);
  let feeds;
  try {
    const conf = path.join(app, "src-tauri/tauri.conf.json");
    feeds = feedsOf(config, existsSync(conf) ? JSON.parse(readFileSync(conf, "utf8")).plugins?.updater?.pubkey : undefined);
  } catch (error) {
    fail(String(error.message ?? error));
  }

  /** Manifest einer gebauten Version für Kanal und Feed; jedes Paket muss da und mit dem Schlüssel des Feeds signiert sein */
  function manifestFor(v, feed) {
    const from = path.join(outRoot, v);
    const file = path.join(from, "latest.json");
    if (!existsSync(file)) fail(`${path.relative(app, file)} fehlt.`);
    const built = JSON.parse(readFileSync(file, "utf8"));
    if (built.version !== v) fail(`latest.json nennt ${built.version}, nicht ${v}.`);
    // Paket-URLs auf den Zielkanal (gebaut wird für `test`, dieselben Pakete gehen später nach `stable`)
    let manifest;
    try {
      manifest = forChannel(built, { updateBaseUrl: config.updateBaseUrl, channel, version: v });
    } catch (error) {
      fail(String(error.message ?? error));
    }
    const base = `${config.updateBaseUrl}/${channel}/${v}/`;
    const checked = new Map();
    for (const [platform, entry] of Object.entries(manifest.platforms ?? {})) {
      if (!entry.url.startsWith(base)) fail(`${platform}: ${entry.url} liegt nicht unter ${base}`);
      const name = decodeURIComponent(entry.url.slice(base.length));
      if (!existsSync(path.join(from, name))) fail(`${platform}: Datei zu ${entry.url} fehlt.`);
      if (!checked.has(name)) {
        const own = signatureFiles(feed, name).map((f) => path.join(from, f)).find((f) => existsSync(f));
        const signature = own ? readFileSync(own, "utf8").trim() : entry.signature;
        const problem = signatureProblem({ pubkey: feed.pubkey, signature, data: readFileSync(path.join(from, name)), version: v });
        if (problem) fail(`${name} für ${manifestPath(feed, channel)}: ${problem} – nichts hochgeladen.`);
        checked.set(name, signature);
      }
      entry.signature = checked.get(name);
    }
    return manifest;
  }

  const targets = feedsFor(feeds, version).map((feed) => ({ feed, latest: manifestFor(version, feed) }));
  if (!targets.length) fail(`Kein Feed für ${version} (release.config.json feeds).`);

  // Auch hier, nicht nur beim Bauen: Hochgeladen wird, was im Ordner liegt
  const packages = readdirSync(dir).filter((f) => /\.(AppImage|deb|exe|app\.tar\.gz)$/.test(f)).map((f) => path.join(dir, f));
  const found = (deps.paths ?? buildPathProblems)(packages, { roots: [path.resolve(app, "../..")] });
  if (found.length) fail(`Pfade des Bau-Rechners im Paket – nichts hochgeladen:\n  ${found.join("\n  ")}`);

  // ---------------------------------------------------------------- Cloudflare-API

  const auth = deps.auth ?? cloudflareAuth() ?? fail("Kein Cloudflare-Zugang (CLOUDFLARE_API_TOKEN oder ~/.config/cloudflare/).");
  const api = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects`;
  const objectUrl = (key) => `${api}/${key.split("/").map(encodeURIComponent).join("/")}`;

  async function call(url, init = {}, attempt = 1) {
    const res = await http(url, { ...init, headers: { ...auth, ...init.headers } });
    if (res.ok) return res;
    if (attempt < 4 && (res.status === 429 || res.status >= 500)) {
      await sleep(1000 * attempt);
      return call(url, init, attempt + 1);
    }
    fail(`${init.method ?? "GET"} ${String(url).replace(api, "r2:")} → ${res.status} ${(await res.text()).slice(0, 300)}`);
  }

  const contentType = (file) =>
    file.endsWith(".json") ? "application/json" : file.endsWith(".sig") || file === "SHA256SUMS" ? "text/plain; charset=utf-8" : file.endsWith(".deb") ? "application/vnd.debian.binary-package" : file.endsWith(".dmg") ? "application/x-apple-diskimage" : file.endsWith(".apk") ? "application/vnd.android.package-archive" : "application/octet-stream";

  async function put(key, file) {
    const size = statSync(file).size;
    log(`  ↑ ${key} (${(size / 1048576).toFixed(1)} MB)`);
    if (dryRun) return;
    await call(objectUrl(key), { method: "PUT", body: readFileSync(file), headers: { "Content-Type": contentType(path.basename(file)) } });
  }

  async function putJson(key, value) {
    log(`  ↑ ${key} (${value.version})`);
    if (dryRun) return;
    await call(objectUrl(key), { method: "PUT", body: `${JSON.stringify(value, null, 2)}\n`, headers: { "Content-Type": "application/json" } });
  }

  /** JSON-Objekt aus R2 (nicht über die Domain: kein Cache), `null` wenn es fehlt */
  async function getJson(key) {
    const res = await http(objectUrl(key), { headers: auth });
    if (res.status === 404) return null;
    if (!res.ok) fail(`GET r2:${key} → ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res.json().catch(() => null);
  }

  async function list(listPrefix) {
    const keys = [];
    let cursor;
    do {
      const url = new URL(api);
      url.searchParams.set("prefix", listPrefix);
      url.searchParams.set("per_page", "1000");
      if (cursor) url.searchParams.set("cursor", cursor);
      const body = await (await call(url)).json();
      keys.push(...body.result.map((o) => o.key));
      cursor = body.result_info?.is_truncated ? body.result_info.cursor : undefined;
    } while (cursor);
    return keys;
  }

  // ---------------------------------------------------------------- Hochladen: erst Pakete, dann Manifest

  const channelPrefix = `${prefix}/${channel}/`;
  log(`Veröffentliche ${product.name} ${version} → ${config.updateBaseUrl}/${channel}/ ${dryRun ? "(Probelauf)" : ""}`);
  if (channel === "stable" && !untested && !(await list(`${prefix}/test/${version}/`)).length) {
    fail(`${version} lag nie im Kanal test – erst dort testen (oder --untested im Notfall).`);
  }
  // Sperre gegen Zurückstufen: vor jedem Hochladen, auch im Probelauf, in jedem Feed dieser Version
  for (const target of targets) {
    target.key = `${prefix}/${manifestPath(target.feed, channel)}`;
    target.previousKey = `${prefix}/${manifestPath(target.feed, channel, "previous")}`;
    const served = await getJson(target.key);
    if (served?.version && compareVersions(version, served.version) <= 0) {
      const what = compareVersions(version, served.version) === 0
        ? `${version} ist im Kanal ${channel} schon ausgeliefert`
        : `${version} ist älter als die im Kanal ${channel} ausgelieferte ${served.version}`;
      if (downgradeReason === null) {
        fail(`${what} – nichts hochgeladen. Neue Version bauen; Rückweg für Apps ist previous.json. Nur bewusst: --allow-downgrade "<Begründung>".`);
      }
      log(`  ! --allow-downgrade: ${what} – Begründung: ${downgradeReason}`);
    }
    // Rückweg: das bisher ausgelieferte Manifest wird zu previous.json (nur wenn es älter ist)
    target.previous = nextPrevious(served, version);
    const i = feeds.indexOf(target.feed);
    if (!served && i > 0) {
      // neuer Feed: Die App nimmt nur noch dessen Schlüssel, der Rückweg braucht die vorige Version also mit dessen Signatur
      const before = nextPrevious(await getJson(`${prefix}/${manifestPath(feeds[i - 1], channel)}`), version);
      if (before) target.previous = manifestFor(before.version, target.feed);
    }
    if (noRollback) {
      // Auch bei einer erneuten Veröffentlichung darf kein alter Rückweg verfügbar bleiben.
      const previous = target.previous ?? await getJson(target.previousKey);
      if (previous) target.previous = { ...previous, stateVersions: [] };
    }
  }
  for (const file of readdirSync(dir).filter((f) => f !== "latest.json")) await put(`${channelPrefix}${version}/${file}`, path.join(dir, file));
  // Reihenfolge: alle Rückwege vor den neuen Manifesten
  const written = new Map();
  const writeManifest = async (key, value) => (written.set(key, value), putJson(key, value));
  for (const { previous, previousKey } of targets) if (previous) await writeManifest(previousKey, previous);
  for (const { latest, key } of targets) await writeManifest(key, latest);
  const newest = targets.at(-1);
  const previousVersion = (newest.previous ?? (await getJson(newest.previousKey)))?.version;

  // ---------------------------------------------------------------- Prüfen: so, wie die App es abruft

  if (!dryRun) {
    const base = `${config.updateBaseUrl}/${channel}/${version}/`;
    for (const { feed, latest } of targets) {
      const url = `${config.updateBaseUrl}/${manifestPath(feed, channel)}`;
      const servedRes = await http(url, { cache: "no-store" });
      const servedJson = servedRes.ok ? await servedRes.json() : null;
      if (servedJson?.version !== version) fail(`${url} wird noch nicht ausgeliefert (${servedRes.status}, Version ${servedJson?.version ?? "–"}).`);
      for (const [platform, entry] of Object.entries(servedJson.platforms ?? {})) {
        const res = await http(entry.url);
        const bytes = Buffer.from(await res.arrayBuffer());
        const local = readFileSync(path.join(dir, decodeURIComponent(entry.url.slice(base.length))));
        if (!res.ok || createHash("sha256").update(bytes).digest("hex") !== createHash("sha256").update(local).digest("hex")) fail(`${platform}: ${entry.url} → ${res.status}, Inhalt weicht ab.`);
        if (entry.signature !== latest.platforms[platform]?.signature) fail(`${platform}: ${url} nennt eine andere Signatur.`);
        log(`  ✓ ${platform}: ${entry.url}`);
      }
    }
  }

  // ---------------------------------------------------------------- Aufräumen: die neuesten `keep` und alles, worauf ein Manifest zeigt

  // Manifeste aller Kanäle und Feeds, die gerade geschriebenen mit ihrem neuen Inhalt (im Probelauf stehen sie noch nicht in R2)
  const manifests = new Map();
  for (const key of (await list(`${prefix}/`)).filter(isManifest)) manifests.set(key, await getJson(key));
  for (const [key, value] of written) manifests.set(key, value);
  const unreadable = [...manifests].filter(([, value]) => !value?.version).map(([key]) => key);
  const stored = await list(channelPrefix);
  // nur Ordner, die eine Version sind: `k2/latest.json` ist ein Feed, keine alte Version
  const versionOf = (key) => {
    const parts = key.slice(channelPrefix.length).split("/");
    return parts.length > 1 && isVersion(parts[0]) ? parts[0] : null;
  };
  const storedVersions = [...new Set([...stored.map(versionOf).filter(Boolean), version])].sort(compareVersions);
  const keepSet = retainedVersions(storedVersions, keep, version, previousVersion, ...(referencedVersions(manifests.values(), config.updateBaseUrl)[channel] ?? []));
  if (unreadable.length) log(`  ! nicht aufgeräumt: ${unreadable.join(", ")} nicht lesbar – was es braucht, ist unbekannt`);
  else for (const key of stored) {
    const v = versionOf(key);
    if (!v || keepSet.has(v)) continue;
    log(`  ✗ ${key}`);
    if (!dryRun) await call(objectUrl(key), { method: "DELETE" });
  }

  log(`\n✓ ${product.name} ${version} ist im Kanal ${channel} veröffentlicht${noRollback ? ", Rückweg gesperrt" : previousVersion ? `, Rückweg auf ${previousVersion}` : ""}. Installierte Apps finden es bei der nächsten Prüfung.`);
  return { version, channel, previousVersion };
}
