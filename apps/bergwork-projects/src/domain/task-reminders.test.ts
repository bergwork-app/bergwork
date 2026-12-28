import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { dueReminders, nextReminderAt, selfReminded } from "./task-reminders";
import type { State, Task } from "./types";

// Audit Aufgaben P2 #6 (20.11.2026): Erinnerungen an Planner-Aufgaben kamen nie – berg:work meldet sie jetzt selbst,
// To Do erinnert selbst (keine doppelte Erinnerung)
describe("Aufgaben-Erinnerungen", () => {
  const base = seed();
  const at = Date.parse("2026-11-20T15:00:00Z");
  const openBucket = base.buckets.find((b) => b.kind === "open")!;
  const doneBucket = base.buckets.find((b) => b.projectId === openBucket.projectId && b.kind === "done")!;

  function withTask(patch: Partial<Task>): State {
    const s = structuredClone(base);
    const tmpl = s.tasks.find((t) => t.projectId === openBucket.projectId)!;
    s.tasks = [{ ...tmpl, id: "t-rem", bucketId: openBucket.id, assigneeIds: [s.me], completedAt: undefined, deleted: undefined, reminder: "2026-11-20T15:00:00.000Z", graph: { id: "planner-1" }, ...patch } as Task];
    return s;
  }

  it("Planner-Aufgabe: fällig im Zeitraum, einmal", () => {
    const s = withTask({});
    expect(dueReminders(s, at - 30_000, at).map((t) => t.id)).toEqual(["t-rem"]);
    expect(dueReminders(s, at, at + 30_000)).toEqual([]);
    expect(nextReminderAt(s, at - 1)).toBe(at);
  });

  it("To Do erinnert selbst, erledigte/fremde/gelöschte nicht", () => {
    expect(selfReminded(withTask({ graph: { id: "x", extra: { todoListId: "l" } } }).tasks[0]!)).toBe(false);
    expect(dueReminders(withTask({ graph: { id: "x", extra: { todoListId: "l" } } }), at - 1000, at)).toEqual([]);
    expect(dueReminders(withTask({ assigneeIds: ["jemand-anderes"] }), at - 1000, at)).toEqual([]);
    expect(dueReminders(withTask({ deleted: true }), at - 1000, at)).toEqual([]);
    expect(dueReminders(withTask({ bucketId: doneBucket.id }), at - 1000, at)).toEqual([]);
    expect(dueReminders(withTask({ completedAt: "2026-11-20T10:00:00Z" }), at - 1000, at)).toEqual([]);
  });

  it("niemandem zugewiesen: alle im Projekt", () => {
    const s = withTask({ assigneeIds: [] });
    const p = s.projects.find((x) => x.id === openBucket.projectId)!;
    p.ownerId = s.me;
    expect(dueReminders(s, at - 1000, at)).toHaveLength(1);
    p.ownerId = "x";
    p.memberIds = [];
    expect(dueReminders(s, at - 1000, at)).toHaveLength(0);
  });
});
