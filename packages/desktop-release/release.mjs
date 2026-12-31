// Gemeinsamer Release-Ablauf der berg:work-Desktop-Apps (Tauri 2): Version hochzählen, Frontend einmal bauen, je Ziel
// bauen und signieren (`createUpdaterArtifacts`), Pakete unter festen Namen sammeln, `latest.json` und `SHA256SUMS`
// schreiben. Herkunft: apps/bergwork-projects/scripts/release.mjs – derselbe Ablauf, nur die Eigenheiten einer App
// (Pfade, Paketname, Frontend- und Tauri-Aufruf, Versionsdateien, Zusatzdateien) kommen als Daten (`product`).
// Bedienung: docs/bergwork/RELEASE.md; Vorbild und Hintergrund: apps/bergwork-projects/docs/RELEASE.md.
//
//   node apps/<app>/scripts/release.mjs [patch|minor|major|current|x.y.z] [--targets linux,windows] [--channel test]
//                                       [--keep-files] [--out release-out] [--changelog CHANGELOG.md]
//                                       [--frontend-dist <ordner>] [--publish]
//
// Keine Geheimnisse im Repo: der private Signaturschlüssel liegt außerhalb (release.config.json `signingKey` oder
// Umgebungsvariable `product.signingKeyEnv`), Rechte 600. Passwort aus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, sonst dem
// Schlüsselbund (`service <stamm>-updater account signing-key`), sonst `<schlüssel>.password`, sonst leer; vor dem Bauen
// per Probe-Signatur geprüft. Der öffentliche Schlüssel in tauri.conf.json muss echt sein und zu `<schlüssel>.pub` passen.
//
// Feeds (feeds.mjs, release.config.json `feeds`): Gebaut und signiert wird mit dem Schlüssel des neuesten Feeds der Version, dem
// die App selbst vertraut; aus ihm kommt auch die eingebaute Adresse. Steht die Version noch in einem älteren Feed (das
// Übergangs-Release beim Schlüsselwechsel), entsteht für ihn `<paket>.<feed>.sig` daneben. Je Feed gelten `signingKey` und der
// Schlüsselbund-Eintrag `<stamm>-updater-<feed>` (der erste Feed: `signingKey` der App und ihr bisheriger Eintrag).
//
// Schwer: unter `heavy --exclusive` starten. Eigener Build-Ordner über CARGO_TARGET_DIR.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPathProblems, neutralPaths } from "./build-paths.mjs";
import { feedsFor, feedsOf, keyId, manifestPath, signatureProblem } from "./feeds.mjs";
import { cloudflareAccount } from "./publish.mjs";
import { keyringFor, signFile, signingPassword, tauriCli, trySign } from "./key-lib.mjs";
import {
  bumpCargoLockVersion, bumpCargoPackageVersion, bumpJsonVersion, bumpNpmLock, changelogNotes, fill, installerLicenseText,
  isRealPubkey, manifest, nextVersion, packageNames,
} from "./lib.mjs";

export class ReleaseError extends Error {}

const OPTIONS = new Set(["--targets", "--channel", "--out", "--changelog", "--frontend-dist"]);

/** Befehlszeile des Release-Skripts (wie apps/bergwork-projects/scripts/release.mjs) */
export function parseReleaseArgs(argv, { platform = process.platform } = {}) {
  const option = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
  };
  const positional = argv.filter((a, i) => !a.startsWith("--") && !OPTIONS.has(argv[i - 1]));
  const targets = (option("--targets") ?? (platform === "win32" ? "windows" : "linux,windows")).split(",").map((t) => t.trim()).filter(Boolean);
  return {
    bump: positional[0] ?? "patch",
    targets,
    channel: option("--channel"),
    keepFiles: argv.includes("--keep-files"),
    out: option("--out") ?? "release-out",
    changelog: option("--changelog") ?? "CHANGELOG.md",
    frontendDist: option("--frontend-dist"),
    publish: argv.includes("--publish"),
  };
}

const defaultRun = (cmd, args, opts) => {
  console.log(`\n$ ${[cmd, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) throw new ReleaseError(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new ReleaseError(`${cmd} endete mit ${r.status ?? r.signal}`);
};
const defaultWhich = (bin) => spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" }).status === 0;

/**
 * Ein Release bauen. `product`:
 * - `name`: Anzeigename, `stem`: Paketname (`bergwork-pdf`), `app`: App-Ordner (release.config.json, CHANGELOG.md,
 *   release-out/), `tauriDir`: Ordner mit tauri.conf.json, `targetDir`: Cargo-Zielordner ohne CARGO_TARGET_DIR
 * - `versionFiles`: `[{ file, kind: "json" | "cargo-toml" | "cargo-lock" | "npm-lock", crate?, key? }]`
 * - `frontend`: `{ cmd, args }` einmal vor allen Zielen; `tauri(target, args)`: `{ cmd, args }` für `tauri build`
 * - `configFor(target, config)` (optional, async): Tauri-Konfiguration je Ziel ergänzen (z. B. Ressourcen)
 * - `env(releaseConfig)` (optional): weitere Build-Variablen; `stateVersions()` (optional): Datenstände fürs Manifest
 * - `signingKeyEnv`: Umgebungsvariable für einen anderen Schlüsselpfad; `keyring`: Schlüsselbund-Eintrag
 *   (Standard `<stem>-updater`); `cli`: Tauri-CLI für die Probe-Signatur
 * - `repo`: Wurzel des Repos, in den Paketen durch `/bau/quelle` ersetzt (Standard zwei Ordner über `app`, build-paths.mjs)
 * - `installerLicense`: Textdateien für die Lizenzseite im Windows-Installer (optional)
 * - `publishScript`: Skript für `--publish`
 * `deps` (Tests): `run`, `which`, `env`, `platform`, `now`, `log`, `sign` (Probe-Signatur, Fehlertext oder `null`),
 * `paths` (Suche nach Pfaden des Bau-Rechners).
 * `signFile` (weitere Feeds, liefert die Signatur).
 * Liefert `{ version, channel, outDir, latest }`.
 */
export async function runRelease(product, argv = process.argv.slice(2), deps = {}) {
  const run = deps.run ?? defaultRun;
  const which = deps.which ?? defaultWhich;
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const log = deps.log ?? console.log;
  const fail = (message) => {
    throw new ReleaseError(message);
  };
  const { app, tauriDir } = product;
  const repo = product.repo ?? path.resolve(app, "../..");
  const checkPaths = (files) => {
    const found = (deps.paths ?? buildPathProblems)(files, { roots: [repo] });
    if (found.length) fail(`Pfade des Bau-Rechners im Paket:\n  ${found.join("\n  ")}`);
  };
  // Tauri schreibt seine Konfiguration ins Programm, darum Pfade darin nur bezogen auf den Tauri-Ordner
  const fromTauri = (file) => path.relative(tauriDir, file).split(path.sep).join("/");

  const args = parseReleaseArgs(argv, { platform });
  if (args.publish) cloudflareAccount(env, deps.home);   // fehlt sie, gleich hier abbrechen und nicht erst nach dem Bauen
  const config = JSON.parse(readFileSync(path.join(app, "release.config.json"), "utf8"));
  if (!config.updateBaseUrl) fail("release.config.json: `updateBaseUrl` fehlt.");
  const channel = args.channel ?? config.channel ?? "test";
  if (!/^[A-Za-z0-9_-]+$/.test(channel)) fail(`Kanal ungültig: ${channel}`);
  const outRoot = path.resolve(app, args.out);

  // ---------------------------------------------------------------- Version und Hinweise

  const confPath = path.join(tauriDir, "tauri.conf.json");
  const conf = JSON.parse(readFileSync(confPath, "utf8"));
  const version = nextVersion(conf.version, args.bump);
  const notes = changelogNotes(readFileSync(path.resolve(app, args.changelog), "utf8"), version);
  if (!notes?.de) fail(`${args.changelog}: Abschnitt „## ${version} – <Datum>“ mit „### Deutsch“ und „### English“ fehlt.`);
  if (!args.targets.length) fail("Kein Ziel (--targets linux,windows).");
  for (const t of args.targets) if (!["linux", "windows"].includes(t)) fail(`Unbekanntes Ziel: ${t}`);
  if (args.targets.includes("linux") && platform !== "linux") fail("Linux-Pakete nur unter Linux bauen.");
  const cross = platform !== "win32";
  // Werkzeuge vor jeder Änderung prüfen (Projects prüfte erst vor dem Windows-Bau)
  if (args.targets.includes("windows") && cross) {
    for (const bin of ["cargo-xwin", "makensis", "clang", "lld-link"]) if (!which(bin)) fail(`${bin} fehlt im PATH (docs/bergwork/RELEASE.md, „Windows von Linux aus“)`);
  }

  // ---------------------------------------------------------------- Schlüssel (nur Pfade und Prüfungen, nichts ausgeben)

  const pubkey = conf.plugins?.updater?.pubkey;
  if (!isRealPubkey(pubkey)) fail("tauri.conf.json: plugins.updater.pubkey ist noch ein Platzhalter – erst den öffentlichen Schlüssel eintragen.");
  let feeds;
  try {
    feeds = feedsOf(config, pubkey);
  } catch (error) {
    fail(String(error.message ?? error));
  }
  const targetFeeds = feedsFor(feeds, version);
  const feed = targetFeeds.at(-1);
  if (feed.pubkey !== pubkey) {
    fail(`tauri.conf.json trägt den Schlüssel ${keyId(pubkey)}, ${version} gehört aber in den Feed ${feed.id} (${keyId(feed.pubkey)}) – installierte Apps bekämen kein Update mehr.`);
  }
  const check = deps.sign ?? ((key, password) => trySign(key, password, app, product.cli ?? tauriCli()));
  const keys = new Map(targetFeeds.map((f) => [f.id, feedKey(product, config, feeds, f, { env, platform, check, fail, log, single: targetFeeds.length === 1 })]));
  const signingEnv = { TAURI_SIGNING_PRIVATE_KEY: keys.get(feed.id).key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: keys.get(feed.id).password };

  // ---------------------------------------------------------------- Dateien hochzählen

  if (!args.keepFiles && version !== conf.version) {
    const changes = [];
    for (const entry of product.versionFiles ?? []) {
      const text = readFileSync(entry.file, "utf8");
      let next;
      if (entry.kind === "json") next = bumpJsonVersion(text, version);
      else if (entry.kind === "cargo-toml") next = bumpCargoPackageVersion(text, version);
      else if (entry.kind === "cargo-lock") next = bumpCargoLockVersion(text, entry.crate, version);
      else if (entry.kind === "npm-lock") {
        const lock = JSON.parse(text);
        next = bumpNpmLock(lock, entry.key ?? "", version) ? `${JSON.stringify(lock, null, 2)}\n` : null;
      } else fail(`Unbekannte Versionsdatei-Art: ${entry.kind}`);
      if (next == null) fail(`${path.relative(app, entry.file)}: Version nicht gefunden`);
      changes.push([entry.file, next]);
    }
    // Erst alles prüfen, dann schreiben: kein halb hochgezählter Stand
    for (const [file, text] of changes) writeFileSync(file, text);
    log(`Version ${conf.version} → ${version}`);
  }

  // ---------------------------------------------------------------- Bauen

  const targetDir = env.CARGO_TARGET_DIR ? path.resolve(env.CARGO_TARGET_DIR) : product.targetDir;
  const outDir = path.join(outRoot, version);
  mkdirSync(outDir, { recursive: true });
  let licenseFile;
  if (product.installerLicense?.length) {
    // Lizenzseite im Installer: außerhalb des Ausgabeordners (sonst landet sie in SHA256SUMS)
    licenseFile = path.join(outRoot, `.installer-license-${version}.txt`);
    writeFileSync(licenseFile, installerLicenseText(product.installerLicense.map((f) => readFileSync(f, "utf8"))));
  }
  const updaterConfig = {
    version,
    build: { beforeBuildCommand: "", ...(args.frontendDist ? { frontendDist: fromTauri(path.resolve(app, args.frontendDist)) } : {}) },
    bundle: { createUpdaterArtifacts: true, ...(licenseFile ? { licenseFile: fromTauri(licenseFile) } : {}) },
    plugins: { updater: { endpoints: [`${config.updateBaseUrl}/${manifestPath(feed, "{{channel}}")}`] } },
  };
  const buildEnv = { ...env, ...signingEnv, RUSTFLAGS: neutralPaths({ repo, flags: env.RUSTFLAGS }), ...(product.env?.(config) ?? {}) };

  // Frontend einmal für alle Ziele; `--frontend-dist`: schon gebaut (Tests, eigener Ordner)
  if (!args.frontendDist) run(product.frontend.cmd, product.frontend.args, { cwd: app, shell: platform === "win32" });
  // Vor dem Bauen: Im Programm liegt die Oberfläche komprimiert, dort fände die Suche nichts mehr
  const frontendDir = args.frontendDist ? path.resolve(app, args.frontendDist) : conf.build?.frontendDist && path.resolve(tauriDir, conf.build.frontendDist);
  if (frontendDir) checkPaths([frontendDir]);

  const names = packageNames(product.stem, version);
  const platforms = {};
  const artifactBase = fill(config.artifactBaseUrl ?? "{updateBaseUrl}/{channel}/{version}", { updateBaseUrl: config.updateBaseUrl, channel, version });

  /** Neuestes Paket mit Endung im Bundle-Ordner, unter festem Namen ins Ausgabeverzeichnis */
  const collect = (bundleDir, suffix, name, platformKey) => {
    if (!existsSync(bundleDir)) fail(`Bundle-Ordner fehlt: ${bundleDir}`);
    const hits = readdirSync(bundleDir)
      .filter((f) => f.endsWith(suffix) && f.includes(`_${version}_`))
      .map((f) => path.join(bundleDir, f));
    if (!hits.length) fail(`Kein *${suffix} für ${version} in ${bundleDir}`);
    const file = hits.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    copyFileSync(file, path.join(outDir, name));
    if (platformKey) {
      if (!existsSync(`${file}.sig`)) fail(`Signatur fehlt: ${file}.sig`);
      const signature = readFileSync(`${file}.sig`, "utf8").trim();
      writeFileSync(path.join(outDir, `${name}.sig`), signature);
      for (const other of targetFeeds) if (other !== feed) signForFeed(path.join(outDir, name), other, version, keys.get(other.id), deps.signFile ?? ((f, key, v) => signFile(f, key, v, app, product.cli ?? tauriCli())), fail);
      platforms[platformKey] = { url: `${artifactBase}/${encodeURIComponent(name)}`, signature };
    }
    log(`  → ${path.relative(app, path.join(outDir, name))}`);
  };
  const configFor = async (target, base) => (product.configFor ? product.configFor(target, base) : base);

  if (args.targets.includes("linux")) {
    const linuxConfig = await configFor("linux", updaterConfig);
    const call = product.tauri("linux", ["--bundles", "appimage,deb", "--config", JSON.stringify(linuxConfig)]);
    run(call.cmd, call.args, { cwd: app, env: buildEnv });
    const bundle = path.join(targetDir, "release", "bundle");
    collect(path.join(bundle, "appimage"), ".AppImage", names.appimage, "linux-x86_64");
    collect(path.join(bundle, "deb"), ".deb", names.deb);
  }

  if (args.targets.includes("windows")) {
    const windowsConfig = await configFor("windows", { ...updaterConfig, bundle: { ...updaterConfig.bundle, targets: ["nsis"] } });
    const crossArgs = cross ? ["--runner", "cargo-xwin", "--target", "x86_64-pc-windows-msvc"] : [];
    const call = product.tauri("windows", [...crossArgs, "--bundles", "nsis", "--config", JSON.stringify(windowsConfig)]);
    run(call.cmd, call.args, { cwd: app, env: buildEnv });
    const bundle = path.join(targetDir, ...(cross ? ["x86_64-pc-windows-msvc"] : []), "release", "bundle", "nsis");
    collect(bundle, "-setup.exe", names.nsis, "windows-x86_64");
  }

  checkPaths([...(args.targets.includes("linux") ? [names.appimage, names.deb] : []), ...(args.targets.includes("windows") ? [names.nsis] : [])].map((name) => path.join(outDir, name)));

  // ---------------------------------------------------------------- Manifest

  const latestPath = path.join(outDir, "latest.json");
  const previous = existsSync(latestPath) ? JSON.parse(readFileSync(latestPath, "utf8")) : null;
  const stateVersions = product.stateVersions?.();
  const latest = manifest({ version, notes, date: deps.now?.() ?? new Date(), platforms, previous, stateVersions });
  writeFileSync(latestPath, `${JSON.stringify(latest, null, 2)}\n`);
  const sums = readdirSync(outDir)
    .filter((f) => !f.endsWith(".sig") && f !== "SHA256SUMS" && f !== "latest.json")
    .map((f) => `${createHash("sha256").update(readFileSync(path.join(outDir, f))).digest("hex")}  ${f}`);
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums.join("\n")}\n`);

  log(`\n✓ ${product.name} ${version} (Kanal ${channel}) in ${path.relative(app, outDir)}/`);
  for (const f of targetFeeds) log(`  Manifest: ${config.updateBaseUrl}/${manifestPath(f, channel)} ← latest.json${f === feed ? "" : ` mit den Signaturen *.${f.id}.sig`}`);
  log(`  Pakete:   ${artifactBase}/ ← ${readdirSync(outDir).filter((f) => f !== "latest.json").join(", ")}`);
  if (args.publish) run(process.execPath, [product.publishScript, version, "--channel", channel, "--out", path.relative(app, outRoot)], { cwd: app });
  else log("  Hochladen: node scripts/release-publish.mjs (erst Pakete, dann latest.json).");
  return { version, channel, outDir, latest };
}

const home = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());

/** Privater Schlüssel eines Feeds samt Passwort, geprüft (Rechte, `.pub`, Probe-Signatur); gibt nichts davon aus */
export function feedKey(product, config, feeds, feed, { env, platform, check, fail, log, single }) {
  const first = feed === feeds[0];
  const fromEnv = single && product.signingKeyEnv ? env[product.signingKeyEnv] : undefined;
  const keyPath = home(fromEnv || feed.signingKey || (first && config.signingKey) || "");
  if (!keyPath || !existsSync(keyPath)) fail(`Signaturschlüssel fehlt: ${keyPath || `(release.config.json signingKey, Feed ${feed.id})`}`);
  if (platform !== "win32" && (statSync(keyPath).mode & 0o077) !== 0) fail(`${keyPath} ist für andere lesbar – chmod 600`);
  const pubPath = `${keyPath}.pub`;
  if (existsSync(pubPath) && readFileSync(pubPath, "utf8").trim() !== feed.pubkey) {
    fail(`Öffentlicher Schlüssel in ${feeds.length > 1 ? `release.config.json (Feed ${feed.id})` : "tauri.conf.json"} passt nicht zu ${pubPath} – installierte Apps würden das Update ablehnen.`);
  }
  // Ein Passwort aus der Umgebung gehört zu genau einem Schlüssel
  if (!single && env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD !== undefined) fail("TAURI_SIGNING_PRIVATE_KEY_PASSWORD gilt nur für einen Schlüssel, dieses Release braucht mehrere – Schlüsselbund benutzen.");
  const base = product.keyring ?? keyringFor(product.stem);
  const keyring = first ? base : { ...base, service: `${base.service}-${feed.id}` };
  const signing = signingPassword(keyPath, { env, keyring });
  const key = readFileSync(keyPath, "utf8").trim();
  // Falsches Passwort fiele sonst erst nach dem Bauen auf
  const error = check(key, signing.password);
  if (error) fail(`Signaturschlüssel lässt sich nicht benutzen (Passwort aus ${signing.source}): ${error}`);
  log(`Signaturschlüssel${feeds.length > 1 ? ` ${feed.id}` : ""}: Passwort aus ${{ env: "der Umgebung", keyring: `dem Schlüsselbund (${keyring.service})`, file: "der .password-Datei", none: "– (ohne Passwort)" }[signing.source]}`);
  return { key, password: signing.password };
}

/** Paket zusätzlich für einen Feed signieren: `<paket>.<feed>.sig`, gleich geprüft */
function signForFeed(file, feed, version, key, sign, fail) {
  const signature = sign(file, key, version);
  const problem = signatureProblem({ pubkey: feed.pubkey, signature, data: readFileSync(file), version });
  if (problem) fail(`${path.basename(file)} für Feed ${feed.id}: ${problem}`);
  writeFileSync(`${file}.${feed.id}.sig`, signature);
}

/**
 * Schon gebaute Version für einen Feed nachsignieren (Rückweg beim Schlüsselwechsel: Das Übergangs-Release nimmt nur noch den neuen
 * Schlüssel, die Version davor trägt den alten). Dieselben Pakete, eine Signatur mehr. Aufruf: `<version> <feed> [--out release-out]`.
 */
export function runSignFeed(product, argv = process.argv.slice(2), deps = {}) {
  const fail = (message) => {
    throw new ReleaseError(message);
  };
  const { app } = product;
  const log = deps.log ?? console.log;
  const i = argv.indexOf("--out");
  const [version, id] = argv.filter((a, n) => !a.startsWith("--") && (i < 0 || n !== i + 1));
  const dir = path.join(path.resolve(app, i >= 0 ? argv[i + 1] ?? "" : "release-out"), version ?? "");
  const config = JSON.parse(readFileSync(path.join(app, "release.config.json"), "utf8"));
  const pubkey = JSON.parse(readFileSync(path.join(product.tauriDir, "tauri.conf.json"), "utf8")).plugins?.updater?.pubkey;
  const feeds = feedsOf(config, pubkey);
  const feed = feeds.find((f) => f.id === id) ?? fail(`Unbekannter Feed ${id ?? "–"} (${feeds.map((f) => f.id).join(", ")}).`);
  if (!version || !existsSync(path.join(dir, "latest.json"))) fail(`${path.relative(app, path.join(dir, "latest.json"))} fehlt.`);
  const cli = () => product.cli ?? tauriCli();
  const key = feedKey(product, config, feeds, feed, { env: deps.env ?? process.env, platform: deps.platform ?? process.platform, check: deps.sign ?? ((k, p) => trySign(k, p, app, cli())), fail, log, single: true });
  const names = [...new Set(Object.values(JSON.parse(readFileSync(path.join(dir, "latest.json"), "utf8")).platforms).map((p) => decodeURIComponent(p.url.split("/").at(-1))))];
  for (const name of names) {
    signForFeed(path.join(dir, name), feed, version, key, deps.signFile ?? ((f, k, v) => signFile(f, k, v, app, cli())), fail);
    log(`  ✓ ${name}.${feed.id}.sig`);
  }
  return names;
}

/** Für die Skripte der Apps: Fehler lesbar ausgeben statt Stapel */
export async function main(fn) {
  try {
    await fn();
  } catch (error) {
    console.error(`\n✗ ${error instanceof ReleaseError ? error.message : error?.stack ?? error}`);
    process.exit(1);
  }
}
