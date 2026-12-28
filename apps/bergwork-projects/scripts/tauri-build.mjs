// `npm run tauri:build`: Tauri-CLI mit den Linux-Besonderheiten für das AppImage (unter Windows/macOS unverändert).
// Linux: linuxdeploy kann neuere ELF-Abschnitte nicht strippen (NO_STRIP) und findet bei gdk-pixbuf ohne Loader-Ordner
// nichts zu kopieren (scripts/appimage/pkgconf).
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const cli = path.join(path.dirname(require.resolve("@tauri-apps/cli/package.json")), "tauri.js");
const env = { ...process.env };
if (process.platform === "linux") {
  env.NO_STRIP ??= "true";
  env.PATH = `${path.join(app, "scripts", "appimage")}${path.delimiter}${env.PATH}`;
}
const result = spawnSync(process.execPath, [cli, "build", ...process.argv.slice(2)], { cwd: app, stdio: "inherit", env });
process.exit(result.status ?? 1);
