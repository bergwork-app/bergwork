// Doppelte Pläne (bestand-martin, Fund 3): 0.1.19 legte für ein Projekt auf zwei Geräten (Florian PC und Laptop) je
// einen Plan an, bevor sie einander sahen. Die Aufgabe im zweiten Plan sah nur das Gerät, das sie angelegt hatte. Zwei
// Personen mit 0.1.20 am selben Mock-Mandanten; der 0.1.19-Laptop ist über sein Verhalten nachgestellt (zweiter Plan
// gleichen Titels, gleiche Buckets, eine Aufgabe darin). interne Notiz buckets-doppelt-0120

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { duplicatePlans, mergeDuplicatePlans } from "../domain/plan-dups";
import { bucketsOf } from "../domain/selectors";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";
const LAPTOP = "Vom Laptop (0.1.19)";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
afterAll(() => dumpRequests());

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  return { florian, martin };
}

const planOf = (h: H) => h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId!;
const tasksIn = (h: H, planId: string) => [...h.mock.tenant.tasks.values()].filter((x) => x.planId === planId);
const visible = (h: H, title: string) => h.store.getState().tasks.filter((t) => t.projectId === P && !t.deleted && t.title === title);
const deletes = (h: H, rx: RegExp) => h.mock.allRequests().filter((r) => r.method === "DELETE" && rx.test(r.path));

/** So hat 0.1.19 auf dem Laptop angelegt: zweiter Plan gleichen Titels mit eigenen Buckets und einer Aufgabe in „ToDo“ */
function secondPlanFrom0119(h: H): { planId: string; bucket: string } {
  const first = h.mock.tenant.plans.get(planOf(h))!;
  const planId = "plan-laptop";
  h.mock.tenant.plans.set(planId, { ...JSON.parse(JSON.stringify(first)), id: planId, _v: 1 });
  const names = bucketsOf(h.store.getState(), P).map((b) => b.name);
  names.forEach((name, i) => h.mock.tenant.buckets.set(`bkt-l${i}`, { id: `bkt-l${i}`, name, planId, orderHint: `8585${1000 + i}`, _v: 1 }));
  const bucket = `bkt-l${names.indexOf("ToDo")}`;
  h.mock.tenant.tasks.set("tsk-laptop", { id: "tsk-laptop", planId, bucketId: bucket, title: LAPTOP, percentComplete: 0, priority: 5, assignments: {}, appliedCategories: {}, orderHint: "8585", createdDateTime: new Date().toISOString(), _v: 1 });
  h.mock.tenant.details.set("tsk-laptop", { id: "tsk-laptop", description: "Notiz vom Laptop", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
  return { planId, bucket };
}

describe("Doppelte Pläne aus 0.1.19", () => {
  it("jede Aufgabe des zweiten Plans ist bei beiden Personen sichtbar, im gleichnamigen Status; Hinweis, nichts gelöscht", async () => {
    const { florian, martin } = await team();
    const { planId } = secondPlanFrom0119(florian);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      const [task] = visible(h, LAPTOP);
      expect(task, h === florian ? "Florian" : "Martin").toBeDefined();
      expect(bucketsOf(h.store.getState(), P).find((b) => b.id === task!.bucketId)!.name).toBe("ToDo");
      expect(task!.notes).toBe("Notiz vom Laptop");
      expect(duplicatePlans(h.store.getState(), P).map((d) => [d.id, d.live])).toEqual([[planId, 1]]);
      // Aufgaben des eigenen Plans bleiben (der Abgleich des ersten Plans hält die des zweiten nicht für gelöscht)
      expect(h.store.getState().tasks.filter((t) => t.projectId === P && !t.deleted).length).toBeGreaterThan(1);
    }
    expect(florian.mock.tenant.plans.has(planId)).toBe(true);
    expect(deletes(florian, /^\/planner\//)).toEqual([]);
    // Buckets entstehen durch den zweiten Plan keine
    expect(new Set(bucketsOf(florian.store.getState(), P).map((b) => b.name)).size).toBe(bucketsOf(florian.store.getState(), P).length);
  });

  it("Status einer Aufgabe im zweiten Plan ändern: Planner bekommt den gleichnamigen Bucket dieses Plans", async () => {
    const { florian } = await team();
    const { planId } = secondPlanFrom0119(florian);
    await florian.pull();
    const done = bucketsOf(florian.store.getState(), P).find((b) => b.kind === "done")!;
    await florian.change((d) => {
      const t = d.tasks.find((x) => x.title === LAPTOP)!;
      t.bucketId = done.id;
      t.completedAt = new Date().toISOString();
    });
    await flushAll(florian);
    const g = florian.mock.tenant.tasks.get("tsk-laptop")!;
    expect(g.planId).toBe(planId);
    expect(florian.mock.tenant.buckets.get(g.bucketId as string)!.name).toBe(done.name);
    expect(florian.mock.tenant.buckets.get(g.bucketId as string)!.planId).toBe(planId);
    expect(g.percentComplete).toBe(100);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Zusammenführen: Aufgabe wandert in den Plan aus projekt.json, leerer zweiter Plan gelöscht, Martin sieht sie einmal", async () => {
    let zeit = Date.now();
    const florian = await harness({ user: FLORIAN, now: () => zeit });
    const martin = await harness({ mock: florian.mock, user: MARTIN });
    const { planId } = secondPlanFrom0119(florian);
    await florian.pull();
    await martin.pull();
    await florian.change((d) => void mergeDuplicatePlans(d, P));
    zeit += 60_000;
    await florian.sync.flush();
    expect(florian.mock.tenant.plans.has(planId)).toBe(true);
    zeit += 5 * 60_000;
    await flushAll(florian);
    expect(florian.mock.tenant.plans.has(planId)).toBe(false);
    const moved = tasksIn(florian, planOf(florian)).filter((x) => x.title === LAPTOP);
    expect(moved).toHaveLength(1);
    expect(florian.mock.tenant.buckets.get(moved[0]!.bucketId as string)!.name).toBe("ToDo");
    expect(florian.mock.tenant.details.get(moved[0]!.id as string)?.description).toBe("Notiz vom Laptop");
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      expect(visible(h, LAPTOP)).toHaveLength(1);
      expect(duplicatePlans(h.store.getState(), P)).toEqual([]);
    }
    expect(florian.store.getState().sync.some((e) => e.text.includes(florian.mock.tenant.plans.get(planOf(florian))!.title as string))).toBe(true);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Rückgängig, bevor der Plan gelöscht ist: Plan bleibt, Aufgabe nicht verloren", async () => {
    const { florian } = await team();
    const { planId } = secondPlanFrom0119(florian);
    await florian.pull();
    // Zusammenführen, die Aufgaben gehen sofort, das Löschen des Plans wartet
    florian.store.mutate("Test", (d) => void mergeDuplicatePlans(d, P));
    await florian.sync.flush();
    expect(florian.sync.queue.ops.map((o) => o.kind)).toEqual(["plan.delete"]);
    florian.store.undo();
    await florian.sync.flush();
    expect(florian.sync.queue.ops.some((o) => o.kind === "plan.delete")).toBe(false);
    await flushAll(florian);
    expect(florian.mock.tenant.plans.has(planId)).toBe(true);
    expect(deletes(florian, /^\/planner\/plans\//)).toEqual([]);
    expect([...florian.mock.tenant.tasks.values()].filter((x) => x.title === LAPTOP)).toHaveLength(1);
    await florian.pull();
    expect(visible(florian, LAPTOP)).toHaveLength(1);
  });

  it("zweiter Plan nicht leer (Martin' 0.1.19 legt inzwischen dort an): wird nicht gelöscht, Aufgabe bleibt sichtbar", async () => {
    const { florian } = await team();
    const { planId, bucket } = secondPlanFrom0119(florian);
    await florian.pull();
    florian.store.mutate("Test", (d) => void mergeDuplicatePlans(d, P));
    await florian.sync.flush();
    florian.mock.tenant.tasks.set("tsk-spaet", { id: "tsk-spaet", planId, bucketId: bucket, title: "Später von 0.1.19", percentComplete: 0, priority: 5, assignments: {}, appliedCategories: {}, orderHint: "8586", createdDateTime: new Date().toISOString(), _v: 1 });
    florian.mock.tenant.details.set("tsk-spaet", { id: "tsk-spaet", description: "", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
    await flushAll(florian);
    expect(florian.mock.tenant.plans.has(planId)).toBe(true);
    expect(florian.mock.tenant.tasks.has("tsk-spaet")).toBe(true);
    expect(florian.store.getState().sync.some((e) => /noch 1 Aufgabe/.test(e.text))).toBe(true);
    await florian.pull();
    expect(visible(florian, "Später von 0.1.19")).toHaveLength(1);
    expect(visible(florian, LAPTOP)).toHaveLength(1);
  });

  it("ohne zweiten Plan: kein Hinweis, gleichnamiger Plan eines anderen Teams bzw. Projekts zählt nicht", async () => {
    const { florian } = await team();
    await florian.pull();
    expect(Object.keys(florian.store.getState().graph?.duplicatePlans ?? {})).toEqual([]);
  });
});

describe("Leere vor jedem Löschen prüfen", () => {
  async function zusammen() {
    let zeit = Date.now();
    const h = await harness({ now: () => zeit });
    const { planId, bucket } = secondPlanFrom0119(h);
    const task = { ...h.mock.tenant.tasks.get("tsk-laptop")!, id: "tsk-neu", title: "Nachtrag", planId, bucketId: bucket };
    await h.pull();
    await h.change((d) => void mergeDuplicatePlans(d, P));
    const op = h.sync.queue.ops.find((o) => o.kind === "plan.delete")!;
    op.nextAt = 0;
    await h.sync.flush();
    const weiter = (ms: number) => { zeit += ms; };
    return { h, planId, task, weiter };
  }

  it.each([true, false])("Zweitplan zweimal im Abstand von fünf Minuten leer, nach Neustart neue Aufgabe %s", async (neu) => {
    const { h, planId, task, weiter } = await zusammen();
    expect(h.mock.tenant.plans.has(planId)).toBe(true);
    await h.sync.queue.load();
    weiter(5 * 60_000 - 1);
    const op = h.sync.queue.ops.find((o) => o.kind === "plan.delete")!;
    op.nextAt = 0;
    await h.sync.flush();
    expect(deletes(h, /planner\/plans\//)).toEqual([]);
    if (neu) h.mock.tenant.tasks.set(task.id, task);
    weiter(1);
    await h.sync.flush();
    expect(h.mock.tenant.plans.has(planId)).toBe(neu);
    expect(h.mock.tenant.tasks.has(task.id)).toBe(neu);
    expect(deletes(h, /planner\/plans\//)).toHaveLength(neu ? 0 : 1);
    expect(h.sync.queue.size).toBe(0);
  });

  async function nachWartezeit() {
    const probe = await zusammen();
    probe.weiter(5 * 60_000);
    return probe;
  }

  it.each(["412", "zweite Seite", "Seite fehlt", "ungültige Antwort", "503"] as const)("Zweitplan, %s", async (fall) => {
    const { h, planId, task } = await nachWartezeit();
    const path = new RegExp(`/planner/plans/${planId}$`);
    const liste = new RegExp(`/planner/plans/${planId}/tasks$`);
    if (fall === "412" || fall === "503") {
      h.mock.inject({ method: "DELETE", path, status: Number(fall), when: () => {
        h.mock.tenant.tasks.set(task.id, task);
        return true;
      } });
    } else {
      h.mock.tenant.tasks.set(task.id, task);
      h.mock.inject({ method: "GET", path: liste, status: 200, body: fall === "ungültige Antwort" ? {} :
        { value: [], "@odata.nextLink": `https://graph.microsoft.com/v1.0/planner/plans/${planId}/tasks?$skip=0` } });
      if (fall === "Seite fehlt") h.mock.inject({ method: "GET", path: /tasks\?\$skip=0$/, status: 404 });
    }
    await h.sync.flush();
    if (fall === "503") await flushAll(h);
    expect(h.mock.tenant.plans.has(planId)).toBe(true);
    expect(h.mock.tenant.tasks.has(task.id)).toBe(true);
    expect(deletes(h, path).map((r) => r.status)).toEqual(fall === "412" || fall === "503" ? [Number(fall)] : []);
    if (fall !== "Seite fehlt" && fall !== "ungültige Antwort") expect(h.store.getState().sync.some((e) => /noch 1 Aufgabe/.test(e.text))).toBe(true);
  });

  it.each(["412", "ohne Plan", "404", "leer nach 412"])("Bucket, %s", async (fall) => {
    const h = await harness();
    const planId = planOf(h);
    const id = "bkt-probe";
    h.mock.tenant.buckets.set(id, { id, name: "Probe", planId, orderHint: "8585", _v: 1 });
    await h.pull();
    const path = new RegExp(`/planner/buckets/${id}$`);
    const liste = new RegExp(`/planner/plans/${planId}/tasks$`);
    if (fall === "404") h.mock.inject({ method: "GET", path: liste, status: 404 });
    // ohne Netz bleibt der Auftrag stehen; danach wie ein gespeicherter Auftrag einer älteren Fassung ohne planId
    else if (fall === "ohne Plan") h.mock.inject({ method: "GET", path: liste, status: 0, times: 20 });
    else h.mock.inject({ method: "DELETE", path, status: 412, when: () => {
      if (fall === "412") h.mock.tenant.tasks.set("neu", { id: "neu", title: "Nachtrag", bucketId: id, planId, _v: 1 });
      return true;
    } });
    const start = h.mock.allRequests().length;
    await h.change((s) => { s.buckets = s.buckets.filter((b) => b.graph?.id !== id); });
    if (fall === "ohne Plan") {
      const op = h.sync.queue.ops.find((o) => o.kind === "bucket.delete")!;
      delete op.data!.planId;
      h.mock.clearInjections();
      op.nextAt = 0;
      await h.sync.flush();
    }
    expect(h.mock.tenant.buckets.has(id)).toBe(fall !== "leer nach 412");
    if (fall === "412") expect(h.mock.tenant.tasks.has("neu")).toBe(true);
    if (fall.includes("412")) expect(h.mock.allRequests().slice(start).filter((r) => liste.test(r.path))).toHaveLength(2);
    expect(deletes(h, path).map((r) => r.status)).toEqual(fall === "412" ? [412] : fall === "leer nach 412" ? [412, 204] : []);
  });
});
