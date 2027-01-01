// Mac-Pakete: eigener Pfad auf dem Update-Server, Signatur und Manifest für beide Prozessoren, Suche nach Pfaden im Paket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPathProblems } from "../build-paths.mjs";
import { macConfig, macNames, runMacRelease, sameList } from "../mac.mjs";
import { ReleaseError } from "../release.mjs";
import { testKey } from "./minisign.mjs";

const temp = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mac-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function fakeApp(t, endpoint = "https://u.example/mac/pdf/{{channel}}/latest.json") {
  const key = testKey();
  const app = temp(t);
  const write = (name, value) => writeFileSync(path.join(app, name), typeof value === "string" ? value : JSON.stringify(value));
  mkdirSync(path.join(app, "src-tauri"));
  write("release.config.json", { updateBaseUrl: "https://u.example/pdf", publish: { bucket: "b", prefix: "pdf", keep: 5 } });
  write("CHANGELOG.md", "## 0.2.0 – 2026-12-31\n\n### Deutsch\n\n- Neu\n\n### English\n\n- New\n");
  write("src-tauri/tauri.conf.json", { version: "0.2.0", plugins: { updater: { pubkey: key.pubkey } } });
  write("src-tauri/tauri.macos.conf.json", { plugins: { updater: { endpoints: [endpoint] } } });
  const from = path.join(app, "from");
  mkdirSync(from);
  for (const name of Object.values(macNames("bergwork-pdf", "0.2.0"))) writeFileSync(path.join(from, name), name);
  const product = { name: "berg:work PDF", stem: "bergwork-pdf", app, tauriDir: path.join(app, "src-tauri") };
  return { product, from, key, deps: { paths: () => [], signFile: (file, version) => key.sign(readFileSync(file), version) } };
}

test("eigener Pfad, dieselbe Ablage, zwei Versionen", () => {
  const config = macConfig({ updateBaseUrl: "https://u.example/pdf", feeds: [{ id: "k1" }], publish: { bucket: "b", prefix: "pdf", keep: 5 } });
  assert.deepEqual(config, { updateBaseUrl: "https://u.example/mac/pdf", publish: { bucket: "b", prefix: "mac/pdf", keep: 2 } });
});

test("ein Paket, beide Prozessoren im Manifest, Summen für beide Dateien", (t) => {
  const { product, from, deps } = fakeApp(t);
  const { latest, sums } = runMacRelease(product, from, deps);
  assert.equal(latest.platforms["darwin-x86_64"].url, "https://u.example/mac/pdf/test/0.2.0/bergwork-pdf_0.2.0_universal.app.tar.gz");
  assert.deepEqual(latest.platforms["darwin-aarch64"], latest.platforms["darwin-x86_64"]);
  assert.deepEqual(sums.map((line) => line.split("  ")[1]), ["bergwork-pdf_0.2.0_universal.dmg", "bergwork-pdf_0.2.0_universal.app.tar.gz"]);
});

test("hält an: App fragt einen anderen Feed ab, fremder Schlüssel, Pfade im Paket, Paket fehlt", (t) => {
  const other = fakeApp(t, "https://u.example/pdf/{{channel}}/latest.json");
  assert.throws(() => runMacRelease(other.product, other.from, other.deps), /tauri\.macos\.conf\.json/);
  const { product, from, deps } = fakeApp(t);
  assert.throws(() => runMacRelease(product, from, { ...deps, signFile: (file, version) => testKey().sign(readFileSync(file), version) }), ReleaseError);
  assert.throws(() => runMacRelease(product, from, { ...deps, paths: () => ["x"] }), /Pfade/);
  rmSync(path.join(from, "bergwork-pdf_0.2.0_universal.dmg"));
  assert.throws(() => runMacRelease(product, from, deps), /fehlt/);
});

test("die drei Apps fragen ihren Mac-Feed ab", () => {
  const apps = path.resolve(import.meta.dirname, "../../../apps");
  for (const id of ["pdf", "image", "projects"]) {
    const read = (name) => JSON.parse(readFileSync(path.join(apps, `bergwork-${id}`, name), "utf8"));
    const config = macConfig(read("release.config.json"));
    assert.deepEqual(read("src-tauri/tauri.macos.conf.json").plugins.updater.endpoints, [`${config.updateBaseUrl}/{{channel}}/latest.json`]);
  }
});

test("Pfadsuche liest das Mac-Paket: Namen von Menschen ja, der GitHub-Rechner nein", (t) => {
  const dir = temp(t);
  mkdirSync(path.join(dir, "x.app"));
  const pack = (text) => {
    writeFileSync(path.join(dir, "x.app/program"), text);
    const file = path.join(dir, "x.app.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", file, "-C", dir, "x.app"]).status, 0);
    return buildPathProblems([file], { home: "/home/release-tester" });
  };
  assert.deepEqual(pack("/Users/runner/work/pdfium/core.cc"), []);
  assert.match(pack("/Users/erika/quelle/main.rs").join(), /\/Users\/erika/);
});

test("Info.plist: andere Reihenfolge der Dateitypen ist gleich, anderer Inhalt nicht", () => {
  const of = (...lines) => Buffer.from(lines.join("\n"));
  assert.ok(sameList("Contents/Info.plist", of("png", "jpg"), of("jpg", "png")));
  assert.ok(!sameList("Contents/Info.plist", of("png", "jpg"), of("jpg", "gif")));
  assert.ok(!sameList("Contents/Resources/x", of("png", "jpg"), of("jpg", "png")));
});
