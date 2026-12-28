// Die reinen Hilfsfunktionen: dieselben Fälle wie apps/bergwork-projects/scripts/release.test.mjs (Herkunft der Bibliothek).
import { test } from "node:test";
import assert from "node:assert/strict";
import { changelogNotes, compareVersions, fill, manifest, nextVersion } from "../lib.mjs";

test("Version hochzählen", () => {
  assert.equal(nextVersion("0.1.0"), "0.1.1");
  assert.equal(nextVersion("0.1.9", "minor"), "0.2.0");
  assert.equal(nextVersion("0.9.3", "major"), "1.0.0");
  assert.equal(nextVersion("0.1.0", "current"), "0.1.0");
  assert.equal(nextVersion("0.1.0", "0.3.0"), "0.3.0");
  assert.throws(() => nextVersion("0.1.0", "groß"));
});

test("Versionshinweise je Sprache aus dem CHANGELOG", () => {
  const md = `# Änderungen

## 0.1.1 – 2026-11-13

### Deutsch

- Neu: Updates aus der App
  mit Hinweis in der Titelleiste
- Behoben: Absturz

### English

- New: updates from inside the app

## 0.1.0 – 2026-11-12

- Erste Version
`;
  assert.deepEqual(changelogNotes(md, "0.1.1"), { de: "- Neu: Updates aus der App mit Hinweis in der Titelleiste\n- Behoben: Absturz", en: "- New: updates from inside the app" });
  // ohne Sprachüberschriften: beide gleich
  assert.deepEqual(changelogNotes(md, "0.1.0"), { de: "- Erste Version", en: "- Erste Version" });
  assert.equal(changelogNotes(md, "0.2.0"), null);
  // 0.1.1 darf nicht 0.1.10 treffen
  assert.equal(changelogNotes("## 0.1.10\n- x\n", "0.1.1"), null);
});

test("Manifest mit Pakettyp-Schlüsseln, Plattformen derselben Version werden zusammengeführt", () => {
  const linux = { url: "https://u/test/0.1.1/a.AppImage", signature: "sigL" };
  const windows = { url: "https://u/test/0.1.1/a-setup.exe", signature: "sigW" };
  const date = new Date("2026-11-13T08:00:00Z");
  const first = manifest({ version: "0.1.1", notes: { de: "Neu", en: "New" }, date, platforms: { "linux-x86_64": linux } });
  assert.deepEqual(first, { version: "0.1.1", notes: "Neu", notesI18n: { de: "Neu", en: "New" }, pub_date: "2026-11-13T08:00:00.000Z", platforms: { "linux-x86_64": linux, "linux-x86_64-appimage": linux } });
  const both = manifest({ version: "0.1.1", notes: { de: "Neu", en: "New" }, date, platforms: { "windows-x86_64": windows }, previous: first });
  assert.deepEqual(Object.keys(both.platforms).sort(), ["linux-x86_64", "linux-x86_64-appimage", "windows-x86_64", "windows-x86_64-nsis"]);
  // ältere Version wird nicht übernommen
  assert.deepEqual(Object.keys(manifest({ version: "0.1.2", notes: { de: "", en: "" }, date, platforms: {}, previous: first }).platforms), []);
  assert.equal(fill("{updateBaseUrl}/{channel}/{version}", { updateBaseUrl: "https://u", channel: "test", version: "0.1.1" }), "https://u/test/0.1.1");
});

test("Versionen sortieren (Aufräumen alter Releases)", () => {
  assert.deepEqual(["0.10.0", "0.2.1", "0.2.10", "0.2.2", "0.2.2-beta.2", "0.2.2-beta.10", "1.0.0"].sort(compareVersions), ["0.2.1", "0.2.2-beta.2", "0.2.2-beta.10", "0.2.2", "0.2.10", "0.10.0", "1.0.0"]);
});

test("Manifest nennt die lesbaren Datenstände aus persist.ts", async () => {
  const { manifest, stateVersionsOf } = await import("../lib.mjs");
  const source = "export const STATE_VERSIONS: readonly number[] = [2, 3];";
  const versions = stateVersionsOf(source);
  assert.ok(versions.includes(3));
  const m = manifest({ version: "0.1.18", notes: { de: "a", en: "b" }, date: new Date(0), platforms: {}, stateVersions: versions });
  assert.deepEqual(m.stateVersions, versions);
  assert.throws(() => stateVersionsOf("const x = 1"));
});

test("Kanal-Manifest: dieselben Pakete unter dem anderen Kanal", async () => {
  const { forChannel } = await import("../lib.mjs");
  const latest = { version: "0.1.18", platforms: { "linux-x86_64": { url: "https://u.example/projects/test/0.1.18/a%20b.AppImage", signature: "sig" } } };
  const stable = forChannel(latest, { updateBaseUrl: "https://u.example/projects", channel: "stable", version: "0.1.18" });
  assert.equal(stable.platforms["linux-x86_64"].url, "https://u.example/projects/stable/0.1.18/a%20b.AppImage");
  assert.equal(stable.platforms["linux-x86_64"].signature, "sig");
  assert.equal(latest.platforms["linux-x86_64"].url, "https://u.example/projects/test/0.1.18/a%20b.AppImage");
  assert.throws(() => forChannel(latest, { updateBaseUrl: "https://u.example/projects", channel: "stable", version: "0.1.19" }));
});

test("Rückweg: previous.json nur bei echt älterer ausgelieferter Version, sie bleibt beim Aufräumen", async () => {
  const { nextPrevious, retainedVersions } = await import("../lib.mjs");
  assert.equal(nextPrevious({ version: "0.1.17" }, "0.1.18").version, "0.1.17");
  assert.equal(nextPrevious({ version: "0.1.18" }, "0.1.18"), null);
  assert.equal(nextPrevious({ version: "0.1.19" }, "0.1.18"), null);
  assert.equal(nextPrevious(null, "0.1.18"), null);
  const kept = retainedVersions(["0.1.9", "0.1.10", "0.1.11", "0.1.12"], 2, "0.1.12", "0.1.9");
  assert.deepEqual([...kept].sort(), ["0.1.11", "0.1.12", "0.1.9"].sort());
});

test("Versionsdateien, Paketnamen, Platzhalter-Schlüssel", async () => {
  const { bumpCargoLockVersion, bumpCargoPackageVersion, bumpJsonVersion, bumpNpmLock, isRealPubkey, packageNames } = await import("../lib.mjs");
  assert.equal(bumpJsonVersion('{\n  "name": "x",\n  "version": "0.1.0"\n}', "0.1.1"), '{\n  "name": "x",\n  "version": "0.1.1"\n}');
  assert.equal(bumpJsonVersion("{}", "0.1.1"), null);
  assert.equal(bumpCargoPackageVersion('[package]\nname = "x"\nversion = "0.1.0"\n[dependencies]\ny = { version = "1" }', "0.2.0"), '[package]\nname = "x"\nversion = "0.2.0"\n[dependencies]\ny = { version = "1" }');
  const lock = '[[package]]\nname = "a"\nversion = "1.0.0"\n\n[[package]]\nname = "x"\nversion = "0.1.0"\n';
  assert.equal(bumpCargoLockVersion(lock, "x", "0.1.1"), lock.replace('"0.1.0"', '"0.1.1"'));
  assert.equal(bumpCargoLockVersion(lock, "z", "0.1.1"), null);
  const npm = { version: "0.0.0", packages: { "": { version: "0.0.0" }, "apps/x": { version: "0.1.0" } } };
  assert.equal(bumpNpmLock(npm, "apps/x", "0.1.1"), true);
  assert.equal(npm.packages["apps/x"].version, "0.1.1");
  assert.equal(npm.version, "0.0.0");
  assert.equal(bumpNpmLock(npm, "apps/y", "0.1.1"), false);
  assert.deepEqual(packageNames("bergwork-pdf", "0.1.1"), { appimage: "bergwork-pdf_0.1.1_amd64.AppImage", deb: "bergwork-pdf_0.1.1_amd64.deb", nsis: "bergwork-pdf_0.1.1_x64-setup.exe" });
  assert.equal(isRealPubkey("PLATZHALTER: x"), false);
  assert.equal(isRealPubkey(""), false);
  assert.equal(isRealPubkey(Buffer.from("untrusted comment: minisign public key: 1\nRW…\n").toString("base64")), true);
});
