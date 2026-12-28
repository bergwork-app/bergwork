// Doppelte Pläne (bestand-martin, Fund 3): 0.1.19 legte für ein Projekt auf zwei Geräten je einen Planner-Plan an. Der
// Abgleich erkennt den zweiten (graph/map.ts `applyPlans`, `state.graph.duplicatePlans`) und zeigt seine Aufgaben im
// Projekt. „Doppelte Pläne zusammenführen“: jede Aufgabe des zweiten Plans wandert in den Plan aus projekt.json (neu
// angelegt dort, im zweiten gelöscht – Planner verschiebt keine Aufgaben zwischen Plänen), danach wird der leere zweite
// Plan gelöscht (graph/exec.ts `plan.delete`: nur leer, erst nach einer Minute – Rückgängig bricht es bis dahin ab).

import type { DuplicatePlan, ID, State, Task } from "./types";
import { uid } from "./id";

/** Zweite Pläne eines Projekts mit ihren Aufgaben (nur noch nicht zum Zusammenführen bestätigte) */
export function duplicatePlans(s: State, projectId: ID): (DuplicatePlan & { live: number })[] {
  const list = s.graph?.duplicatePlans?.[projectId] ?? [];
  return list.filter((d) => !d.merging).map((d) => ({ ...d, live: secondPlanTasks(s, projectId, [d.id]).length }));
}

function secondPlanTasks(s: State, projectId: ID, planIds: string[]): Task[] {
  const ids = new Set(planIds);
  return s.tasks.filter((t) => t.projectId === projectId && !t.deleted && !!t.graph?.extra?.planId && ids.has(t.graph.extra.planId));
}

export interface PlanMergeResult {
  /** Aufgaben, die in den Plan des Projekts wandern */
  moved: number;
  /** zweite Pläne, die danach (leer) gelöscht werden */
  plans: number;
}

/**
 * Doppelte Pläne eines Projekts zusammenführen: jede Aufgabe eines zweiten Plans bekommt eine Kopie im selben Status
 * (ohne Planner-ID: legt der Abgleich im Plan aus projekt.json an), das Original wird gelöscht (im zweiten Plan).
 * Gebuchte Zeiten und die laufende Uhr wandern mit. Die Pläne werden als „zusammenführen“ markiert, der Abgleich löscht
 * sie danach – nur wenn sie in Planner leer sind.
 */
export function mergeDuplicatePlans(s: State, projectId: ID): PlanMergeResult {
  const list = (s.graph?.duplicatePlans?.[projectId] ?? []).filter((d) => !d.merging);
  if (!list.length) return { moved: 0, plans: 0 };
  const moved = secondPlanTasks(s, projectId, list.map((d) => d.id));
  const renamed = new Map<ID, ID>();
  for (const t of moved) {
    const copy: Task = { ...JSON.parse(JSON.stringify(t)), id: uid("task") };
    delete copy.graph;
    delete copy.deleted;
    s.tasks.push(copy);
    t.deleted = true;
    renamed.set(t.id, copy.id);
  }
  for (const a of s.activities) if (a.taskId && renamed.has(a.taskId)) a.taskId = renamed.get(a.taskId);
  if (s.timerMemory?.taskId && renamed.has(s.timerMemory.taskId)) s.timerMemory.taskId = renamed.get(s.timerMemory.taskId);
  for (const d of s.graph!.duplicatePlans![projectId]!) if (list.some((x) => x.id === d.id)) d.merging = true;
  return { moved: moved.length, plans: list.length };
}
