// Release der Desktop-App (docs/RELEASE.md): Version hochzählen, bauen, signieren, Update-Manifest schreiben.
// Der Ablauf ist mit berg:work PDF und Image geteilt (packages/desktop-release/release.mjs); hier stehen nur die
// Eigenheiten von Projects (pdfium neben dem Programm, Microsoft-Anmeldung, Datenstände fürs Manifest).
//
//   node scripts/release.mjs [patch|minor|major|current|x.y.z] [--targets linux,windows] [--channel test]
//                            [--keep-files] [--out release-out] [--changelog CHANGELOG.md] [--frontend-dist <ordner>]
//                            [--publish]
//
// - Version: in tauri.conf.json, Cargo.toml, package.json (+ Lockfile); `--keep-files` baut die Version nur über
//   `--config` (Tests, Probebau), ohne Dateien zu ändern.
// - Versionshinweise: Abschnitt der Version in CHANGELOG.md (Deutsch/English), sonst Abbruch.
// - Signatur: privater Schlüssel aus release.config.json `signingKey` (nie im Repo, 600-Rechte) oder
//   BERGWORK_SIGNING_KEY. Passwort aus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, sonst dem Schlüsselbund
//   (scripts/release-key.mjs), sonst `<schlüssel>.password`, sonst leer; vor dem Bauen per Probe-Signatur geprüft.
// - Linux: AppImage + .deb. Windows: NSIS je Benutzer – unter Windows direkt, unter Linux per `cargo-xwin`.
// - Ausgabe: `release-out/<version>/` mit Paketen, Signaturen, `latest.json` und `SHA256SUMS`. `--publish` lädt danach
//   gleich hoch (scripts/release-publish.mjs).
//
// Schwer: unter `heavy --exclusive` starten. Eigener Build-Ordner über CARGO_TARGET_DIR.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KEYRING, tauriCli } from "../../../packages/desktop-release/key-lib.mjs";
import { stateVersionsOf } from "../../../packages/desktop-release/lib.mjs";
import { main, runRelease } from "../../../packages/desktop-release/release.mjs";
import { fetchPdfium, pdfiumResources } from "./fetch-pdfium.mjs";
import { neutralPaths } from "./release-lib.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = tauriCli(import.meta.url);

export function projectsProduct() {
  return {
    name: "berg:work Projects",
    stem: "bergwork-projects",
    app,
    tauriDir: path.join(app, "src-tauri"),
    targetDir: path.join(app, "src-tauri", "target"),
    signingKeyEnv: "BERGWORK_SIGNING_KEY",
    keyring: KEYRING,
    cli,
    versionFiles: [
      { file: path.join(app, "src-tauri/tauri.conf.json"), kind: "json" },
      { file: path.join(app, "src-tauri/Cargo.toml"), kind: "cargo-toml" },
      { file: path.join(app, "package.json"), kind: "json" },
      { file: path.join(app, "package-lock.json"), kind: "npm-lock", key: "" },
    ],
    frontend: { cmd: "npm", args: ["run", "build:desktop"] },
    tauri(target, args) {
      if (target === "linux") return { cmd: process.execPath, args: [path.join(app, "scripts/tauri-build.mjs"), ...args] };
      return { cmd: process.execPath, args: [cli, "build", ...args] };
    },
    // pdfium (PDF-Text für die Inhaltssuche) liegt neben dem Programm: fester Stand, Prüfsumme, Lizenzen mit im Paket
    async configFor(target, conf) {
      await fetchPdfium(target);
      return { ...conf, bundle: { ...conf.bundle, resources: pdfiumResources(target) } };
    },
    env: (config) => ({ BERGWORK_BUILD_GRAPH_CLIENT_ID: config.graphClientId ?? "", BERGWORK_BUILD_GRAPH_TENANT_ID: config.graphTenantId ?? "", RUSTFLAGS: neutralPaths() }),
    stateVersions: () => stateVersionsOf(readFileSync(path.join(app, "src", "platform", "persist.ts"), "utf8")),
    publishScript: path.join(app, "scripts/release-publish.mjs"),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(() => runRelease(projectsProduct()));
