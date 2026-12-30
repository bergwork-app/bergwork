// APK hochladen gegen ein nachgebildetes R2: versionierte Datei, latest.json als feste Adresse, Prüfung über die Domain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expectedVersionCode, parseBadging, readApkVersion, runAndroidBuild, runApkPublish } from "../android.mjs";

/** Was aapt2 aus einer APK 0.1.1 liest */
const readApk = () => ({ versionName: "0.1.1", versionCode: 1001 });

test("APK: versioniert hochladen, latest.json zuletzt, Prüfung über die Domain", async () => {
  const app = mkdtempSync(path.join(os.tmpdir(), "apk-publish-"));
  try {
    mkdirSync(path.join(app, "src-tauri"));
    writeFileSync(path.join(app, "src-tauri/tauri.conf.json"), JSON.stringify({ version: "0.1.1" }));
    writeFileSync(path.join(app, "release.config.json"), JSON.stringify({ updateBaseUrl: "https://u.example/pdf", publish: { bucket: "b", prefix: "pdf" } }));
    const dir = path.join(app, "apk");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "bergwork-pdf_0.1.1_android-arm64.apk"), "apk-arm");
    writeFileSync(path.join(dir, "bergwork-pdf_0.1.1_android-x86_64-unsigned.apk"), "unsigned");
    const store = new Map();
    const puts = [];
    const fetch = async (url, init = {}) => {
      url = String(url);
      if (init.method === "PUT") {
        const key = decodeURIComponent(url.split("/objects/")[1]);
        puts.push(key);
        store.set(key, Buffer.from(init.body));
        return new Response("{}");
      }
      const v = store.get(url.replace("https://u.example/", ""));
      return v ? new Response(v) : new Response("", { status: 404 });
    };
    await assert.rejects(runApkPublish({ name: "PDF", stem: "bergwork-pdf", app, androidPrefix: "android/pdf" }, [dir], { fetch, auth: {}, paths: () => [], readApk, log: () => {}, env: {}, home: app }), /Kontonummer fehlt/);
    assert.equal(puts.length, 0);
    let anfragen = 0;   // Probelauf: gar keine Anfrage, weder Hochladen noch Prüfen
    await runApkPublish({ name: "PDF", stem: "bergwork-pdf", app, androidPrefix: "android/pdf" }, [dir, "--dry-run"], { fetch: async () => { anfragen++; return new Response("{}"); }, auth: {}, paths: () => [], readApk, log: () => {}, env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16) } });
    assert.equal(anfragen, 0);
    const manifest = await runApkPublish({ name: "PDF", stem: "bergwork-pdf", app, androidPrefix: "android/pdf" }, [dir], { fetch, auth: {}, paths: () => [], readApk, log: () => {}, env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16) } });
    assert.deepEqual(puts, ["android/pdf/test/bergwork-pdf-0.1.1-arm64.apk", "android/pdf/test/SHA256SUMS", "android/pdf/test/latest.json"]);
    assert.equal(manifest.files[0].url, "https://u.example/android/pdf/test/bergwork-pdf-0.1.1-arm64.apk");
    assert.equal(JSON.parse(store.get("android/pdf/test/latest.json")).version, "0.1.1");
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

/** Schein-App auf `version` mit einer Datei `name`; jede Anfrage an Cloudflare zählt */
async function veroeffentliche({ version = "0.1.2", name = "bergwork-pdf_0.1.2_android-arm64.apk", bundle, args = [], ...deps }) {
  const app = mkdtempSync(path.join(os.tmpdir(), "apk-version-"));
  let anfragen = 0;
  try {
    mkdirSync(path.join(app, "src-tauri"));
    writeFileSync(path.join(app, "src-tauri/tauri.conf.json"), JSON.stringify({ version, bundle }));
    writeFileSync(path.join(app, "release.config.json"), JSON.stringify({ updateBaseUrl: "https://u.example/pdf", publish: { bucket: "b", prefix: "pdf" } }));
    mkdirSync(path.join(app, "apk"));
    for (const n of [name].flat()) writeFileSync(path.join(app, "apk", n), "apk");
    const fetch = async () => { anfragen++; return new Response("", { status: 500 }); };
    const fehler = await runApkPublish({ name: "PDF", stem: "bergwork-pdf", app, androidPrefix: "android/pdf" }, [path.join(app, "apk"), ...args], { fetch, auth: {}, paths: () => [], log: () => {}, env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16) }, ...deps }).then(() => null, (e) => e.message);
    return { fehler, anfragen };
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}
const apk = (versionName, versionCode) => () => ({ versionName, versionCode });

test("Version: APK, Dateiname und tauri.conf.json müssen passen, sonst Abbruch vor der ersten Anfrage, auch im Probelauf", async () => {
  assert.deepEqual(await veroeffentliche({ readApk: apk("0.1.2", 1002), args: ["--dry-run"] }), { fehler: null, anfragen: 0 });
  // die Pakete 0.1.1 in einem Baum auf 0.1.2 (Fund vom 23.12.2026), umbenannt, nur der versionCode falsch, Name ohne Version, andere App
  for (const [abweichung, muster] of [
    [{ name: "bergwork-pdf_0.1.1_android-arm64.apk", readApk: apk("0.1.1", 1001) }, /APK 0\.1\.1 \(versionCode 1001\), Dateiname bergwork-pdf 0\.1\.1, tauri\.conf\.json bergwork-pdf 0\.1\.2 \(versionCode 1002\)/],
    [{ readApk: apk("0.1.1", 1001) }, /APK 0\.1\.1 \(versionCode 1001\), Dateiname bergwork-pdf 0\.1\.2/],
    // je genau ein Wert falsch: jeder Vergleich muss für sich greifen
    [{ readApk: apk("0.1.2-beta", 1002) }, /APK 0\.1\.2-beta \(versionCode 1002\), Dateiname bergwork-pdf 0\.1\.2,/],
    [{ name: "bergwork-pdf_0.1.1_android-arm64.apk", readApk: apk("0.1.2", 1002) }, /APK 0\.1\.2 \(versionCode 1002\), Dateiname bergwork-pdf 0\.1\.1,/],
    [{ readApk: apk("0.1.2", 1001) }, /APK 0\.1\.2 \(versionCode 1001\).*\(versionCode 1002\)/],
    [{ name: "irgendwas.apk", readApk: apk("0.1.2", 1002) }, /Dateiname ohne lesbare Version/],
    [{ name: "bergwork-projects_0.1.2_android-arm64.apk", readApk: apk("0.1.2", 1002) }, /Dateiname bergwork-projects 0\.1\.2/],
  ]) {
    for (const args of [[], ["--dry-run"]]) {
      const { fehler, anfragen } = await veroeffentliche({ ...abweichung, args });
      assert.match(fehler ?? "", muster);
      assert.match(fehler, /nichts hochgeladen/);
      assert.equal(anfragen, 0);
    }
  }
  // eine von zweien reicht zum Abbruch
  const zwei = await veroeffentliche({ name: ["bergwork-pdf_0.1.2_android-arm64.apk", "bergwork-pdf_0.1.2_android-x86_64.apk"], readApk: (f) => (f.includes("x86") ? { versionName: "0.1.1", versionCode: 1001 } : { versionName: "0.1.2", versionCode: 1002 }) });
  assert.match(zwei.fehler, /x86_64/);
  assert.doesNotMatch(zwei.fehler, /arm64/);
  assert.equal(zwei.anfragen, 0);
});

test("nicht lesbare APK oder fehlendes Werkzeug: Abbruch, nicht still weiter", async () => {
  const kaputt = await veroeffentliche({ readApk: () => { throw new Error("beschädigt"); } });
  assert.match(kaputt.fehler, /arm64\.apk: APK nicht lesbar – beschädigt/);
  assert.equal(kaputt.anfragen, 0);
  const ohne = await veroeffentliche({ env: { CLOUDFLARE_ACCOUNT_ID: "0a".repeat(16), PATH: "" } });
  assert.match(ohne.fehler, /aapt2 nicht gefunden \(ANDROID_HOME setzen/);
  assert.equal(ohne.anfragen, 0);
  assert.throws(() => readApkVersion("x.apk", {}), /aapt2 nicht gefunden/);
});

test("Kopfzeile von aapt2 und versionCode wie bei Tauri", () => {
  assert.deepEqual(parseBadging("package: name='app.bergwork.projects' versionCode='1103' versionName='0.1.103' platformBuildVersionName='16' platformBuildVersionCode='36'\nsdkVersion:'24'\n"), { versionName: "0.1.103", versionCode: 1103 });
  assert.equal(parseBadging("package: name='x' versionCode='' versionName=''\n"), null);
  assert.equal(parseBadging(""), null);
  assert.equal(expectedVersionCode({ version: "0.1.103" }), 1103);
  assert.equal(expectedVersionCode({ version: "1.2.3" }), 1002003);
  assert.equal(expectedVersionCode({ version: "0.1.1", bundle: { android: { versionCode: 7 } } }), 7);
});

test("Pfad des Bau-Rechners in der APK: keine Anfrage, nichts hochgeladen", async () => {
  const { anfragen, fehler } = await veroeffentliche({ readApk: () => ({ versionName: "0.1.2", versionCode: 1002 }), paths: () => ["a.apk: lib/x.so: /x"] });
  assert.match(fehler, /nichts hochgeladen:\n {2}a\.apk/);
  assert.equal(anfragen, 0);
});

test("APK bauen: Pfade ersetzt, Tauris Linker-Flags bleiben, ein Treffer erreicht den Ausgabeordner nicht", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "apk-bau-"));
  try {
    const app = path.join(root, "apps/x"), tauriDir = path.join(app, "src-tauri"), out = path.join(root, "aus");
    const apk = path.join(tauriDir, "gen/android/app/build/outputs/apk/arm64/release/app.apk");
    mkdirSync(path.dirname(apk), { recursive: true });
    writeFileSync(path.join(tauriDir, "tauri.conf.json"), JSON.stringify({ version: "0.1.2", build: { frontendDist: "../dist" } }));
    writeFileSync(path.join(app, "release.config.json"), "{}");
    let env, searched;
    const deps = { env: { JAVA_HOME: "j", ANDROID_HOME: "a", NDK_HOME: "n" }, pageSize: () => [], run: (_cmd, _args, opts) => { env = opts.env; writeFileSync(apk, "apk"); } };
    const build = (paths) => runAndroidBuild({ name: "X", stem: "x", app, tauriDir, cli: "tauri" }, ["--unsigned", "--out", out], { ...deps, paths });
    assert.throws(() => build(() => ["app.apk: lib/x.so: /x"]), /Pfade des Bau-Rechners in der APK:\n {2}app\.apk/);
    assert.ok(!existsSync(out));
    build((files, { roots }) => { searched = [...files, ...roots]; return []; });
    assert.deepEqual(searched, [path.join(app, "dist"), apk, root]);
    assert.equal(env.RUSTFLAGS, `-Clink-arg=-landroid -Clink-arg=-llog -Clink-arg=-lOpenSLES --remap-path-prefix=${os.homedir()}=/bau --remap-path-prefix=${root}=/bau/quelle`);
    assert.equal(readFileSync(path.join(out, "x_0.1.2_android-arm64-unsigned.apk"), "utf8"), "apk");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
