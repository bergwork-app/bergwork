// Protokolle von Florian und Martin vom 23.11.2026 (Rückmeldung 24.11.: Play-Ursache aus dem Protokoll): im Büro
// dauerte jeder Abgleich 35–230 s, die Abgleiche folgten fast lückenlos. Florian legte an, wies zu und drückte Play in
// wenigen Sekunden – das fiel fast immer kurz vor eine Übernahme. Planner listet Neues verzögert (eventual consistency):
// eine Aufgabe bzw. ein Bucket, deren Anlage schon vor dem Lesen fertig war, fehlte in der Liste und galt als „in Planner
// gelöscht“. Seit 0.1.22 gilt nur als gelöscht, was schon einmal gelesen wurde oder unbestätigt älter als die Schonfrist
// ist (`GraphRef.createdHere`, graph/map.ts `UNCONFIRMED_GRACE_MS`). Dazu: eine fremde projekt.json (Kollege mit 0.1.19)
// hängt den Plan eines Projekts mit eigener, noch ausstehender Änderung nicht um.

import { afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import type { ID, State } from "../domain/types";
import { addTask, setAssignees } from "../domain/tasks";
import { startActivity } from "../domain/time";
import { bucketsOf, personalGroup } from "../domain/selectors";
import { markStateCommitted } from "../domain/indexes";
import { onAppLog } from "../platform/applog";
import { UNCONFIRMED_GRACE_MS } from "./map";
import { harness, type Harness } from "./testing";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

afterEach(() => vi.useRealTimers());

/** Wie der echte Store: jeder Stand gilt als übernommen (Indexe und gemerkte Kennzahlen aktiv) */
function committedStore(h: Harness) {
  markStateCommitted(h.store.getState());
  h.store.onStateChange((_p, next) => markStateCommitted(next));
}

/** Änderungen übernehmen (wie die App 400 ms nach der Änderung) und die Warteschlange abarbeiten */
const drain = async (h: Harness) => {
  await h.sync.flush();
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

/** Unberührtes Ordner-Projekt ohne Aufgaben (wie Rückmeldung: neu angelegt, zugewiesen, Play) */
const untouched = (s: State) => s.projects.find((x) => x.folderOnly && !s.tasks.some((t) => t.projectId === x.id))!;

async function newTask(h: Harness, projectId: ID, title: string): Promise<ID> {
  let id: ID = "";
  h.store.mutate("Neue Aufgabe", (d) => void (id = addTask(d, { projectId, title })));
  h.store.mutate("Zuweisen", (d) => setAssignees(d, id, [d.me]));
  await drain(h);
  return id;
}

const bearer = (h: Harness, mail: string) => {
  const token = h.mock.issueToken(mail);
  return `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`;
};

describe("Planner listet Neues verzögert: eben Angelegtes bleibt", () => {
  it("neue Aufgabe fehlt zwei Abgleiche lang in Planner: sie bleibt, das Projekt bleibt aktiv, danach bestätigt", async () => {
    const h = await harness({ user: FLORIAN });
    committedStore(h);
    const p = untouched(h.store.getState());
    h.mock.lagLists(true);
    const id = await newTask(h, p.id, "Aufmaß");
    const created = h.store.getState().tasks.find((t) => t.id === id)!;
    expect(created.graph?.id, "in Planner angelegt").toBeTruthy();
    expect(created.graph?.createdHere, "noch von keinem Lesen bestätigt").toBeTruthy();
    expect(bucketsOf(h.store.getState(), p.id).every((b) => b.graph?.createdHere), "Buckets ebenso").toBe(true);
    h.store.mutate("Play", (d) => startActivity(d, p.id, id), { undoable: false });
    await drain(h);

    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    for (let i = 0; i < 2; i += 1) {
      await h.pull();
      await drain(h);
      const s = h.store.getState();
      const t = s.tasks.find((x) => x.id === id);
      expect(t && !t.deleted, `Abgleich ${i + 1}: Aufgabe bleibt`).toBe(true);
      expect(personalGroup(s, p.id), `Abgleich ${i + 1}: Projekt aktiv`).toBe("active");
      expect(bucketsOf(s, p.id).some((b) => b.id === t!.bucketId), `Abgleich ${i + 1}: Spalte der Aufgabe bleibt`).toBe(true);
    }
    off();
    // Protokoll: je Plan, was behalten wurde – ohne Namen
    expect(lines.some((l) => /\[abgleich\] Plan #[0-9a-f]{6} \(Projekt #[0-9a-f]{6}\): 0 Aufgaben, 0 Buckets als gelöscht markiert; 1 Aufgaben, \d+ Buckets angelegt, aber noch nicht gelistet \(behalten\)/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain("Aufmaß");

    // Planner hat nachgezogen: das erste Lesen, das sie liefert, bestätigt sie
    h.mock.lagLists(false);
    h.mock.settle();
    await h.pull();
    const s = h.store.getState();
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.deleted).toBeUndefined();
    expect(t.graph?.createdHere, "bestätigt").toBeUndefined();
    expect(bucketsOf(s, p.id).some((b) => b.graph?.createdHere), "Buckets bestätigt").toBe(false);
    expect(personalGroup(s, p.id)).toBe("active");
    expect(h.mock.violations ?? []).toEqual([]);
  });

  it("nie gelistet und älter als die Schonfrist: gilt als in Planner gelöscht", async () => {
    const h = await harness({ user: FLORIAN });
    const p = untouched(h.store.getState());
    h.mock.lagLists(true);
    const id = await newTask(h, p.id, "Grenzpunkte");
    await h.pull();
    expect(h.store.getState().tasks.find((x) => x.id === id)!.deleted).toBeUndefined();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + UNCONFIRMED_GRACE_MS + 60_000);
    await h.pull();
    expect(h.store.getState().tasks.find((x) => x.id === id)!.deleted, "nach der Schonfrist gelöscht").toBe(true);
  });

  it("schon einmal gelesen und dann in Planner gelöscht: gleich beim nächsten Abgleich als gelöscht markiert", async () => {
    const h = await harness({ user: FLORIAN });
    const p = untouched(h.store.getState());
    const id = await newTask(h, p.id, "Absteckung");
    await h.pull();
    const t = h.store.getState().tasks.find((x) => x.id === id)!;
    expect(t.graph?.createdHere, "gelesen = bestätigt").toBeUndefined();
    const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/planner/tasks/${t.graph!.id}`, { method: "DELETE", headers: { authorization: bearer(h, FLORIAN), "if-match": "*" } });
    expect(res.status).toBe(204);
    await h.pull();
    expect(h.store.getState().tasks.find((x) => x.id === id)!.deleted).toBe(true);
  });
});

describe("To Do listet Neues verzögert: eben Angelegtes bleibt", () => {
  it("neue To-Do-Aufgabe fehlt zwei Abgleiche lang: sie bleibt, danach bestätigt", async () => {
    const h = await harness({ kind: "personal" });
    const p = h.store.getState().projects.find((x) => x.id === "p-sonnenhain")!;
    const bucket = h.store.getState().buckets.find((b) => b.projectId === p.id && b.isDefault)!;
    h.mock.lagLists(true);
    await h.change((d) => void d.tasks.push({ id: "t-neu", projectId: p.id, bucketId: bucket.id, title: "Grenzsteine suchen", notes: "", assigneeIds: [d.me], color: "default", order: 99, checklist: [], createdAt: new Date().toISOString() }));
    expect(h.store.getState().tasks.find((x) => x.id === "t-neu")!.graph?.createdHere).toBeTruthy();
    for (let i = 0; i < 2; i += 1) {
      await h.pull();
      const t = h.store.getState().tasks.find((x) => x.id === "t-neu");
      expect(t && !t.deleted, `Abgleich ${i + 1}: Aufgabe bleibt`).toBe(true);
    }
    h.mock.lagLists(false);
    h.mock.settle();
    await h.pull();
    const t = h.store.getState().tasks.find((x) => x.id === "t-neu")!;
    expect(t.deleted).toBeUndefined();
    expect(t.graph?.createdHere).toBeUndefined();
  });
});

describe("Fremde projekt.json hängt den Plan bei eigener ausstehender Änderung nicht um", () => {
  for (const variant of ["anderer Plan", "kein Plan"] as const)
    it(`Kollege mit 0.1.19 schreibt projekt.json mit ${variant}`, async () => {
      const florian = await harness({ user: FLORIAN });
      committedStore(florian);
      const p = untouched(florian.store.getState());
      const id = await newTask(florian, p.id, "Aufmaß");
      const before = florian.store.getState().projects.find((x) => x.id === p.id)!;
      const own = before.graph?.extra?.planId;
      expect(own, "eigener Plan").toBeTruthy();
      const { driveId, folderId } = before.graph!.extra!;
      const doc = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json:/content`;
      const auth = bearer(florian, MARTIN);

      // 0.1.19 auf Martin' Gerät: zweiter, gleichnamiger Plan und projekt.json ohne Kenntnis des ersten
      const team = florian.mock.tenant.team!;
      const plan = (await (await florian.mock.fetch("https://graph.microsoft.com/v1.0/planner/plans", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ title: florian.mock.tenant.plans.get(own!)!.title, container: { url: `https://graph.microsoft.com/v1.0/groups/${team.id}` } }) })).json()) as { id: string };
      const json = (await (await florian.mock.fetch(doc, { headers: { authorization: auth } })).json()) as { m365: Record<string, unknown> };
      if (variant === "anderer Plan") json.m365.planId = plan.id;
      else delete json.m365.planId;
      const put = await florian.mock.fetch(doc, { method: "PUT", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(json) });
      expect(put.status).toBeLessThan(300);

      // Florians eigene Projektänderung kommt gerade nicht durch (steht aus, während der Abgleich liest)
      florian.mock.inject({ method: "PUT", path: /projekt\.json/, status: 503, times: 100 });
      florian.store.mutate("Kostenstelle", (d) => void (d.projects.find((x) => x.id === p.id)!.costCenter = "K-17"));
      await florian.sync.flush();
      expect(florian.sync.queue.pendingRefs().has(p.id), "eigene Änderung steht aus").toBe(true);

      await florian.pull();
      const s = florian.store.getState();
      expect(s.projects.find((x) => x.id === p.id)!.graph?.extra?.planId, "eigener Plan bleibt").toBe(own);
      const t = s.tasks.find((x) => x.id === id)!;
      expect(t.deleted, "Aufgabe bleibt").toBeUndefined();
      expect(t.graph?.extra?.planId).toBe(own);
      expect(personalGroup(s, p.id)).toBe("active");
      // der zweite Plan bleibt sichtbar (zusammenführen wie bisher)
      if (variant === "anderer Plan") expect(s.graph?.duplicatePlans?.[p.id]?.map((x) => x.id)).toEqual([plan.id]);
    });
});
