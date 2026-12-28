// Offene Aufgaben je Mitarbeiter (Rückmeldung 23.11.2026: neben „Meine“ und „Alle“ auch je Person sehen, was sie offen
// hat). Wie Planner „Zugewiesen an“:
// gezählt wird, wem die Aufgabe zugewiesen ist, offen und überfällig getrennt.

import { dayKey } from "./dates";
import { isOpenTask, remindsOf } from "./selectors";
import type { ID, State, Task } from "./types";

export interface Workload {
  open: number;
  overdue: number;
}

/** offen und überfällig (Fälligkeit vor heute, Status mit Erinnerung) */
export function workloadOf(s: State, tasks: readonly Task[], now = new Date()): Workload {
  const today = dayKey(now);
  let open = 0;
  let overdue = 0;
  for (const t of tasks) {
    if (t.deleted || !isOpenTask(s, t)) continue;
    open += 1;
    if (t.due && t.due.slice(0, 10) < today && remindsOf(s, t)) overdue += 1;
  }
  return { open, overdue };
}

/** je Mitarbeiter (Person-ID), dazu „none“ für nicht Zugewiesene – in einem Durchgang über alle Aufgaben */
export function workloadByPerson(s: State, tasks: readonly Task[], now = new Date()): Map<ID | "none", Workload> {
  const today = dayKey(now);
  const out = new Map<ID | "none", Workload>();
  const add = (id: ID | "none", late: boolean) => {
    const w = out.get(id) ?? { open: 0, overdue: 0 };
    w.open += 1;
    if (late) w.overdue += 1;
    out.set(id, w);
  };
  for (const t of tasks) {
    if (t.deleted || !isOpenTask(s, t)) continue;
    const late = !!t.due && t.due.slice(0, 10) < today && remindsOf(s, t);
    if (!t.assigneeIds.length && !t.externalIds?.length) add("none", late);
    for (const id of new Set(t.assigneeIds)) add(id, late);
  }
  return out;
}

/** Alle Aufgaben der sichtbaren Projekte je Mitarbeiter (Seitenleiste, ohne die Aufgaben-Ansicht zu laden) */
export function teamWorkload(s: State, now = new Date()): Map<ID | "none", Workload> {
  const live = new Set(s.projects.filter((p) => !p.archived).map((p) => p.id));
  return workloadByPerson(s, s.tasks.filter((t) => live.has(t.projectId)), now);
}
