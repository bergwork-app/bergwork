#!/usr/bin/env node
// Android-APK bauen (Handy-Etappe 4, docs/ANDROID.md): signiert mit dem Release-Schlüssel vom PC, nicht veröffentlicht.
//
//   node scripts/android-build.mjs [--target aarch64] [--target x86_64] [--out DIR] [--unsigned]
//
// - Eingebaute App-Registrierung wie beim Desktop-Release (release.config.json: graphClientId, graphTenantId).
// - Signatur: BERGWORK_ANDROID_SIGNING (Vorgabe ~/.config/bergwork-projects/android/keystore.properties) – der Schlüssel
//   liegt nur am PC, nie im Repo; ohne ihn bricht das Skript ab (außer --unsigned).
// - Je Ziel eine eigene APK (--split-per-abi), dazu SHA256SUMS im Ausgabeordner (Vorgabe ~/Workspace/projects-android/<version>).
// - Jede Bibliothek in der APK muss für Speicherseiten von 16 KB ausgerichtet sein (src-tauri/build.rs), sonst Abbruch.
// - Die App-Symbole in der APK müssen die aus src-tauri/icons/android sein (0.1.105 trug noch das alte Zeichen), sonst Abbruch.
// - Braucht JAVA_HOME, ANDROID_HOME, NDK_HOME (siehe docs/ANDROID.md).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apkIconProblems } from "../../../packages/desktop-release/apk-icons.mjs";
import { ANDROID_LINK_FLAGS, buildPathProblems, neutralPaths } from "../../../packages/desktop-release/build-paths.mjs";
import { pageSizeProblems } from "../../../packages/desktop-release/page-size.mjs";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const targets = opt("--target").length ? opt("--target") : ["aarch64"];
const unsigned = args.includes("--unsigned");
const config = JSON.parse(readFileSync(join(app, "release.config.json"), "utf8"));
const conf = JSON.parse(readFileSync(join(app, "src-tauri/tauri.conf.json"), "utf8"));
const { version } = conf;
const repo = resolve(app, "../..");
const out = resolve(opt("--out")[0] ?? join(homedir(), "Workspace/projects-android", version));
const signing = process.env.BERGWORK_ANDROID_SIGNING ?? join(homedir(), ".config/bergwork-projects/android/keystore.properties");

for (const k of ["JAVA_HOME", "ANDROID_HOME", "NDK_HOME"]) if (!process.env[k]) fail(`${k} fehlt (docs/ANDROID.md)`);
if (!unsigned && !existsSync(signing)) fail(`Signaturschlüssel fehlt: ${signing} (docs/ANDROID.md › Release-Schlüssel)`);

const env = {
  ...process.env,
  RUSTFLAGS: neutralPaths({ repo, link: ANDROID_LINK_FLAGS }),
  BERGWORK_BUILD_GRAPH_CLIENT_ID: config.graphClientId ?? "",
  BERGWORK_BUILD_GRAPH_TENANT_ID: config.graphTenantId ?? "",
  ...(unsigned ? {} : { BERGWORK_ANDROID_SIGNING: signing }),
};
const cmd = ["tauri", "android", "build", "--apk", "--split-per-abi", ...targets.flatMap((t) => ["--target", t])];
console.log(`> npx ${cmd.join(" ")}`);
const run = spawnSync("npx", cmd, { cwd: app, env, stdio: "inherit" });
if (run.status !== 0) fail(`tauri android build: Exit ${run.status}`);

const apkRoot = join(app, "src-tauri/gen/android/app/build/outputs/apk");
const apks = walk(apkRoot).filter((f) => f.endsWith(".apk") && f.includes("release"));
if (!apks.length) fail(`keine APK unter ${apkRoot}`);
// Android 15+ mit 16-KB-Seiten (#438), dieselbe Prüfung wie bei berg:work PDF
const seiten = apks.flatMap((apk) => pageSizeProblems(readFileSync(apk)));
if (seiten.length) fail(seiten.join("\n  "));
const symbole = apks.flatMap((apk) => apkIconProblems(apk, join(app, "src-tauri/icons/android")));
if (symbole.length) fail(symbole.join("\n  "));
// Kein Pfad dieses Rechners in der APK; die Oberfläche liegt darin komprimiert, darum zusätzlich ihr Ordner
const pfade = buildPathProblems([resolve(app, "src-tauri", conf.build.frontendDist), ...apks], { roots: [repo] });
if (pfade.length) fail(`Pfade des Bau-Rechners in der APK:\n  ${pfade.join("\n  ")}`);
mkdirSync(out, { recursive: true });
const sums = [];
for (const apk of apks) {
  const abi = apk.split("/").at(-3);
  const name = `bergwork-projects_${version}_android-${abi}${unsigned ? "-unsigned" : ""}.apk`;
  copyFileSync(apk, join(out, name));
  sums.push(`${createHash("sha256").update(readFileSync(apk)).digest("hex")}  ${name}`);
  console.log(`✓ ${join(out, name)} (${(statSync(apk).size / 1e6).toFixed(1)} MB)`);
}
writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}
