import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { diffToOps } from "./ops";
import { isCompleted, isOpenTask } from "../domain/selectors";

// Audit Aufgaben P1 (20.11.2026)
describe("Aufgaben aus Planner", () => {
  it("percentComplete 100 (completedAt) zählt als erledigt, unabhängig von der Spalte", () => {
    const s = seed();
    const t = s.tasks.find((x) => !x.deleted && isOpenTask(s, x))!;
    t.completedAt = "2026-11-20T10:00:00Z";
    expect(isCompleted(s, t)).toBe(true);
    expect(isOpenTask(s, t)).toBe(false);
  });
  it("Rückgängig nach Löschen: Löschen abbrechen und in Planner wiederherstellen", () => {
    const prev = seed();
    const t = prev.tasks.find((x) => !x.deleted)!;
    t.graph = { id: "g-task" };
    const deleted = structuredClone(prev);
    deleted.tasks.find((x) => x.id === t.id)!.deleted = true;
    const ops = diffToOps(deleted, structuredClone(prev));
    expect(ops).toContainEqual({ cancel: `task.delete:${t.id}` });
    expect(ops.some((o) => "kind" in o && o.kind === "task.restore" && o.ref === t.id)).toBe(true);
  });
});

// Audit Aufgaben P3 #13 (20.11.2026): unbekannte Planner-Zuständige standen doppelt da (Person + Extern)
describe("Planner: unbekannte Zuständige", () => {
  it("einmal als Platzhalter-Person, nie als Extern in der Projektdatei", async () => {
    const { harness } = await import("./testing");
    const { personId } = await import("./map");
    const { projectToDoc } = await import("./docs");
    const h = await harness();
    const g = [...h.mock.tenant.tasks.values()].find((x) => Object.keys((x.assignments as object) ?? {}).length)!;
    (g.assignments as Record<string, unknown>)["aad-unbekannt"] = { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: "8585" };
    await h.pull();
    await h.pull();
    const s = h.store.getState();
    const t = s.tasks.find((x) => x.graph?.id === g.id)!;
    const ghost = personId("aad-unbekannt");
    expect(t.assigneeIds.filter((id) => id === ghost)).toHaveLength(1);
    expect(new Set(t.assigneeIds).size).toBe(t.assigneeIds.length);
    expect(s.people.some((p) => p.id === ghost)).toBe(true);
    const doc = projectToDoc(s, s.projects.find((p) => p.id === t.projectId)!);
    expect(doc.tasks?.[g.id]?.assigneeIds ?? []).not.toContain(ghost);
  });
});
