// Aufgaben › Alle: was aus Rechtegründen fehlt, steht als Hinweis da statt still weniger zu zeigen (Rückmeldung
// 23.11.2026: unter „Alle“ müssen auch die Aufgaben der anderen erscheinen).
// Firmenaufgaben liegen in Planner im Firmenteam; lesen darf sie nur, wer Mitglied der Gruppe ist (wie in Planner).

import type { ID, State } from "./types";
import { moduleOn } from "./modules";
import { rawItems } from "./draft";

export type TasksGap =
  | { kind: "noTeam" | "notMember" | "denied" | "temporary"; team?: string; projects?: undefined }
  | { kind: "plans"; team?: string; projects: ID[] };

/** Lücke beim letzten Abgleich (null: alles gelesen, Demo, persönliches Konto oder älterer Stand ohne Angabe) */
export function tasksGap(s: Pick<State, "graph" | "projects">): TasksGap | null {
  const a = s.graph?.tasksAccess;
  if (!a) return null;
  if (a.read !== "ok") return { kind: a.read, team: a.team };
  // nur Projekte, die es noch gibt und die nicht archiviert sind
  const live = new Set(s.projects.filter((p) => !p.archived).map((p) => p.id));
  const projects = (a.missingPlans ?? []).filter((id) => live.has(id));
  return projects.length ? { kind: "plans", team: a.team, projects } : null;
}

/** Lücke, die ein Projekt betrifft (Planner ganz oder sein Plan) */
export function projectGap(s: Pick<State, "graph" | "projects">, projectId: ID): TasksGap | null {
  const gap = tasksGap(s);
  return gap && (gap.kind !== "plans" || gap.projects.includes(projectId)) ? gap : null;
}

export type TaskBlock = { kind: "module" } | { kind: "gap"; gap: TasksGap } | { kind: "unread" };

/**
 * Warum hier keine Aufgabe entstehen kann (statt still nichts zu tun, Rückmeldung 23.11.: auf einem Konto lassen sich
 * keine Aufgaben aus Mails erstellen, auf dem anderen schon): Aufgaben aus, oder das Projekt hat einen Planner-Plan, dessen Buckets
 * noch nie gelesen wurden (nicht im Firmenteam, gesperrt, noch nicht abgeglichen). Eigene Buckets anzulegen hieße,
 * den Plan des Kollegen mit doppelten Spalten zu füllen. Ohne Plan legt die erste Aufgabe die Buckets an.
 */
export function taskBlocker(s: State, projectId: ID): TaskBlock | null {
  if (!moduleOn(s, "tasks")) return { kind: "module" };
  if (rawItems(s.buckets).some((b) => b.projectId === projectId)) return null;
  const p = s.projects.find((x) => x.id === projectId);
  if (!p?.graph?.extra?.planId) return null;
  const gap = projectGap(s, projectId);
  return gap ? { kind: "gap", gap } : { kind: "unread" };
}
