import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { bucketsOf, isCompleted, progressOf, tasksOf } from "./selectors";
import { openActivity, startActivity } from "./time";
import {
  addBucket, addChecklistItem, addTask, completeTask, deleteBucket, deleteTask, duplicateTask, moveBucket, moveTask, moveTaskToKind, placeTask,
  renameChecklistItem, reopenTask, restoreTask, setAssignees, setBucketStatus, toggleAssignee, toggleChecklistItem,
} from "./tasks";

const P = "p-sonnenhain";
const task = (s: ReturnType<typeof seed>, title: string) => s.tasks.find((t) => t.projectId === P && t.title === title)!;
// Status des Beispielprojekts (Namen sind Beispieldaten; die Bedeutung steht in Grundart/Eigenschaften)
const NAMES: Record<string, string> = { backlog: "Backlog", todo: "ToDo", in_progress: "In Bearbeitung", waiting_external: "Bearbeitung Extern", review: "Prüfung", completed: "Abgeschlossen" };
const bucket = (s: ReturnType<typeof seed>, role: string) => bucketsOf(s, P).find((b) => b.name === NAMES[role])!;

describe("Aufgaben", () => {
  it("legt Aufgaben im passenden Bucket an und sortiert", () => {
    const s = seed();
    const todo = bucket(s, "todo");
    const id = addTask(s, { projectId: P, title: "  Neue  " });
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.bucketId).toBe(todo.id);
    expect(t.title).toBe("Neue");
    const top = addTask(s, { projectId: P, bucketId: todo.id, title: "Oben", top: true });
    const order = s.tasks.filter((x) => x.bucketId === todo.id && !x.deleted).sort((a, b) => a.order - b.order);
    expect(order[0]!.id).toBe(top);
    expect(order.at(-1)!.id).toBe(id);
  });

  it("verschiebt vor eine andere Aufgabe und protokolliert", () => {
    const s = seed();
    const review = bucket(s, "review");
    const a = task(s, "Vorabsteckung");
    const b = task(s, "Bestandsplan zeichnen");
    expect(moveTask(s, a.id, review.id, b.id).ok).toBe(true);
    const order = s.tasks.filter((x) => x.bucketId === review.id).sort((x, y) => x.order - y.order).map((x) => x.id);
    expect(order).toEqual([a.id, b.id]);
    expect(a.history?.at(-1)?.text).toContain("Prüfung");
  });

  it("legt per Drag & Drop zwischen Nachbarn aus anderen Projekten", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    const other = s.tasks.find((x) => x.projectId === "p-uferbogen" && !x.deleted)!;
    other.order = 10;
    const below = { ...other, id: "x" };
    s.tasks.push({ ...below, order: 20 });
    expect(placeTask(s, t.id, bucket(s, "in_progress").id, other.id, "x").ok).toBe(true);
    expect(t.order).toBe(15);
    expect(placeTask(s, t.id, bucketsOf(s, "p-uferbogen")[0]!.id, null, null).ok).toBe(false);
  });

  it("Erledigt-Haken schließt ab, Wieder öffnen kehrt in den alten Bucket zurück", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    const before = progressOf(s, P).done;
    const from = t.bucketId;
    completeTask(s, t.id);
    expect(isCompleted(s, t)).toBe(true);
    expect(t.completedAt).toBeTruthy();
    expect(progressOf(s, P).done).toBe(before + 1);
    reopenTask(s, t.id);
    expect(t.bucketId).toBe(from);
    expect(t.completedAt).toBeUndefined();
  });

  it("stoppt laufende Tätigkeit bei „wartet extern“ und „abgeschlossen“", () => {
    const s = seed();
    const t = task(s, "Lageplan erstellen");
    expect(openActivity(s)?.taskId).toBe(t.id);
    moveTaskToKind(s, t.id, "waiting");
    expect(openActivity(s)).toBeUndefined();
    expect(s.timerMemory).toBeNull();
    // In Arbeit startet keinen Timer
    moveTaskToKind(s, t.id, "active");
    expect(openActivity(s)).toBeUndefined();
    startActivity(s, P, t.id);
    completeTask(s, t.id);
    expect(openActivity(s)).toBeUndefined();
  });

  it("verweigert eine Grundart, die im Projekt fehlt", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    expect(moveTaskToKind(s, t.id, "canceled").ok).toBe(false);
  });

  it("Zuweisen, Duplizieren, Löschen als Tombstone", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    toggleAssignee(s, t.id, "u-mira");
    expect(t.assigneeIds).toContain("u-mira");
    setAssignees(s, t.id, []);
    expect(t.assigneeIds).toEqual([]);
    const copy = duplicateTask(s, t.id)!;
    expect(s.tasks.find((x) => x.id === copy)!.title).toBe("Vorabsteckung (Kopie)");
    const count = tasksOf(s, P).length;
    deleteTask(s, t.id);
    expect(tasksOf(s, P).length).toBe(count - 1);
    expect(s.tasks.some((x) => x.id === t.id)).toBe(true);
    restoreTask(s, t.id);
    expect(tasksOf(s, P).length).toBe(count);
  });

  it("Checkliste", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    const id = addChecklistItem(s, t.id, "Punkte laden")!;
    toggleChecklistItem(s, t.id, id);
    expect(t.checklist[0]!.done).toBe(true);
    renameChecklistItem(s, t.id, id, "");
    expect(t.checklist.length).toBe(0);
  });
});

describe("Buckets", () => {
  it("anlegen, verschieben, Grundart ändern", () => {
    const s = seed();
    const id = addBucket(s, P, { name: "Freigabe", kind: "waiting" }, bucket(s, "review").id);
    const names = bucketsOf(s, P).map((b) => b.id);
    expect(names.indexOf(id)).toBe(names.indexOf(bucket(s, "review").id) + 1);
    moveBucket(s, id, -1);
    expect(bucketsOf(s, P).map((b) => b.id).indexOf(id)).toBe(names.indexOf(id) - 1);
    const t = task(s, "Vorabsteckung");
    moveTask(s, t.id, id);
    expect(setBucketStatus(s, id, { kind: "done" }).ok).toBe(true);
    expect(t.completedAt).toBeTruthy();
  });

  it("Zwischenstände ohne Erledigt-Status sind erlaubt (Rückmeldung 23.11.)", () => {
    const s = seed();
    const done = bucket(s, "completed");
    expect(setBucketStatus(s, done.id, { kind: "open" }).ok).toBe(true);
    expect(setBucketStatus(s, done.id, { countsDone: false }).ok).toBe(true);
    expect(setBucketStatus(s, done.id, { kind: "done" }).ok).toBe(true);
  });

  it("löschen verlangt Ziel und verschiebt Aufgaben", () => {
    const s = seed();
    const todo = bucket(s, "todo");
    const backlog = bucket(s, "backlog");
    const inside = s.tasks.filter((t) => t.bucketId === todo.id && !t.deleted).map((t) => t.id);
    expect(inside.length).toBeGreaterThan(0);
    expect(deleteBucket(s, todo.id, null).ok).toBe(false);
    expect(deleteBucket(s, todo.id, backlog.id).ok).toBe(true);
    expect(s.buckets.some((b) => b.id === todo.id)).toBe(false);
    for (const id of inside) expect(s.tasks.find((t) => t.id === id)!.bucketId).toBe(backlog.id);
  });
});
