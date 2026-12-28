// Rückmeldung 23.11. (Folgen-Durchsicht): mehrere gewählte Aufgaben ziehen ändert die ganze Auswahl – Fälligkeit, Person,
// Status –, Gescheitertes (Freigabe) kommt mit Grund zurück statt still zu verschwinden.
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { setApprovalWho } from "../../domain/approval";
import { dropGroup, dropIntoNewStatus } from "./groupDrop";
import { bucketsOf } from "../../domain/selectors";
import { deleteBucket } from "../../domain/tasks";
import type { Column } from "./model";

const P = "p-sonnenhain";
const task = (s: State, title: string) => s.tasks.find((t) => t.projectId === P && t.title === title)!;
const bucket = (s: State, name: string) => s.buckets.find((b) => b.projectId === P && b.name === name)!;
const col = (c: Partial<Column>): Column => ({ id: "c", title: "Ziel", tasks: [], ...c });

describe("Mehrere Aufgaben ziehen", () => {
  it("in eine Fälligkeitsgruppe: alle bekommen das Datum", () => {
    const s = seed();
    const ids = [task(s, "Vorabsteckung").id, task(s, "Lageplan erstellen").id];
    for (const id of ids) s.tasks.find((t) => t.id === id)!.due = undefined;
    const out = dropGroup(s, ids, col({ due: "none" }), col({ due: "today" }), null, null);
    expect(out.failed).toEqual([]);
    expect(out.moved).toBe(2);
    const dues = ids.map((id) => s.tasks.find((t) => t.id === id)!.due);
    expect(dues[0]).toBeTruthy();
    expect(dues[1]).toBe(dues[0]);
  });

  it("in eine Personenspalte: alle werden umgehängt", () => {
    const s = seed();
    const ids = [task(s, "Vorabsteckung").id, task(s, "Lageplan erstellen").id];
    const out = dropGroup(s, ids, col({ personId: null }), col({ personId: "u-jana" }), null, null);
    expect(out.moved).toBe(2);
    for (const id of ids) expect(s.tasks.find((t) => t.id === id)!.assigneeIds).toContain("u-jana");
  });

  it("in den erledigten Status ohne Freigaberecht: aus der Prüfung gesperrt, mit Grund; andere gehen zur Freigabe", () => {
    const s = seed();
    setApprovalWho(s, "lead");
    s.me = "u-jana";
    const review = bucket(s, "Prüfung"); // i18n-ignore
    const done = bucket(s, "Abgeschlossen"); // i18n-ignore
    const inReview = task(s, "Bestandsplan zeichnen"); // steht in „Prüfung“
    const working = task(s, "Lageplan erstellen"); // In Bearbeitung
    expect(inReview.bucketId).toBe(review.id);
    const out = dropGroup(s, [inReview.id, working.id], col({}), col({ bucket: done }), null, null);
    expect(out.failed.map((f) => f.id)).toEqual([inReview.id]);
    expect(out.failed[0]!.reason).toBeTruthy();
    expect(out.review).toBe(review.name);
    expect(working.bucketId).toBe(review.id);
    expect(inReview.bucketId).toBe(review.id);
  });

  it("auf eine Statusart, die das Projekt nicht hat: Grund mit Ausweg, der Ausweg legt den Status an und verschiebt", () => {
    const s = seed();
    const waiting = bucketsOf(s, P).filter((b) => b.kind === "waiting");
    const todo = bucket(s, "ToDo");
    for (const b of waiting) expect(deleteBucket(s, b.id, todo.id).ok).toBe(true);
    const ids = [task(s, "Vorabsteckung").id, task(s, "Lageplan erstellen").id];
    const to = col({ kind: "waiting", title: "Wartet extern" });
    const out = dropGroup(s, ids, col({}), to, null, null);
    expect(out.moved).toBe(0);
    expect(out.failed.map((f) => f.missing)).toEqual([P, P]);
    const fixed = dropIntoNewStatus(s, out, col({}), to, null, null);
    expect(fixed.failed).toEqual([]);
    expect(fixed.moved).toBe(2);
    const list = bucketsOf(s, P);
    const added = list.filter((b) => b.kind === "waiting");
    expect(added.map((b) => b.name)).toEqual(["Wartet extern"]);
    // vor den erledigten
    expect(list.indexOf(added[0]!)).toBeLessThan(list.findIndex((b) => b.kind === "done"));
    for (const id of ids) expect(s.tasks.find((t) => t.id === id)!.bucketId).toBe(added[0]!.id);
  });
});
