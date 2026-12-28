// Android (#393): Neuerzeugen der Activity kann unter wry 0.55 hängen (WryActivity.onDestroy, voller Kanal). Darum stehen
// Dichte, Schriftgröße & Co. in `configChanges`; ein neu erzeugtes gen/android (`tauri android init`) setzte die Liste
// still zurück. Mit `fontScale` muss MainActivity die Textgröße der WebView selbst nachziehen (WebView liest sie nur beim
// Anlegen). Oracle baut kein Android, darum prüft das hier der Quelltext.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const android = new URL("../src-tauri/gen/android/app/src/main/", import.meta.url);
const manifest = readFileSync(new URL("AndroidManifest.xml", android), "utf8");
const activity = readFileSync(new URL("java/app/bergwork/projects/MainActivity.kt", android), "utf8");

/** Werte von `android:configChanges` der MainActivity */
export function configChanges(xml) {
  const tag = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s.exec(xml)?.[0] ?? "";
  return (/android:configChanges="([^"]*)"/.exec(tag)?.[1] ?? "").split("|").filter(Boolean);
}

test("MainActivity fängt Dichte und Schriftgröße selbst ab", () => {
  const werte = configChanges(manifest);
  for (const w of ["density", "fontScale", "screenSize", "smallestScreenSize", "screenLayout", "orientation", "uiMode", "locale", "layoutDirection"]) {
    assert.ok(werte.includes(w), `configChanges ohne ${w}`);
  }
});

test("mit fontScale zieht MainActivity die Textgröße der WebView nach", () => {
  assert.match(activity, /override fun onConfigurationChanged\([\s\S]*?textZoom\s*=/);
  assert.match(activity, /override fun onWebViewCreate\(/);
});

test("Rotprobe: alte Liste ohne Dichte wird erkannt", () => {
  const alt = '<activity\n  android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"\n  android:name=".MainActivity">';
  assert.deepEqual(["density", "fontScale"].filter((w) => !configChanges(alt).includes(w)), ["density", "fontScale"]);
});
