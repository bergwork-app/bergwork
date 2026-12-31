// berg:work-Apps für den Mac. Gebaut wird ohne jeden Schlüssel auf GitHub-Rechnern (.github/workflows/desktop-builds.yml), signiert
// und hochgeladen am Release-Rechner. Ein Paket für beide Prozessoren: `.dmg` zum Herunterladen, `.app.tar.gz` für das Selbst-Update.
//
//   node packages/desktop-release/mac.mjs build   <app> <x86_64|aarch64>          Mac: Programm für einen Prozessor, druckt den Ordner
//   node packages/desktop-release/mac.mjs package <app> <intel.app> <arm.app> <ziel>   Mac: beide vereinen, .dmg und .app.tar.gz
//   node packages/desktop-release/mac.mjs release <app> <ordner>                  Release-Rechner: signieren → release-out-mac/<version>/
//   node packages/desktop-release/mac.mjs publish <app> [version] [--channel test|stable] [--dry-run] …   wie release-publish.mjs
//
// <app>: pdf, image oder projects. Eigene Manifeste (`https://updates.bergwork.app/mac/<app>/<kanal>/latest.json`, in der App über
// src-tauri/tauri.macos.conf.json): Eine Mac-Version ändert nichts für Windows, Linux und Android, und umgekehrt.
// Ohne Apple-Konto: nur örtlich signiert („-“). Beim ersten Start: Systemeinstellungen › Datenschutz & Sicherheit › „Dennoch öffnen“.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPathProblems, neutralPaths } from "./build-paths.mjs";
import { feedsOf, signatureProblem } from "./feeds.mjs";
import { signFile, tauriCli, trySign } from "./key-lib.mjs";
import { changelogNotes, manifest } from "./lib.mjs";
import { runPublish } from "./publish.mjs";
import { ReleaseError, feedKey, main } from "./release.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** Zwei Versionen je Kanal genügen für den Rückweg; der Speicher ist knapp */
const KEEP = 2;

const fail = (message) => {
  throw new ReleaseError(message);
};
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: ["ignore", 2, 2], ...opts });
  if (r.error || r.status !== 0) fail(`${cmd} ${args[0] ?? ""}: ${r.error?.message ?? `endete mit ${r.status ?? r.signal}`}`);
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const versionOf = (product) => readJson(path.join(product.tauriDir, "tauri.conf.json")).version;

/** release.config.json für den Mac: dieselben Schlüssel, eigener Pfad `mac/<app>` auf dem Update-Server */
export function macConfig(config) {
  const { origin } = new URL(config.updateBaseUrl);
  const prefix = `mac/${config.publish.prefix}`;
  const { feeds: _feeds, artifactBaseUrl: _base, ...rest } = config;
  return { ...rest, updateBaseUrl: `${origin}/${prefix}`, publish: { ...config.publish, prefix, keep: KEEP } };
}

export const macNames = (stem, version) => ({ dmg: `${stem}_${version}_universal.dmg`, update: `${stem}_${version}_universal.app.tar.gz` });

// ---------------------------------------------------------------- Auf dem Mac

export async function runMacBuild(product, arch) {
  const triple = `${arch}-apple-darwin`;
  const version = versionOf(product);
  const base = { version, build: { beforeBuildCommand: "" }, bundle: { createUpdaterArtifacts: false } };
  const config = product.configFor ? await product.configFor("mac", base) : base;
  const env = { ...process.env, RUSTFLAGS: neutralPaths({ repo }), ...(product.env?.(readJson(path.join(product.app, "release.config.json"))) ?? {}) };
  run(product.frontend.cmd, product.frontend.args, { cwd: product.app });
  const call = product.tauri("mac", ["--target", triple, "--bundles", "app", "--config", JSON.stringify(config)]);
  run(call.cmd, call.args, { cwd: product.app, env });
  const folder = path.join(product.targetDir, triple, "release/bundle/macos");
  const apps = readdirSync(folder).filter((name) => name.endsWith(".app"));
  if (apps.length !== 1) fail(`${folder}: ${apps.length} Programme statt einem`);
  return path.join(folder, apps[0]);
}

const files = (root, at = "") => readdirSync(path.join(root, at), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? files(root, path.join(at, entry.name)) : [path.join(at, entry.name)])).sort();
const signature = (name) => name.split(path.sep).includes("_CodeSignature");
/** Programm oder Bibliothek für einen Prozessor (Mach-O, 64 Bit) */
const thin = (bytes) => bytes.length > 4 && bytes.readUInt32LE(0) === 0xfeedfacf;

/** Beide Programme zu einem vereinen und örtlich signieren; alles außer den Programmteilen muss gleich sein */
export function uniteApps(intel, arm, target) {
  const names = files(intel).filter((name) => !signature(name));
  if (names.join("\n") !== files(arm).filter((name) => !signature(name)).join("\n")) fail("Die beiden Programme bestehen nicht aus denselben Dateien.");
  cpSync(intel, target, { recursive: true, verbatimSymlinks: true });
  let united = 0;
  for (const name of names) {
    const [a, b] = [intel, arm].map((app) => readFileSync(path.join(app, name)));
    if (thin(a) && thin(b)) {
      run("lipo", ["-create", path.join(intel, name), path.join(arm, name), "-output", path.join(target, name)]);
      run("codesign", ["--force", "--sign", "-", path.join(target, name)]);
      united += 1;
    } else if (!a.equals(b)) fail(`${name} ist für die beiden Prozessoren verschieden.`);
  }
  if (!united) fail("Kein Programmteil gefunden.");
  run("codesign", ["--force", "--sign", "-", target]);
  run("codesign", ["--verify", "--deep", "--strict", target]);
}

export function runMacPackage(product, intel, arm, out) {
  const { dmg, update } = macNames(product.stem, versionOf(product));
  const work = mkdtempSync(path.join(os.tmpdir(), "mac-package-"));
  const disk = path.join(work, "disk");
  mkdirSync(disk);
  mkdirSync(out, { recursive: true });
  const app = path.basename(intel);
  uniteApps(path.resolve(intel), path.resolve(arm), path.join(disk, app));
  // Ohne COPYFILE_DISABLE legt tar „._“-Dateien ins Archiv, an denen das Selbst-Update scheitert
  run("tar", ["-czf", path.resolve(out, update), "-C", disk, app], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  symlinkSync("/Applications", path.join(disk, "Applications"));
  run("hdiutil", ["create", "-volname", path.basename(app, ".app"), "-srcfolder", disk, "-fs", "HFS+", "-format", "ULMO", "-ov", path.resolve(out, dmg)]);
  rmSync(work, { recursive: true });
  return [dmg, update].map((name) => `${createHash("sha256").update(readFileSync(path.join(out, name))).digest("hex")}  ${name}`);
}

// ---------------------------------------------------------------- Am Release-Rechner

/** Pakete vom GitHub-Rechner mit dem Update-Schlüssel der App signieren und fürs Hochladen hinlegen */
export function runMacRelease(product, from, deps = {}) {
  const version = versionOf(product);
  const conf = readJson(path.join(product.tauriDir, "tauri.conf.json"));
  const raw = readJson(path.join(product.app, "release.config.json"));
  const config = macConfig(raw);
  const names = macNames(product.stem, version);
  for (const name of Object.values(names)) if (!existsSync(path.join(from, name))) fail(`${name} fehlt in ${from} (Version ${version} aus tauri.conf.json)`);
  const own = readJson(path.join(product.tauriDir, "tauri.macos.conf.json")).plugins?.updater?.endpoints?.[0];
  if (own !== `${config.updateBaseUrl}/{{channel}}/latest.json`) fail(`tauri.macos.conf.json fragt ${own} ab, veröffentlicht wird unter ${config.updateBaseUrl}.`);
  const found = (deps.paths ?? buildPathProblems)([path.join(from, names.update)], { roots: [repo] });
  if (found.length) fail(`Pfade eines Rechners im Paket:\n  ${found.join("\n  ")}`);
  const notes = changelogNotes(readFileSync(path.join(product.app, "CHANGELOG.md"), "utf8"), version);
  if (!notes?.de) fail(`CHANGELOG.md: Abschnitt ${version} fehlt.`);

  const { pubkey } = conf.plugins.updater;
  const feeds = feedsOf({}, pubkey);
  const cli = () => product.cli ?? tauriCli();
  const key = deps.signFile ? null : feedKey(product, raw, feeds, feeds[0], { env: process.env, platform: process.platform, check: (k, p) => trySign(k, p, product.app, cli()), fail, log: console.log, single: true });
  const outDir = path.join(product.app, "release-out-mac", version);
  mkdirSync(outDir, { recursive: true });
  for (const name of Object.values(names)) copyFileSync(path.join(from, name), path.join(outDir, name));
  const file = path.join(outDir, names.update);
  const signed = (deps.signFile ?? ((f, v) => signFile(f, key, v, product.app, cli())))(file, version).trim();
  const problem = signatureProblem({ pubkey, signature: signed, data: readFileSync(file), version });
  if (problem) fail(`${names.update}: ${problem}`);
  writeFileSync(`${file}.sig`, signed);
  const entry = { url: `${config.updateBaseUrl}/test/${version}/${names.update}`, signature: signed };
  const latest = manifest({ version, notes, date: deps.now?.() ?? new Date(), platforms: { "darwin-x86_64": entry, "darwin-aarch64": entry }, stateVersions: product.stateVersions?.() });
  latest.dmg = { file: names.dmg, size: statSync(path.join(outDir, names.dmg)).size };
  writeFileSync(path.join(outDir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
  const sums = Object.values(names).map((name) => `${createHash("sha256").update(readFileSync(path.join(outDir, name))).digest("hex")}  ${name}`);
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  return { outDir, latest, sums };
}

export const runMacPublish = (product, argv, deps = {}) =>
  runPublish({ ...product, config: macConfig }, ["--out", "release-out-mac", ...argv], deps);

export async function macProduct(id) {
  const load = { pdf: ["bergwork-pdf", "pdfProduct"], image: ["bergwork-image", "imageProduct"], projects: ["bergwork-projects", "projectsProduct"] }[id];
  if (!load) fail(`Unbekannte App ${id ?? "–"} (pdf, image, projects)`);
  return (await import(`../../apps/${load[0]}/scripts/release.mjs`))[load[1]]();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(async () => {
    const [command, id, ...rest] = process.argv.slice(2);
    const product = await macProduct(id);
    if (command === "build") console.log(await runMacBuild(product, rest[0]));
    else if (command === "package") console.log(runMacPackage(product, rest[0], rest[1], rest[2]).join("\n"));
    else if (command === "release") {
      const { outDir, sums } = runMacRelease(product, path.resolve(rest[0] ?? "."));
      console.log(`✓ ${outDir}\n${sums.join("\n")}`);
    } else if (command === "publish") await runMacPublish(product, rest);
    else fail(`Unbekannter Befehl ${command ?? "–"} (build, package, release, publish)`);
  });
}
