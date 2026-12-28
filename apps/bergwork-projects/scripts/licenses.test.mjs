// Lizenzliste (scripts/licenses.mjs): Fingerabdruck der ausgelieferten Abhängigkeiten und die Prüfung im Build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { build, cargoLocked, fingerprint, npmShipped } from "./licenses.mjs";

const lock = {
  packages: {
    "": { name: "bergwork-projects", version: "0.1.18" },
    "node_modules/react": { version: "18.3.1", license: "MIT" },
    "node_modules/vite": { version: "6.1.0", dev: true },
    "node_modules/fsevents": { version: "2.3.3", devOptional: true },
    "node_modules/@bergwork/ui": { link: true },
  },
};
const cargo = `[[package]]\nname = "bergwork-projects"\nversion = "0.1.18"\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\n`;

test("nur ausgelieferte npm-Pakete zählen, nicht Entwicklungswerkzeuge", () => {
  assert.deepEqual([...npmShipped(lock).keys()], ["react@18.3.1"]);
});

test("die eigene Version zählt nicht (Release zählt sie hoch), jede andere Änderung schon", () => {
  assert.deepEqual(cargoLocked(cargo), ["serde@1.0.0"]);
  const fp = fingerprint(lock, cargo);
  assert.equal(fingerprint(lock, cargo.replace('version = "0.1.18"', 'version = "0.1.19"')), fp);
  assert.notEqual(fingerprint(lock, cargo.replace('version = "1.0.0"', 'version = "1.0.1"')), fp);
  const devBump = structuredClone(lock);
  devBump.packages["node_modules/vite"].version = "6.2.0";
  assert.equal(fingerprint(devBump, cargo), fp);
  const shippedBump = structuredClone(lock);
  shippedBump.packages["node_modules/react"].version = "18.3.2";
  assert.notEqual(fingerprint(shippedBump, cargo), fp);
});

test("gleiche Texte stehen einmal in der Datei, MPL nennt die Quelle", () => {
  const data = build(
    [
      { source: "cargo", name: "b", version: "1.0.0", license: "MIT", files: [{ file: "LICENSE", text: "same" }] },
      { source: "npm", name: "a", version: "2.0.0", license: "MIT", files: [{ file: "LICENSE", text: "same" }] },
      { source: "cargo", name: "acadrust", version: "0.3.0", license: "MPL-2.0", files: [{ file: "LICENSE", text: "MPL" }] },
    ],
    "x",
  );
  assert.deepEqual(data.texts, ["same", "MPL"]);
  assert.deepEqual(data.packages.map((p) => p.n), ["a", "acadrust", "b"]);
  assert.equal(data.packages.find((p) => p.n === "acadrust").src, "https://crates.io/crates/acadrust/0.3.0");
});

test("die eingecheckte Liste passt zu den Lockfiles und hat für jedes Paket einen Text", () => {
  const file = JSON.parse(readFileSync(new URL("../public/third-party-licenses.json", import.meta.url), "utf8"));
  const current = fingerprint(JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")), readFileSync(new URL("../src-tauri/Cargo.lock", import.meta.url), "utf8"));
  assert.equal(file.fingerprint, current, "node scripts/licenses.mjs ausführen");
  assert.ok(file.packages.length > 100);
  for (const p of file.packages) assert.ok(p.t.length && p.t.every((i) => typeof file.texts[i] === "string"), `${p.n}@${p.v}`);
  // League Spartan: Schrift der Wortmarke aus Schliff, ohne Paketverwaltung mitgeliefert (VENDORED)
  for (const name of ["react", "tauri", "rustls", "quickjs-emscripten-core", "@fontsource-variable/inter", "lucide-react", "tantivy", "League Spartan"]) assert.ok(file.packages.some((p) => p.n === name), name);
});
