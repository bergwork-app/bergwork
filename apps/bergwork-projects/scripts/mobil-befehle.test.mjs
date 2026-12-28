// Android/iOS-Bau (#376): Module, die nur am Desktop gebaut werden (`#[cfg(desktop)] mod x;` in src-tauri/src/lib.rs),
// dürfen im `generate_handler![…]` nur mit `#[cfg(desktop)]` davor stehen – sonst bricht der Handy-Bau mit E0433 ab
// (0.1.93: `fenster::fenster_andock_lage` ohne Bedingung). Oracle baut kein Android, darum prüft das hier der Quelltext.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const rust = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");

/** Einträge `modul::befehl` im Handler, die ein Desktop-Modul ohne `#[cfg(desktop)]` davor nennen */
/** Rümpfe der `generate_handler![…]`-Blöcke (direkt im Aufruf `…])` oder als Variable `…];`, #400) */
export function handlerBloecke(src) {
  return [...src.matchAll(/generate_handler!\[([\s\S]*?)\]\s*[);]/g)].map((m) => m[1]);
}

export function ungeschuetzt(src) {
  const nurDesktop = new Set([...src.matchAll(/#\[cfg\(desktop\)\]\s*(?:pub\s+)?mod\s+(\w+)\s*;/g)].map((m) => m[1]));
  const out = [];
  for (const block of handlerBloecke(src)) {
    const zeilen = block.split("\n").map((z) => z.trim()).filter(Boolean);
    zeilen.forEach((z, i) => {
      const m = /^(\w+)::\w+/.exec(z);
      if (m && nurDesktop.has(m[1]) && zeilen[i - 1] !== "#[cfg(desktop)]") out.push(z.replace(/,$/, ""));
    });
  }
  return out;
}

test("Desktop-Module im Befehls-Handler nur mit #[cfg(desktop)]", () => {
  assert.ok(/generate_handler!\[/.test(rust), "generate_handler! nicht gefunden");
  // sonst prüfte der Test still nichts (#400: Handler steht jetzt in einer Variablen)
  assert.ok(handlerBloecke(rust).some((b) => b.split("\n").length > 50), "Befehlsliste im generate_handler! nicht erkannt");
  assert.deepEqual(ungeschuetzt(rust), []);
});

test("Rotprobe: fehlende Bedingung wird erkannt", () => {
  const src = "#[cfg(desktop)]\nmod fenster;\nmod index;\n.invoke_handler(tauri::generate_handler![\n  index::suche,\n  #[cfg(desktop)]\n  fenster::a,\n  fenster::b,\n])";
  assert.deepEqual(ungeschuetzt(src), ["fenster::b"]);
});

test("Rotprobe: Handler als Variable (`];`) wird ebenso geprüft", () => {
  const src = "#[cfg(desktop)]\nmod fenster;\nlet befehle = tauri::generate_handler![\n  fenster::a,\n];";
  assert.deepEqual(ungeschuetzt(src), ["fenster::a"]);
});
