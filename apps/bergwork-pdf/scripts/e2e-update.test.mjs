// Die Signaturprüfung der Update-Probe (scripts/e2e-update.mjs) liest minisign so wie tauri-plugin-updater: ohne
// Schlüsseldatei, mit einem Ed25519-Paar aus Node, das hier nur im Speicher entsteht. `node --test scripts/e2e-update.test.mjs`
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { verifySignature } from "./e2e-update.mjs";

const b64 = (text) => Buffer.from(text).toString("base64");

function minisignPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const keyId = randomBytes(8);
  const pubkey = b64(`untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), keyId, raw]).toString("base64")}\n`);
  const signature = (data) => {
    const sig = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
    const comment = "timestamp:1\tfile:paket";
    const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
    return b64(`untrusted comment: signature\n${Buffer.concat([Buffer.from("ED"), keyId, sig]).toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`);
  };
  return { pubkey, signature };
}

test("gültige Signatur passt, anderer Schlüssel und verändertes Paket nicht", () => {
  const a = minisignPair();
  const b = minisignPair();
  const data = randomBytes(4096);
  const signature = a.signature(data);
  assert.equal(verifySignature(data, signature, a.pubkey), true);
  assert.equal(verifySignature(data, signature, b.pubkey), false);
  const changed = Buffer.from(data);
  changed[100] ^= 1;
  assert.equal(verifySignature(changed, signature, a.pubkey), false);
});

test("veränderter vertrauenswürdiger Kommentar fällt auf", () => {
  const a = minisignPair();
  const data = randomBytes(64);
  const lines = Buffer.from(a.signature(data), "base64").toString().split("\n");
  lines[2] = "trusted comment: timestamp:2\tfile:anderes";
  assert.equal(verifySignature(data, b64(lines.join("\n")), a.pubkey), false);
});
