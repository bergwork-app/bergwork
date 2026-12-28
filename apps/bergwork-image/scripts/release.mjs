// Release von berg:work Image: Version hochzählen, bauen, signieren, Update-Manifest schreiben. Der Ablauf ist mit den
// anderen berg:work-Desktop-Apps geteilt (packages/desktop-release/release.mjs); hier stehen nur Images Eigenheiten.
// Bedienung: docs/bergwork/RELEASE.md.
//
//   heavy --exclusive --label image-release -- node apps/bergwork-image/scripts/release.mjs [patch|minor|major|current|x.y.z]
//       [--targets linux,windows] [--channel test] [--keep-files] [--out release-out] [--frontend-dist <ordner>] [--publish]

import path from "node:path";
import { fileURLToPath } from "node:url";
import { tauriCli } from "../../../packages/desktop-release/key-lib.mjs";
import { main, runRelease } from "../../../packages/desktop-release/release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repo = path.resolve(app, "../..");

/** Was berg:work Image vom gemeinsamen Ablauf braucht (auch von scripts/release.test.mjs geprüft) */
export function imageProduct() {
  return {
    name: "berg:work Image",
    stem: "bergwork-image",
    app,
    tauriDir: path.join(app, "src-tauri"),
    // Eigenes Cargo.lock (nicht im Workspace der Wurzel): Cargo baut nach src-tauri/target
    targetDir: path.join(app, "src-tauri/target"),
    signingKeyEnv: "BERGWORK_IMAGE_SIGNING_KEY",
    versionFiles: [
      { file: path.join(app, "src-tauri/tauri.conf.json"), kind: "json" },
      { file: path.join(app, "src-tauri/Cargo.toml"), kind: "cargo-toml" },
      { file: path.join(app, "src-tauri/Cargo.lock"), kind: "cargo-lock", crate: "fernwork-bildeditor" },
      { file: path.join(app, "package.json"), kind: "json" },
      { file: path.join(repo, "package-lock.json"), kind: "npm-lock", key: "apps/bergwork-image" },
    ],
    installerLicense: [path.join(repo, "docs/legal/INSTALLER-LICENSE.de.txt"), path.join(repo, "docs/legal/INSTALLER-LICENSE.en.txt")],
    // dist-tauri/ einmal für alle Ziele (wie beforeBuildCommand in tauri.conf.json)
    frontend: { cmd: "npx", args: ["vite", "build", "--config", "src-tauri/frontend/vite.config.ts"] },
    // Linux über scripts/tauri.mjs (WebKitGTK-Umgebung ohne root); Windows: Tauri-CLI direkt
    tauri(target, args) {
      if (target === "linux") return { cmd: process.execPath, args: [path.join(app, "scripts/tauri.mjs"), "build", ...args] };
      return { cmd: process.execPath, args: [tauriCli(), "build", ...args] };
    },
    // linuxdeploy kann neuere ELF-Abschnitte nicht strippen (wie Projects' scripts/tauri-build.mjs)
    env: () => (process.platform === "linux" ? { NO_STRIP: process.env.NO_STRIP ?? "true" } : {}),
    publishScript: path.join(app, "scripts/release-publish.mjs"),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(() => runRelease(imageProduct()));
