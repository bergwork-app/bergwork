import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { compare, parseLog, readInput, report, unzip } from "./log-vergleich.mjs";

// Zwei Protokolle wie aus 0.1.20 (Zeilen des Team-Protokolls, Kennungen gekürzt)
const florian = [
  "2026-11-23 10:00:00Z info  [sitzung] Start: version=0.1.20 kanal=stable mandant=#aaaaaa ich=#f10f10 einrichtung=#e00001 einrichtung.ort=team:#7ea7ea einrichtung.ursprung=#0r1g1n modul.time=an(Standard) stempeluhr=an(Standard) team.rolle=besitzer",
  "2026-11-23 10:00:05Z info  [datei] einrichtung.json team:#7ea7ea gelesen ETag #e00001.4, unverändert; zuletzt von #f10f10",
  "2026-11-23 10:00:06Z info  [datei] projekt.json ablage #ab1a9e Stand (Ordner@ETag): #f0000a@#e0000a.3 #f0000b@#e0000b.7",
  "2026-11-23 10:00:07Z info  [aufgaben] Stand je Projekt (gesamt/offen): #c0000a:12/3 #c0000b:4/4",
  "2026-11-23 10:00:07Z info  [mitglied] Team #7ea7ea (setup), Mitglied ja (Besitzer), 3 Mitglieder; Pläne 2 gelesen (9 Buckets, 16 Aufgaben); To-Do-Listen nicht gelesen",
  "2026-11-23 10:05:00Z info  [datei] projekt.json #f0000a geschrieben ETag #e0000a.3→#e0000a.4; Schlüssel ownerId; seit eigenem Lesen unverändert",
  "2026-11-23 10:05:01Z info  [schreiben] 3 Änderungen übertragen in 120 ms (project.doc 1, task.patch 2)",
  "2026-11-23 10:05:02Z info  [schreiben] task.create #a1b2c3 → done nach 80 ms, eingereiht vor 1.2 s",
  "2026-11-23 10:05:02Z info  [datei] einstellungen.json app-ordner geschrieben ETag #e0ffff.2→#e0ffff.3; Schlüssel setup.timeTracking; seit eigenem Lesen unverändert",
].join("\n");
const martin = [
  "+0.4s info [sitzung] Start: version=0.1.19 kanal=test mandant=#aaaaaa ich=#3031c2 einrichtung=#e00001 einrichtung.ort=team:#7ea7ea einrichtung.ursprung=#0r1g1n modul.time=an(Standard) stempeluhr=an(Standard) team.rolle=mitglied",
  "+9.1s info [sitzung] geändert (Auslöser eigene-bedienung): stempeluhr an(Standard)→aus(eigene)",
  "+9.5s info [datei] projekt.json ablage #ab1a9e Stand (Ordner@ETag): #f0000a@#e0000a.3 #f0000b@#e0000b.7",
  "+9.6s info [aufgaben] Stand je Projekt (gesamt/offen): #c0000a:9/2 #c0000b:4/4",
  "+9.6s warn [mitglied] Plan nicht lesbar (Projekt→Plan): #c0000a→#91a000",
  "+9.7s warn [abbruch] aufgabe-aus-mail: projekt-ohne-buckets (kein Plan bekannt, Buckets 0); projekt #c0000a; ohne Meldung",
  "+9.8s info [projekte] Gruppe geändert (Auslöser abgleich): #c0000b active→done (Aufgaben 4→4, offen 1→0, Buckets 5→5)",
  "+9.9s warn [bucket] doppelte Buckets geändert (Auslöser abgleich): #c0000b:[#b00001=#9b0001+#b00002:lokal]",
].join("\n");

test("parseLog: Sitzung mit Änderungen, Dateien mit letztem ETag, Aufgaben, Abbrüche", () => {
  const a = parseLog(florian);
  assert.equal(a.session.version, "0.1.20");
  assert.equal(a.files["projekt.json #f0000a"].etag, "#e0000a.4");
  assert.equal(a.files["projekt.json #f0000a"].how, "geschrieben");
  assert.equal(a.files["einrichtung.json #7ea7ea"].etag, "#e00001.4");
  assert.equal(a.files["einstellungen.json app-ordner"].etag, "#e0ffff.3");
  assert.equal(a.tasks["#c0000a"], "12/3");
  assert.equal(a.writes.ok, 4);
  const b = parseLog(martin);
  assert.equal(b.session.stempeluhr, "aus(eigene)");
  assert.equal(b.unreadPlans["#c0000a"], "#91a000");
  assert.equal(b.aborts.length, 1);
  assert.equal(b.groups.length, 1);
  assert.equal(b.buckets.length, 1);
});

test("compare: gleiche Einrichtung, andere Version, wer bei welcher Datei zurück ist, Aufgaben verschieden", () => {
  const c = compare(parseLog(florian), parseLog(martin));
  assert.equal(c.sameSetup, true);
  assert.equal(c.sameVersion, false);
  assert.equal(c.sameChannel, false);
  assert.equal(c.files.find((f) => f.file === "projekt.json #f0000a").state, "B ist zurück");
  assert.equal(c.files.find((f) => f.file === "projekt.json #f0000b").state, "gleich");
  assert.equal(c.files.find((f) => f.file === "einstellungen.json app-ordner").state, "persönlich");
  assert.deepEqual(c.projects.filter((p) => !p.same).map((p) => p.project), ["#c0000a"]);
  assert.equal(c.session.find((x) => x.key === "stempeluhr").scope, "persönlich");
  assert.equal(c.session.find((x) => x.key === "version").same, false);
  const text = report("A", "B", parseLog(florian), parseLog(martin), c);
  assert.match(text, /Gleiche Einrichtung: ja {3}Gleiche Version: NEIN/);
  assert.match(text, /projekt\.json #f0000a .*→ B ist zurück/);
  assert.match(text, /\* #c0000a {2}A 12\/3 .*B 9\/2 {2}\(Plan nicht lesbar bei B\)/);
});

/** ZIP wie das Protokoll-ZIP (Deflate) */
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const packed = deflateRawSync(data);
    const n = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(local, n, packed);
    central.push(c, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

test("readInput: Protokoll-ZIP (app.1.log vor app.log, info.txt) und Ordner", () => {
  const dir = mkdtempSync(join(tmpdir(), "log-vergleich-"));
  const lines = florian.split("\n");
  const file = join(dir, "bergwork-protokoll.zip");
  writeFileSync(file, zip({ "info.txt": "berg:work Projects 0.1.20\nSystem: windows", "app.1.log": lines.slice(0, 4).join("\n"), "app.log": lines.slice(4).join("\n"), "zustand.json": "{}" }));
  assert.equal(unzip(Buffer.from(zip({ "a.txt": "hallo" }))).get("a.txt").toString(), "hallo");
  const z = readInput(file);
  assert.equal(z.info, "berg:work Projects 0.1.20");
  assert.equal(parseLog(z.text).files["projekt.json #f0000a"].etag, "#e0000a.4");
  const folder = join(dir, "martin");
  mkdirSync(folder);
  writeFileSync(join(folder, "app.log"), martin);
  assert.equal(parseLog(readInput(folder).text).session.stempeluhr, "aus(eigene)");
});
