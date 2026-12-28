// Urteil je Lage und Messung mit künstlich verlangsamtem Code (#385).
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { eiche, RUHIG, schnellster, SPIEL, starte, urteile, VOLL } from "../tempo.mjs";

/** künstlich langsamer Code: verbraucht `ms` CPU-Zeit (unter Last dauert das entsprechend länger) */
const rechnen = (ms) => {
  const ende = process.cpuUsage().user + ms * 1000;
  while (process.cpuUsage().user < ende);
};

/** Urteil gegen 100 ms, wenn die Eichung danach `faktor`-mal so lang dauert wie in Ruhe (null: kein Ruhewert) */
const bei = (ms, faktor) => urteile({ ms, vor: 10, nach: 10 * (faktor ?? 1), ruhe: faktor === null ? null : 10 }, 100);

test("unter der Grenze: gruen, egal wie voll die Maschine ist", () => {
  for (const faktor of [1, 2, 50, null]) assert.equal(bei(99, faktor), "gruen");
});

test("über der Grenze: ruhig rot, voll oder ungeeicht nie gruen", () => {
  for (const faktor of [1, RUHIG]) assert.equal(bei(101, faktor), "rot");
  for (const faktor of [RUHIG + 0.01, 2, VOLL, 50, null]) assert.equal(bei(101, faktor), "nicht-gemessen");
});

test("belastet: rot erst deutlich über der mitgewachsenen Grenze, zu voll nie", () => {
  assert.equal(bei(200 * SPIEL - 1, 2), "nicht-gemessen");
  assert.equal(bei(200 * SPIEL + 1, 2), "rot");
  assert.equal(bei(100_000, VOLL + 0.1), "nicht-gemessen");
});

test("künstlich verlangsamt ist nie gruen", () => {
  assert.notEqual(urteile(schnellster(() => rechnen(60)), 30), "gruen");
});

test("Warten zählt nur mit der Wanduhr", async () => {
  const schlafe = () => new Promise((r) => setTimeout(r, 200));
  eiche();
  const cpu = starte();
  await schlafe();
  assert.ok(cpu().ms < 150);
  const wand = starte("wand");
  await schlafe();
  assert.ok(wand().ms > 150);
});
