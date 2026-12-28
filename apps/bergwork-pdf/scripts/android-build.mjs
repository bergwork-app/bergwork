// berg:work PDF als Android-APK (docs/bergwork/ANDROID.md): bauen und signieren, Ablauf geteilt in
// packages/desktop-release/android.mjs. Schlüssel: ~/.config/bergwork-pdf/android/keystore.properties (nie im Repo).
//
//   heavy --exclusive --label pdf-android -- node apps/bergwork-pdf/scripts/android-build.mjs [--target aarch64] [--target x86_64] [--out DIR] [--unsigned]
//
// Braucht JAVA_HOME, ANDROID_HOME, NDK_HOME (Laptop: `. ~/Workspace/finish-fernwork/env.sh`, NDK 27.2).

import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAndroidBuild } from "../../../packages/desktop-release/android.mjs";
import { tauriCli } from "../../../packages/desktop-release/key-lib.mjs";
import { main } from "../../../packages/desktop-release/release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
main(() => runAndroidBuild({ name: "berg:work PDF", stem: "bergwork-pdf", app, tauriDir: path.join(app, "src-tauri"), cli: tauriCli() }));
