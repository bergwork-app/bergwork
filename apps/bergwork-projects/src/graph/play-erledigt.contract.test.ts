// Rückmeldung 23.11.2026: eine neu angelegte und gestartete Aufgabe landete unter „Erledigt“ –
// der Play-Knopf verschiebt die Aufgabe nach „Erledigt“. Start der Stempeluhr (Projektzeile, Aufgabe, Kopfzeile) ändert
// weder den Status der Aufgabe noch rückt das Projekt nach „Erledigt“ – vor und nach dem Abgleich, bei Florian und
// Martin, auf dem zweiten Gerät.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { ID, State } from "../domain/types";
import { addTask } from "../domain/tasks";
import { pauseActivity, startActivity } from "../domain/time";
import { companyGroup, personalGroup } from "../domain/selectors";
import { updatePersonalSetup } from "../domain/onboarding";
import { harness, type Harness } from "./testing";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

type Groups = Record<ID, { personal: string; company: string }>;
const groups = (s: State): Groups => Object.fromEntries(s.projects.filter((p) => !p.archived).map((p) => [p.id, { personal: personalGroup(s, p.id), company: companyGroup(s, p) }]));
const taskState = (s: State, id: ID) => {
  const t = s.tasks.find((x) => x.id === id)!;
  return { bucketId: t.bucketId, completedAt: t.completedAt ?? null, deleted: !!t.deleted, assigneeIds: t.assigneeIds };
};

/** Nach dem Start: das Projekt mit laufender Zeit ist aktiv, alle anderen wie vorher */
function expectOnlyRunningChanged(before: Groups, after: Groups, running: ID, ctx: string) {
  for (const [id, g] of Object.entries(after)) {
    if (id === running) {
      expect(g.personal, `${ctx}: ${id} persönlich`).not.toBe("done");
      expect(g.company, `${ctx}: ${id} Unternehmen`).not.toBe("done");
      expect(g.personal, `${ctx}: ${id} persönlich`).toBe("active");
    } else expect(g, `${ctx}: ${id}`).toEqual(before[id]);
  }
}

type Way = "projektzeile" | "aufgabe" | "kopfzeile";
const WAYS: Way[] = ["projektzeile", "aufgabe", "kopfzeile"];

function play(d: State, way: Way, projectId: ID, taskId: ID) {
  if (way === "projektzeile") startActivity(d, projectId);
  else if (way === "aufgabe") startActivity(d, projectId, taskId);
  else {
    // Kopfzeile: setzt die zuletzt gemerkte Tätigkeit fort
    d.timerMemory = { projectId, taskId };
    startActivity(d, d.timerMemory.projectId, d.timerMemory.taskId);
  }
}

describe("Play verschiebt nichts nach „Erledigt“ (Beispieldaten)", () => {
  for (const way of WAYS)
    it(`${way}: jedes Projekt, neue Aufgabe ohne Zuständige, Status der Aufgabe bleibt`, () => {
      const base = seed();
      updatePersonalSetup(base, { timeTracking: true });
      for (const p of base.projects.filter((x) => !x.archived)) {
        const s = structuredClone(base) as State;
        const taskId = addTask(s, { projectId: p.id, title: "Neu von Florian" });
        const before = groups(s);
        const task = taskState(s, taskId);
        play(s, way, p.id, taskId);
        expectOnlyRunningChanged(before, groups(s), p.id, `${way} ${p.id} (vorher ${before[p.id]!.personal})`);
        expect(taskState(s, taskId)).toEqual(task);
        pauseActivity(s);
        expect(groups(s), `${way} ${p.id} nach Pause`).toEqual(before);
      }
    });
});

describe("Play verschiebt nichts nach „Erledigt“ (Abgleich, zwei Personen, zweites Gerät)", () => {
  for (const way of WAYS)
    it(`${way}: Florian legt eine Aufgabe an und startet; Abgleich hin und zurück`, async () => {
      const florian = await harness({ user: FLORIAN });
      const martin = await harness({ mock: florian.mock, user: MARTIN });
      await florian.change((d) => updatePersonalSetup(d, { timeTracking: true }));
      await flushAll(florian);
      const p = florian.store.getState().projects.find((x) => !x.archived)!;
      let taskId = "";
      await florian.change((d) => void (taskId = addTask(d, { projectId: p.id, title: "Neu von Florian" })));
      await flushAll(florian);
      const before = groups(florian.store.getState());
      const task = taskState(florian.store.getState(), taskId);
      const beforeM = groups(martin.store.getState());
      await florian.change((d) => play(d, way, p.id, taskId));
      await flushAll(florian);
      expectOnlyRunningChanged(before, groups(florian.store.getState()), p.id, `${way} sofort`);
      for (let i = 0; i < 2; i += 1) {
        await florian.pull();
        await flushAll(florian);
      }
      const s = florian.store.getState();
      const t = s.tasks.find((x) => x.title === "Neu von Florian")!;
      expect({ ...taskState(s, t.id) }, `${way} Aufgabe nach Abgleich`).toMatchObject({ bucketId: task.bucketId, completedAt: null, deleted: false });
      expectOnlyRunningChanged(before, groups(s), p.id, `${way} nach Abgleich`);
      // Martin: Florians laufende Zeit ändert an seiner Liste nichts
      await martin.pull();
      await flushAll(martin);
      const afterM = groups(martin.store.getState());
      for (const [id, g] of Object.entries(afterM)) if (beforeM[id]) expect(g.personal === "done" && beforeM[id]!.personal !== "done", `${way} Martin ${id}`).toBe(false);
      // Florians zweites Gerät
      const florian2 = await harness({ mock: florian.mock, user: FLORIAN });
      await flushAll(florian2);
      const s2 = florian2.store.getState();
      const t2 = s2.tasks.find((x) => x.title === "Neu von Florian");
      expect(t2 && !t2.completedAt, `${way} zweites Gerät: Aufgabe offen`).toBe(true);
      expect(florian.mock.violations ?? []).toEqual([]);
    });
});
