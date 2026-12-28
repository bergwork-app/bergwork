// Update-Feeds und ihre Schlüssel an EINER Stelle: Welches Manifest gilt für welche Versionen, und mit welchem Schlüssel muss ein
// Paket dort signiert sein? Benutzt vom Veröffentlichen, vom Aufräumen und von den Tests (packages/desktop-release/publish.mjs).
//
// Eine installierte App kennt genau einen öffentlichen Schlüssel (tauri.conf.json `plugins.updater.pubkey`) und fragt genau ein
// Manifest ab. Beim Schlüsselwechsel bleibt das alte Manifest deshalb auf dem Übergangs-Release stehen, noch mit dem alten Schlüssel
// signiert; alles Weitere liegt in einem neuen Manifest daneben. release.config.json, ältester Feed zuerst:
//
//   "feeds": [
//     { "id": "k1", "path": "",   "pubkey": "<alt>", "until": "0.1.104" },   // …/<kanal>/latest.json, eingefroren
//     { "id": "k2", "path": "k2", "pubkey": "<neu>", "from": "0.1.104" }     // …/<kanal>/k2/latest.json
//   ]
//
// `from`/`until` gelten einschließlich: Das Übergangs-Release steht in beiden, je mit der Signatur des Feeds. Ein weiterer Wechsel ist
// ein weiterer Eintrag. Ohne `feeds` gilt ein einziger Feed mit dem Schlüssel aus tauri.conf.json.

import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { compareVersions, isRealPubkey } from "./lib.mjs";

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const MANIFEST = /(^|\/)(latest|previous)\.json$/;

/** Feeds einer App, ältester zuerst; wirft bei Lücken, Überschneidungen und doppelten Pfaden oder Schlüsseln */
export function feedsOf(config, appPubkey) {
  const feeds = config.feeds ?? [{ id: "k1", path: "", pubkey: appPubkey }];
  const fail = (message) => {
    throw new Error(`release.config.json feeds: ${message}`);
  };
  if (!Array.isArray(feeds) || !feeds.length) fail("kein Feed");
  for (const key of ["id", "path", "pubkey"]) if (new Set(feeds.map((f) => f[key])).size !== feeds.length) fail(`„${key}“ kommt doppelt vor`);
  feeds.forEach((feed, i) => {
    if (!/^[a-z0-9]+$/.test(feed.id ?? "")) fail(`Kennung „${feed.id}“`);
    if (!/^([a-z][a-z0-9]*)?$/.test(feed.path ?? "-")) fail(`${feed.id}: Pfad „${feed.path}“ (leer oder Buchstabe + Ziffern, nie eine Version)`);
    if (!isRealPubkey(feed.pubkey)) fail(`${feed.id}: kein öffentlicher Schlüssel`);
    for (const key of ["from", "until"]) if (feed[key] !== undefined && !VERSION.test(feed[key])) fail(`${feed.id}: ${key} „${feed[key]}“`);
    const next = feeds[i + 1];
    if (!next) {
      if (feed.until) fail(`${feed.id}: der neueste Feed darf kein Ende haben`);
      return;
    }
    // genau eine gemeinsame Version (das Übergangs-Release), sonst bliebe jemand stehen
    if (!feed.until || feed.until !== next.from) fail(`${feed.id} endet mit ${feed.until ?? "–"}, ${next.id} beginnt mit ${next.from ?? "–"}: beides muss das Übergangs-Release sein`);
  });
  return feeds;
}

/** Feeds, in denen diese Version steht: einer, beim Übergangs-Release zwei */
export const feedsFor = (feeds, version) => feeds.filter((f) => (!f.from || compareVersions(version, f.from) >= 0) && (!f.until || compareVersions(version, f.until) <= 0));

/** `<kanal>/[<pfad>/]latest.json` bzw. `previous.json` relativ zur Wurzel der App */
export const manifestPath = (feed, channel, name = "latest") => [channel, feed.path, `${name}.json`].filter(Boolean).join("/");

/** Datei mit der Signatur für einen Feed: `<paket>.<feed>.sig`, sonst die des Baus (`<paket>.sig`) */
export const signatureFiles = (feed, file) => [`${file}.${feed.id}.sig`, `${file}.sig`];

export const isManifest = (key) => MANIFEST.test(key);
export const isVersion = (segment) => VERSION.test(segment);

/** Versionen je Kanal, auf deren Pakete ein Manifest zeigt: `{ stable: Set, test: Set }` */
export function referencedVersions(manifests, updateBaseUrl) {
  const out = {};
  for (const manifest of manifests) {
    for (const entry of Object.values(manifest?.platforms ?? {})) {
      if (!entry?.url?.startsWith(`${updateBaseUrl}/`)) continue;
      const [channel, version] = entry.url.slice(updateBaseUrl.length + 1).split("/");
      if (isVersion(version ?? "")) (out[channel] ??= new Set()).add(version);
    }
  }
  return out;
}

// ---------------------------------------------------------------- minisign (wie tauri-plugin-updater es prüft)

const lines = (base64) => Buffer.from(base64, "base64").toString("utf8").split(/\r?\n/);

/** Kennung eines öffentlichen Schlüssels, wie minisign sie zeigt (für Meldungen; nicht geheim) */
export const keyId = (pubkey) => Buffer.from(Buffer.from(lines(pubkey)[1], "base64").subarray(2, 10)).reverse().toString("hex").toUpperCase();

/**
 * Prüft ein Paket gegen den öffentlichen Schlüssel: Schlüssel-Kennung, Signatur des Inhalts, Signatur des Kommentars und die
 * Version darin (`requireSignedVersion`). Antwort: `null` = gültig, sonst der Grund.
 */
export function signatureProblem({ pubkey, signature, data, version }) {
  try {
    const key = Buffer.from(lines(pubkey)[1], "base64");
    const [, sigLine, comment, globalLine] = lines(signature);
    const sig = Buffer.from(sigLine ?? "", "base64");
    const global = Buffer.from(globalLine ?? "", "base64");
    if (key.length !== 42 || sig.length !== 74 || global.length !== 64 || !comment?.startsWith("trusted comment: ")) return "Signatur nicht lesbar";
    if (!key.subarray(2, 10).equals(sig.subarray(2, 10))) return `mit einem anderen Schlüssel signiert (erwartet ${keyId(pubkey)}, Signatur von ${Buffer.from(sig.subarray(2, 10)).reverse().toString("hex").toUpperCase()})`;
    const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]), format: "der", type: "spki" });
    const kind = sig.subarray(0, 2).toString();
    if (kind !== "ED" && kind !== "Ed") return "unbekannte Signaturart";
    const message = kind === "ED" ? createHash("blake2b512").update(data).digest() : data;
    if (!verifyEd25519(null, message, publicKey, sig.subarray(10))) return "Signatur passt nicht zum Inhalt";
    const trusted = comment.slice("trusted comment: ".length);
    if (!verifyEd25519(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), publicKey, global)) return "Kommentar der Signatur verändert";
    const signed = /(?:^|\t)version:([^\t]+)/.exec(trusted)?.[1];
    if (signed !== version) return `Signatur nennt Version ${signed ?? "–"}, nicht ${version}`;
    return null;
  } catch (error) {
    return `Signatur nicht prüfbar (${error.message})`;
  }
}
