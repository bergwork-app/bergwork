// Der gemeinsame Release-Ablauf an einer Schein-App: die Builds legen nur Dateien an, der „Schlüssel“ ist ein
// Textplatzhalter (kein echter Schlüssel, die Probe-Signatur ist nachgebildet). Geprüft: Versionsdateien, Aufrufe, Pakete, Signaturen, Manifest, Prüfsummen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { signatureProblem } from "../feeds.mjs";
import { ReleaseError, parseReleaseArgs, runRelease, runSignFeed } from "../release.mjs";
import { testKey } from "./minisign.mjs";
import { installerLicenseText } from "../lib.mjs";

const PUBKEY = Buffer.from("untrusted comment: minisign public key: 0000000000000000\nRWTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTTEST\n").toString("base64");
const CHANGELOG = "# Änderungen\n\n## 0.1.1 – 2026-11-15\n\n### Deutsch\n\n- Neu\n\n### English\n\n- New\n\n## 0.1.0 – intern\n\n- Alt\n";

function fakeApp({ pubkey = PUBKEY, keyMode = 0o600, changelog = CHANGELOG } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "desktop-release-"));
  const app = path.join(root, "apps/x");
  const tauriDir = path.join(app, "src-tauri");
  mkdirSync(tauriDir, { recursive: true });
  const key = path.join(root, "keys/x.key");
  mkdirSync(path.dirname(key), { recursive: true });
  writeFileSync(key, "nur-ein-testplatzhalter\n");
  chmodSync(key, keyMode);
  writeFileSync(`${key}.pub`, `${PUBKEY}\n`);
  writeFileSync(path.join(app, "release.config.json"), JSON.stringify({ channel: "test", updateBaseUrl: "https://u.example/x", signingKey: key }));
  writeFileSync(path.join(tauriDir, "tauri.conf.json"), JSON.stringify({ version: "0.1.0", plugins: { updater: { pubkey, endpoints: ["https://u.example/x/{{channel}}/latest.json"] } } }, null, 2));
  writeFileSync(path.join(tauriDir, "Cargo.toml"), '[package]\nname = "x"\nversion = "0.1.0"\nauthors = ["a"]\n\n[dependencies]\nserde = { version = "1" }\n');
  writeFileSync(path.join(app, "package.json"), '{\n  "name": "@a/x",\n  "version": "0.1.0"\n}\n');
  writeFileSync(path.join(app, "CHANGELOG.md"), changelog);
  writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ version: "0.0.0", packages: { "": { version: "0.0.0" }, "apps/x": { version: "0.1.0" } } }));
  writeFileSync(path.join(root, "Cargo.lock"), '[[package]]\nname = "x"\nversion = "0.1.0"\n');
  const product = {
    name: "X", stem: "x", app, tauriDir, targetDir: path.join(root, "target"),
    versionFiles: [
      { file: path.join(tauriDir, "tauri.conf.json"), kind: "json" },
      { file: path.join(tauriDir, "Cargo.toml"), kind: "cargo-toml" },
      { file: path.join(app, "package.json"), kind: "json" },
      { file: path.join(root, "package-lock.json"), kind: "npm-lock", key: "apps/x" },
      { file: path.join(root, "Cargo.lock"), kind: "cargo-lock", crate: "x" },
    ],
    frontend: { cmd: "frontend", args: [] },
    tauri: (target, args) => ({ cmd: `tauri-${target}`, args }),
    publishScript: path.join(app, "publish.mjs"),
  };
  return { root, app, tauriDir, key, product };
}

/** Schein-Build: legt die Pakete an, die Tauri mit `createUpdaterArtifacts` anlegen würde */
function fakeRun(root, calls) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (!cmd.startsWith("tauri-")) return;
    const config = JSON.parse(args[args.indexOf("--config") + 1]);
    const v = config.version;
    const put = (dir, name, sig) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, name), `${name} bytes`);
      if (sig) writeFileSync(path.join(dir, `${name}.sig`), `sig of ${name}\n`);
    };
    if (cmd === "tauri-linux") {
      put(path.join(root, "target/release/bundle/appimage"), `x_${v}_amd64.AppImage`, true);
      put(path.join(root, "target/release/bundle/deb"), `x_${v}_amd64.deb`, false);
    } else {
      put(path.join(root, "target/x86_64-pc-windows-msvc/release/bundle/nsis"), `x_${v}_x64-setup.exe`, true);
    }
  };
}

const deps = (root, calls, extra = {}) => ({ run: fakeRun(root, calls), which: () => true, env: {}, platform: "linux", now: () => new Date("2026-11-15T12:00:00Z"), log: () => {}, sign: () => null, paths: () => [], ...extra });

test("Befehlszeile", () => {
  assert.deepEqual(parseReleaseArgs(["0.2.0", "--targets", "linux", "--keep-files", "--out", "/tmp/r"], { platform: "linux" }), {
    bump: "0.2.0", targets: ["linux"], channel: undefined, keepFiles: true, out: "/tmp/r", changelog: "CHANGELOG.md", frontendDist: undefined, publish: false,
  });
  assert.deepEqual(parseReleaseArgs([], { platform: "linux" }).targets, ["linux", "windows"]);
  assert.deepEqual(parseReleaseArgs([], { platform: "win32" }).targets, ["windows"]);
});

test("Linux und Windows: Versionen hochgezählt, Pakete unter festen Namen, Manifest und Prüfsummen", async () => {
  const { root, app, tauriDir, product } = fakeApp();
  try {
    const calls = [];
    const result = await runRelease(product, ["patch"], deps(root, calls));
    assert.equal(result.version, "0.1.1");
    // Versionsdateien
    assert.equal(JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")).version, "0.1.1");
    assert.match(readFileSync(path.join(tauriDir, "Cargo.toml"), "utf8"), /\nversion = "0.1.1"\n/);
    assert.equal(JSON.parse(readFileSync(path.join(app, "package.json"), "utf8")).version, "0.1.1");
    assert.equal(JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages["apps/x"].version, "0.1.1");
    assert.match(readFileSync(path.join(root, "Cargo.lock"), "utf8"), /version = "0.1.1"/);
    // Aufrufe: Frontend einmal, dann je Ziel Tauri mit Updater-Konfiguration und Schlüssel in der Umgebung
    assert.deepEqual(calls.map((c) => c.cmd), ["frontend", "tauri-linux", "tauri-windows"]);
    const linux = calls[1];
    assert.deepEqual(linux.args.slice(0, 2), ["--bundles", "appimage,deb"]);
    const config = JSON.parse(linux.args[3]);
    assert.deepEqual(config, { version: "0.1.1", build: { beforeBuildCommand: "" }, bundle: { createUpdaterArtifacts: true }, plugins: { updater: { endpoints: ["https://u.example/x/{{channel}}/latest.json"] } } });
    assert.equal(linux.opts.env.TAURI_SIGNING_PRIVATE_KEY, "nur-ein-testplatzhalter");
    assert.equal(linux.opts.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "");
    assert.deepEqual(calls[2].args.slice(0, 6), ["--runner", "cargo-xwin", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis"]);
    assert.deepEqual(JSON.parse(calls[2].args.at(-1)).bundle, { createUpdaterArtifacts: true, targets: ["nsis"] });
    // Ausgabe
    const out = path.join(app, "release-out/0.1.1");
    const latest = JSON.parse(readFileSync(path.join(out, "latest.json"), "utf8"));
    assert.equal(latest.version, "0.1.1");
    assert.equal(latest.notes, "- Neu");
    assert.deepEqual(latest.notesI18n, { de: "- Neu", en: "- New" });
    assert.equal(latest.pub_date, "2026-11-15T12:00:00.000Z");
    assert.deepEqual(latest.platforms["linux-x86_64-appimage"], { url: "https://u.example/x/test/0.1.1/x_0.1.1_amd64.AppImage", signature: "sig of x_0.1.1_amd64.AppImage" });
    assert.deepEqual(latest.platforms["windows-x86_64-nsis"], { url: "https://u.example/x/test/0.1.1/x_0.1.1_x64-setup.exe", signature: "sig of x_0.1.1_x64-setup.exe" });
    const sums = readFileSync(path.join(out, "SHA256SUMS"), "utf8").trim().split("\n").map((l) => l.split(/\s+/)[1]);
    assert.deepEqual(sums, ["x_0.1.1_amd64.AppImage", "x_0.1.1_amd64.deb", "x_0.1.1_x64-setup.exe"]);
    assert.equal(readFileSync(path.join(out, "x_0.1.1_amd64.AppImage.sig"), "utf8"), "sig of x_0.1.1_amd64.AppImage");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ein zweiter Lauf derselben Version ergänzt das Manifest; --keep-files lässt die Dateien stehen", async () => {
  const { root, app, tauriDir, product } = fakeApp();
  try {
    const calls = [];
    await runRelease(product, ["0.1.1", "--targets", "linux", "--keep-files", "--frontend-dist", "dist"], deps(root, calls));
    assert.equal(JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")).version, "0.1.0");
    assert.deepEqual(calls.map((c) => c.cmd), ["tauri-linux"]);
    assert.equal(JSON.parse(calls[0].args[3]).build.frontendDist, "../dist");
    await runRelease(product, ["0.1.1", "--targets", "windows", "--keep-files", "--frontend-dist", "dist"], deps(root, calls));
    const latest = JSON.parse(readFileSync(path.join(app, "release-out/0.1.1/latest.json"), "utf8"));
    assert.deepEqual(Object.keys(latest.platforms).sort(), ["linux-x86_64", "linux-x86_64-appimage", "windows-x86_64", "windows-x86_64-nsis"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bricht vor jeder Änderung ab: Platzhalter-Schlüssel, offene Schlüsseldatei, fehlende Hinweise, fremder öffentlicher Schlüssel", async () => {
  for (const [setup, pattern] of [
    [{ pubkey: "PLATZHALTER: öffentlichen Schlüssel eintragen" }, /Platzhalter/],
    [{ keyMode: 0o644 }, /chmod 600/],
    [{ changelog: "# Änderungen\n\n## 0.1.0\n\n- Alt\n" }, /## 0\.1\.1/],
  ]) {
    const { root, tauriDir, product } = fakeApp(setup);
    try {
      const calls = [];
      await assert.rejects(runRelease(product, ["patch"], deps(root, calls)), (e) => e instanceof ReleaseError && pattern.test(e.message));
      assert.equal(calls.length, 0);
      assert.equal(JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")).version, "0.1.0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const { root, key, product } = fakeApp();
  try {
    writeFileSync(`${key}.pub`, "anderer\n");
    await assert.rejects(runRelease(product, ["patch"], deps(root, [])), /passt nicht/);
    // Schlüssel fehlt
    rmSync(key);
    await assert.rejects(runRelease(product, ["patch"], deps(root, [])), /Signaturschlüssel fehlt/);
    assert.equal(existsSync(path.join(product.app, "release-out")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--publish ohne Cloudflare-Kontonummer: Abbruch vor dem Bauen, keine Datei geändert; ohne --publish egal", async () => {
  const { root, tauriDir, product } = fakeApp();
  try {
    const calls = [];
    for (const [env, pattern] of [[{}, /Kontonummer fehlt/], [{ CLOUDFLARE_ACCOUNT_ID: "geheim-falsch" }, /Kontonummer ungültig/]]) {
      await assert.rejects(runRelease(product, ["patch", "--publish", "--targets", "linux"], deps(root, calls, { env, home: root })),
        (e) => e instanceof ReleaseError && pattern.test(e.message) && !e.message.includes("geheim-falsch"));
    }
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")).version, "0.1.0");
    assert.equal(existsSync(path.join(product.app, "release-out")), false);
    await runRelease(product, ["patch", "--targets", "linux"], deps(root, calls, { home: root }));
    await runRelease(product, ["current", "--publish", "--targets", "linux"], deps(root, calls, { env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16) }, home: root }));
    assert.deepEqual(calls.at(-1).args.slice(0, 2), [product.publishScript, "0.1.1"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("falsches Passwort fällt vor dem Bauen auf", async () => {
  const { root, product, tauriDir } = fakeApp();
  try {
    const calls = [];
    await assert.rejects(runRelease(product, ["patch"], deps(root, calls, { sign: () => "Wrong password" })), /Wrong password/);
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")).version, "0.1.0");
    assert.equal(existsSync(path.join(product.app, "release-out")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows über cargo-xwin verlangt die Werkzeuge; Linux-Pakete nur unter Linux", async () => {
  const { root, product } = fakeApp();
  try {
    await assert.rejects(runRelease(product, ["patch", "--targets", "windows"], deps(root, [], { which: (bin) => bin !== "makensis" })), /makensis fehlt/);
    await assert.rejects(runRelease(product, ["patch", "--targets", "linux"], deps(root, [], { platform: "darwin" })), /nur unter Linux/);
    await assert.rejects(runRelease(product, ["patch", "--targets", "macos"], deps(root, [])), /Unbekanntes Ziel/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ein anderer Schlüsselpfad aus der Umgebung", async () => {
  const { root, key, product } = fakeApp();
  try {
    const other = path.join(root, "keys/other.key");
    writeFileSync(other, "anderer-platzhalter\n");
    chmodSync(other, 0o600);
    const calls = [];
    await runRelease({ ...product, signingKeyEnv: "X_SIGNING_KEY" }, ["patch", "--targets", "linux"], deps(root, calls, { env: { X_SIGNING_KEY: other } }));
    assert.equal(calls[1].opts.env.TAURI_SIGNING_PRIVATE_KEY, "anderer-platzhalter");
    assert.ok(existsSync(key));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Pfade des Bau-Rechners: Flags ersetzen sie, ein Treffer hält an, die Oberfläche schon vor dem Bauen", async () => {
  const { root, app, tauriDir, product } = fakeApp();
  try {
    const calls = [], searched = [];
    const paths = (files, { roots }) => { searched.push(files.map((f) => path.relative(app, f))); assert.deepEqual(roots, [root]); return []; };
    const conf = path.join(tauriDir, "tauri.conf.json");
    writeFileSync(conf, JSON.stringify({ ...JSON.parse(readFileSync(conf, "utf8")), build: { frontendDist: "../dist" } }));
    await runRelease(product, ["patch"], deps(root, calls, { paths, env: { RUSTFLAGS: "-C opt-level=2" } }));
    for (const call of calls.slice(1)) assert.equal(call.opts.env.RUSTFLAGS, `-C opt-level=2 --remap-path-prefix=${os.homedir()}=/bau --remap-path-prefix=${root}=/bau/quelle`);
    const out = "release-out/0.1.1";
    assert.deepEqual(searched, [["dist"], [`${out}/x_0.1.1_amd64.AppImage`, `${out}/x_0.1.1_amd64.deb`, `${out}/x_0.1.1_x64-setup.exe`]]);
    calls.length = 0;
    await assert.rejects(runRelease(product, ["current"], deps(root, calls, { paths: ([f]) => (f.endsWith("dist") ? ["dist: a.js: /x"] : []) })), /Pfade des Bau-Rechners im Paket:\n {2}dist: a\.js/);
    assert.deepEqual(calls.map((c) => c.cmd), ["frontend"]);
    calls.length = 0;
    await assert.rejects(runRelease(product, ["current", "--publish"], deps(root, calls, { env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16) }, paths: ([f]) => (f.endsWith("dist") ? [] : ["x"]) })), ReleaseError);
    assert.deepEqual(calls.map((c) => c.cmd), ["frontend", "tauri-linux", "tauri-windows"]);   // kein Hochladen
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Lizenzseite im Installer: Texte mit BOM und Windows-Zeilenenden, außerhalb des Ausgabeordners", async () => {
  const { root, app, product } = fakeApp();
  try {
    const de = path.join(root, "de.txt"), en = path.join(root, "en.txt");
    writeFileSync(de, "Lizenz – Kurzfassung\nZeile 2\n");
    writeFileSync(en, "Licence\n");
    const calls = [];
    await runRelease({ ...product, installerLicense: [de, en] }, ["patch", "--targets", "windows"], deps(root, calls));
    const { licenseFile } = JSON.parse(calls[1].args.at(-1)).bundle;
    assert.equal(licenseFile, "../release-out/.installer-license-0.1.1.txt");   // steht im Programm: kein Pfad dieses Rechners
    const file = path.resolve(app, "src-tauri", licenseFile);
    assert.equal(path.dirname(file), path.join(app, "release-out"));
    const text = readFileSync(file, "utf8");
    assert.equal(text, installerLicenseText(["Lizenz – Kurzfassung\nZeile 2\n", "Licence\n"]));
    assert.ok(text.startsWith("\uFEFFLizenz – Kurzfassung\r\nZeile 2\r\n"));
    assert.ok(text.includes("Licence"));
    const sums = readFileSync(path.join(app, "release-out/0.1.1/SHA256SUMS"), "utf8");
    assert.doesNotMatch(sums, /license/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Datenstände und Zusatz-Konfiguration je Ziel (wie Projects: stateVersions, pdfium)", async () => {
  const { root, product } = fakeApp();
  try {
    const calls = [];
    const result = await runRelease({ ...product, stateVersions: () => [2, 3],
      configFor: async (target, conf) => ({ ...conf, bundle: { ...conf.bundle, resources: { [`${target}.so`]: "lib/" } } }) },
    ["patch"], deps(root, calls));
    assert.deepEqual(result.latest.stateVersions, [2, 3]);
    assert.deepEqual(JSON.parse(calls[1].args[3]).bundle.resources, { "linux.so": "lib/" });
    assert.deepEqual(JSON.parse(calls[2].args.at(-1)).bundle, { createUpdaterArtifacts: true, targets: ["nsis"], resources: { "windows.so": "lib/" } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- Schlüsselwechsel (feeds.mjs)

/** Schein-App mit zwei Feeds, `at` = Übergangs-Release; Schlüsseldateien enthalten nur ihren Namen */
function wechselApp({ at = "0.1.1", app: trusted = "k2" } = {}) {
  const pair = { k1: testKey(), k2: testKey() };
  const made = fakeApp({ pubkey: pair[trusted].pubkey });
  const file = { k1: made.key, k2: path.join(made.root, "keys/x-k2.key") };
  for (const id of ["k1", "k2"]) {
    writeFileSync(file[id], `platzhalter-${id}\n`, { mode: 0o600 });
    writeFileSync(`${file[id]}.pub`, `${pair[id].pubkey}\n`);
  }
  const config = JSON.parse(readFileSync(path.join(made.app, "release.config.json"), "utf8"));
  config.feeds = [{ id: "k1", path: "", pubkey: pair.k1.pubkey, until: at }, { id: "k2", path: "k2", pubkey: pair.k2.pubkey, from: at, signingKey: file.k2 }];
  writeFileSync(path.join(made.app, "release.config.json"), JSON.stringify(config));
  // die CLI nachgebildet: signiert mit dem Schlüssel, dessen Datei sie bekommt
  const signFile = (f, { key }, version) => pair[key.replace("platzhalter-", "")].sign(readFileSync(f), version);
  return { ...made, pair, file, signFile };
}

test("Übergangs-Release: gebaut mit dem neuen Schlüssel und der neuen Adresse, daneben die Signatur für den alten Feed", async () => {
  const { root, app, product, pair, signFile } = wechselApp();
  try {
    const calls = [];
    await runRelease(product, ["patch"], deps(root, calls, { signFile }));
    assert.equal(calls[1].opts.env.TAURI_SIGNING_PRIVATE_KEY, "platzhalter-k2");
    assert.deepEqual(JSON.parse(calls[1].args[3]).plugins.updater.endpoints, ["https://u.example/x/{{channel}}/k2/latest.json"]);
    const out = path.join(app, "release-out/0.1.1");
    for (const name of ["x_0.1.1_amd64.AppImage", "x_0.1.1_x64-setup.exe"]) {
      const signature = readFileSync(path.join(out, `${name}.k1.sig`), "utf8");
      assert.equal(signatureProblem({ pubkey: pair.k1.pubkey, signature, data: readFileSync(path.join(out, name)), version: "0.1.1" }), null);
      assert.equal(readFileSync(path.join(out, `${name}.sig`), "utf8"), `sig of ${name}`);
    }
    // das .deb aktualisiert sich nicht selbst; Signaturen stehen nicht in den Prüfsummen
    assert.equal(existsSync(path.join(out, "x_0.1.1_amd64.deb.k1.sig")), false);
    assert.doesNotMatch(readFileSync(path.join(out, "SHA256SUMS"), "utf8"), /\.sig/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nach dem Wechsel nur noch der neue Schlüssel; der alte darf dann fehlen", async () => {
  const { root, app, product, file, signFile } = wechselApp({ at: "0.1.0" });
  try {
    rmSync(file.k1);
    const calls = [];
    await runRelease(product, ["patch", "--targets", "linux"], deps(root, calls, { signFile }));
    assert.equal(calls[1].opts.env.TAURI_SIGNING_PRIVATE_KEY, "platzhalter-k2");
    assert.equal(existsSync(path.join(app, "release-out/0.1.1/x_0.1.1_amd64.AppImage.k1.sig")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Schlüssel der App und Feed der Version passen nicht zusammen: Abbruch vor dem Bauen", async () => {
  // zu früh gewechselt, zu spät gewechselt, ein Schlüssel fehlt, ein Passwort für zwei Schlüssel, verdrehte Schlüsseldatei
  for (const [options, prepare, extra, pattern] of [
    [{ at: "0.1.2" }, null, {}, /gehört aber in den Feed k1/],
    [{ app: "k1" }, null, {}, /gehört aber in den Feed k2/],
    [{}, ({ file }) => rmSync(file.k1), {}, /Signaturschlüssel fehlt/],
    [{}, null, { env: { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "x" } }, /nur für einen Schlüssel/],
    [{}, ({ file, pair }) => writeFileSync(`${file.k2}.pub`, pair.k1.pubkey), {}, /Feed k2\) passt nicht/],
  ]) {
    const made = wechselApp(options);
    try {
      prepare?.(made);
      const calls = [];
      await assert.rejects(runRelease(made.product, ["patch"], deps(made.root, calls, { signFile: made.signFile, ...extra })), (e) => e instanceof ReleaseError && pattern.test(e.message));
      assert.equal(calls.length, 0);
    } finally {
      rmSync(made.root, { recursive: true, force: true });
    }
  }
});

test("die Version davor nachsignieren (Rückweg): dieselben Pakete, eine geprüfte Signatur mehr", async () => {
  const { root, app, product, pair, signFile } = wechselApp({ at: "0.1.2", app: "k1" });
  try {
    await runRelease(product, ["patch"], deps(root, [], { signFile }));
    const out = path.join(app, "release-out/0.1.1");
    const vorher = readFileSync(path.join(out, "x_0.1.1_amd64.AppImage.sig"), "utf8");
    const quiet = { log: () => {}, env: {}, platform: "linux", sign: () => null };
    assert.deepEqual(runSignFeed(product, ["0.1.1", "k2"], { ...quiet, signFile }), ["x_0.1.1_amd64.AppImage", "x_0.1.1_x64-setup.exe"]);
    const signature = readFileSync(path.join(out, "x_0.1.1_x64-setup.exe.k2.sig"), "utf8");
    assert.equal(signatureProblem({ pubkey: pair.k2.pubkey, signature, data: readFileSync(path.join(out, "x_0.1.1_x64-setup.exe")), version: "0.1.1" }), null);
    assert.equal(readFileSync(path.join(out, "x_0.1.1_amd64.AppImage.sig"), "utf8"), vorher);
    assert.throws(() => runSignFeed(product, ["0.1.1", "k3"], { ...quiet, signFile }), /Unbekannter Feed k3/);
    assert.throws(() => runSignFeed(product, ["0.1.9", "k2"], { ...quiet, signFile }), /fehlt/);
    // die CLI signiert mit einem anderen Schlüssel als erwartet
    assert.throws(() => runSignFeed(product, ["0.1.1", "k2"], { ...quiet, signFile: (f, _k, v) => pair.k1.sign(readFileSync(f), v) }), /anderen Schlüssel/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
