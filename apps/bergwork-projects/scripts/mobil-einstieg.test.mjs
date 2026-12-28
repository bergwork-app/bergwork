// Android/iOS-Start (#380): `#[cfg_attr(mobile, tauri::mobile_entry_point)]` muss an `pub fn run()` hängen. In 0.1.16
// rutschte beim Einfügen von `reader_main` (Leseprozess) eine Funktion dazwischen – das Attribut machte dann den
// Leseprozess zum Handy-Einstieg: der Bau lief, die App blieb schwarz (keine WebView, kein Protokoll).
// Oracle baut kein Android, darum prüft das hier der Quelltext.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const rust = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");

/** Namen der Funktionen, an denen das Einstiegs-Attribut hängt (Doku-Kommentare und weitere Attribute dazwischen erlaubt) */
export function einstiege(src) {
  const out = [];
  for (const m of src.matchAll(/#\[cfg_attr\(\s*mobile\s*,\s*tauri::mobile_entry_point\s*\)\]/g)) {
    const rest = src.slice(m.index + m[0].length).split("\n");
    const zeile = rest.map((z) => z.trim()).find((z) => z && !z.startsWith("//") && !z.startsWith("#["));
    const fn = /^(?:pub\s+)?fn\s+(\w+)/.exec(zeile ?? "");
    out.push(fn ? fn[1] : `(kein fn: ${zeile ?? ""})`);
  }
  return out;
}

test("Handy-Einstieg hängt genau an run()", () => {
  assert.deepEqual(einstiege(rust), ["run"]);
});

test("Rotprobe: Funktion zwischen Attribut und run() wird erkannt", () => {
  const src = "#[cfg_attr(mobile, tauri::mobile_entry_point)]\n/// Leseprozess\npub fn reader_main() -> i32 {\n    0\n}\n\npub fn run() {}";
  assert.deepEqual(einstiege(src), ["reader_main"]);
});

test("Doku-Kommentar und Attribute zwischen Attribut und run() sind erlaubt", () => {
  const src = "/// Start\n#[cfg_attr(mobile, tauri::mobile_entry_point)]\n/// mehr\n#[allow(clippy::too_many_lines)]\npub fn run() {}";
  assert.deepEqual(einstiege(src), ["run"]);
});
