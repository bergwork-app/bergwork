// Fremdlast: Lesen von /proc und die Aufteilung in eigene Familie, Fremde und gestohlene Zeit.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { anteile, belegtAus, familienTicks, fenster, prozessAus } from "../fremdlast.mjs";

test("/proc/stat: Leerlauf und iowait zählen nicht, steal steht getrennt", () => {
  assert.deepEqual(belegtAus("cpu  100 20 30 5000 400 1 2 7 0 0\ncpu0 1 1\n"), { belegt: 153, gestohlen: 7 });
});

test("/proc/<pid>/stat: der Name darf Leerzeichen und Klammern enthalten", () => {
  assert.deepEqual(prozessAus("42 (a) b (c)) S 7 1 1 0 -1 0 0 0 0 0 11 22 3 4 20 0"), { pid: 42, eltern: 7, ticks: 40 });
});

test("die Familie sind der Prozess und alle Nachkommen, nicht die Geschwister", () => {
  const p = (pid, eltern, ticks) => ({ pid, eltern, ticks });
  assert.equal(familienTicks([p(1, 0, 1000), p(10, 1, 5), p(11, 10, 7), p(12, 11, 9), p(20, 1, 100)], 10), 21);
});

test("Anteile der Maschine", () => {
  const a = { zeit: 0, belegt: 0, gestohlen: 0, eigen: 0 };
  assert.deepEqual(anteile(a, { zeit: 1000, belegt: 300, gestohlen: 40, eigen: 100 }, 4), { fremd: 0.5, eigen: 0.25, steal: 0.1 });
});

test("eigene Rechenzeit zählt als eigen", { skip: !existsSync("/proc/stat") }, () => {
  const ende = fenster();
  const bis = performance.now() + 300;
  while (performance.now() < bis);
  assert.ok(ende().eigen > 0);
});
