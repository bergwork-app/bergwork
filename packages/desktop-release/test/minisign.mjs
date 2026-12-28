// Nur für Tests: Schlüsselpaare und Signaturen im Format von minisign/Tauri, allein im Arbeitsspeicher des Testlaufs
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const base64 = (text) => Buffer.from(text).toString("base64");

/** `{ pubkey, sign(data, version) }` – öffentlicher Schlüssel wie in tauri.conf.json, Signatur wie in `<paket>.sig` */
export function testKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const pubkey = base64(`untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`);
  return {
    pubkey,
    sign(data, version) {
      const signature = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const trusted = `timestamp:1\tfile:test\tversion:${version}`;
      const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey);
      return base64(`untrusted comment: signature\n${Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64")}\ntrusted comment: ${trusted}\n${global.toString("base64")}\n`);
    },
  };
}
