// Messlauf (nur ausdrücklich: PERF_KREISE=1 npx vitest run src/shell/kreise.perf.test.ts, mit heavy --exclusive):
// Projektleiste je Personenkreis mit 300 (`seedGross`) und 2000 Projekten (`seedGross` mit vervielfachten Projekten,
// Status und Aufgaben). „vorher“ rechnet, was die Leiste bis 0.1.21 je Zeichnen tat (Gruppen „Meine“ bzw. `companyGroup`
// samt Sortieren, wörtlich nachgebaut) und Zeilenzahlen; „nachher“ dasselbe mit `listGroups` und den Zahlen des Kreises. Kalt = erstes Zeichnen nach
// einer Änderung (Zwischenspeicher leer), warm = erneutes Zeichnen (Umschalten zurück).

import { describe, expect, it } from "vitest";
import type { Project, State } from "../domain/types";
import { seedGross } from "../domain/seed-gross";
import { markStateCommitted } from "../domain/indexes";
import { companyGroup, compareProjects, nextEventOf, openCountOf, personalGroup, personCircle, progressOf, type Circle } from "../domain/selectors";
import { visiblePinned } from "../domain/pins";
import { listGroups } from "./projectGroups";

const on = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PERF_KREISE;
const RUNS = 5;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function scaled(n: number): State {
  const s = seedGross();
  const base = s.projects.slice();
  const extra: Project[] = [];
  for (let k = 1; s.projects.length + extra.length < n; k += 1) {
    for (const p of base) {
      if (s.projects.length + extra.length >= n) break;
      const id = `${p.id}~${k}`;
      extra.push({ ...p, id, name: `${p.name} ${k}` });
      const map = new Map<string, string>();
      for (const b of s.buckets.filter((x) => x.projectId === p.id)) {
        map.set(b.id, `${b.id}~${k}`);
        s.buckets.push({ ...b, id: `${b.id}~${k}`, projectId: id, graph: undefined });
      }
      for (const t of s.tasks.filter((x) => x.projectId === p.id && !x.id.includes("~"))) s.tasks.push({ ...t, id: `${t.id}~${k}`, projectId: id, bucketId: map.get(t.bucketId) ?? t.bucketId, graph: undefined });
    }
  }
  s.projects.push(...extra);
  return s;
}

/** Gruppen der Leiste bis 0.1.21 (Sidebar.tsx `groups`, ohne Suche) – wörtlich nachgebaut */
function oldGroups(s: State, scope: "personal" | "company") {
  const pinSet = new Set(visiblePinned(s));
  const all = s.projects.filter((p) => !pinSet.has(p.id)).sort(compareProjects(s));
  if (scope !== "personal") {
    const company = new Map(all.map((p) => [p.id, p.archived ? "archived" : companyGroup(s, p)] as const));
    return [all.filter((p) => ["active", "waiting"].includes(company.get(p.id)!)), all.filter((p) => company.get(p.id) === "done"), all.filter((p) => p.archived)];
  }
  const personal = new Map(all.map((p) => [p.id, p.archived ? "archived" : personalGroup(s, p.id)] as const));
  const of = (g: string) => all.filter((p) => personal.get(p.id) === g);
  const planned = of("planned");
  const at = new Map(planned.map((p) => [p.id, nextEventOf(s, p.id)?.start ?? "\uffff"]));
  planned.sort((a, b) => (at.get(a.id)! < at.get(b.id)! ? -1 : 1));
  return [of("active"), planned, of("waiting"), of("done")];
}

/** Zeilenzahlen aller Projekte (die Leiste rechnet nur die sichtbaren; hier alle als obere Grenze) */
const oldRows = (s: State, scope: "personal" | "company") => {
  for (const p of s.projects) {
    progressOf(s, p.id);
    openCountOf(s, p.id, scope);
    if (scope === "personal") nextEventOf(s, p.id);
  }
};
const newRows = (s: State, circle: Circle) => {
  for (const p of s.projects) {
    progressOf(s, p.id);
    openCountOf(s, p.id, circle);
    nextEventOf(s, p.id, undefined, circle);
  }
};
const newGroups = (s: State, circle: Circle) => listGroups(s, circle, () => true, false);

function measure(s0: State, run: (s: State) => void) {
  const cold: number[] = [];
  const warm: number[] = [];
  for (let r = 0; r < RUNS; r += 1) {
    // neue Fassung des Zustands (wie nach einer Änderung): Zwischenspeicher kalt
    const s = { ...s0, tasks: s0.tasks.slice(), buckets: s0.buckets.slice(), projects: s0.projects.slice() };
    markStateCommitted(s);
    let t = performance.now();
    run(s);
    cold.push(performance.now() - t);
    t = performance.now();
    run(s);
    warm.push(performance.now() - t);
  }
  return { cold: Math.round(median(cold) * 10) / 10, warm: Math.round(median(warm) * 10) / 10 };
}

describe.skipIf(!on)("Messung Personenkreise der Projektleiste", () => {
  for (const n of [300, 2000]) {
    it(`${n} Projekte`, () => {
      const s = n === 300 ? seedGross() : scaled(n);
      markStateCommitted(s);
      const x = s.people.find((p) => p.id !== s.me)!.id;
      const out = {
        projects: s.projects.length,
        tasks: s.tasks.length,
        "Gruppen vorher Meine": measure(s, (v) => oldGroups(v, "personal")),
        "Gruppen vorher Alle": measure(s, (v) => oldGroups(v, "company")),
        "Gruppen nachher Meine": measure(s, (v) => newGroups(v, "personal")),
        "Gruppen nachher Alle": measure(s, (v) => newGroups(v, "company")),
        "Gruppen nachher Person": measure(s, (v) => newGroups(v, personCircle(x))),
        "Zeilen vorher Meine": measure(s, (v) => oldRows(v, "personal")),
        "Zeilen vorher Alle": measure(s, (v) => oldRows(v, "company")),
        "Zeilen nachher Meine": measure(s, (v) => newRows(v, "personal")),
        "Zeilen nachher Alle": measure(s, (v) => newRows(v, "company")),
        "Zeilen nachher Person": measure(s, (v) => newRows(v, personCircle(x))),
      };
      console.info(`Kreise ${n}: ${JSON.stringify(out)}`);
      expect(out.projects).toBe(n);
    });
  }
});
