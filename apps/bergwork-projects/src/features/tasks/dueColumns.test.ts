import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import { buildColumns, dueForSlot, dueSlotOf } from "./model";
import type { Task } from "../../domain/types";
import { bucketOfKind } from "../../domain/tasks";

const wed = new Date(2026, 10, 11, 10); // Mittwoch, 11. Nov. 2026
const sun = new Date(2026, 10, 15, 10);

describe("Aufgaben nach Fälligkeit", () => {
  it("ordnet nach Datum: überfällig, heute, diese Woche, später, ohne", () => {
    expect(dueSlotOf("2026-11-10", wed)).toBe("overdue");
    expect(dueSlotOf("2026-11-11", wed)).toBe("today");
    expect(dueSlotOf("2026-11-12", wed)).toBe("week");
    expect(dueSlotOf("2026-11-15", wed)).toBe("week");
    expect(dueSlotOf("2026-11-16", wed)).toBe("later");
    expect(dueSlotOf(undefined, wed)).toBe("none");
  });

  it("Spalten: Erledigte unter Erledigt, sonntags ohne „Diese Woche“, je Gruppe nach Datum", () => {
    const s = seed();
    const p = s.projects[0]!.id;
    const open = bucketOfKind(s, p, "open")!.id;
    const done = bucketOfKind(s, p, "done")!.id;
    const task = (id: string, due: string | undefined, bucketId = open): Task => ({ ...s.tasks[0]!, id, projectId: p, bucketId, due, deleted: undefined, completedAt: undefined });
    const tasks = [task("a", "2026-11-14"), task("b", "2026-11-12"), task("c", "2026-11-09"), task("d", undefined), task("e", "2026-11-11", done), task("f", "2026-12-01")];
    const cols = buildColumns(s, tasks, "due", null, wed);
    expect(cols.map((c) => [c.id, c.tasks.map((t) => t.id).join("")])).toEqual([
      ["due:overdue", "c"],
      ["due:today", ""],
      ["due:week", "ba"],
      ["due:later", "f"],
      ["due:none", "d"],
      ["due:done", "e"],
    ]);
    expect(buildColumns(s, tasks, "due", null, sun).map((c) => c.id)).not.toContain("due:week");
  });

  it("Ablegen setzt das Datum; schon passendes bleibt; Überfällig nimmt nichts an", () => {
    expect(dueForSlot("today", "2026-11-20", wed)).toBe("2026-11-11");
    expect(dueForSlot("week", undefined, wed)).toBe("2026-11-12");
    expect(dueForSlot("week", "2026-11-14", wed)).toBe("2026-11-14");
    expect(dueForSlot("later", "2026-11-09", wed)).toBe("2026-11-16");
    expect(dueForSlot("later", "2026-12-01", wed)).toBe("2026-12-01");
    expect(dueForSlot("none", "2026-12-01", wed)).toBeUndefined();
    expect(dueForSlot("overdue", "2026-12-01", wed)).toBeNull();
  });
});
