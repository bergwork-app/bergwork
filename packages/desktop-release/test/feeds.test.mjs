// Feeds und Schlüssel (feeds.mjs): Zuordnung, Übergangs-Release, Prüfung der Signaturen; Regeln für k3 wie für k2
import { test } from "node:test";
import assert from "node:assert/strict";
import { feedsFor, feedsOf, isVersion, manifestPath, referencedVersions, signatureProblem } from "../feeds.mjs";
import { testKey } from "./minisign.mjs";

const [a, b, c] = [testKey(), testKey(), testKey()];
const DREI = [
  { id: "k1", path: "", pubkey: a.pubkey, until: "0.1.104" },
  { id: "k2", path: "k2", pubkey: b.pubkey, from: "0.1.104", until: "0.3.0" },
  { id: "k3", path: "k3", pubkey: c.pubkey, from: "0.3.0" },
];
const ids = (version) => feedsFor(feedsOf({ feeds: DREI }), version).map((f) => f.id);

test("jede Version steht in genau einem Feed, ein Übergangs-Release in zweien; ein dritter Schlüssel braucht nur einen Eintrag", () => {
  assert.deepEqual(ids("0.1.21"), ["k1"]);
  assert.deepEqual(ids("0.1.103"), ["k1"]);
  assert.deepEqual(ids("0.1.104"), ["k1", "k2"]);
  assert.deepEqual(ids("0.1.105"), ["k2"]);
  assert.deepEqual(ids("0.3.0"), ["k2", "k3"]);
  assert.deepEqual(ids("1.0.0"), ["k3"]);
});

test("ohne feeds: ein Feed mit dem Schlüssel aus tauri.conf.json, an der heutigen Adresse", () => {
  const feeds = feedsOf({}, a.pubkey);
  assert.equal(feeds.length, 1);
  assert.equal(manifestPath(feeds[0], "stable"), "stable/latest.json");
  assert.equal(manifestPath(DREI[1], "test", "previous"), "test/k2/previous.json");
  assert.throws(() => feedsOf({}, undefined), /kein öffentlicher Schlüssel/);
});

test("Lücke, Überschneidung, doppelter Schlüssel und ein Pfad wie eine Version fallen auf, bevor jemand stehen bleibt", () => {
  const mit = (i, change) => ({ feeds: DREI.map((f, n) => (n === i ? { ...f, ...change } : f)) });
  assert.throws(() => feedsOf(mit(1, { from: "0.1.105" })), /Übergangs-Release/);
  assert.throws(() => feedsOf(mit(0, { until: undefined })), /Übergangs-Release/);
  assert.throws(() => feedsOf(mit(2, { until: "1.0.0" })), /neueste Feed/);
  assert.throws(() => feedsOf(mit(1, { pubkey: a.pubkey })), /doppelt/);
  assert.throws(() => feedsOf(mit(1, { path: "0.1.9" })), /nie eine Version/);
  assert.ok(!isVersion("k2"));
});

test("Signatur: richtiger Schlüssel und richtige Version, sonst ein Grund", () => {
  const data = Buffer.from("paket");
  const signature = a.sign(data, "0.2.0");
  const pruefe = (x) => signatureProblem({ pubkey: a.pubkey, signature, data, version: "0.2.0", ...x });
  assert.equal(pruefe({}), null);
  assert.match(pruefe({ pubkey: b.pubkey }), /anderen Schlüssel/);
  assert.match(pruefe({ data: Buffer.from("pakeT") }), /Inhalt/);
  assert.match(pruefe({ version: "0.2.1" }), /nennt Version 0\.2\.0/);
  assert.match(pruefe({ signature: "sig" }), /nicht/);
  const text = Buffer.from(signature, "base64").toString().replace("version:0.2.0", "version:0.2.1");
  assert.match(pruefe({ signature: Buffer.from(text).toString("base64"), version: "0.2.1" }), /Kommentar/);
});

test("Versionen, auf die Manifeste zeigen, je Kanal", () => {
  const m = (url) => ({ version: "x", platforms: { "linux-x86_64": { url } } });
  const r = referencedVersions([m("https://u/p/stable/0.1.21/a"), m("https://u/p/test/0.1.9/a"), m("https://fremd/p/stable/0.1.1/a"), null], "https://u/p");
  assert.deepEqual([...r.stable], ["0.1.21"]);
  assert.deepEqual([...r.test], ["0.1.9"]);
});
