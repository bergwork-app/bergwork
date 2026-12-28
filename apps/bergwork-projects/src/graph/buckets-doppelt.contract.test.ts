// Doppelte Buckets (Rückmeldung 23.11.2026: Buckets erscheinen doppelt, möglicherweise durch den Beitritt eines zweiten
// Kontos). Ein Projekt ohne Buckets zeigt den Ablauf als Vorschau und legt ihn erst mit
// der ersten Aufgabe an. Zwei Personen bzw. Geräte am selben Mock-Mandanten, dazu Wiederholung, Neustart, offline,
// 429, Zeitüberschreitung, 412 und ein Kollege mit 0.1.19, der blind anlegt (interne Notiz buckets-doppelt-0120).

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { addTask } from "../domain/tasks";
import { bucketsOf } from "../domain/selectors";
import { bucketKey, duplicateBuckets, mergeDuplicateBuckets, resetMergedAway } from "../domain/bucket-dups";
import { FLOW_LOCK } from "./exec-planner";
import { dumpRequests, harness } from "./testing";
import { drivePath, putFile, b64 } from "./mock/store";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

afterAll(() => dumpRequests());
afterEach(() => {
  resetMergedAway();
  vi.useRealTimers();
});

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  return { florian, martin };
}

const planOf = (h: H) => h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId!;
/** Bucket-Namen des Plans in Planner (Reihenfolge nach orderHint) */
const plannerNames = (h: H) =>
  [...h.mock.tenant.buckets.values()]
    .filter((b) => b.planId === planOf(h))
    .sort((a, b) => (a.orderHint < b.orderHint ? -1 : 1))
    .map((b) => b.name as string);
const localNames = (h: H) => bucketsOf(h.store.getState(), P).map((b) => b.name);
const doubled = (names: string[]) => names.filter((n, i) => names.findIndex((m) => bucketKey(m) === bucketKey(n)) !== i);
const posts = (h: H, rx: RegExp) => h.mock.allRequests().filter((r) => r.method === "POST" && rx.test(r.path));
const newTask = (title: string) => (d: State) => void addTask(d, { projectId: P, title });

/** Projekt ohne Buckets und Aufgaben (wie ein frisches Ordner-Projekt oder eine leere Vorlage), auf beiden Geräten */
async function emptyProject(florian: H, martin?: H) {
  await florian.change((d) => {
    d.tasks = d.tasks.filter((t) => t.projectId !== P);
    d.buckets = d.buckets.filter((b) => b.projectId !== P);
  });
  await flushAll(florian);
  expect(plannerNames(florian)).toEqual([]);
  if (martin) {
    await martin.pull();
    expect(localNames(martin)).toEqual([]);
  }
}

describe("Buckets doppelt: Ursache – zwei Personen bzw. Geräte legen denselben Ablauf an", () => {
  it("Florian und Martin legen je eine Aufgabe an, Martin hat Florians Buckets noch nicht gelesen: jeder Bucket einmal", async () => {
    const { florian, martin } = await team();
    await emptyProject(florian, martin);
    await florian.change(newTask("Von Florian"));
    await flushAll(florian);
    const flow = plannerNames(florian);
    expect(flow.length).toBeGreaterThan(2);
    // Martin sieht noch die Vorschau (sein letzter Abgleich war vor Florians Aufgabe)
    expect(localNames(martin)).toEqual([]);
    await martin.change(newTask("Von Martin"));
    await flushAll(martin);
    // 0.1.19: Martin' App legte den ganzen Ablauf ein zweites Mal an (jeder Bucket doppelt, wie auf Florians Foto)
    expect(plannerNames(florian)).toEqual(flow);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      expect(localNames(h)).toEqual(flow);
      expect(h.store.getState().tasks.filter((t) => t.projectId === P && !t.deleted).map((t) => t.title).sort()).toEqual(["Von Florian", "Von Martin"]);
    }
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Abgleich liest fremde Buckets, während die eigenen noch nicht raus sind (offline): verknüpft statt daneben", async () => {
    const { florian, martin } = await team();
    await emptyProject(florian, martin);
    // Martin legt an, die Verbindung ist beim Anlegen weg
    martin.mock.inject({ method: "POST", path: /^\/planner\/buckets$/, status: 0 });
    await martin.change(newTask("Von Martin"));
    expect(martin.sync.queue.ops.some((o) => o.kind === "bucket.create")).toBe(true);
    await florian.change(newTask("Von Florian"));
    await flushAll(florian);
    const flow = plannerNames(florian);
    // nächster Abgleich bei Martin (eigene Neuanlage wartet noch): Florians Buckets sind dieselben Status
    await martin.pull();
    expect(doubled(localNames(martin))).toEqual([]);
    await flushAll(martin);
    expect(plannerNames(florian)).toEqual(flow);
    await martin.pull();
    expect(localNames(martin)).toEqual(flow);
    expect(bucketsOf(martin.store.getState(), P).every((b) => b.graph)).toBe(true);
  });

  it("Neustart, bevor der Stand gespeichert war (Planner hat die Buckets, das Gerät kennt ihre IDs nicht): nicht doppelt", async () => {
    const { florian } = await team();
    await emptyProject(florian);
    await florian.change(newTask("Vor dem Absturz"));
    await flushAll(florian);
    const flow = plannerNames(florian);
    // App beendet, nachdem die Warteschlange „erledigt“ gespeichert hatte, aber vor dem Speichern des Zustands
    florian.store.applyExternal((d) => {
      for (const b of d.buckets) if (b.projectId === P) delete b.graph;
    });
    await florian.sync.queue.clear();
    await florian.sync.login();
    await flushAll(florian);
    await florian.pull();
    expect(plannerNames(florian)).toEqual(flow);
    expect(localNames(florian)).toEqual(flow);
    expect(bucketsOf(florian.store.getState(), P).every((b) => b.graph)).toBe(true);
  });
});

describe("Buckets doppelt: Ordner-Projekt auf zwei Geräten geweckt", () => {
  it("Florian weckt es mit einer Aufgabe, Martin (hat das noch nicht gelesen) auch: ein Plan, jeder Bucket einmal", async () => {
    const { florian, martin } = await team();
    const fp = florian.store.getState().projects.find((p) => p.folderOnly && !p.archived)!;
    expect(martin.store.getState().projects.find((p) => p.id === fp.id)?.folderOnly).toBe(true);
    await florian.change((d) => void addTask(d, { projectId: fp.id, title: "Von Florian" }));
    await flushAll(florian);
    await martin.change((d) => void addTask(d, { projectId: fp.id, title: "Von Martin" }));
    await flushAll(martin);
    const plans = [...florian.mock.tenant.plans.values()].filter((x) => x.title === fp.name);
    expect(plans).toHaveLength(1);
    const names = [...florian.mock.tenant.buckets.values()].filter((b) => b.planId === plans[0]!.id).map((b) => b.name as string);
    expect(names.length).toBeGreaterThan(2);
    expect(doubled(names)).toEqual([]);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      expect(doubled(bucketsOf(h.store.getState(), fp.id).map((b) => b.name))).toEqual([]);
      expect(h.store.getState().tasks.filter((t) => t.projectId === fp.id && !t.deleted).map((t) => t.title).sort()).toEqual(["Von Florian", "Von Martin"]);
    }
  });
});

describe("Pläne doppelt: Projekt mit projekt.json, aber ohne Plan (Bestand aus 0.1.19)", () => {
  it("Florian setzt die Leitung (projekt.json, noch kein Plan), dann legen beide eine Aufgabe an: ein Plan, beide sehen beide Aufgaben", async () => {
    const { florian, martin } = await team();
    const fp = florian.store.getState().projects.find((p) => p.folderOnly && !p.archived)!;
    // Projektleitung setzen schreibt projekt.json: ab dann kein Ordner-Projekt mehr, aber noch ohne Plan
    await florian.change((d) => void (d.projects.find((p) => p.id === fp.id)!.ownerId = d.me));
    await flushAll(florian);
    await martin.pull();
    expect(martin.store.getState().projects.find((p) => p.id === fp.id)?.folderOnly).toBeFalsy();
    expect(martin.store.getState().projects.find((p) => p.id === fp.id)?.graph?.extra?.planId).toBeFalsy();
    await florian.change((d) => void addTask(d, { projectId: fp.id, title: "Von Florian" }));
    await flushAll(florian);
    // Martin hat Florians Plan noch nicht gelesen
    await martin.change((d) => void addTask(d, { projectId: fp.id, title: "Von Martin" }));
    await flushAll(martin);
    const title = florian.mock.tenant.plans.get(florian.store.getState().projects.find((p) => p.id === fp.id)!.graph!.extra!.planId!)!.title;
    expect([...florian.mock.tenant.plans.values()].filter((x) => x.title === title)).toHaveLength(1);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) expect(h.store.getState().tasks.filter((t) => t.projectId === fp.id && !t.deleted).map((t) => t.title).sort()).toEqual(["Von Florian", "Von Martin"]);
  });

  it("gleichnamiger Plan eines anderen Projekts wird nicht übernommen", async () => {
    const { florian } = await team();
    const fp = florian.store.getState().projects.find((p) => p.folderOnly && !p.archived)!;
    const other = florian.store.getState().projects.find((p) => p.graph?.extra?.planId && p.id !== fp.id)!;
    const otherPlan = florian.mock.tenant.plans.get(other.graph!.extra!.planId!)!;
    // anderes Projekt mit Plan gleichen Titels (z. B. umbenannt)
    otherPlan.title = fp.name;
    await florian.change((d) => void addTask(d, { projectId: fp.id, title: "Neu" }));
    await flushAll(florian);
    const mine = florian.store.getState().projects.find((p) => p.id === fp.id)!.graph!.extra!.planId;
    expect(mine).toBeTruthy();
    expect(mine).not.toBe(otherPlan.id);
  });
});

describe("Buckets doppelt: Anlegen ist idempotent (Fehlerfälle beim Senden)", () => {
  it.each([504, 503])("Zeitüberschreitung bzw. %i nach der Ausführung: Planner hat den Bucket angelegt, die Antwort ging verloren – Wiederholung legt nicht neu an", async (code) => {
    const { florian } = await team();
    await emptyProject(florian);
    florian.mock.inject({ method: "POST", path: /^\/planner\/buckets$/, status: code, after: true });
    await florian.change(newTask("Mit Zeitüberschreitung"));
    await flushAll(florian);
    const names = plannerNames(florian);
    expect(doubled(names)).toEqual([]);
    expect(names).toEqual(localNames(florian));
  });

  it("offline mitten im Anlegen (Antwort verloren): nach der Pause jeder Bucket einmal", async () => {
    const { florian } = await team();
    await emptyProject(florian);
    florian.mock.inject({ method: "POST", path: /^\/planner\/buckets$/, status: 0, after: true, times: 2 });
    await florian.change(newTask("Offline angelegt"));
    expect(florian.sync.queue.ops.some((o) => o.paused === "offline")).toBe(true);
    await flushAll(florian);
    expect(doubled(plannerNames(florian))).toEqual([]);
    expect(plannerNames(florian)).toEqual(localNames(florian));
  });

  it("429 beim Anlegen: später genau einmal", async () => {
    const { florian } = await team();
    await emptyProject(florian);
    florian.mock.inject({ method: "POST", path: /^\/planner\/buckets$/, status: 429, retryAfter: 0, times: 6 });
    await florian.change(newTask("Gedrosselt"));
    await flushAll(florian);
    expect(doubled(plannerNames(florian))).toEqual([]);
    expect(plannerNames(florian)).toEqual(localNames(florian));
  });

  it("Sperre: ein anderes Gerät legt gerade an – warten, danach dessen Buckets übernehmen", async () => {
    const { florian, martin } = await team();
    await emptyProject(florian, martin);
    const p = florian.store.getState().projects.find((x) => x.id === P)!;
    const drive = florian.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    const dir = drivePath(drive, p.graph!.extra!.folderId!, ".bergwork")!;
    // Florians Gerät hält die Sperre und hat zwei Buckets angelegt, als Martin' Gerät dran ist
    const lock = putFile(drive, dir.id, FLOW_LOCK, b64(JSON.stringify({ by: FLORIAN, at: new Date().toISOString() })), "application/json");
    await martin.change(newTask("Von Martin"));
    await flushAll(martin);
    expect(posts(martin, /^\/planner\/buckets$/)).toEqual([]);
    expect(martin.sync.queue.ops.some((o) => o.kind === "bucket.create")).toBe(true);
    const names = martin.store.getState().buckets.filter((b) => b.projectId === P).sort((a, b) => a.order - b.order).map((b) => b.name);
    for (const [i, name] of names.entries()) florian.mock.tenant.buckets.set(`bkt-f${i}`, { id: `bkt-f${i}`, name, planId: planOf(florian), orderHint: `8585${1000 + i}`, _v: 1 });
    drive.items.delete(lock.id);
    await flushAll(martin);
    expect(plannerNames(florian)).toEqual(names);
    expect(posts(martin, /^\/planner\/buckets$/)).toEqual([]);
  });

  /** Sperre eines anderen Geräts im Projektordner; `modified`: lastModifiedDateTime laut Server */
  const lockOf = (h: H, modified: number) => {
    const p = h.store.getState().projects.find((x) => x.id === P)!;
    const drive = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    const dir = drivePath(drive, p.graph!.extra!.folderId!, ".bergwork")!;
    const lock = putFile(drive, dir.id, FLOW_LOCK, b64(JSON.stringify({ by: MARTIN })), "application/json");
    lock.lastModifiedDateTime = new Date(modified).toISOString();
    return { drive, dir, lock };
  };
  const lockCalls = (h: H) => h.mock.allRequests().filter((r) => r.path.includes(FLOW_LOCK) || /^\/planner\/buckets$/.test(r.path)).map((r) => `${r.method} ${r.status}`);

  // #269: liegengeblieben heißt „dieses Gerät sieht dieselbe Fassung länger als 2 min“, nicht Serverzeit minus Geräteuhr
  it("Sperre liegengeblieben: nach 2 min eigener Beobachtung derselben Fassung übernommen; 412 beim Entfernen (anderes Gerät schneller): warten", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now());
    const { florian } = await team();
    await emptyProject(florian);
    const { drive, dir } = lockOf(florian, Date.now() - 10 * 60_000);
    florian.mock.inject({ method: "DELETE", path: new RegExp(FLOW_LOCK), status: 412 });
    await florian.change(newTask("Nach Absturz eines Kollegen"));
    await flushAll(florian);
    // erst beobachtet: gewartet, nichts entfernt, nichts angelegt
    expect(lockCalls(florian).slice(0, 2)).toEqual(["PUT 409", "GET 200"]);
    expect(lockCalls(florian)).not.toContain("DELETE 412");
    expect(posts(florian, /^\/planner\/buckets$/)).toEqual([]);
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await flushAll(florian);
    // dann 412 (anderes Gerät war schneller): gewartet; danach übernommen
    const calls = lockCalls(florian);
    expect(calls).toContain("DELETE 412");
    expect(calls.indexOf("POST 201")).toBeGreaterThan(calls.indexOf("DELETE 412"));
    expect(doubled(plannerNames(florian))).toEqual([]);
    expect(plannerNames(florian)).toEqual(localNames(florian));
    expect(drivePath(drive, dir.id, FLOW_LOCK)).toBeUndefined();
  });

  it("Geräteuhr 1 h vor dem Server: frische Sperre eines anderen Geräts gilt nicht als alt – nichts entfernt, nichts angelegt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now());
    const { florian } = await team();
    await emptyProject(florian);
    // Server: eben geschrieben; dieses Gerät geht eine Stunde vor → laut Geräteuhr „vor einer Stunde“
    const { drive, lock } = lockOf(florian, Date.now() - 60 * 60_000);
    await florian.change(newTask("Uhr geht vor"));
    await flushAll(florian);
    vi.setSystemTime(Date.now() + 60_000);
    await flushAll(florian);
    expect(lockCalls(florian).filter((c) => c.startsWith("DELETE"))).toEqual([]);
    expect(posts(florian, /^\/planner\/buckets$/)).toEqual([]);
    expect(drive.items.has(lock.id)).toBe(true);
  });

  it("Geräteuhr 1 h nach dem Server: liegengebliebene Sperre wird nach 2 min übernommen, nicht erst nach über einer Stunde", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now());
    const { florian } = await team();
    await emptyProject(florian);
    // Server: vor 10 min geschrieben; dieses Gerät geht eine Stunde nach → laut Geräteuhr „in 50 min“
    lockOf(florian, Date.now() + 50 * 60_000);
    await florian.change(newTask("Uhr geht nach"));
    await flushAll(florian);
    expect(posts(florian, /^\/planner\/buckets$/)).toEqual([]);
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await flushAll(florian);
    expect(lockCalls(florian)).toContain("DELETE 204");
    expect(doubled(plannerNames(florian))).toEqual([]);
    expect(plannerNames(florian)).toEqual(localNames(florian));
  });
});

describe("Buckets doppelt: Aufräumen bestehender Doppel (Kollege mit 0.1.19 hat blind angelegt)", () => {
  /** So legt 0.1.19 an: ohne vorher zu lesen, den ganzen Ablauf noch einmal, dazu eine Aufgabe im Doppel */
  async function oldColleague(florian: H) {
    await emptyProject(florian);
    await florian.change(newTask("Von Florian"));
    await flushAll(florian);
    const planId = planOf(florian);
    const names = plannerNames(florian);
    const martinId = [...florian.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === MARTIN.toLowerCase())!.id as string;
    names.forEach((name, i) => florian.mock.tenant.buckets.set(`bkt-alt${i}`, { id: `bkt-alt${i}`, name, planId, orderHint: `8585${1000 + i}5`, _v: 1 }));
    florian.mock.tenant.tasks.set("tsk-alt", { id: "tsk-alt", planId, bucketId: "bkt-alt1", title: "Von Martin (0.1.19)", percentComplete: 0, priority: 5, assignments: { [martinId]: { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" } }, appliedCategories: {}, orderHint: "8585", createdDateTime: new Date().toISOString(), _v: 1 });
    florian.mock.tenant.details.set("tsk-alt", { id: "tsk-alt", description: "", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
    await florian.pull();
    return names;
  }

  it("0.1.20 erkennt die Doppel; Zusammenführen: Aufgaben in den ersten, leere Doppel gelöscht, nichts verloren", async () => {
    const { florian } = await team();
    const names = await oldColleague(florian);
    expect(localNames(florian)).toHaveLength(names.length * 2);
    const dups = duplicateBuckets(florian.store.getState(), P);
    expect(dups.map((d) => d.keep.name)).toEqual(names);
    expect(dups.reduce((n, d) => n + d.tasks, 0)).toBe(1);
    // kein stilles Löschen: der Abgleich allein lässt die Doppel stehen
    await florian.pull();
    expect(plannerNames(florian)).toHaveLength(names.length * 2);
    await florian.change((d) => void mergeDuplicateBuckets(d, P));
    await flushAll(florian);
    expect(plannerNames(florian)).toEqual(names);
    expect(florian.mock.tenant.tasks.get("tsk-alt")).toBeDefined();
    await florian.pull();
    expect(localNames(florian)).toEqual(names);
    const moved = florian.store.getState().tasks.find((t) => t.graph?.id === "tsk-alt")!;
    expect(bucketsOf(florian.store.getState(), P).find((b) => b.id === moved.bucketId)!.name).toBe(names[1]);
    expect(florian.store.getState().tasks.filter((t) => t.projectId === P && !t.deleted)).toHaveLength(2);
  });

  it("Rückgängig nach dem Zusammenführen: die Doppel kommen in Planner wieder, die Aufgabe zurück hinein", async () => {
    const { florian } = await team();
    const names = await oldColleague(florian);
    await florian.change((d) => void mergeDuplicateBuckets(d, P));
    await flushAll(florian);
    expect(plannerNames(florian)).toEqual(names);
    florian.store.undo();
    await florian.sync.flush();
    await flushAll(florian);
    expect(plannerNames(florian)).toHaveLength(names.length * 2);
    const task = florian.mock.tenant.tasks.get("tsk-alt")!;
    const bucket = florian.mock.tenant.buckets.get(task.bucketId as string)!;
    expect(bucket.name).toBe(names[1]);
    await florian.pull();
    expect(localNames(florian)).toHaveLength(names.length * 2);
  });

  it("Doppel in Planner nicht leer (Aufgabe eines Kollegen, hier noch unbekannt): wird nicht gelöscht", async () => {
    const { florian } = await team();
    const names = await oldColleague(florian);
    // das Doppel von names[3], das gelöscht wird (welcher der beiden „der erste“ ist, sagt die Reihenfolge in Planner)
    const doomed = duplicateBuckets(florian.store.getState(), P).find((d) => d.keep.name === names[3])!.extra[0]!.graph!.id;
    // zusammengeführt, noch nicht gesendet – inzwischen legt der Kollege in diesem Doppel noch eine Aufgabe an
    florian.store.mutate("Test", (d) => void mergeDuplicateBuckets(d, P));
    const planId = planOf(florian);
    florian.mock.tenant.tasks.set("tsk-neu", { id: "tsk-neu", planId, bucketId: doomed, title: "Gerade eben", percentComplete: 0, priority: 5, assignments: {}, appliedCategories: {}, orderHint: "8586", createdDateTime: new Date().toISOString(), _v: 1 });
    florian.mock.tenant.details.set("tsk-neu", { id: "tsk-neu", description: "", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
    await florian.sync.flush();
    await flushAll(florian);
    expect(florian.mock.tenant.buckets.has(doomed)).toBe(true);
    expect(florian.mock.tenant.tasks.has("tsk-neu")).toBe(true);
    expect(plannerNames(florian)).toHaveLength(names.length + 1);
    await florian.pull();
    expect(florian.store.getState().tasks.some((t) => t.graph?.id === "tsk-neu" && !t.deleted)).toBe(true);
  });

  it("zwei lokale Buckets mit derselben Planner-ID (Abgleich und Neuanlage überkreuzt): einer bleibt, Aufgabe darin", async () => {
    const { florian } = await team();
    await emptyProject(florian);
    await florian.change(newTask("Eine"));
    await flushAll(florian);
    const flow = plannerNames(florian);
    const task = florian.store.getState().tasks.find((t) => t.projectId === P)!;
    const first = florian.store.getState().buckets.find((b) => b.id === task.bucketId)!;
    florian.store.applyExternal((d) => {
      d.buckets.push({ ...structuredClone(first), id: "b-zwilling", unconfirmed: true });
      d.tasks.find((t) => t.projectId === P)!.bucketId = "b-zwilling";
    });
    await florian.pull();
    expect(localNames(florian)).toEqual(flow);
    expect(florian.store.getState().tasks.find((t) => t.projectId === P)!.bucketId).toBe(first.id);
  });
});
