// Rückmeldung 23.11.2026 (eine neu angelegte und gestartete Aufgabe landete unter „Erledigt“), live mit
// Martin, beide 0.1.19: Martin' Gerät weckt ein Ordner-Projekt zuerst (eigener Plan, projekt.json), Florians Gerät hat
// das noch nicht gelesen und legt seine erste Aufgabe an. 0.1.19 legte dafür einen zweiten, gleichnamigen Plan an; der
// nächste Abgleich las Martin' projekt.json, nahm dessen Plan und markierte Florians zugewiesene, offene Aufgabe als „in
// Planner gelöscht“: Board mit denselben Spalten ohne Aufgabe, Projekt unter „Meine“ nicht mehr aktiv. Mit und ohne Play
// gleich – Play ist dafür nicht die Ursache (interne Notiz play-erledigt-0120).

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { ID } from "../domain/types";
import { addTask, setAssignees } from "../domain/tasks";
import { startActivity } from "../domain/time";
import { bucketsOf, personalGroup } from "../domain/selectors";
import { markStateCommitted } from "../domain/indexes";
import { createValidator } from "./mock/openapi";
import { createMockGraph } from "./mock/server";
import { harness, type Harness } from "./testing";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const drain = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

describe("Zwei Geräte wecken dasselbe Ordner-Projekt: Florians Aufgabe bleibt", () => {
  for (const play of [true, false])
    it(`Martin zuerst, Florian ohne vorherigen Abgleich, ${play ? "mit" : "ohne"} Play`, async () => {
      const base = createMockGraph({ validate: createValidator() });
      const florian = await harness({ mock: base, user: FLORIAN });
      markStateCommitted(florian.store.getState());
      florian.store.onStateChange((_p, next) => markStateCommitted(next));
      const martin = await harness({ mock: base, user: MARTIN });
      const p = florian.store.getState().projects.find((x) => x.folderOnly && !florian.store.getState().tasks.some((t) => t.projectId === x.id))!;

      await martin.change((d) => void addTask(d, { projectId: p.id, title: "Von Martin", assigneeIds: [d.me] }));
      await drain(martin);
      const plan = martin.store.getState().projects.find((x) => x.id === p.id)!.graph?.extra?.planId;
      expect(plan, "Martin hat den Plan angelegt").toBeTruthy();

      let id: ID = "";
      florian.store.mutate("Neue Aufgabe", (d) => void (id = addTask(d, { projectId: p.id, title: "Aufmaß" })));
      florian.store.mutate("Zuweisen", (d) => setAssignees(d, id, [d.me]));
      await drain(florian);
      if (play) {
        florian.store.mutate("Play", (d) => startActivity(d, p.id, id), { undoable: false });
        await drain(florian);
      }
      expect(personalGroup(florian.store.getState(), p.id)).toBe("active");

      for (let i = 0; i < 2; i += 1) {
        await florian.pull();
        await drain(florian);
        const s = florian.store.getState();
        const t = s.tasks.find((x) => x.id === id);
        expect(t && !t.deleted, `Abgleich ${i + 1}: Aufgabe bleibt`).toBe(true);
        expect(personalGroup(s, p.id), `Abgleich ${i + 1}: Projekt aktiv`).toBe("active");
        expect(s.projects.find((x) => x.id === p.id)!.graph?.extra?.planId, "ein Plan für beide").toBe(plan);
        // jede Spalte einmal, die Aufgabe steht in einer davon
        const names = bucketsOf(s, p.id).map((b) => b.name);
        expect(new Set(names).size, "keine doppelten Spalten").toBe(names.length);
        expect(bucketsOf(s, p.id).some((b) => b.id === t!.bucketId), "Aufgabe in einer Spalte des Boards").toBe(true);
      }
      // Martin sieht Florians Aufgabe im selben Plan
      await martin.pull();
      const tm = martin.store.getState().tasks.find((x) => x.title === "Aufmaß");
      expect(tm && !tm.deleted, "Martin sieht die Aufgabe").toBe(true);
      expect(base.violations ?? []).toEqual([]);
    });
});
