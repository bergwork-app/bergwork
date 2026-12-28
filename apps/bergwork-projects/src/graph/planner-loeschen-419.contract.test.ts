// #419 Gegenprüfung (Planner löschen): nichts hängt für immer, keine falsche „gleichzeitig geändert“-Meldung.
import { describe, expect, it } from "vitest";
import type { State, Task } from "../domain/types";
import { deleteBucket, deleteTask } from "../domain/tasks";
import { dumpableKv } from "./bestand-fixture";
import { harness, type Harness } from "./testing";

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const P = "p-sonnenhain";
const abarbeiten = async (h: Harness, n = 15) => {
  for (let i = 0; i < n && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const start = async () => {
  const h = await harness({ kv: dumpableKv({}), aussen: "send" });
  await h.pull();
  await abarbeiten(h);
  return h;
};
const mitNotiz = (h: Harness): Task => h.store.getState().tasks.find((t) => t.projectId === P && t.graph?.id && !t.deleted && t.notes)!;
const dort = (h: Harness, t: Task) => h.mock.tenant.tasks.get(t.graph!.id) as G | undefined;
const leererBucket = (s: State) => s.buckets.filter((x) => x.projectId === P && x.graph && !s.tasks.some((t) => t.bucketId === x.id && !t.deleted)).at(-1);

describe("Bucket löschen", () => {
  it("den Plan gibt es nicht mehr (Aufgabenliste 404): erledigt, kein endloses Wiederholen", async () => {
    const h = await start();
    const b = h.store.getState().buckets.filter((x) => x.projectId === P && x.graph).at(-1)!;
    h.mock.inject({ method: "GET", path: /\/planner\/plans\/[^/]+\/tasks/, status: 404, times: 999 });
    h.mock.inject({ method: "DELETE", path: /\/planner\/buckets\//, status: 404, times: 999 });
    await h.change((d) => {
      d.tasks = d.tasks.filter((t) => t.bucketId !== b.id);
      d.buckets = d.buckets.filter((x) => x.id !== b.id);
    });
    await abarbeiten(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("eine Aufgabe des Plans hat keinen Bucket: der leere Bucket wird trotzdem gelöscht", async () => {
    const h = await start();
    const b = leererBucket(h.store.getState());
    expect(b, "Bestand hat einen leeren Bucket").toBeTruthy();
    dort(h, mitNotiz(h))!.bucketId = null;
    await h.change((d) => void deleteBucket(d, b!.id, null));
    await abarbeiten(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect([...h.mock.tenant.buckets.values()].some((x) => (x as G).id === b!.graph!.id)).toBe(false);
  });
});

describe("Aufgabe löschen", () => {
  it("Details nie gelesen (Notiz und Checkliste lokal leer): gelöscht, keine Meldung", async () => {
    const h = await start();
    const t = mitNotiz(h);
    h.store.applyExternal((d) => {
      const x = d.tasks.find((y) => y.id === t.id)!;
      Object.assign(x, { notes: "", checklist: [] });
      delete x.graph!.detailsEtag;
    });
    await h.change((d) => void deleteTask(d, t.id));
    await abarbeiten(h);
    expect(dort(h, t)).toBeUndefined();
    expect(h.sync.queue.size).toBe(0);
  });

  it("Gegenprobe: gelesene Details, Kollege ergänzt die Notiz vor dem Löschen: die Aufgabe bleibt", async () => {
    const h = await start();
    const t = mitNotiz(h);
    expect(t.graph?.detailsEtag, "Details beim Abgleich gelesen").toBeTruthy();
    const det = h.mock.tenant.details.get(t.graph!.id) as G;
    det.description = `${det.description ?? ""}\nNachtrag vom Kollegen`;
    det._v = ((det._v as number | undefined) ?? 1) + 1;
    await h.change((d) => void deleteTask(d, t.id));
    await abarbeiten(h);
    expect(dort(h, t)).toBeTruthy();
  });
});
