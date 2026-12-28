// Doppelte Buckets erkennen und zusammenführen (domain/bucket-dups.ts): nur gleichnamige, Aufgaben in den ersten, nur
// leere Doppel weg, bestätigte Bedeutung bleibt.
import { afterEach, describe, expect, it } from "vitest";
import { seed } from "./seed";
import { bucketsOf } from "./selectors";
import { bucketKey, duplicateBuckets, mergeDuplicateBuckets, resetMergedAway, wasMergedAway } from "./bucket-dups";
import type { Bucket, State } from "./types";

afterEach(() => resetMergedAway());

/** Projekt mit seinem Ablauf und daneben einem zweiten, gleichnamigen (wie von einem zweiten Gerät angelegt) */
function doubled(): { s: State; projectId: string; first: Bucket[]; second: Bucket[] } {
  const s = seed();
  const projectId = s.projects[0]!.id;
  const first = bucketsOf(s, projectId);
  const second = first.map((b, i) => ({ ...b, id: `b-zwei-${i}`, isDefault: undefined, unconfirmed: true, kind: "open" as const, graph: { id: `g-zwei-${i}` }, order: b.order }));
  for (const b of second) if (b.isDefault === undefined) delete b.isDefault;
  s.buckets.push(...second);
  return { s, projectId, first, second };
}

describe("Doppelte Buckets", () => {
  it("Schlüssel: Groß/klein und Leerraum zählen nicht", () => {
    expect(bucketKey("  Zu  erledigen ")).toBe(bucketKey("zu erledigen"));
    expect(bucketKey("Backlog")).not.toBe(bucketKey("Backlog 2"));
  });

  it("erkennt je Name eine Gruppe, der erste bleibt; ohne Doppel nichts", () => {
    const { s, projectId, first } = doubled();
    const dups = duplicateBuckets(s, projectId);
    expect(dups.map((d) => d.keep.name)).toEqual(first.map((b) => b.name));
    expect(dups.every((d) => d.extra.length === 1)).toBe(true);
    expect(duplicateBuckets(seed(), projectId)).toEqual([]);
  });

  it("zusammenführen: Aufgaben in den ersten, Doppel weg, Bedeutung des bestätigten bleibt", () => {
    const { s, projectId, first, second } = doubled();
    const target = first[1]!;
    const twin = second[1]!;
    s.tasks.push({ id: "t-im-doppel", projectId, bucketId: twin.id, title: "Im Doppel", notes: "", assigneeIds: [], color: "default", order: 10, checklist: [], createdAt: new Date().toISOString() });
    const r = mergeDuplicateBuckets(s, projectId);
    expect(r).toEqual({ moved: 1, removed: second.length, kept: 0 });
    expect(bucketsOf(s, projectId).map((b) => b.id)).toEqual(first.map((b) => b.id));
    const task = s.tasks.find((t) => t.id === "t-im-doppel")!;
    expect(task.bucketId).toBe(target.id);
    expect(bucketsOf(s, projectId).filter((b) => b.isDefault)).toHaveLength(1);
    expect(wasMergedAway(twin.id)).toBe(true);
  });

  it("geratener fremder Bucket steht vorn: er übernimmt die bestätigte Bedeutung des Doppels", () => {
    const s = seed();
    const projectId = s.projects[0]!.id;
    const own = bucketsOf(s, projectId);
    const done = own.find((b) => b.kind === "done")!;
    // fremder gleichnamiger Bucket vor dem eigenen, nur geraten (offen)
    s.buckets.push({ id: "b-fremd", projectId, name: done.name, kind: "open", order: -1, unconfirmed: true });
    mergeDuplicateBuckets(s, projectId);
    const kept = bucketsOf(s, projectId).find((b) => b.name === done.name)!;
    expect(kept.id).toBe("b-fremd");
    expect(kept.kind).toBe("done");
    expect(kept.unconfirmed).toBeUndefined();
  });
});
