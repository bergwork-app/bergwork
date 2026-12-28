// Update-Signaturschlüssel (minisign/rsign, wie `tauri signer generate`). Herkunft: apps/bergwork-projects/scripts/
// release-key-lib.mjs; hier mit dem Schlüsselbund-Eintrag je App (`keyring`) statt fest auf Projects.

// Aufbau der Schlüsseldatei: Base64 einer Textdatei („untrusted comment: …“ + Base64 der 158 Bytes):
//   sig_alg "Ed" | kdf_alg "Sc" | cksum_alg "B2" | salt[32] | opslimit u64 LE | memlimit u64 LE | keynum_sk[104]
// keynum_sk (Schlüssel-ID, geheimer Schlüssel, Prüfsumme) ist mit scrypt(Passwort, salt) per XOR verschlüsselt
// (libsodium crypto_pwhash_scryptsalsa208sha256). Die Prüfsumme gilt dem Klartext und ändert sich nicht.

import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/** Tauri-CLI (`tauri.js`), aufgelöst von hier oder von einem anderen Ordner aus (Apps mit eigenem node_modules) */
export function tauriCli(from = import.meta.url) {
  const require = createRequire(from);
  return path.join(path.dirname(require.resolve("@tauri-apps/cli/package.json")), "tauri.js");
}

// ---------------------------------------------------------------- Passwort finden und prüfen (release.mjs, release-key.mjs)


/** Eintrag im Schlüsselbund (Secret Service: KWallet/GNOME Keyring), `secret-tool store … service … account …` */
export const KEYRING = { service: "bergwork-projects-updater", account: "signing-key" };

/** Schlüsselbund-Eintrag einer App: `service <stamm>-updater account signing-key` */
export const keyringFor = (stem) => ({ service: `${stem}-updater`, account: "signing-key" });

function keyringLookup(keyring = KEYRING) {
  if (process.platform !== "linux") return null;
  const r = spawnSync("secret-tool", ["lookup", "service", keyring.service, "account", keyring.account], { encoding: "utf8", timeout: 20_000 });
  return r.status === 0 && r.stdout ? r.stdout.replace(/\r?\n$/, "") : null;
}

/**
 * Passwort des Signaturschlüssels: `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, sonst Schlüsselbund, sonst `<schlüssel>.password`
 * (alter Weg), sonst leer (Schlüssel ohne Passwort, Stand bis 0.1.17).
 */
export function signingPassword(keyPath, { env = process.env, keyring = KEYRING, lookup = () => keyringLookup(keyring) } = {}) {
  if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD !== undefined) return { password: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, source: "env" };
  const fromKeyring = lookup();
  if (fromKeyring !== null) return { password: fromKeyring, source: "keyring" };
  const file = `${keyPath}.password`;
  if (existsSync(file)) return { password: readFileSync(file, "utf8").trim(), source: "file" };
  return { password: "", source: "none" };
}

/** Probe-Signatur mit dem Tauri-CLI: passt das Passwort zum Schlüssel? (Fehlertext oder `null`) */
export function trySign(keyText, password, cwd, cli = tauriCli()) {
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

/** Datei mit der Version im signierten Kommentar signieren, wie `tauri build` es tut; Schlüssel und Passwort nur über die Umgebung */
export function signFile(file, { key, password }, version, cwd, cli = tauriCli()) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bw-sign-"));
  try {
    // über einen Verweis: `signer sign` schreibt `<datei>.sig` neben die Datei und ersetzte sonst die Signatur des Baus
    const link = path.join(dir, path.basename(file));
    symlinkSync(path.resolve(file), link);
    const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
    delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
    const r = spawnSync(process.execPath, [cli, "signer", "sign", "--app-version", version, link], { cwd, env, encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0 || !existsSync(`${link}.sig`)) throw new Error((r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n").at(-1));
    return readFileSync(`${link}.sig`, "utf8").trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Neues Schlüsselpaar, von Anfang an mit Passwort: `{ key, pubkey }` als Text zum Ablegen. `signer generate --ci` übergeht ein Passwort
 * aus der Umgebung ohne Fehler und legt mit `-w` eine ungeschützte Datei an (CLI 2.11.5, gemessen 22.12.2026). Darum ohne `-w`: Der
 * offene Schlüssel kommt nur über die Pipe in diesen Prozess und wird nie eine Datei.
 */
export function createProtectedKey(password, cwd = os.tmpdir(), cli = tauriCli()) {
  if (!password || password.length < 16) throw new Error("Passwort fehlt oder ist zu kurz");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TAURI_SIGNING_")));
  const r = spawnSync(process.execPath, [cli, "signer", "generate", "--ci"], { cwd, env, encoding: "utf8", timeout: 120_000 });
  const [open, pubkey] = (r.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[A-Za-z0-9+/=]{100,}$/.test(l));
  // Fehlertexte ohne die Ausgabe: sie enthält den offenen Schlüssel
  if (r.status !== 0 || !open || !pubkey) throw new Error(`signer generate: unerwartete Ausgabe (exit ${r.status})`);
  const key = rewrapKeyFile(open, "", password);
  const error = trySign(key, password, cwd, cli);
  if (error) throw new Error(`Probe-Signatur mit dem neuen Schlüssel fehlgeschlagen: ${error}`);
  if (trySign(key, "", cwd, cli) === null) throw new Error("Der neue Schlüssel lässt sich ohne Passwort benutzen");
  return { key, pubkey };
}
