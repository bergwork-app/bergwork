// Signaturschlüssel mit Passwort (scripts/release-key-lib.mjs): neu verschlüsseln, ohne das Schlüsselpaar zu tauschen.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseKeyFile, rewrapKeyFile, scryptParams, signingPassword, trySign } from "./release-key-lib.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(path.join(os.tmpdir(), "bw-key-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("libsodium-Parameter wie tauri signer (opslimit 33554432, memlimit 1073741824)", () => {
  assert.deepEqual(scryptParams(33554432n, 1073741824n), { N: 1 << 20, r: 8, p: 1 });
  assert.deepEqual(scryptParams(1000n, 1n << 30n), { N: 1 << 10, r: 8, p: 1 });
});

test("Passwort: Umgebung vor Schlüsselbund vor Datei, sonst leer", () => {
  const key = path.join(dir, "none.key");
  assert.deepEqual(signingPassword(key, { env: { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "e" }, lookup: () => "k" }), { password: "e", source: "env" });
  assert.deepEqual(signingPassword(key, { env: {}, lookup: () => "k" }), { password: "k", source: "keyring" });
  assert.deepEqual(signingPassword(key, { env: {}, lookup: () => null }), { password: "", source: "none" });
});

test("neu verschlüsselt: gleiches Schlüsselpaar, nur das neue Passwort passt", () => {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve("@tauri-apps/cli/package.json")), "tauri.js");
  const keyPath = path.join(dir, "test.key");
  const r = spawnSync(process.execPath, [cli, "signer", "generate", "--ci", "-p", "", "-w", keyPath], { cwd: app, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const original = readFileSync(keyPath, "utf8").trim();
  assert.equal(trySign(original, "", app), null);
  const wrapped = rewrapKeyFile(original, "", "geheim");
  assert.equal(trySign(wrapped, "geheim", app), null);
  assert.match(trySign(wrapped, "", app) ?? "", /password/i);
  // Schlüssel-ID und Prüfsumme unverändert, nur Salz und verschlüsselter Teil neu
  const a = parseKeyFile(original).bytes;
  const b = parseKeyFile(wrapped).bytes;
  assert.deepEqual(b.subarray(0, 6), a.subarray(0, 6));
  assert.notDeepEqual(b.subarray(6, 38), a.subarray(6, 38));
  // zurück auf leer ergibt wieder einen gültigen Schlüssel
  assert.equal(trySign(rewrapKeyFile(wrapped, "geheim", ""), "", app), null);
});
