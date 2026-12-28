// Content-Security-Policy der Desktop-App: Automationen laufen in einer QuickJS-Sandbox aus WebAssembly
// (features/automations/sandbox.ts). Ohne 'wasm-unsafe-eval' scheitert das Übersetzen in WebView2/WebKit
// („Compiling or instantiating WebAssembly module violates … CSP“, Windows-Kurzcheck 0.1.15). Nur WebAssembly –
// JavaScript-eval bleibt verboten.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const csp = conf.app.security.csp;

test("script-src erlaubt WebAssembly, aber kein eval und keine fremden Quellen", () => {
  const src = csp["script-src"].split(/\s+/);
  assert.ok(src.includes("'wasm-unsafe-eval'"));
  assert.ok(!src.includes("'unsafe-eval'"));
  assert.ok(!src.includes("'unsafe-inline'"));
  assert.deepEqual(src.filter((x) => !x.startsWith("'")), []);
});

// Datei-Vorschau (features/preview): die Microsoft-Ansicht („Microsoft-Ansicht“ auf Klick, POST …/driveItem/preview)
// liefert eine Adresse auf SharePoint zum Einbetten. Nur diese Quelle zusätzlich, nur https; Vorschau-Worker laufen aus
// 'self' (default-src), WebAssembly über 'wasm-unsafe-eval' (oben).
test("frame-src: eigene Seiten, blob: (PDF) und nur SharePoint über https", () => {
  const src = csp["frame-src"].split(/\s+/);
  assert.deepEqual(src, ["'self'", "blob:", "https://*.sharepoint.com"]);
  assert.ok(!("worker-src" in csp) || !csp["worker-src"].includes("*"));
});
