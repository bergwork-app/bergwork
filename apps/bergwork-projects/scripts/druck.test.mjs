// Proben unterscheiden „rot“ von „nicht gemessen“ (druck.mjs): nur zu spät UND Druck entschuldigt
import { test } from "node:test";
import assert from "node:assert/strict";
import { druckwaechter, druckwert, urteil } from "./druck.mjs";

const PSI = "some avg10=7.63 avg60=11.02 avg300=9.81 total=1\nfull avg10=99.00 avg60=98.00 avg300=1.00 total=1\n";

test("liest den some-Wert, nicht full; ohne /proc/pressure gibt es keinen", () => {
  assert.equal(druckwert(PSI, "avg10"), 7.63);
  assert.equal(druckwert(PSI, "avg60"), 11.02);
  assert.equal(druckwert("", "avg10"), null);
});

test("nur zu spät und Druck zugleich ist „nicht gemessen“, nie grün", () => {
  assert.equal(urteil({ ok: true, zuSpaet: false, druckHoch: true }).exit, 0);
  assert.equal(urteil({ ok: false, zuSpaet: true, druckHoch: true }).exit, 3);
  assert.equal(urteil({ ok: false, zuSpaet: true, druckHoch: false }).exit, 1);
  assert.equal(urteil({ ok: false, zuSpaet: false, druckHoch: true }).exit, 1);
});

test("der Höchstwert zählt, auch wenn der Druck schon vorbei ist; ohne Messwerte entschuldigt nichts", () => {
  const folge = [{ speicher: 0.2, platte: 5, freiMb: 5000 }, { speicher: 6, platte: 10, freiMb: 900 }, { speicher: 0, platte: 2, freiMb: 4000 }];
  const w = druckwaechter(() => folge.shift());
  w.miss(); w.miss(); w.ende();
  assert.equal(w.hoch(), true);
  assert.match(w.text(), /Speicher 6 %.*mindestens 900 MB/);
  const still = druckwaechter(() => ({ speicher: null, platte: null, freiMb: 0 }));
  still.ende();
  assert.equal(still.hoch(), false);
  const platte = druckwaechter(() => ({ speicher: 0, platte: 41, freiMb: 1 }));
  platte.ende();
  assert.equal(platte.hoch(), true);
});
