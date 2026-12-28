// Nachhol-Liste: wann ein Eintrag offen bleibt, wann er verschwindet, und die Zählung der Nächte.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { lies, melde, nachtAbschnitt, offene, zaehleNaechte } from "../liste.mjs";

// Commits als Buchstaben: a < b < c auf main, x ein Zweig von a.
const VORFAHREN = { a: "a", b: "ab", c: "abc", x: "ax" };
const enthaelt = (alt, neu) => VORFAHREN[neu].includes(alt);
let uhr = 0;
const z = (commit, ergebnis, mehr = {}) => ({ projekt: "fernwork", test: "zoom", commit, ergebnis, zeit: String((uhr += 1)).padStart(6, "0"), ...mehr });
const tests = (liste) => liste.map((e) => `${e.test}@${e.commit}`);

test("offen, bis derselbe oder ein neuerer Commit gemessen ist, gruen oder rot", () => {
  assert.deepEqual(tests(offene([z("b", "nicht-gemessen")], { enthaelt })), ["zoom@b"]);
  for (const ergebnis of ["gruen", "rot"]) for (const commit of ["b", "c"]) {
    assert.deepEqual(offene([z("b", "nicht-gemessen"), z(commit, ergebnis)], { enthaelt }), []);
  }
});

test("eine Messung davor, auf einem älteren Commit, einem anderen Zweig oder von einem anderen Test erledigt nichts", () => {
  assert.equal(offene([z("b", "gruen"), z("b", "nicht-gemessen")], { enthaelt }).length, 1);
  assert.equal(offene([z("b", "nicht-gemessen"), z("a", "gruen")], { enthaelt }).length, 1);
  assert.equal(offene([z("b", "nicht-gemessen"), z("x", "gruen")], { enthaelt }).length, 1);
  assert.equal(offene([z("b", "nicht-gemessen"), z("b", "gruen", { test: "öffnen" })], { enthaelt }).length, 1);
  assert.equal(offene([z("b", "nicht-gemessen"), z("b", "gruen", { projekt: "projects" })], { enthaelt }).length, 1);
});

test("ein unsauberer Arbeitsbaum erledigt den Eintrag des Commits nicht", () => {
  assert.equal(offene([z("b", "nicht-gemessen"), z("b", "gruen", { unsauber: true })], { enthaelt }).length, 1);
  assert.equal(offene([z("b", "nicht-gemessen", { unsauber: true }), z("b", "gruen", { unsauber: true })], { enthaelt }).length, 0);
});

test("mit commit zählt nur, was in diesem Stand steckt, je Test einmal", () => {
  const zeilen = [z("a", "nicht-gemessen"), z("x", "nicht-gemessen"), z("b", "nicht-gemessen"), z("b", "nicht-gemessen")];
  const [eintrag, ...rest] = offene(zeilen, { commit: "c", enthaelt });
  assert.equal(rest.length, 0);
  assert.equal(eintrag.commit, "b");
  assert.equal(eintrag.mal, 3);
  assert.equal(offene(zeilen, { commit: "x", enthaelt }).length, 1);
  assert.equal(offene(zeilen, { enthaelt }).length, 3);
});

test("Nächte in Folge: zählt je Nacht einmal, eine Messung setzt zurück, ein ausgelassener Lauf nicht", () => {
  const nacht = (stand, datum, ...ergebnisse) => zaehleNaechte(stand, ergebnisse.map((e) => z("a", e)), datum);
  let stand = nacht({}, "2026-12-20", "nicht-gemessen", "nicht-gemessen");
  assert.equal(stand.zoom.naechte, 1);
  stand = nacht(stand, "2026-12-21");
  stand = nacht(stand, "2026-12-22", "nicht-gemessen");
  stand = nacht(stand, "2026-12-23", "nicht-gemessen");
  assert.deepEqual(stand.zoom, { naechte: 3, seit: "2026-12-20", zuletzt: "2026-12-23" });
  assert.deepEqual(nacht(stand, "2026-12-24", "nicht-gemessen", "rot"), {});
  assert.deepEqual(nacht(stand, "2026-12-24", "gruen", "nicht-gemessen"), {});
});

test("der Nachtbericht wird ab drei Nächten laut und schweigt, wenn alles gemessen ist", () => {
  const offen = offene([z("a", "nicht-gemessen", { wert_ms: 900, grenze_ms: 500 })], { enthaelt });
  const stand = (naechte) => ({ zoom: { naechte, seit: "2026-12-20", zuletzt: "2026-12-22" } });
  assert.doesNotMatch(nachtAbschnitt(offen, stand(2)), /ATTENTION/);
  assert.match(nachtAbschnitt(offen, stand(3)), /ATTENTION: 1 without[\s\S]*3 nights, since 2026-12-20: zoom[\s\S]*900 ms \(Grenze 500 ms\)/);
  assert.equal(nachtAbschnitt([], {}), "");
});

test("melde schreibt eine Zeile mit Commit, Rechner und Zeit, lies findet sie", () => {
  const dir = mkdtempSync(join(tmpdir(), "tempo-liste-"));
  const vorher = { dir: process.env.TEMPO_DIR, aus: process.env.FW_TEST_HISTORY };
  process.env.TEMPO_DIR = dir;
  delete process.env.FW_TEST_HISTORY;
  try {
    melde({ projekt: "fernwork", test: "zoom", ergebnis: "nicht-gemessen", wert_ms: 900, grenze_ms: 500 });
    const [zeile] = lies(dir);
    assert.equal(zeile.test, "zoom");
    assert.ok(zeile.host && zeile.zeit && "commit" in zeile);
    // Der Startzeitpunkt unterscheidet zwei Läufe mit gleicher Prozessnummer (eingesammelt von derselben Maschine).
    const [monat] = readdirSync(join(dir, "runs"));
    assert.match(readdirSync(join(dir, "runs", monat))[0], new RegExp(`^tempo-\\d{8}T\\d{9}Z-.+-${process.pid}\\.jsonl$`));
  } finally {
    if (vorher.dir === undefined) delete process.env.TEMPO_DIR; else process.env.TEMPO_DIR = vorher.dir;
    if (vorher.aus !== undefined) process.env.FW_TEST_HISTORY = vorher.aus;
    rmSync(dir, { recursive: true, force: true });
  }
});
