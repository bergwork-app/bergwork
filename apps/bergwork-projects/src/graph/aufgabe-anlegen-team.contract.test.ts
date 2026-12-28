// Vertragstest „Aufgabe anlegen in einem Schritt“ (Rückmeldung 24.11.2026: beim Anlegen einer Aufgabe aus einer Mail
// auch Zuständige und Bucket wählen). Zwei
// Personen am selben Mock: Florian (Konto Tobias), Martin (Konto Alex). Die Wahl im Fenster (domain/task-pick.ts) wird
// vor dem Anlegen neu gelesen; die Aufgabe steht sofort da und geht über die Warteschlange – auch offline, bei 412 und
// wenn ein Kollege den Ablauf eines leeren Projekts schon angelegt hat (nie doppelte Buckets).

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { ID, State } from "../domain/types";
import { addTask } from "../domain/tasks";
import { bucketsOf } from "../domain/selectors";
import { bucketKey, resetMergedAway } from "../domain/bucket-dups";
import { taskFromConversation } from "../domain/dnd";
import { aussenFreigeben } from "../domain/aussen";
import { bucketChoices, taskTarget } from "../domain/task-pick";
import { scopeTasks } from "../features/tasks/model";
import { dumpRequests, harness } from "./testing";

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
afterEach(() => resetMergedAway());

const personByMail = (s: State, email: string): ID => s.people.find((p) => p.email.toLowerCase() === email.toLowerCase())!.id;
const doubled = (names: string[]) => names.filter((n, i) => names.findIndex((m) => bucketKey(m) === bucketKey(n)) !== i);

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  for (const h of [florian, martin]) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(h);
  }
  return { florian, martin };
}

/** Martin wählt im Fenster: Bucket (nicht der Start), Zuständige; legt aus der Mail an, wie ui/projectPick.tsx */
async function create(h: H, messageGraphId: string, bucket: string | null, assignees: (s: State) => ID[], project = P) {
  const s = h.store.getState();
  const m = s.mails.find((x) => x.graph?.id === messageGraphId)!;
  let id: ID | null = null;
  await h.change((d) => {
    const target = taskTarget(d, project, bucket, assignees(d));
    id = taskFromConversation(d, m.conversationId, target, undefined, m.id);
    // wie das Fenster: gewählte Kollegen = Freigabe der Planner-Mail (ui/projectPick.tsx, domain/aussen.ts)
    if (id && (target.assigneeIds ?? []).some((a) => a !== d.me)) aussenFreigeben(id);
  });
  expect(id).toBeTruthy();
  return id!;
}

describe("Aufgabe anlegen mit Zuständigen und Bucket, zwei Personen", () => {
  it("Martin wählt Bucket und Florian+sich; sofort sichtbar, nach dem Abgleich bei beiden gleich", async () => {
    const { florian, martin } = await team();
    const incoming = florian.mock.receive(MARTIN, { subject: "Grenzstein Uferbogen", from: "erika.sommer@example.org", body: "Bitte prüfen." });
    await martin.pull();
    const c = bucketChoices(martin.store.getState(), P);
    const pick = c.list.find((_, i) => i !== c.start)!;
    const id = await create(martin, incoming.id, pick.key, (d) => [personByMail(d, FLORIAN), d.me]);
    // sofort sichtbar (vor dem Abgleich), im gewählten Bucket
    const local = martin.store.getState().tasks.find((t) => t.id === id)!;
    expect(scopeTasks(martin.store.getState(), "personal", null).map((t) => t.id)).toContain(id);
    expect(bucketsOf(martin.store.getState(), P).find((b) => b.id === local.bucketId)!.name).toBe(pick.name);
    await flushAll(martin);
    await florian.pull();
    const sf = florian.store.getState();
    const there = sf.tasks.find((t) => t.title === "Grenzstein Uferbogen")!;
    expect(there.assigneeIds.sort()).toEqual([sf.me, personByMail(sf, MARTIN)].sort());
    expect(bucketsOf(sf, P).find((b) => b.id === there.bucketId)!.name).toBe(pick.name);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("Ordner-Projekt ohne Plan und Buckets: Martin wählt eine Spalte des künftigen Ablaufs, Florian hat ihn inzwischen angelegt – ein Plan, jeder Bucket einmal", async () => {
    const { florian, martin } = await team();
    const fp = florian.store.getState().projects.find((p) => p.folderOnly && !p.archived)!;
    const incoming = florian.mock.receive(MARTIN, { subject: "Abmarkung Ordner-Projekt", from: "bauamt@example.org" });
    await martin.pull();
    // Martin' Fenster zeigt die Vorschau; vorher weckt Florian das Projekt mit einer Aufgabe (Plan und Ablauf in Planner)
    const c = bucketChoices(martin.store.getState(), fp.id);
    expect(c.preview).toBe(true);
    const pick = c.list.find((_, i) => i !== c.start)!;
    await florian.change((d) => void addTask(d, { projectId: fp.id, title: "Von Florian" }));
    await flushAll(florian);
    // Martin legt mit seiner (alten) Wahl an: feste IDs je Stelle, beim Übertragen gleichnamige verknüpft
    const id = await create(martin, incoming.id, pick.key, (d) => [d.me], fp.id);
    await flushAll(martin);
    const plans = [...florian.mock.tenant.plans.values()].filter((x) => x.title === fp.name);
    expect(plans).toHaveLength(1);
    const names = [...florian.mock.tenant.buckets.values()].filter((b) => b.planId === plans[0]!.id).map((b) => b.name as string);
    expect(names.length).toBeGreaterThan(2);
    expect(doubled(names)).toEqual([]);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) expect(doubled(bucketsOf(h.store.getState(), fp.id).map((b) => b.name))).toEqual([]);
    const sm = martin.store.getState();
    const t = sm.tasks.find((x) => x.id === id)!;
    expect(bucketsOf(sm, fp.id).find((b) => b.id === t.bucketId)!.name).toBe(pick.name);
    const sf = florian.store.getState();
    const there = sf.tasks.find((x) => x.title === "Abmarkung Ordner-Projekt")!;
    expect(bucketsOf(sf, fp.id).find((b) => b.id === there.bucketId)!.name).toBe(pick.name);
  }, 60_000);

  it("offline beim Anlegen: Aufgabe sofort da und in der Warteschlange, kommt danach an; 412 beim Notiztext: zusammengeführt", async () => {
    let offline = false;
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({
      mock: florian.mock,
      user: MARTIN,
      wrapFetch: (f) =>
        (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (offline && /\/planner\//.test(url)) throw new TypeError("Failed to fetch");
          return f(input, init);
        }) as typeof fetch,
    });
    for (const h of [florian, martin]) {
      await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
      await flushAll(h);
    }
    const incoming = florian.mock.receive(MARTIN, { subject: "Offline angelegt", from: "architekt@example.org", body: "Lageplan anbei." });
    await martin.pull();
    offline = true;
    const id = await create(martin, incoming.id, null, (d) => [personByMail(d, FLORIAN)]);
    await martin.sync.flush();
    expect(martin.store.getState().tasks.find((t) => t.id === id)).toBeTruthy();
    expect(martin.sync.queue.ops.some((o) => o.kind === "task.create")).toBe(true);
    offline = false;
    florian.mock.inject({ method: "PATCH", path: /\/details$/, status: 412 });
    await flushAll(martin);
    expect(martin.sync.queue.size).toBe(0);
    await florian.pull();
    const sf = florian.store.getState();
    const there = sf.tasks.find((t) => t.title === "Offline angelegt")!;
    expect(there.assigneeIds).toEqual([sf.me]);
    expect(there.notes).toContain("Lageplan anbei.");
  }, 60_000);
});
