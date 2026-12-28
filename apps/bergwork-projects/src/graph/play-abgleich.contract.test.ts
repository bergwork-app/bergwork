// Rückmeldung: eine neu angelegte und gestartete Aufgabe landete unter „Erledigt“ – der Play-Knopf verschiebt die Aufgabe nach „Erledigt“. Neue Aufgabe im Board, gleich danach Play, während
// ein Abgleich läuft und Planner verzögert antwortet. Die Aufgabe bleibt, das Projekt kippt nie nach „Erledigt“ bzw.
// „Nichts offen“ – bei Florian, auf seinem zweiten Gerät (Planner `createdBy` statt lokalem Verlauf) und bei Martin.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { ID, State } from "../domain/types";
import { addTask } from "../domain/tasks";
import { pauseActivity, startActivity } from "../domain/time";
import { personalGroup } from "../domain/selectors";
import { createValidator } from "./mock/openapi";
import { createMockGraph, type MockGraph } from "./mock/server";
import { harness, type Harness } from "./testing";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

/** Mock, dessen Planner-Antwort (Aufgaben eines Plans im $batch) an einer Schranke wartet: Planner antwortet verzögert mit dem Stand von vorher */
function slowPlanner(mock: MockGraph) {
  let release: (() => void) | null = null;
  let reached: (() => void) | null = null;
  let gate: Promise<void> | null = null;
  let hit: Promise<void> = Promise.resolve();
  const isPlannerRead = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/\$batch/.test(url) || (init?.method ?? "GET") !== "POST") return false;
    const body = typeof init?.body === "string" ? init.body : "";
    return /\/planner\/plans\/[^"]+\/tasks/.test(body);
  };
  const gated: MockGraph = {
    ...mock,
    // Planner liest jetzt (alter Stand), die Antwort kommt erst, wenn die Schranke aufgeht
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const held = gate && (await isPlannerRead(input, init)) ? gate : null;
      const res = await mock.fetch(input, init);
      if (held) {
        reached?.();
        await held;
      }
      return res;
    }) as typeof fetch,
  };
  return {
    mock: gated,
    /** Schranke schließen; `reached` erfüllt sich, sobald ein Abgleich an ihr wartet */
    hold() {
      gate = new Promise<void>((r) => (release = r));
      hit = new Promise<void>((r) => (reached = r));
      return hit;
    },
    open() {
      const r = release;
      gate = null;
      release = null;
      r?.();
    },
  };
}

const groupOf = (h: Harness, projectId: ID) => personalGroup(h.store.getState(), projectId);
const taskOf = (s: State, title: string) => s.tasks.find((t) => t.title === title);

describe("Neue Aufgabe + Play während eines Abgleichs mit verzögertem Planner", () => {
  for (const play of [true, false])
    it(`Aufgabe bleibt, Projekt nie „Nichts offen“ (${play ? "mit" : "ohne"} Play); zweites Gerät und Martin`, async () => {
      const base = createMockGraph({ validate: createValidator() });
      const slow = slowPlanner(base);
      const florian = await harness({ mock: slow.mock, user: FLORIAN });
      const martin = await harness({ mock: base, user: MARTIN });
      // beide im Team aller Projekte mit Plan; Florians eigene Aufgaben dort erledigt (wie 26182: „Erledigt“)
      const planned = new Set(florian.store.getState().tasks.filter((t) => t.graph?.extra?.planId).map((t) => t.projectId));
      const meM = martin.store.getState().me;
      await florian.change((d) => {
        for (const pr of d.projects) if (planned.has(pr.id)) for (const who of [d.me, meM]) if (!pr.memberIds.includes(who)) pr.memberIds.push(who);
        for (const t of d.tasks) if (planned.has(t.projectId) && t.assigneeIds.includes(d.me) && !t.completedAt) t.completedAt = new Date().toISOString();
      });
      await flushAll(florian);
      await martin.pull();
      await flushAll(martin);
      // am liebsten wie 26182 („Nichts offen“), sonst eines ohne Beteiligung, sonst das erste mit Plan
      const candidates = florian.store.getState().projects.filter((x) => planned.has(x.id));
      const p = candidates.find((x) => groupOf(florian, x.id) === "done") ?? candidates.find((x) => groupOf(florian, x.id) === "none") ?? candidates[0]!;
      expect(p, "Projekt mit Plan").toBeTruthy();
      const groupMartin = groupOf(martin, p.id);
      const title = `Neu von Florian ${play}`;

      // Abgleich läuft und hängt an Planner
      const reached = slow.hold();
      const pulling = florian.sync.syncNow();
      await reached;
      // jetzt: Aufgabe im Board anlegen (ohne Zuständige), übertragen, gleich danach Play
      let taskId = "";
      florian.store.mutate("Aufgabe", (d) => void (taskId = addTask(d, { projectId: p.id, title })));
      await florian.sync.flush();
      expect(taskOf(florian.store.getState(), title)?.graph?.id, "in Planner angelegt").toBeTruthy();
      if (play) {
        florian.store.mutate("Play", (d) => startActivity(d, p.id, taskId), { undoable: false });
        await florian.sync.flush();
      }
      expect(groupOf(florian, p.id)).toBe("active");
      // Planner antwortet (mit dem Stand von vor dem Anlegen)
      slow.open();
      await pulling;
      const t = taskOf(florian.store.getState(), title);
      expect(t && !t.deleted, "Aufgabe bleibt nach dem verspäteten Abgleich").toBe(true);
      expect(groupOf(florian, p.id), "nach dem verspäteten Abgleich").toBe("active");
      if (play) {
        florian.store.mutate("Pause", (d) => pauseActivity(d), { undoable: false });
        await flushAll(florian);
      }
      // eigene offene Aufgabe ohne Zuständige: weiter aktiv, auch nach zwei weiteren Abgleichen
      for (let i = 0; i < 2; i += 1) {
        await florian.pull();
        await flushAll(florian);
        expect(taskOf(florian.store.getState(), title)?.deleted, `Abgleich ${i + 2}`).toBeFalsy();
        expect(groupOf(florian, p.id), `Abgleich ${i + 2}`).toBe("active");
      }
      // Florians zweites Gerät: kennt den lokalen Verlauf nicht, „selbst angelegt“ kommt aus Planner `createdBy`
      const florian2 = await harness({ mock: base, user: FLORIAN });
      await flushAll(florian2);
      const t2 = taskOf(florian2.store.getState(), title);
      expect(t2?.createdBy, "createdBy aus Planner").toBe(florian2.store.getState().me);
      expect(groupOf(florian2, p.id), "zweites Gerät").toBe("active");
      // Martin: Florians Aufgabe ohne Zuständige ist nicht seine; seine Gruppe bleibt
      await martin.pull();
      await flushAll(martin);
      expect(taskOf(martin.store.getState(), title)?.createdBy, "Martin kennt den Ersteller").toBe(florian.store.getState().me);
      expect(groupOf(martin, p.id), "Martin").toBe(groupMartin);
      expect(base.violations ?? []).toEqual([]);
    });
});
