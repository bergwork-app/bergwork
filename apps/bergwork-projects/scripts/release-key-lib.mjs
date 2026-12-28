// Update-Signaturschlüssel (minisign/rsign, wie `tauri signer generate`): Passwort ändern, ohne das Schlüsselpaar zu
// tauschen. Der öffentliche Schlüssel in tauri.conf.json bleibt gültig, installierte Apps nehmen Updates weiter an.
//
// Aufbau der Schlüsseldatei: Base64 einer Textdatei („untrusted comment: …“ + Base64 der 158 Bytes):
//   sig_alg "Ed" | kdf_alg "Sc" | cksum_alg "B2" | salt[32] | opslimit u64 LE | memlimit u64 LE | keynum_sk[104]
// keynum_sk (Schlüssel-ID, geheimer Schlüssel, Prüfsumme) ist mit scrypt(Passwort, salt) per XOR verschlüsselt
// (libsodium crypto_pwhash_scryptsalsa208sha256). Die Prüfsumme gilt dem Klartext und ändert sich nicht.

import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const SK_LEN = 104;

/** libsodium `pickparams`: opslimit/memlimit → scrypt N, r, p */
export function scryptParams(opslimit, memlimit) {
  const ops = opslimit < 32768n ? 32768n : opslimit;
  const r = 8n;
  let logN = 1n;
  let p;
  if (ops < memlimit / 32n) {
    p = 1n;
    const maxN = ops / (r * 4n);
    for (logN = 1n; logN < 63n; logN++) if (1n << logN > maxN / 2n) break;
  } else {
    const maxN = memlimit / (r * 128n);
    for (logN = 1n; logN < 63n; logN++) if (1n << logN > maxN / 2n) break;
    let maxrp = ops / 4n / (1n << logN);
    if (maxrp > 0x3fffffffn) maxrp = 0x3fffffffn;
    p = maxrp / r;
  }
  return { N: Number(1n << logN), r: Number(r), p: Number(p) };
}

export function parseKeyFile(text) {
  const inner = Buffer.from(text.trim(), "base64").toString("utf8");
  const lines = inner.split("\n");
  if (!/^untrusted comment:/.test(lines[0] ?? "")) throw new Error("Keine minisign-Schlüsseldatei");
  const bytes = Buffer.from((lines[1] ?? "").trim(), "base64");
  if (bytes.length !== 158 || bytes.subarray(0, 2).toString() !== "Ed" || bytes.subarray(4, 6).toString() !== "B2") throw new Error("Unbekanntes Schlüsselformat");
  return { comment: lines[0], bytes };
}

function stream(password, salt, opslimit, memlimit) {
  const { N, r, p } = scryptParams(opslimit, memlimit);
  return scryptSync(Buffer.from(password, "utf8"), salt, SK_LEN, { N, r, p, maxmem: 128 * N * r * p + 64 * 1024 * 1024 });
}

const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i]));

/** Schlüsseldatei mit neuem Passwort (gleiches Schlüsselpaar, neues Salz) */
export function rewrapKeyFile(text, oldPassword, newPassword) {
  const { comment, bytes } = parseKeyFile(text);
  const kdf = bytes.subarray(2, 4).toString("latin1");
  const salt = bytes.subarray(6, 38);
  const opslimit = bytes.readBigUInt64LE(38);
  const memlimit = bytes.readBigUInt64LE(46);
  const sealed = bytes.subarray(54, 54 + SK_LEN);
  const plain = kdf === "Sc" ? xor(sealed, stream(oldPassword, salt, opslimit, memlimit)) : kdf === "\0\0" ? Buffer.from(sealed) : null;
  if (!plain) throw new Error("Unbekannte Schlüsselableitung");
  const fresh = randomBytes(32);
  const out = Buffer.alloc(158);
  bytes.copy(out, 0, 0, 2);
  out.write("Sc", 2, "latin1");
  bytes.copy(out, 4, 4, 6);
  fresh.copy(out, 6);
  out.writeBigUInt64LE(opslimit, 38);
  out.writeBigUInt64LE(memlimit, 46);
  xor(plain, stream(newPassword, fresh, opslimit, memlimit)).copy(out, 54);
  return Buffer.from(`${comment}\n${out.toString("base64")}\n`, "utf8").toString("base64");
}

// ---------------------------------------------------------------- Passwort finden und prüfen (release.mjs, release-key.mjs)


/** Eintrag im Schlüsselbund (Secret Service: KWallet/GNOME Keyring), `secret-tool store … service … account …` */
export const KEYRING = { service: "bergwork-projects-updater", account: "signing-key" };

function keyringLookup() {
  if (process.platform !== "linux") return null;
  const r = spawnSync("secret-tool", ["lookup", "service", KEYRING.service, "account", KEYRING.account], { encoding: "utf8", timeout: 20_000 });
  return r.status === 0 && r.stdout ? r.stdout.replace(/\r?\n$/, "") : null;
}

/**
 * Passwort des Signaturschlüssels: `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, sonst Schlüsselbund, sonst `<schlüssel>.password`
 * (alter Weg), sonst leer (Schlüssel ohne Passwort, Stand bis 0.1.17).
 */
export function signingPassword(keyPath, { env = process.env, lookup = keyringLookup } = {}) {
  if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD !== undefined) return { password: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, source: "env" };
  const fromKeyring = lookup();
  if (fromKeyring !== null) return { password: fromKeyring, source: "keyring" };
  const file = `${keyPath}.password`;
  if (existsSync(file)) return { password: readFileSync(file, "utf8").trim(), source: "file" };
  return { password: "", source: "none" };
}

/** Probe-Signatur mit dem Tauri-CLI: passt das Passwort zum Schlüssel? (Fehlertext oder `null`) */
export function trySign(keyText, password, cwd) {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve("@tauri-apps/cli/package.json")), "tauri.js");
  const dir = mkdtempSync(path.join(os.tmpdir(), "bw-sign-"));
  try {
    const file = path.join(dir, "probe.txt");
    writeFileSync(file, "berg:work");
    const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: keyText, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
    delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
    const r = spawnSync(process.execPath, [cli, "signer", "sign", file], { cwd, env, encoding: "utf8", timeout: 120_000 });
    return r.status === 0 && existsSync(`${file}.sig`) ? null : (r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n").slice(-1)[0];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
