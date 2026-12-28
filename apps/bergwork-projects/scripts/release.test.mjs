import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { changelogNotes, compareVersions, fill, manifest, neutralPaths, nextVersion } from "./release-lib.mjs";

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

test("der CHANGELOG der App hat Hinweise zur aktuellen Version", () => {
  const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const notes = changelogNotes(readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"), conf.version);
  assert.ok(notes?.de && notes.en, `CHANGELOG.md: Abschnitt „## ${conf.version}“ mit Deutsch und English fehlt`);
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
  const { manifest, stateVersionsOf } = await import("./release-lib.mjs");
  const source = readFileSync(new URL("../src/platform/persist.ts", import.meta.url), "utf8");
  const versions = stateVersionsOf(source);
  assert.ok(versions.includes(3));
  const m = manifest({ version: "0.1.18", notes: { de: "a", en: "b" }, date: new Date(0), platforms: {}, stateVersions: versions });
  assert.deepEqual(m.stateVersions, versions);
  assert.throws(() => stateVersionsOf("const x = 1"));
});

test("Kanal-Manifest: dieselben Pakete unter dem anderen Kanal", async () => {
  const { forChannel } = await import("./release-lib.mjs");
  const latest = { version: "0.1.18", platforms: { "linux-x86_64": { url: "https://u.example/projects/test/0.1.18/a%20b.AppImage", signature: "sig" } } };
  const stable = forChannel(latest, { updateBaseUrl: "https://u.example/projects", channel: "stable", version: "0.1.18" });
  assert.equal(stable.platforms["linux-x86_64"].url, "https://u.example/projects/stable/0.1.18/a%20b.AppImage");
  assert.equal(stable.platforms["linux-x86_64"].signature, "sig");
  assert.equal(latest.platforms["linux-x86_64"].url, "https://u.example/projects/test/0.1.18/a%20b.AppImage");
  assert.throws(() => forChannel(latest, { updateBaseUrl: "https://u.example/projects", channel: "stable", version: "0.1.19" }));
});

test("Rückweg: previous.json nur bei echt älterer ausgelieferter Version, sie bleibt beim Aufräumen", async () => {
  const { nextPrevious, retainedVersions } = await import("./release-lib.mjs");
  assert.equal(nextPrevious({ version: "0.1.17" }, "0.1.18").version, "0.1.17");
  assert.equal(nextPrevious({ version: "0.1.18" }, "0.1.18"), null);
  assert.equal(nextPrevious({ version: "0.1.19" }, "0.1.18"), null);
  assert.equal(nextPrevious(null, "0.1.18"), null);
  const kept = retainedVersions(["0.1.9", "0.1.10", "0.1.11", "0.1.12"], 2, "0.1.12", "0.1.9");
  assert.deepEqual([...kept].sort(), ["0.1.11", "0.1.12", "0.1.9"].sort());
});

test("Kein Nutzername in den Paketen: Quellpfade neutral, vorhandene RUSTFLAGS bleiben", () => {
  assert.equal(neutralPaths(undefined, "/home/erika"), "--remap-path-prefix=/home/erika=/bau");
  assert.equal(neutralPaths("-C opt-level=2", "/home/erika"), "-C opt-level=2 --remap-path-prefix=/home/erika=/bau");
});

// Bauskripte (release.mjs, appimage/) liegen absichtlich nicht im Export für den Testrechner: dort übersprungen, am PC Pflicht
const da = (datei) => existsSync(new URL(datei, import.meta.url));
test("Der Bau bekommt den neutralen Quellpfad", { skip: !da("./release.mjs") && "release.mjs nicht im Export" }, async () => {
  const { projectsProduct } = await import("./release.mjs");
  assert.match(projectsProduct().env({}).RUSTFLAGS, /--remap-path-prefix=/);
});
test("AppImage: Pixbuf-Ordner an festem, neutralem Ort", { skip: !da("./appimage/pkgconf") && "appimage/ nicht im Export" }, () => {
  const pkgconf = readFileSync(new URL("./appimage/pkgconf", import.meta.url), "utf8");
  assert.match(pkgconf, /fake="\/var\/tmp\/bergwork-appimage-pixbuf\//);
  assert.doesNotMatch(pkgconf, /fake=.*TMPDIR/);
});
