// wry mit Android-Fix (#399, vendor/README.md): Hebt tauri wry an, ignoriert cargo `[patch.crates-io]` still (nur eine
// Warnung) und die App hängt am Handy wieder beim Neuerzeugen der Activity. Darum prüft das hier Cargo.lock und die Kopie.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const app = new URL("../", import.meta.url);
const lese = (rel) => readFileSync(new URL(rel, app), "utf8");

/** Block eines Pakets in Cargo.lock */
export function lockEintraege(lock, name) {
  return lock.split("\n[[package]]\n").filter((b) => b.startsWith(`name = "${name}"\n`));
}

test("Cargo.lock nimmt wry aus der Kopie (Patch greift)", () => {
  const ordner = readdirSync(new URL("vendor/", app)).filter((d) => d.startsWith("wry-") && !d.endsWith(".patch"));
  assert.deepEqual(ordner, ["wry-0.55.1"], "genau eine wry-Kopie erwartet");
  const version = /^version = "([^"]+)"/m.exec(lese("vendor/wry-0.55.1/Cargo.toml"))[1];
  const wry = lockEintraege(lese("src-tauri/Cargo.lock"), "wry");
  assert.equal(wry.length, 1, "wry mehrfach in Cargo.lock");
  assert.match(wry[0], new RegExp(`^version = "${version.replaceAll(".", "\\.")}"$`, "m"), "wry-Version passt nicht zur Kopie");
  assert.doesNotMatch(wry[0], /^source = /m, "wry kommt aus crates.io statt aus vendor/ – Patch greift nicht");
  assert.match(lese("src-tauri/Cargo.toml"), /\[patch\.crates-io\]\s*\nwry = \{ path = "\.\.\/vendor\/wry-0\.55\.1" \}/);
});

test("Kopie enthält den Fix, Unterschied nur unter src/android", () => {
  const pipe = lese("vendor/wry-0.55.1/src/android/main_pipe.rs");
  assert.match(pipe, /unbounded\(\)/);
  assert.match(pipe, /while let Ok\(\(activity_id, message\)\) = CHANNEL\.1\.try_recv\(\)/);
  assert.doesNotMatch(pipe, /Lazy::new\(\|\| bounded\(/);
  const dateien = [...lese("vendor/wry-0.55.1-android-main-pipe.patch").matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]);
  assert.ok(dateien.length > 0);
  for (const d of dateien) assert.ok(d.startsWith("src/android/"), `Patch außerhalb von src/android: ${d}`);
  assert.match(lese("vendor/wry-0.55.1/src/lib.rs"), /#\[cfg\(target_os = "android"\)\]\npub\(crate\) mod android;/);
});

test("Rotprobe: wry aus crates.io wird erkannt", () => {
  const lock = '[[package]]\nname = "wry"\nversion = "0.56.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n';
  assert.match(lockEintraege(`x\n${lock}`, "wry")[0], /^source = /m);
});
