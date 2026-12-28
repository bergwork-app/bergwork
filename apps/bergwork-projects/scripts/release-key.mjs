// Update-Signaturschlüssel mit Passwort (docs/RELEASE.md, „Schlüssel“): Das Passwort liegt im Schlüsselbund des PCs,
// `release.mjs` liest es von dort. Das Schlüsselpaar bleibt dasselbe – nur die Datei wird neu verschlüsselt.
//
//   node scripts/release-key.mjs status
//       Schlüssel, Rechte, öffentlicher Schlüssel, woher das Passwort kommt, ob es passt (Probe-Signatur)
//   node scripts/release-key.mjs protect
//       verschlüsselt den Schlüssel mit dem Passwort aus dem Schlüsselbund in `<schlüssel>.protected` (daneben,
//       das Original bleibt), prüft per Probe-Signatur und gegen den öffentlichen Schlüssel
//   node scripts/release-key.mjs protect --replace --backup-confirmed
//       ersetzt danach den Schlüssel durch die geschützte Fassung und löscht `<schlüssel>.password`. Nur, wenn Florian
//       bestätigt hat, dass Schlüssel (alte Datei) und Passwort offline gesichert sind.
//
// Passwort vorher in den Schlüsselbund (fragt nach dem Passwort):
//   secret-tool store --label='berg:work Projects Update-Signatur' service bergwork-projects-updater account signing-key

import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KEYRING, parseKeyFile, rewrapKeyFile, signingPassword, trySign } from "./release-key-lib.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const config = JSON.parse(readFileSync(path.join(app, "release.config.json"), "utf8"));
const conf = JSON.parse(readFileSync(path.join(app, "src-tauri", "tauri.conf.json"), "utf8"));
const keyPath = (process.env.BERGWORK_SIGNING_KEY ?? config.signingKey).replace(/^~(?=$|[\\/])/, os.homedir());
const args = process.argv.slice(2);
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exit(1);
};
if (!existsSync(keyPath)) fail(`Signaturschlüssel fehlt: ${keyPath}`);
const keyText = readFileSync(keyPath, "utf8").trim();
parseKeyFile(keyText);
const pubOk = !existsSync(`${keyPath}.pub`) || readFileSync(`${keyPath}.pub`, "utf8").trim() === conf.plugins?.updater?.pubkey;

if (args[0] === "status" || !args[0]) {
  const { password, source } = signingPassword(keyPath);
  const mode = process.platform === "win32" ? "" : ` (Rechte ${(statSync(keyPath).mode & 0o777).toString(8)})`;
  console.log(`Schlüssel: ${keyPath}${mode}`);
  console.log(`Öffentlicher Schlüssel passt zu tauri.conf.json: ${pubOk ? "ja" : "NEIN"}`);
  const labels = { env: "Umgebung (TAURI_SIGNING_PRIVATE_KEY_PASSWORD)", keyring: `Schlüsselbund (${KEYRING.service}/${KEYRING.account})`, file: `${keyPath}.password`, none: "keins (leer)" };
  console.log(`Passwort aus: ${labels[source]}`);
  const error = trySign(keyText, password, app);
  console.log(`Probe-Signatur: ${error ? `fehlgeschlagen – ${error}` : "passt"}`);
  if (!error && password === "") console.log("→ Schlüssel ist ohne Passwort. Vorbereiten: Passwort in den Schlüsselbund, dann `protect`.");
  process.exit(error || !pubOk ? 1 : 0);
}

if (args[0] === "protect") {
  if (!pubOk) fail("Öffentlicher Schlüssel passt nicht zu tauri.conf.json – erst klären.");
  const target = signingPassword(keyPath, { env: {} });
  if (target.source !== "keyring" || !target.password) fail(`Kein Passwort im Schlüsselbund. Erst:\n  secret-tool store --label='berg:work Projects Update-Signatur' service ${KEYRING.service} account ${KEYRING.account}`);
  // bisheriges Passwort: alte Datei daneben oder leer
  const oldFile = `${keyPath}.password`;
  const oldPassword = existsSync(oldFile) ? readFileSync(oldFile, "utf8").trim() : "";
  if (trySign(keyText, target.password, app) === null) {
    console.log("✓ Der Schlüssel ist schon mit dem Passwort aus dem Schlüsselbund geschützt.");
    process.exit(0);
  }
  const oldError = trySign(keyText, oldPassword, app);
  if (oldError) fail(`Bisheriges Passwort passt nicht (${oldError}).`);
  const protectedPath = `${keyPath}.protected`;
  const wrapped = rewrapKeyFile(keyText, oldPassword, target.password);
  const error = trySign(wrapped, target.password, app);
  if (error) fail(`Probe-Signatur mit der geschützten Fassung fehlgeschlagen: ${error}`);
  if (trySign(wrapped, oldPassword, app) === null) fail("Die geschützte Fassung lässt sich noch ohne das neue Passwort benutzen.");
  // ohne Zeilenende wie `tauri signer generate` (das CLI liest `-f` ungekürzt: „Invalid symbol 10“)
  writeFileSync(protectedPath, wrapped, { mode: 0o600 });
  chmodSync(protectedPath, 0o600);
  console.log(`✓ ${protectedPath}: gleiches Schlüsselpaar, Passwort aus dem Schlüsselbund, Probe-Signatur passt.`);
  if (!args.includes("--replace")) {
    console.log("  Das Original ist unverändert. Ersetzen erst nach Florians Bestätigung der Offline-Sicherung: protect --replace --backup-confirmed");
    process.exit(0);
  }
  if (!args.includes("--backup-confirmed")) fail("--replace nur zusammen mit --backup-confirmed (Florian hat Schlüssel und Passwort offline gesichert).");
  renameSync(protectedPath, keyPath);
  if (existsSync(oldFile)) rmSync(oldFile);
  console.log(`✓ ${keyPath} ist jetzt mit Passwort geschützt; release.mjs liest es aus dem Schlüsselbund.`);
  process.exit(0);
}

fail(`Unbekannter Befehl: ${args[0]} (status | protect [--replace --backup-confirmed])`);
