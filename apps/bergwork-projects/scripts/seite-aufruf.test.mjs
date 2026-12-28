// Seitenschutz (#400): Jeder Aufruf an die Rust-Seite trägt die Nummer der Seite. Tauris `__TAURI_INTERNALS__.invoke` ist
// schreibgeschützt (lässt sich nicht umhüllen), darum geht jede eigene Stelle über `tauriAufruf()`/`seiteAufruf`
// (src/platform/seite.ts) und @tauri-apps/api beim Bauen über src/platform/tauri-core.ts (scripts/vite-tauri-core.ts,
// das beim Bau selbst prüft, dass nur der Shim das Original einbindet). Dieser Wächter: keine Stelle in src ruft an
// seite.ts vorbei, und die Umleitung steht in vite.config.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const src = join(app, "src");
const ERLAUBT = new Set(["platform/seite.ts", "platform/tauri-core.ts"]);

/** Zeilen, die `__TAURI_INTERNALS__` für einen Aufruf nutzen (Name `invoke` in derselben Anweisung) */
export function direkteAufrufe(text) {
  return text
    .split("\n")
    .map((z, i) => [i + 1, z])
    .filter(([, z]) => !z.trim().startsWith("//") && !z.trim().startsWith("*") && /__TAURI_INTERNALS__/.test(z) && /\binvoke\b/.test(z));
}

test("keine Stelle in src ruft die Rust-Seite an seite.ts vorbei", () => {
  const dateien = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  assert.ok(dateien.length > 100);
  const treffer = [];
  for (const f of dateien) {
    const rel = f.split(/[\\/]/).join("/");
    if (ERLAUBT.has(rel)) continue;
    for (const [n, z] of direkteAufrufe(readFileSync(join(src, f), "utf8"))) treffer.push(`${rel}:${n}: ${z.trim().slice(0, 100)}`);
  }
  assert.deepEqual(treffer, []);
});

test("vite.config.ts leitet @tauri-apps/api/core beim Bauen über den Shim", () => {
  const conf = readFileSync(join(app, "vite.config.ts"), "utf8");
  assert.match(conf, /tauriKernMitSeite\(fileURLToPath\(new URL\("\.\/src\/platform\/tauri-core\.ts"/);
  const shim = readFileSync(join(src, "platform/tauri-core.ts"), "utf8");
  assert.match(shim, /export \* from "@tauri-apps\/api\/core";/);
  assert.match(shim, /export async function invoke<T>[\s\S]*seiteAufruf/);
});

test("Rotprobe: direkter Aufruf wird erkannt, reine Prüfung auf Tauri nicht", () => {
  assert.equal(direkteAufrufe('const api = (globalThis as { __TAURI_INTERNALS__?: { invoke(c: string): Promise<void> } }).__TAURI_INTERNALS__;').length, 1);
  assert.equal(direkteAufrufe("window.__TAURI_INTERNALS__.invoke('x')").length, 1);
  assert.equal(direkteAufrufe("const native = () => !!(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;").length, 0);
});

test("Seitennummer nur unter Android: Hauptfenster am Desktop aus der Konfiguration, unter Android in setup (#400)", () => {
  const conf = JSON.parse(readFileSync(join(app, "src-tauri/tauri.conf.json"), "utf8"));
  const android = JSON.parse(readFileSync(join(app, "src-tauri/tauri.android.conf.json"), "utf8"));
  const main = conf.app.windows.find((w) => w.label === "main");
  assert.equal(main.create, undefined, "Desktop: Tauri legt das Hauptfenster selbst an (WebKitGTK, kein Seitenschutz)");
  // tauri.android.conf.json ersetzt die Fensterliste ganz (RFC 7396): derselbe Eintrag, nur `create: false`
  assert.deepEqual(android.app.windows, [{ ...main, create: false }]);
  const rust = readFileSync(join(app, "src-tauri/src/seite.rs"), "utf8");
  assert.match(rust, /pub const NUMMERN: bool = cfg!\(target_os = "android"\);/);
  const lib = readFileSync(join(app, "src-tauri/src/lib.rs"), "utf8");
  assert.match(lib, /#\[cfg\(target_os = "android"\)\]\s*\n\s*if let Some\(conf\) = app\.config\(\)\.app\.windows/);
  assert.doesNotMatch(readFileSync(join(app, "src-tauri/src/fenster.rs"), "utf8"), /mit_seitennummer/);
});
