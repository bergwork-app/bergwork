// Android (#400): Erzeugt Android die Activity neu, legt wry eine neue WebView an und ruft für die alte nie destroy().
// Ihre Seite lief unsichtbar weiter, mit demselben Webview-Namen und damit denselben Rust-Befehlen: zwei Fassungen
// schrieben in state.json/state.journal (der Schnappschuss der alten verwirft Journalzeilen der neuen). MainActivity
// beendet darum ihre WebView in onDestroy. Oracle baut kein Android, darum prüft das hier der Quelltext.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const activity = readFileSync(new URL("../src-tauri/gen/android/app/src/main/java/app/bergwork/projects/MainActivity.kt", import.meta.url), "utf8");

/** Rumpf einer Kotlin-Methode (Klammern gezählt) */
export function rumpf(src, kopf) {
  const at = src.indexOf(kopf);
  if (at < 0) return null;
  const start = src.indexOf("{", at);
  let tiefe = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") tiefe++;
    else if (src[i] === "}" && --tiefe === 0) return src.slice(start + 1, i);
  }
  return null;
}

/** onDestroy beendet die eigene WebView – nach super.onDestroy (wry liest dort noch ihre Kennung) */
export function beendetWebView(src) {
  const r = rumpf(src, "override fun onDestroy()");
  if (!r) return false;
  const zuSuper = r.indexOf("super.onDestroy()");
  const weg = r.search(/\.removeView\(/);
  const ende = r.search(/\.destroy\(\)/);
  return zuSuper >= 0 && weg > zuSuper && ende > weg;
}

test("MainActivity beendet ihre WebView beim Zerstören", () => {
  assert.ok(/override fun onWebViewCreate\(webView: WebView\)/.test(activity), "MainActivity merkt sich ihre WebView nicht");
  assert.ok(beendetWebView(activity));
});

test("Rotprobe: onDestroy ohne destroy() bzw. vor super wird erkannt", () => {
  assert.equal(beendetWebView("override fun onDestroy() {\n  super.onDestroy()\n}"), false);
  assert.equal(beendetWebView("override fun onDestroy() {\n  w.removeView(x)\n  x.destroy()\n  super.onDestroy()\n}"), false);
  assert.equal(beendetWebView("override fun onDestroy() {\n  super.onDestroy()\n  if (a) { p.removeView(x) }\n  x.destroy()\n}"), true);
});
