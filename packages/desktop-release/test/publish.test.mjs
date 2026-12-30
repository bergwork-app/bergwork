// Hochladen gegen einen nachgebildeten R2-Speicher samt Auslieferung über die eigene Domain (kein Netz, kein Zugang):
// Reihenfolge, Pfade, Rückweg (previous.json), Kanäle test/stable, Prüfung wie eine App, Aufräumen, Probelauf.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { signatureProblem } from "../feeds.mjs";
import { cloudflareAccount, runPublish } from "../publish.mjs";
import { ReleaseError } from "../release.mjs";
import { testKey } from "./minisign.mjs";

const KONTO = "0a".repeat(16);
const API = `https://api.cloudflare.com/client/v4/accounts/${KONTO}/r2/buckets/bucket/objects`;
const BASE = "https://u.example/pdf";
const [ALT, NEU] = [testKey(), testKey()];

/** `signiert`: je Version die Schlüssel der Signaturdateien, `""` = `<paket>.sig` (Bau), sonst `<paket>.<feed>.sig` */
function fakeRelease({ versions = ["0.2.0"], url, feeds, signiert = {} } = {}) {
  const app = mkdtempSync(path.join(os.tmpdir(), "desktop-publish-"));
  writeFileSync(path.join(app, "release.config.json"), JSON.stringify({ channel: "test", updateBaseUrl: BASE, publish: { bucket: "bucket", prefix: "pdf", keep: 2 }, feeds: feeds ?? [{ id: "k1", path: "", pubkey: ALT.pubkey }] }));
  for (const version of versions) {
    const dir = path.join(app, "release-out", version);
    mkdirSync(dir, { recursive: true });
    const name = `bergwork-pdf_${version}_amd64.AppImage`;
    writeFileSync(path.join(dir, name), `appimage ${version}`);
    const mit = signiert[version] ?? { "": ALT };
    for (const [feed, key] of Object.entries(mit)) writeFileSync(path.join(dir, `${name}${feed && `.${feed}`}.sig`), key.sign(Buffer.from(`appimage ${version}`), version));
    writeFileSync(path.join(dir, "SHA256SUMS"), "x");
    const entry = { url: url ?? `${BASE}/test/${version}/${name}`, signature: mit[""]?.sign(Buffer.from(`appimage ${version}`), version) ?? "" };
    writeFileSync(path.join(dir, "latest.json"), JSON.stringify({ version, platforms: { "linux-x86_64": entry, "linux-x86_64-appimage": entry } }));
  }
  return { app };
}

/** R2 (Objekt-API und Liste) und die Auslieferung über die eigene Domain, im Speicher */
function fakeR2(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(typeof v === "string" ? v : JSON.stringify(v))]));
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({ method, url, headers: init.headers ?? {} });
    if (url.startsWith(API)) {
      const u = new URL(url);
      const key = u.pathname.slice(new URL(API).pathname.length + 1).split("/").map(decodeURIComponent).join("/");
      if (method === "GET" && !key) {
        const prefix = u.searchParams.get("prefix");
        return Response.json({ result: [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k })), result_info: { is_truncated: false } });
      }
      if (method === "GET") return store.has(key) ? new Response(store.get(key)) : new Response("{}", { status: 404 });
      if (method === "PUT") store.set(key, Buffer.from(init.body));
      if (method === "DELETE") store.delete(key);
      return new Response("{}");
    }
    if (url.startsWith(`${BASE}/`)) {
      const value = store.get(`pdf/${url.slice(BASE.length + 1)}`);
      return value ? new Response(value) : new Response("not found", { status: 404 });
    }
    throw new Error(`unerwartet: ${url}`);
  };
  const json = (key) => JSON.parse(store.get(key).toString());
  return { store, calls, fetch, json };
}

const quiet = { log: () => {}, auth: { Authorization: "Bearer test" }, sleep: async () => {}, env: { CLOUDFLARE_ACCOUNT_ID: KONTO }, paths: () => [] };
const product = (app) => ({ name: "berg:work PDF", app });

test("erst Pakete, dann latest.json; Prüfung wie eine App; alte Versionen weg, die neuesten und der Rückweg bleiben", async () => {
  const { app } = fakeRelease();
  const r2 = fakeR2({
    "pdf/test/0.1.7/a.AppImage": "x", "pdf/test/0.1.8/a.AppImage": "x", "pdf/test/0.1.9/a.AppImage": "x",
    "pdf/test/latest.json": { version: "0.1.9", platforms: {} }, "pdf/test/previous.json": { version: "0.1.8", platforms: {} },
    "pdf/stable/0.1.0/a.AppImage": "x", "pdf/stable/latest.json": { version: "0.1.0", platforms: {} },
  });
  try {
    const result = await runPublish(product(app), [], { ...quiet, fetch: r2.fetch });
    assert.equal(result.version, "0.2.0");
    assert.equal(result.previousVersion, "0.1.9");
    const puts = r2.calls.filter((c) => c.method === "PUT").map((c) => c.url.slice(API.length + 1));
    assert.deepEqual(puts.slice(-2), ["pdf/test/previous.json", "pdf/test/latest.json"]);
    assert.deepEqual(puts.slice(0, -2).sort(), ["pdf/test/0.2.0/SHA256SUMS", "pdf/test/0.2.0/bergwork-pdf_0.2.0_amd64.AppImage", "pdf/test/0.2.0/bergwork-pdf_0.2.0_amd64.AppImage.sig"]);
    for (const c of r2.calls.filter((c) => c.url.startsWith(API))) assert.equal(c.headers.Authorization, "Bearer test");
    // Rückweg: das bisher ausgelieferte Manifest
    assert.equal(r2.json("pdf/test/previous.json").version, "0.1.9");
    assert.equal(r2.json("pdf/test/latest.json").version, "0.2.0");
    // keep 2: 0.1.9 (neueste + Rückweg) und 0.2.0 bleiben; 0.1.7 und 0.1.8 gehen
    assert.ok(!r2.store.has("pdf/test/0.1.7/a.AppImage"));
    assert.ok(!r2.store.has("pdf/test/0.1.8/a.AppImage"));
    assert.ok(r2.store.has("pdf/test/0.1.9/a.AppImage"));
    // stable bleibt beim test-Release unverändert
    assert.ok(r2.store.has("pdf/stable/0.1.0/a.AppImage"));
    assert.equal(r2.json("pdf/stable/latest.json").version, "0.1.0");
    assert.equal(r2.calls.filter((c) => c.method !== "GET" && c.url.includes("/stable/")).length, 0);
    // geprüft wurde über die Domain, wie eine App
    assert.ok(r2.calls.some((c) => c.url === `${BASE}/test/latest.json`));
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("Sperre gegen Zurückstufen: ältere und gleiche Version brechen vor jedem Hochladen ab, auch im Probelauf", async () => {
  for (const [served, args] of [["0.2.1", []], ["0.2.0", []], ["0.2.0", ["--dry-run"]], ["0.3.0", ["--channel", "stable", "--untested"]]]) {
    const { app } = fakeRelease();
    const channel = args.includes("stable") ? "stable" : "test";
    const r2 = fakeR2({ [`pdf/${channel}/latest.json`]: { version: served, platforms: {} }, [`pdf/${channel}/previous.json`]: { version: "0.1.9", platforms: {} } });
    try {
      await assert.rejects(runPublish(product(app), args, { ...quiet, fetch: r2.fetch }), (e) => e instanceof ReleaseError && /nichts hochgeladen/.test(e.message) && e.message.includes(served));
      assert.equal(r2.calls.filter((c) => c.method !== "GET").length, 0);
      assert.equal(r2.json(`pdf/${channel}/latest.json`).version, served);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }
});

test("--allow-downgrade mit Begründung: geht weiter und steht im Protokoll; ohne Begründung Abbruch", async () => {
  const { app } = fakeRelease();
  const r2 = fakeR2({ "pdf/test/latest.json": { version: "0.2.0", platforms: {} }, "pdf/test/previous.json": { version: "0.1.9", platforms: {} }, "pdf/test/0.1.9/a": "x" });
  const lines = [];
  try {
    await assert.rejects(runPublish(product(app), ["--allow-downgrade"], { ...quiet, fetch: r2.fetch }), /braucht eine Begründung/);
    const result = await runPublish(product(app), ["--allow-downgrade", "Windows-Paket nachgereicht"], { ...quiet, log: (l) => lines.push(l), fetch: r2.fetch });
    assert.ok(lines.some((l) => l.includes("--allow-downgrade") && l.includes("Windows-Paket nachgereicht")));
    // gleiche Version: previous.json bleibt der Rückweg
    assert.equal(result.previousVersion, "0.1.9");
    assert.equal(r2.calls.filter((c) => c.method === "PUT" && c.url.endsWith("previous.json")).length, 0);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("stable: dieselben Pakete, Manifest zeigt auf stable/<v>/; verlangt die Version vorher in test", async () => {
  const { app } = fakeRelease();
  try {
    const empty = fakeR2();
    await assert.rejects(runPublish(product(app), ["--channel", "stable"], { ...quiet, fetch: empty.fetch }), (e) => e instanceof ReleaseError && /lag nie im Kanal test/.test(e.message));
    assert.equal(empty.calls.filter((c) => c.method !== "GET").length, 0);
    const r2 = fakeR2({ "pdf/test/0.2.0/bergwork-pdf_0.2.0_amd64.AppImage": "appimage 0.2.0", "pdf/stable/latest.json": { version: "0.1.0", platforms: {} } });
    await runPublish(product(app), ["--channel", "stable"], { ...quiet, fetch: r2.fetch });
    const latest = r2.json("pdf/stable/latest.json");
    assert.equal(latest.platforms["linux-x86_64"].url, `${BASE}/stable/0.2.0/bergwork-pdf_0.2.0_amd64.AppImage`);
    assert.equal(r2.json("pdf/stable/previous.json").version, "0.1.0");
    // im Notfall ohne Test
    const r3 = fakeR2();
    await runPublish(product(app), ["--channel", "stable", "--untested"], { ...quiet, fetch: r3.fetch });
    assert.equal(r3.json("pdf/stable/latest.json").version, "0.2.0");
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("Probelauf lädt nichts hoch und löscht nichts; ohne Version die neueste aus release-out", async () => {
  const { app } = fakeRelease({ versions: ["0.1.10", "0.2.0", "0.1.9"] });
  const r2 = fakeR2({ "pdf/test/0.1.0/a": "x", "pdf/test/0.1.1/a": "x", "pdf/test/0.1.2/a": "x" });
  try {
    const result = await runPublish(product(app), ["--dry-run"], { ...quiet, fetch: r2.fetch });
    assert.equal(result.version, "0.2.0");
    assert.equal(r2.calls.filter((c) => c.method !== "GET").length, 0);
    assert.equal(r2.store.size, 3);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("Kontonummer: aus der Umgebung, sonst aus der Datei; fehlt sie, wird nichts abgefragt; sie steht in keiner Ausgabe", async () => {
  const { app } = fakeRelease();
  const r2 = fakeR2(), zeilen = [];
  const mit = { ...quiet, log: (l) => zeilen.push(l), fetch: r2.fetch, env: {}, home: app };
  try {
    for (const args of [[], ["--dry-run"]]) await assert.rejects(runPublish(product(app), args, mit), (e) => e instanceof ReleaseError && /Kontonummer fehlt/.test(e.message));
    assert.equal(r2.calls.length, 0);
    mkdirSync(path.join(app, ".config/cloudflare"), { recursive: true });
    writeFileSync(path.join(app, ".config/cloudflare/account-id"), `${KONTO}\n`);
    assert.equal(cloudflareAccount({}, app), KONTO);
    assert.equal(cloudflareAccount({ CLOUDFLARE_ACCOUNT_ID: "1b".repeat(16) }, app), "1b".repeat(16));
    await runPublish(product(app), ["--dry-run"], mit);
    await runPublish(product(app), [], mit);
    assert.ok(zeilen.length > 0 && !zeilen.join("\n").includes(KONTO));
    const kaputt = async (url, init) => (String(url).startsWith(API) && init?.method === "PUT" ? new Response("nein", { status: 403 }) : fakeR2().fetch(url, init));
    await assert.rejects(runPublish(product(app), [], { ...mit, fetch: kaputt }), (e) => /403/.test(e.message) && !e.message.includes(KONTO));
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("verweigert ein Manifest, das unter einer anderen Adresse liegt, und einen unbekannten Kanal", async () => {
  const wrong = fakeRelease({ url: "https://other.example/pdf/test/0.2.0/bergwork-pdf_0.2.0_amd64.AppImage" });
  try {
    await assert.rejects(runPublish(product(wrong.app), [], { ...quiet, fetch: fakeR2().fetch }), (e) => e instanceof ReleaseError && /liegt nicht unter/.test(e.message));
    await assert.rejects(runPublish(product(wrong.app), ["--channel", "beta"], { ...quiet, fetch: fakeR2().fetch }), /Unbekannter Kanal/);
  } finally {
    rmSync(wrong.app, { recursive: true, force: true });
  }
});

test("ein abweichendes Paket auf der Domain fällt nach dem Hochladen auf", async () => {
  const { app } = fakeRelease();
  const r2 = fakeR2();
  const broken = async (input, init) => {
    const url = String(input);
    if (url.endsWith(".AppImage") && url.startsWith(BASE)) return new Response("anders");
    return r2.fetch(input, init);
  };
  try {
    await assert.rejects(runPublish(product(app), [], { ...quiet, fetch: broken }), /Inhalt weicht ab/);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- Aufräumen und Schlüsselwechsel (feeds.mjs)

const paket = (channel, version) => ({ version, platforms: { "linux-x86_64": { url: `${BASE}/${channel}/${version}/a.AppImage`, signature: "s" } } });
const WECHSEL = [{ id: "k1", path: "", pubkey: ALT.pubkey, until: "0.2.0" }, { id: "k2", path: "k2", pubkey: NEU.pubkey, from: "0.2.0" }];
const kanal = (channel, versions) => Object.fromEntries(versions.map((v) => [`pdf/${channel}/${v}/a.AppImage`, "x"]));

test("Aufräumen löscht nie, worauf ein Manifest zeigt, und nie einen anderen Feed; der Probelauf nennt genau dasselbe", async () => {
  const stand = () => fakeR2({
    ...kanal("test", ["0.1.1", "0.1.2", "0.1.3", "0.1.8", "0.1.9"]),
    "pdf/test/latest.json": paket("test", "0.1.9"), "pdf/test/previous.json": paket("test", "0.1.8"),
    // ein anderer Feed desselben Kanals zeigt auf eine alte Version, einer im Kanal stable auf seine eigene
    "pdf/test/k0/latest.json": paket("test", "0.1.2"), "pdf/stable/latest.json": paket("stable", "0.1.1"), ...kanal("stable", ["0.1.1"]),
  });
  const { app } = fakeRelease();
  try {
    const geloescht = async (args) => {
      const r2 = stand(), zeilen = [];
      await runPublish(product(app), args, { ...quiet, log: (l) => zeilen.push(l), fetch: r2.fetch });
      return { r2, zeilen: zeilen.filter((l) => l.startsWith("  ✗ ")).map((l) => l.slice(4)) };
    };
    const probe = await geloescht(["--dry-run"]);
    const echt = await geloescht([]);
    assert.deepEqual(echt.zeilen, ["pdf/test/0.1.1/a.AppImage", "pdf/test/0.1.3/a.AppImage", "pdf/test/0.1.8/a.AppImage"]);
    assert.deepEqual(probe.zeilen, echt.zeilen);
    assert.equal(probe.r2.store.size, stand().store.size);
    for (const key of ["pdf/test/0.1.2/a.AppImage", "pdf/test/k0/latest.json", "pdf/stable/0.1.1/a.AppImage"]) assert.ok(echt.r2.store.has(key), key);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("ein nicht lesbares Manifest: hochgeladen wird, gelöscht nichts", async () => {
  const { app } = fakeRelease();
  const r2 = fakeR2({ ...kanal("test", ["0.1.1", "0.1.2", "0.1.3"]), "pdf/test/k0/latest.json": "kaputt" });
  try {
    await runPublish(product(app), [], { ...quiet, fetch: r2.fetch });
    assert.equal(r2.calls.filter((c) => c.method === "DELETE").length, 0);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("falscher Schlüssel für das Manifest: Abbruch vor jedem Zugriff, auch im Probelauf", async () => {
  for (const args of [[], ["--dry-run"]]) {
    const { app } = fakeRelease({ signiert: { "0.2.0": { "": NEU } } });
    const r2 = fakeR2();
    try {
      await assert.rejects(runPublish(product(app), args, { ...quiet, fetch: r2.fetch }), (e) => e instanceof ReleaseError && /anderen Schlüssel/.test(e.message) && /nichts hochgeladen/.test(e.message));
      assert.equal(r2.calls.length, 0);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }
});

test("Übergangs-Release: steht in beiden Feeds mit der passenden Signatur; der Rückweg im neuen Feed ist mit dem neuen Schlüssel signiert", async () => {
  const { app } = fakeRelease({ versions: ["0.1.9", "0.2.0"], feeds: WECHSEL, signiert: { "0.1.9": { "": ALT, k2: NEU }, "0.2.0": { "": ALT, k2: NEU } } });
  const r2 = fakeR2({ "pdf/test/latest.json": paket("test", "0.1.9"), ...kanal("test", ["0.1.9"]) });
  try {
    await runPublish(product(app), ["0.2.0"], { ...quiet, fetch: r2.fetch });
    const data = (v) => Buffer.from(`appimage ${v}`);
    const gilt = (key, pubkey, v) => signatureProblem({ pubkey, signature: r2.json(key).platforms["linux-x86_64"].signature, data: data(v), version: v });
    assert.equal(gilt("pdf/test/latest.json", ALT.pubkey, "0.2.0"), null);
    assert.equal(gilt("pdf/test/k2/latest.json", NEU.pubkey, "0.2.0"), null);
    assert.equal(r2.json("pdf/test/k2/previous.json").version, "0.1.9");
    assert.equal(gilt("pdf/test/k2/previous.json", NEU.pubkey, "0.1.9"), null);
    const puts = r2.calls.filter((c) => c.method === "PUT").map((c) => c.url.slice(API.length + 1));
    assert.deepEqual(puts.slice(-4), ["pdf/test/previous.json", "pdf/test/k2/previous.json", "pdf/test/latest.json", "pdf/test/k2/latest.json"]);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("Übergangs-Release ohne Signatur für den neuen Feed oder ohne signierten Rückweg: Abbruch, nichts hochgeladen", async () => {
  for (const signiert of [{ "0.1.9": { "": ALT, k2: NEU }, "0.2.0": { "": ALT } }, { "0.1.9": { "": ALT }, "0.2.0": { "": ALT, k2: NEU } }]) {
    const { app } = fakeRelease({ versions: ["0.1.9", "0.2.0"], feeds: WECHSEL, signiert });
    const r2 = fakeR2({ "pdf/test/latest.json": paket("test", "0.1.9") });
    try {
      await assert.rejects(runPublish(product(app), ["0.2.0"], { ...quiet, fetch: r2.fetch }), /k2\/latest\.json: mit einem anderen Schlüssel/);
      assert.equal(r2.calls.filter((c) => c.method !== "GET").length, 0);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }
});

test("nach dem Wechsel: neue Versionen nur im neuen Feed, das alte Manifest bleibt eingefroren und sein Paket auch nach vielen Releases da", async () => {
  const versions = ["0.2.1", "0.2.2", "0.2.3", "0.2.4", "0.2.5", "0.2.6"];
  const { app } = fakeRelease({ versions, feeds: WECHSEL, signiert: Object.fromEntries(versions.map((v) => [v, { "": NEU }])) });
  const r2 = fakeR2({ "pdf/test/latest.json": paket("test", "0.2.0"), "pdf/test/previous.json": paket("test", "0.1.9"), "pdf/test/k2/latest.json": paket("test", "0.2.0"), ...kanal("test", ["0.1.9", "0.2.0"]) });
  try {
    for (const v of versions) await runPublish(product(app), [v], { ...quiet, fetch: r2.fetch });
    assert.equal(r2.json("pdf/test/latest.json").version, "0.2.0");
    assert.equal(r2.json("pdf/test/k2/latest.json").version, "0.2.6");
    assert.equal(r2.json("pdf/test/k2/previous.json").version, "0.2.5");
    const da = [...new Set([...r2.store.keys()].map((k) => k.split("/")[2]))].filter((x) => /^0/.test(x)).sort();
    assert.deepEqual(da, ["0.1.9", "0.2.0", "0.2.5", "0.2.6"]);
    // ein mit dem alten Schlüssel signiertes Paket kommt im neuen Feed nicht durch
    const alt = fakeRelease({ versions: ["0.2.7"], feeds: WECHSEL });
    await assert.rejects(runPublish(product(alt.app), [], { ...quiet, fetch: r2.fetch }), /anderen Schlüssel/);
    rmSync(alt.app, { recursive: true, force: true });
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("--no-rollback sperrt nur previous.json in jedem Feed, auch beim erneuten Veröffentlichen", async () => {
  const { app } = fakeRelease({ versions: ["0.1.9", "0.2.0"], feeds: WECHSEL, signiert: { "0.1.9": { "": ALT, k2: NEU }, "0.2.0": { "": ALT, k2: NEU } } });
  try {
    for (const repeat of [false, true]) {
      const r2 = fakeR2({
        "pdf/test/latest.json": { ...paket("test", repeat ? "0.2.0" : "0.1.9"), stateVersions: [1] },
        "pdf/test/previous.json": { ...paket("test", "0.1.9"), stateVersions: [1] },
        ...kanal("test", ["0.1.9"]),
      });
      const args = ["0.2.0", "--no-rollback", ...(repeat ? ["--allow-downgrade", "Rückweg sperren"] : [])];
      await runPublish(product(app), args, { ...quiet, fetch: r2.fetch });
      for (const feed of repeat ? [""] : ["", "k2/"]) {
        const previous = r2.json(`pdf/test/${feed}previous.json`);
        assert.deepEqual(previous.stateVersions, []);
        assert.equal(previous.version, "0.1.9");
        assert.ok(previous.platforms["linux-x86_64"]);
        assert.equal(r2.json(`pdf/test/${feed}latest.json`).stateVersions, undefined);
      }
    }
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("Pfad des Bau-Rechners im Paket: keine einzige Anfrage, auch im Probelauf", async () => {
  const { app } = fakeRelease();
  try {
    for (const args of [[], ["--dry-run"]]) {
      const r2 = fakeR2();
      let searched;
      const paths = (files) => { searched = files.map((f) => path.basename(f)); return ["a.AppImage: usr/bin/x: /x"]; };
      await assert.rejects(runPublish(product(app), args, { ...quiet, paths, fetch: r2.fetch }), (e) => e instanceof ReleaseError && /nichts hochgeladen:\n {2}a\.AppImage/.test(e.message));
      assert.deepEqual(searched, ["bergwork-pdf_0.2.0_amd64.AppImage"]);
      assert.equal(r2.calls.length, 0);
    }
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
