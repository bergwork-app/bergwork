// Windows-Installer (docs/RELEASE.md, „Aussehen des Installers“): was bestehende 0.1.x-Installationen beim Update
// tragen, bleibt fest; die Bilder haben das Format, das NSIS verlangt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const tauri = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "src-tauri");
const conf = JSON.parse(readFileSync(path.join(tauri, "tauri.conf.json"), "utf8"));
const nsis = conf.bundle.windows.nsis;

test("Ordner, Uninstall-Schlüssel und Update-Verhalten bleiben wie in 0.1.x", () => {
  // productName → %LOCALAPPDATA%\bergwork Projects, HKCU\…\Uninstall\bergwork Projects, Startmenü-Eintrag
  assert.equal(conf.productName, "bergwork Projects");
  assert.equal(conf.identifier, "app.bergwork.projects");
  assert.equal(conf.mainBinaryName, "bergwork-projects");
  assert.equal(nsis.installMode, "currentUser");
  assert.equal(nsis.startMenuFolder, undefined);
  // Sprachauswahl erschiene sonst auch beim stillen Update (/P) älterer Installationen
  assert.notEqual(nsis.displayLanguageSelector, true);
  assert.equal(conf.plugins.updater.windows.installMode, "passive");
});

// Der Knopf der Anmelde-Endseite (src-tauri/src/auth/redirect.rs, APP_LINK; dort auch getestet) öffnet dieses Schema
test("URL-Schemata der Desktop-App: der Installer trägt bergwork-projects: (Anmeldung) und bergwork: (Objektlinks) ein", () => {
  assert.deepEqual(conf.plugins["deep-link"].desktop, { schemes: ["bergwork-projects", "bergwork"] });
});

test("Installer-Bilder: 24-Bit-BMP in den Größen der NSIS-Vorlage", () => {
  for (const [key, w, h] of [["sidebarImage", 164, 314], ["headerImage", 150, 57]]) {
    const buf = readFileSync(path.join(tauri, nsis[key]));
    assert.equal(buf.toString("ascii", 0, 2), "BM", key);
    assert.equal(buf.readInt32LE(18), w, `${key} Breite`);
    assert.equal(buf.readInt32LE(22), h, `${key} Höhe`);
    assert.equal(buf.readUInt16LE(28), 24, `${key} Farbtiefe`);
    assert.equal(buf.length, 54 + Math.ceil((w * 3) / 4) * 4 * h, `${key} Größe`);
  }
});

test("Hook-Datei: UTF-8 mit BOM (makensis liest sie sonst nicht als UTF-8), ändert keine Pfadnamen", () => {
  const buf = readFileSync(path.join(tauri, nsis.installerHooks));
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const code = buf.toString("utf8").split("\n").filter((l) => !l.trimStart().startsWith(";")).join("\n");
  assert.doesNotMatch(code, /^\s*(Name|InstallDir|!define\s+(PRODUCTNAME|UNINSTKEY|MANUPRODUCTKEY|BUNDLEID))\b/m);
});
