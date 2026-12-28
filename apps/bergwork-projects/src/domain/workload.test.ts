import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addTask } from "./tasks";
import { teamWorkload, workloadByPerson } from "./workload";
import { tasksGap } from "./tasks-access";

const NOW = new Date(2026, 10, 25, 10, 0);

describe("Aufgaben je Mitarbeiter", () => {
  it("zählt offene je Zugewiesenem, überfällige getrennt; Erledigte, Gelöschte und Archiviertes nicht", () => {
    const s = seed();
    const [a, b] = s.people;
    const p = s.projects.find((x) => !x.archived)!;
    s.tasks = [];
    addTask(s, { projectId: p.id, title: "offen", assigneeIds: [a!.id] });
    addTask(s, { projectId: p.id, title: "spät", assigneeIds: [a!.id, b!.id], due: "2026-11-20" });
    const done = addTask(s, { projectId: p.id, title: "fertig", assigneeIds: [a!.id] });
    s.tasks.find((t) => t.id === done)!.completedAt = NOW.toISOString();
    const gone = addTask(s, { projectId: p.id, title: "weg", assigneeIds: [b!.id] });
    s.tasks.find((t) => t.id === gone)!.deleted = true;
    addTask(s, { projectId: p.id, title: "niemand" });
    const load = workloadByPerson(s, s.tasks, NOW);
    expect(load.get(a!.id)).toEqual({ open: 2, overdue: 1 });
    expect(load.get(b!.id)).toEqual({ open: 1, overdue: 1 });
    expect(load.get("none")).toEqual({ open: 1, overdue: 0 });
    p.archived = true;
    expect(teamWorkload(s, NOW).get(a!.id)).toBeUndefined();
  });

  it("Lücke in Alle: ohne Angabe (Demo, älterer Stand) keine; gesperrte Pläne nur für bestehende Projekte", () => {
    const s = seed();
    expect(tasksGap(s)).toBeNull();
    const p = s.projects.find((x) => !x.archived)!;
    s.graph = { pending: 0, tasksAccess: { read: "ok", missingPlans: [p.id, "p-gibt-es-nicht"] } };
    expect(tasksGap(s)).toEqual({ kind: "plans", team: undefined, projects: [p.id] });
    s.graph.tasksAccess = { read: "notMember", team: "Kerbler" };
    expect(tasksGap(s)).toEqual({ kind: "notMember", team: "Kerbler" });
  });
});
