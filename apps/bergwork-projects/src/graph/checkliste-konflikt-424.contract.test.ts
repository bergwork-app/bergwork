// #424 Fund 7: Planner-Checkliste. Ändert jemand nur die Beschreibung (die Fassung der Details ändert sich), darf das
// Abhaken eines Punkts hier keinen Konflikt „Checkliste“ melden und muss in Planner ankommen. Ändert jemand dort die
// Checkliste selbst, bleibt es ein Konflikt.
import { describe, expect, it } from "vitest";
import type { State, Task } from "../domain/types";
import { dumpableKv } from "./bestand-fixture";
import { harness, type Harness } from "./testing";

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const T = "t-424";
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const aufgabe = (h: Harness): Task => h.store.getState().tasks.find((t) => t.id === T)!;
const details = (h: Harness) => h.mock.tenant.details.get(aufgabe(h).graph!.id) as G;
const punkte = (h: Harness) => Object.values((details(h).checklist ?? {}) as Record<string, G>).filter(Boolean).map((p) => `${p.title}:${p.isChecked}`).sort();

async function start() {
  const h = await harness({ kv: dumpableKv({}) });
  await h.change((d: State) => {
    const vorlage = d.tasks.find((t) => t.graph?.id && !t.graph.extra?.todoListId && !t.deleted)!;
    d.tasks.push({ ...structuredClone(vorlage), id: T, title: "Checkliste 424", graph: undefined, notes: "Start", assigneeIds: [], completedAt: undefined, checklist: [{ id: "cl-424a", text: "Erster Punkt", done: false }, { id: "cl-424b", text: "Zweiter Punkt", done: false }, { id: "cl-424c", text: "Dritter Punkt", done: false }] });
  });
  await abarbeiten(h);
  await h.pull();
  await abarbeiten(h);
  expect(punkte(h)).toEqual(["Dritter Punkt:false", "Erster Punkt:false", "Zweiter Punkt:false"]);
  return h;
}
const dortGeaendert = (h: Harness, fn: (d: G) => void) => {
  const d = details(h);
  fn(d);
  d._v = ((d._v as number | undefined) ?? 1) + 1;
};
const abhaken = (h: Harness, text: string) => h.change((d: State) => {
  const c = d.tasks.find((t) => t.id === T)!.checklist.find((x) => x.text === text)!;
  c.done = true;
});

describe("Checkliste nach einer Änderung an einem anderen Detailfeld", () => {
  it("Beschreibung dort geändert, hier ein Punkt abgehakt: kein Konflikt, der Haken steht in Planner", async () => {
    const h = await start();
    dortGeaendert(h, (d) => void (d.description = "Start, ergänzt vom Kollegen"));
    await abhaken(h, "Zweiter Punkt");
    await abarbeiten(h);
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
    expect(punkte(h)).toEqual(["Dritter Punkt:false", "Erster Punkt:false", "Zweiter Punkt:true"]);
    expect(details(h).description).toBe("Start, ergänzt vom Kollegen");
  });

  it("Gegenprobe: derselbe Punkt dort anders geändert: bleibt ein Konflikt", async () => {
    const h = await start();
    dortGeaendert(h, (d) => {
      const p = Object.values(d.checklist as Record<string, G>).find((x) => x?.title === "Zweiter Punkt")!;
      p.title = "Zweiter Punkt, umbenannt";
    });
    await abhaken(h, "Zweiter Punkt");
    await abarbeiten(h);
    expect(aufgabe(h).graph?.conflict).toBeTruthy();
  });
});
