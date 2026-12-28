// #417: Derselbe Löschauftrag darf nach einem Versionswechsel nur dieselben Inhalte löschen.
import { describe, expect, it } from "vitest";
import { deleteTask } from "../domain/tasks";
import { harness } from "./testing";

async function start() {
  const h = await harness();
  const t = h.store.getState().tasks.find((x) => x.graph?.extra?.planId && !x.deleted)!;
  const id = t.graph!.id;
  const remote = h.mock.tenant.tasks.get(id)!;
  const details = h.mock.tenant.details.get(id)!;
  Object.assign(remote, { title: "Probelauf", assignments: {}, dueDateTime: "2027-01-03T12:00:00Z", _v: 40 });
  Object.assign(details, { description: "Notiz", checklist: { "1": { title: "Messen", isChecked: false }, "2": { title: "Prüfen", isChecked: true } }, _v: 40 });
  await h.pull();
  const lokal = () => h.store.getState().tasks.find((x) => x.id === t.id)!;
  expect(lokal()).toMatchObject({ title: "Probelauf", notes: "Notiz", due: "2027-01-03", checklist: expect.any(Array) });
  expect(lokal().checklist).toHaveLength(2);
  h.mock.clearPost();
  return { h, id, remote, details, lokal, loeschen: () => h.change((d) => deleteTask(d, t.id)), versuche: () => h.mock.requests.filter((r) => r.method === "DELETE" && r.path === `/planner/tasks/${id}`) };
}

describe("Planner-Aufgabe löschen", () => {
  it.each(["Titel", "Zuständige", "Fälligkeit", "Notiz", "Checkliste"])("%s inzwischen geändert, Aufgabe bleibt sichtbar mit Konflikt", async (feld) => {
    const { h, id, remote, details, lokal, loeschen, versuche } = await start();
    if (feld === "Titel") remote.title = "Fremder Titel";
    if (feld === "Zuständige") remote.assignments = { [h.store.getState().people.find((p) => p.graph?.id)!.graph!.id]: { orderHint: " !" } };
    if (feld === "Fälligkeit") remote.dueDateTime = null;
    if (feld === "Notiz") details.description = "Neue Notiz";
    if (feld === "Checkliste") details.checklist["1"].title = "Abstecken";
    // Reine Textänderung in den Details ändert nur deren eigene Fassung.
    if (feld === "Notiz" || feld === "Checkliste") details._v = 41;
    else remote._v = 41;
    if (feld === "Titel") h.mock.inject({ method: "DELETE", path: /\/planner\/tasks\//, status: 409 });
    await loeschen();
    expect(h.mock.tenant.tasks.has(id)).toBe(true);
    expect(versuche().length).toBeLessThanOrEqual(1);
    expect(lokal().deleted).toBeFalsy();
    expect(lokal().graph?.conflict).toBeTruthy();
    expect(lokal().title).toBe(remote.title);
    expect(lokal().notes).toBe(details.description);
    await h.pull();
    expect(lokal().deleted).toBeFalsy();
    expect(lokal().title).toBe(remote.title);
    expect(lokal().notes).toBe(details.description);
    expect(h.mock.post()).toEqual([]);
  });

  it("Reihenfolge, Bucket und Fortschritt geändert, Wiederholung mit neuer Fassung", async () => {
    const { h, id, remote, details, loeschen, versuche } = await start();
    remote.orderHint = "z !";
    remote.bucketId = [...h.mock.tenant.buckets.values()].find((b) => b.planId === remote.planId && b.id !== remote.bucketId)!.id;
    remote.percentComplete = 50;
    remote._v = 41;
    details.checklist["1"].orderHint = "z";
    details._v = 41;
    await loeschen();
    expect(h.mock.tenant.tasks.has(id)).toBe(false);
    expect(versuche()).toHaveLength(2);
    expect(h.sync.queue.size).toBe(0);
  });

  it("offline eingereiht, alter Auftrag ohne Ausgangsstand trifft auf 412", async () => {
    const { h, id, remote, lokal, loeschen, versuche } = await start();
    h.mock.inject({ method: "DELETE", path: /\/planner\/tasks\//, status: 0 });
    await loeschen();
    const op = h.sync.queue.ops.find((o) => o.kind === "task.delete")!;
    delete op.base;
    remote._v = 41;
    op.nextAt = 0;
    await h.sync.flush();
    expect(h.mock.tenant.tasks.has(id)).toBe(true);
    expect(versuche().filter((r) => r.status === 412)).toHaveLength(1);
    expect(lokal().deleted).toBeFalsy();
    expect(lokal().graph?.conflict).toBeTruthy();
  });

  it("Antwort auf erfolgreiches Löschen fehlt, 404 beim zweiten Lauf ist erledigt", async () => {
    const { h, id, lokal, loeschen } = await start();
    h.mock.inject({ method: "DELETE", path: /\/planner\/tasks\//, status: 0, after: true });
    await loeschen();
    expect(h.mock.tenant.tasks.has(id)).toBe(false);
    for (const op of h.sync.queue.ops) op.nextAt = 0;
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(lokal().deleted).toBe(true);
    expect(lokal().graph?.conflict).toBeFalsy();
  });
});

it("mehrere Aufgaben: Details zusammen lesen, eine fehlgeschlagene Teilanfrage verhindert ihr Löschen", async () => {
  const h = await harness();
  const auswahl = h.store.getState().tasks.filter((t) => t.graph?.extra?.planId && !t.deleted).slice(0, 3);
  expect(auswahl).toHaveLength(3);
  const id = auswahl[1]!.graph!.id;
  h.mock.clearRequests();
  h.mock.inject({ method: "GET", path: new RegExp(`/tasks/${id}/details`), status: 500, times: 20 });
  await h.change((d) => auswahl.forEach((t) => deleteTask(d, t.id)));
  expect(h.mock.tenant.tasks.has(id)).toBe(true);
  expect(h.sync.queue.ops.find((o) => o.kind === "task.delete" && o.ref === auswahl[1]!.id)).toBeTruthy();
  expect(h.mock.allRequests().some((r) => r.path === "/$batch" && (r.body as { requests: { url: string }[] }).requests.filter((q) => q.url.endsWith("/details")).length === 3)).toBe(true);
  expect(auswahl.map((t) => h.mock.tenant.tasks.has(t.graph!.id))).toEqual([false, true, false]);
  h.mock.clearInjections();
  for (const o of h.sync.queue.ops) o.nextAt = 0;
  await h.sync.flush();
  expect(h.mock.tenant.tasks.has(id)).toBe(false);
});
