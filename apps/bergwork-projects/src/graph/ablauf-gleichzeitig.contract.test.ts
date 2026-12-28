// Erster Ablauf gleichzeitig auf zwei Geräten (Büro-Tag BT04 „Bucket doppelt“, Rückmeldung 24.11.2026): beide Geräte
// haben die erste Aufgabe eines Projekts ohne Buckets angelegt und senden im selben Moment – beide lesen den Plan, bevor
// eines anlegt. Die Sperre im Projektordner (graph/exec.ts `lockFlow`) muss das verhindern, auch solange ein Gerät den
// Projektordner noch nicht kennt (interne Notiz buckets-doppelt-0120).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { addTask } from "../domain/tasks";
import { bucketKey } from "../domain/bucket-dups";
import { bucketsOf } from "../domain/selectors";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
afterAll(() => dumpRequests());

const planOf = (h: H) => h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId!;
const plannerNames = (h: H) => [...h.mock.tenant.buckets.values()].filter((b) => b.planId === planOf(h)).map((b) => b.name as string);
const doubled = (names: string[]) => names.filter((n, i) => names.findIndex((m) => bucketKey(m) === bucketKey(n)) !== i);
const newTask = (title: string) => (d: State) => void addTask(d, { projectId: P, title });

async function team() {
  const florian = await harness({ user: mail("u-tobias") });
  const martin = await harness({ mock: florian.mock, user: mail("u-alex") });
  await florian.change((d) => {
    d.tasks = d.tasks.filter((t) => t.projectId !== P);
    d.buckets = d.buckets.filter((b) => b.projectId !== P);
  });
  await flushAll(florian);
  await martin.pull();
  expect(plannerNames(florian)).toEqual([]);
  return { florian, martin };
}

/** Beide legen ihre erste Aufgabe an und senden gleichzeitig (keiner hat die Buckets des anderen gelesen) */
async function together(florian: H, martin: H) {
  await Promise.all([florian.change(newTask("Von Florian")), martin.change(newTask("Von Martin"))]);
  await Promise.all([flushAll(florian), flushAll(martin)]);
  // wer auf den Projektordner wartet, kennt ihn nach dem nächsten Abgleich
  await Promise.all([florian.pull(), martin.pull()]);
  await Promise.all([flushAll(florian), flushAll(martin)]);
  for (const h of [florian, martin]) expect(h.sync.queue.ops.filter((o) => o.kind === "bucket.create")).toEqual([]);
}

describe("Erster Ablauf gleichzeitig auf zwei Geräten", () => {
  it("Projektordner auf beiden bekannt: jeder Bucket einmal in Planner", async () => {
    const { florian, martin } = await team();
    await together(florian, martin);
    expect(plannerNames(florian).length).toBeGreaterThan(2);
    expect(doubled(plannerNames(florian))).toEqual([]);
  });

  it("Projektordner auf einem Gerät noch unbekannt: jeder Bucket einmal in Planner", async () => {
    const { florian, martin } = await team();
    // Martin' Gerät kennt den Projektordner noch nicht (z. B. Ordner-Projekt, Ort noch nicht gelesen)
    martin.store.applyExternal((d) => {
      const extra = d.projects.find((p) => p.id === P)!.graph!.extra!;
      delete extra.folderId;
      delete extra.driveId;
    });
    await together(florian, martin);
    expect(plannerNames(florian).length).toBeGreaterThan(2);
    expect(doubled(plannerNames(florian))).toEqual([]);
  });

  it("Projektordner auf beiden unbekannt: zuerst warten (nichts angelegt), nach der Frist wie ohne Sperre", async () => {
    const { florian, martin } = await team();
    for (const h of [florian, martin])
      h.store.applyExternal((d) => {
        const extra = d.projects.find((p) => p.id === P)!.graph!.extra!;
        delete extra.folderId;
        delete extra.driveId;
      });
    await Promise.all([florian.change(newTask("Von Florian")), martin.change(newTask("Von Martin"))]);
    await Promise.all([flushAll(florian), flushAll(martin)]);
    // beide warten auf den Projektordner: nichts in Planner, Aufträge warten
    expect(plannerNames(florian)).toEqual([]);
    expect(florian.sync.queue.ops.some((o) => o.kind === "bucket.create")).toBe(true);
    // Ordner bleibt unbekannt (älter als FLOW_LOCK_STALE_MS): nacheinander frisch lesen – jeder Bucket einmal
    for (const h of [florian, martin]) for (const o of h.sync.queue.ops) o.createdAt -= 3 * 60_000;
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    expect(plannerNames(florian).length).toBeGreaterThan(2);
    expect(doubled(plannerNames(florian))).toEqual([]);
  });

  it("Ordner-Projekt ohne Plan, zwei Geräte derselben Person wecken es gleichzeitig: ein Plan, jeder Bucket einmal", async () => {
    // Büro-Tag BT04 (0c892fae7, „Florian (Laptop)“: alle sechs Buckets doppelt): project.plan suchte per Titel und legte
    // ohne Sperre an – beide Geräte fanden keinen Plan, legten je einen an und darin je den ganzen Ablauf
    const pc = await harness({ user: mail("u-tobias") });
    const lap = await harness({ mock: pc.mock, user: mail("u-tobias") });
    const fp = pc.store.getState().projects.find((p) => p.folderOnly && !p.archived)!;
    expect(lap.store.getState().projects.find((p) => p.id === fp.id)?.folderOnly).toBe(true);
    await Promise.all([pc.change((d) => void addTask(d, { projectId: fp.id, title: "Vom PC" })), lap.change((d) => void addTask(d, { projectId: fp.id, title: "Vom Laptop" }))]);
    await Promise.all([flushAll(pc), flushAll(lap)]);
    await Promise.all([pc.pull(), lap.pull()]);
    await Promise.all([flushAll(pc), flushAll(lap)]);
    const plans = [...pc.mock.tenant.plans.values()].filter((x) => x.title === fp.name);
    expect(plans).toHaveLength(1);
    const names = [...pc.mock.tenant.buckets.values()].filter((b) => b.planId === plans[0]!.id).map((b) => b.name as string);
    expect(names.length).toBeGreaterThan(2);
    expect(doubled(names)).toEqual([]);
    for (const h of [pc, lap]) expect(doubled(bucketsOf(h.store.getState(), fp.id).map((b) => b.name))).toEqual([]);
  });
});
