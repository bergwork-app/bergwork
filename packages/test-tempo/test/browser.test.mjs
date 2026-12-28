// Urteil für Browser-Messungen an den Messwerten vom Laptop (22.12.2026) und an den Fällen, die es unterscheiden muss.
import assert from "node:assert/strict";
import { test } from "node:test";
import { urteileImBrowser } from "../browser.mjs";

const urteil = (ms, grenze, vor, nach, fremd, { eigen = 0.2, steal = 0, ruhe = 15.63 } = {}) =>
  urteileImBrowser({ ms, vor, nach, ruhe }, { fremd, eigen, steal }, grenze);

test("gemessen: freie Maschine, Editor wie er ist und künstlich verlangsamt", () => {
  assert.equal(urteil(2045, 3000, 17.09, 18.76, 0.07), "gruen");
  assert.equal(urteil(309, 3000, 22.56, 17.22, 0.04), "gruen");
  assert.equal(urteil(6465, 3000, 19.31, 20.66, 0.05), "rot");
  assert.equal(urteil(8774, 3000, 17.22, 20.59, 0.04), "rot");
});

test("gemessen: der unveränderte Editor unter 16 Lastprozessen ist nicht rot", () => {
  assert.equal(urteil(11043, 3000, 25.34, 48.45, 0.91), "nicht-gemessen");
});

test("knapp über der Grenze auf freier Maschine ist rot, auch wenn der eigene Browser die Eichung bremst", () => {
  assert.equal(urteil(3001, 3000, 16, 23, 0.05), "rot");
  assert.equal(urteil(3001, 3000, 16, 60, 0.05, { eigen: 0.8 }), "rot");
});

test("freie, aber gedrosselte Maschine: nicht gemessen", () => {
  assert.equal(urteil(3001, 3000, 40, 40, 0.02, { eigen: 0.05 }), "nicht-gemessen");
});

test("Lastspitze nur mitten in der Messung: die Eichung sieht sie nicht, das Fenster schon", () => {
  assert.equal(urteil(5000, 3000, 16, 16, 0.7), "nicht-gemessen");
  assert.equal(urteil(5000, 3000, 16, 16, 0.02, { steal: 0.7 }), "nicht-gemessen");
});

test("gemessen am PC: 44 % fremd, Eichung ruhig, in Ruhe 387 ms und grün: kein Rot", () => {
  assert.equal(urteil(1464, 820, 19.1, 17.2, 0.44, { eigen: 0.35, ruhe: 16.9 }), "nicht-gemessen");
});

test("eindeutig zu langsam ist auch auf belasteter Maschine rot", () => {
  assert.equal(urteil(60_000, 3000, 30, 31, 0.9), "rot");
});

test("ohne Ruhewert nie rot, unter der Grenze immer gruen", () => {
  assert.equal(urteil(9000, 3000, 16, 16, 0.02, { ruhe: null }), "nicht-gemessen");
  assert.equal(urteil(2999, 3000, 99, 99, 1), "gruen");
});
