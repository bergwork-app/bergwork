// Android-APKs der berg:work-Apps (docs/bergwork/ANDROID.md): bauen, signieren, unter festen Adressen hochladen.
// Kein Auto-Update auf Android: die APK liegt zum Herunterladen bereit (später verlinkt von der Download-Seite).
//
//   node apps/<app>/scripts/android-build.mjs [--target aarch64] [--target x86_64] [--out DIR] [--unsigned]
//   node apps/<app>/scripts/android-publish.mjs [DIR] [--channel test] [--dry-run]
//
// Version: Vor dem Hochladen müssen APK (versionName, versionCode), Dateiname und tauri.conf.json übereinstimmen. Bis 23.12.2026 zählte nur
// tauri.conf.json, alte Pakete wären unter der neuen Nummer erschienen. Gelesen wird die APK mit `aapt2` aus den Android-Build-Tools
// (ANDROID_HOME, ANDROID_SDK_ROOT oder PATH); fehlt es, bricht das Veröffentlichen ab.
// Signatur: BERGWORK_ANDROID_SIGNING (Vorgabe ~/.config/<stamm>/android/keystore.properties) – Schlüssel nie im Repo.
// Adressen (Bucket aus release.config.json `publish`, ausgeliefert über https://updates.bergwork.app):
//   android/<app>/<kanal>/<stamm>-<version>-<abi>.apk   (versioniert, ändert sich nie)
//   android/<app>/<kanal>/latest.json                   (feste Adresse: Version, Datei-URLs, Prüfsummen; wie die
//                                                        Update-Manifeste nie im Cloudflare-Cache)
//   android/<app>/<kanal>/SHA256SUMS
// Keine APK unter einem festen „latest“-Namen: Pakete liegen 30 Tage im Cache, ein ersetzter Inhalt käme nicht an. Die
// Download-Seite liest latest.json und verlinkt die versionierte Datei.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ANDROID_LINK_FLAGS, buildPathProblems, neutralPaths } from "./build-paths.mjs";
import { pageSizeProblems } from "./page-size.mjs";
import { cloudflareAccount, cloudflareAuth } from "./publish.mjs";
import { ReleaseError } from "./release.mjs";

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/**
 * APK bauen. `product`: `{ name, stem, app, tauriDir, cli, env?(config) }`. Ausgabe `<out>/<stamm>_<v>_android-<abi>.apk`
 * und SHA256SUMS (Vorgabe `~/Workspace/<stamm>-android/<version>`). `deps.run`, `deps.paths` (Tests).
 */
export function runAndroidBuild(product, argv = process.argv.slice(2), deps = {}) {
  const fail = (m) => { throw new ReleaseError(m); };
  const opt = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
  const targets = opt("--target").length ? opt("--target") : ["aarch64"];
  const unsigned = argv.includes("--unsigned");
  const env = deps.env ?? process.env;
  const config = JSON.parse(readFileSync(path.join(product.app, "release.config.json"), "utf8"));
  const conf = JSON.parse(readFileSync(path.join(product.tauriDir, "tauri.conf.json"), "utf8"));
  const { version } = conf;
  const repo = product.repo ?? path.resolve(product.app, "../..");
  const out = path.resolve(opt("--out")[0] ?? path.join(os.homedir(), `Workspace/${product.stem}-android`, version));
  const signing = env.BERGWORK_ANDROID_SIGNING ?? path.join(os.homedir(), `.config/${product.stem}/android/keystore.properties`);
  for (const k of ["JAVA_HOME", "ANDROID_HOME", "NDK_HOME"]) if (!env[k]) fail(`${k} fehlt (docs/bergwork/ANDROID.md)`);
  if (!unsigned && !existsSync(signing)) fail(`Signaturschlüssel fehlt: ${signing} (docs/bergwork/ANDROID.md, „Schlüssel“)`);
  const buildEnv = { ...env, RUSTFLAGS: neutralPaths({ repo, flags: env.RUSTFLAGS, link: ANDROID_LINK_FLAGS }), ...(product.env?.(config) ?? {}), ...(unsigned ? {} : { BERGWORK_ANDROID_SIGNING: signing }) };
  const args = [product.cli, "android", "build", "--apk", "--split-per-abi", ...targets.flatMap((t) => ["--target", t])];
  const run = deps.run ?? ((cmd, a, o) => {
    console.log(`\n$ ${[cmd, ...a].join(" ")}`);
    const r = spawnSync(cmd, a, { stdio: "inherit", ...o });
    if (r.status !== 0) fail(`tauri android build: Exit ${r.status ?? r.signal}`);
  });
  run(process.execPath, args, { cwd: product.app, env: buildEnv });

  const apkRoot = path.join(product.tauriDir, "gen/android/app/build/outputs/apk");
  const apks = walk(apkRoot).filter((f) => f.endsWith(".apk") && f.includes(`${path.sep}release${path.sep}`));
  if (!apks.length) fail(`keine APK unter ${apkRoot}`);
  // vor dem Kopieren: Eine APK, die Handys mit 16-KB-Seiten nicht laden können, erreicht den Ausgabeordner nicht
  const pages = (deps.pageSize ?? pageSizeProblems);
  const wrong = apks.flatMap((apk) => pages(readFileSync(apk)).map((m) => `${path.basename(apk)}: ${m}`));
  if (wrong.length) fail(`APK passt nicht zu 16-KB-Speicherseiten:\n  ${wrong.join("\n  ")}`);
  // Die Oberfläche liegt in der Bibliothek komprimiert, darum zusätzlich ihr Ordner
  const frontend = conf.build?.frontendDist ? [path.resolve(product.tauriDir, conf.build.frontendDist)] : [];
  const found = (deps.paths ?? buildPathProblems)([...frontend, ...apks], { roots: [repo] });
  if (found.length) fail(`Pfade des Bau-Rechners in der APK:\n  ${found.join("\n  ")}`);
  mkdirSync(out, { recursive: true });
  const sums = [];
  for (const apk of apks) {
    const abi = apk.split(path.sep).at(-3);
    if (!targets.some((t) => abi.startsWith(t === "aarch64" ? "arm64" : t === "armv7" ? "arm" : t === "i686" ? "x86" : t))) continue;
    const name = `${product.stem}_${version}_android-${abi}${unsigned ? "-unsigned" : ""}.apk`;
    copyFileSync(apk, path.join(out, name));
    sums.push(`${createHash("sha256").update(readFileSync(apk)).digest("hex")}  ${name}`);
    console.log(`✓ ${path.join(out, name)} (${(statSync(apk).size / 1e6).toFixed(1)} MB)`);
  }
  writeFileSync(path.join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
  return { version, out };
}

/** Kopfzeile von `aapt2 dump badging` → `{ versionName, versionCode }`, `null` wenn sie fehlt */
export function parseBadging(text) {
  const line = text.split("\n").find((l) => l.startsWith("package: ")) ?? "";
  const value = (key) => new RegExp(` ${key}='([^']+)'`).exec(line)?.[1];
  const versionName = value("versionName");
  const versionCode = value("versionCode");
  return versionName && versionCode ? { versionName, versionCode: Number(versionCode) } : null;
}

/** `aapt2` aus den neuesten Build-Tools, sonst aus dem PATH */
function findAapt2(env) {
  const exe = process.platform === "win32" ? "aapt2.exe" : "aapt2";
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter(Boolean)) {
    const tools = path.join(sdk, "build-tools");
    const versions = existsSync(tools) ? readdirSync(tools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [];
    const hit = versions.map((v) => path.join(tools, v, exe)).find((f) => existsSync(f));
    if (hit) return hit;
  }
  return (env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)).find((f) => existsSync(f)) ?? null;
}

/** Version aus der APK selbst; wirft, wenn sie sich nicht lesen lässt */
export function readApkVersion(file, env = process.env) {
  const tool = findAapt2(env);
  if (!tool) throw new Error("aapt2 nicht gefunden (ANDROID_HOME setzen, docs/bergwork/ANDROID.md)");
  const r = spawnSync(tool, ["dump", "badging", file], { encoding: "utf8", timeout: 60_000, maxBuffer: 64e6 });
  if (r.error) throw r.error;
  // Exit zählt auch, wenn die Kopfzeile da ist: Eine beschädigte APK kann sie noch enthalten
  if (r.status !== 0) throw new Error(`aapt2: ${(r.stderr || `Exit ${r.status ?? r.signal}`).trim().split("\n")[0]}`);
  const info = parseBadging(r.stdout);
  if (!info) throw new Error("aapt2 nennt keine Version");
  return info;
}

/** versionCode, wie Tauri ihn ableitet (`bundle.android.versionCode` hat Vorrang) */
export function expectedVersionCode(conf) {
  if (conf.bundle?.android?.versionCode) return conf.bundle.android.versionCode;
  const [major, minor, patch] = conf.version.split(/[-+]/)[0].split(".").map(Number);
  return major * 1_000_000 + minor * 1000 + patch;
}

/** Alle Widersprüche zwischen APK, Dateiname und tauri.conf.json als Meldungen, leer = alles passt */
export function apkMismatches({ dir, apks, stem, conf, read }) {
  const code = expectedVersionCode(conf);
  return apks.flatMap((name) => {
    let apk;
    try {
      apk = read(path.join(dir, name));
    } catch (error) {
      return [`${name}: APK nicht lesbar – ${error.message}`];
    }
    const [, fileStem, fileVersion] = /^(.+?)_(\d+\.\d+\.\d+[^_]*)_android-[^.]+\.apk$/.exec(name) ?? [];
    const ok = fileStem === stem && fileVersion === conf.version && apk.versionName === conf.version && apk.versionCode === code;
    return ok ? [] : [`${name}: APK ${apk.versionName} (versionCode ${apk.versionCode}), Dateiname ${fileVersion ? `${fileStem} ${fileVersion}` : "ohne lesbare Version"}, tauri.conf.json ${stem} ${conf.version} (versionCode ${code})`];
  });
}

/**
 * APKs eines Ausgabeordners hochladen (erst versioniert, dann die festen `latest`-Namen, zuletzt latest.json) und über
 * die Domain Byte für Byte prüfen. `product`: `{ name, stem, app, androidPrefix }` (z. B. `android/pdf`).
 */
export async function runApkPublish(product, argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console.log;
  const http = deps.fetch ?? fetch;
  const fail = (m) => { throw new ReleaseError(m); };
  const option = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const accountId = cloudflareAccount(deps.env, deps.home);
  const dryRun = argv.includes("--dry-run");
  const channel = option("--channel", "test");
  if (!/^(test|stable)$/.test(channel)) fail(`Unbekannter Kanal ${channel}`);
  const config = JSON.parse(readFileSync(path.join(product.app, "release.config.json"), "utf8"));
  const { bucket } = config.publish ?? {};
  const origin = new URL(config.updateBaseUrl).origin;
  const positional = argv.filter((a, i) => !a.startsWith("--") && !["--channel"].includes(argv[i - 1]));
  const conf = JSON.parse(readFileSync(path.join(product.app, "src-tauri/tauri.conf.json"), "utf8"));
  const { version } = conf;
  const dir = path.resolve(positional[0] ?? path.join(os.homedir(), `Workspace/${product.stem}-android`, version));
  const apks = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".apk") && !f.includes("unsigned")) : [];
  if (!apks.length) fail(`Keine signierte APK in ${dir} – erst scripts/android-build.mjs.`);
  const wrong = apkMismatches({ dir, apks, stem: product.stem, conf, read: deps.readApk ?? ((file) => readApkVersion(file, deps.env)) });
  if (wrong.length) fail(`APK, Dateiname und tauri.conf.json passen nicht zusammen – nichts hochgeladen:\n  ${wrong.join("\n  ")}`);
  const found = (deps.paths ?? buildPathProblems)(apks.map((name) => path.join(dir, name)), { roots: [path.resolve(product.app, "../..")] });
  if (found.length) fail(`Pfade des Bau-Rechners in der APK – nichts hochgeladen:\n  ${found.join("\n  ")}`);
  const auth = deps.auth ?? cloudflareAuth() ?? fail("Kein Cloudflare-Zugang (CLOUDFLARE_API_TOKEN oder ~/.config/cloudflare/).");
  const api = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects`;
  const base = `${product.androidPrefix}/${channel}`;
  const put = async (key, body, type) => {
    log(`  ↑ ${key} (${(body.length / 1048576).toFixed(1)} MB)`);
    if (dryRun) return;
    const res = await http(`${api}/${key.split("/").map(encodeURIComponent).join("/")}`, { method: "PUT", body, headers: { ...auth, "Content-Type": type } });
    if (!res.ok) fail(`PUT ${key} → ${res.status} ${(await res.text()).slice(0, 300)}`);
  };
  const files = [];
  for (const apk of apks) {
    const bytes = readFileSync(path.join(dir, apk));
    const abi = /_android-([^.]+)\.apk$/.exec(apk)[1];
    const versioned = `${product.stem}-${version}-${abi}.apk`;
    await put(`${base}/${versioned}`, bytes, "application/vnd.android.package-archive");
    files.push({ abi, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, url: `${origin}/${base}/${versioned}` });
  }
  const sums = files.map((f) => `${f.sha256}  ${path.basename(f.url)}`).join("\n");
  await put(`${base}/SHA256SUMS`, Buffer.from(`${sums}\n`), "text/plain; charset=utf-8");
  const manifest = { product: product.name, version, channel, date: new Date().toISOString(), files };
  await put(`${base}/latest.json`, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), "application/json");
  if (!dryRun) {
    const served = await (await http(`${origin}/${base}/latest.json`, { cache: "no-store" })).json().catch(() => null);
    if (served?.version !== version) fail(`${origin}/${base}/latest.json nennt ${served?.version ?? "–"}, nicht ${version}.`);
    for (const f of files) {
      const res = await http(f.url, { cache: "no-store" });
      const got = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
      if (!res.ok || got !== f.sha256) fail(`${f.url} → ${res.status}, Inhalt weicht ab`);
      log(`  ✓ ${f.url}`);
    }
  }
  log(`\n✓ ${product.name} ${version} (Android, Kanal ${channel}): ${origin}/${base}/latest.json → ${files.map((f) => f.url).join(", ")}`);
  return manifest;
}
