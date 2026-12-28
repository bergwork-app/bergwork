// Für wen zählt eine Aufgabe? Zugewiesen = für die Zugewiesenen. Nicht zugewiesene Aufgaben zählen standardmäßig für
// niemanden; als Opt-in (Unternehmenseinstellungen › Arbeitsweise) für eine interne Rolle des Projekts – Vorschlag
// Projektleitung (Pflichtrolle, immer vorhanden, darf unbesetzt sein). Gilt für Zahlen, Persönlich-Filter und
// „Meine Aufgaben“ (Rückmeldung 12.11.: Aufgaben ohne Zuständige auf Wunsch der Projektleitung zeigen).

import type { ID, State, Task } from "./types";
import { projectIndex } from "./indexes";
import { t as tr } from "../i18n";

/** Schlüssel der Pflichtrolle Projektleitung (= `Project.ownerId`) */
export const LEAD_ROLE = "lead";

/** Gewählte Rolle (fehlt = niemand) */
export const unassignedRole = (s: Pick<State, "setup">): string | undefined => s.setup?.unassignedTasksFor || undefined;

/** Wer füllt die interne Rolle in diesem Projekt aus? */
export function roleHolders(s: State, projectId: ID, key: string): ID[] {
  const p = projectIndex(s)?.get(projectId) ?? s.projects.find((x) => x.id === projectId);
  if (!p) return [];
  if (key === LEAD_ROLE) return p.ownerId ? [p.ownerId] : [];
  return p.roles.find((r) => r.key === key && r.kind === "person")?.personIds ?? [];
}

/** Niemand zuständig – weder Mitarbeiter noch extern */
export const isUnassigned = (t: Task) => !t.assigneeIds.length && !t.externalIds?.length;

/** Zählt die Aufgabe für diese Person (Zahl, Persönlich-Filter, Meine Aufgaben, Zeitleiste)? */
export function countsFor(s: State, t: Task, userId: ID = s.me): boolean {
  if (t.assigneeIds.includes(userId)) return true;
  const key = unassignedRole(s);
  return !!key && isUnassigned(t) && roleHolders(s, t.projectId, key).includes(userId);
}

/** Zur Auswahl: Projektleitung und die internen Rollen aus Vorlagen und Projekten (je Schlüssel einmal) */
export function unassignedRoleOptions(s: State): { key: string; label: string }[] {
  const out = new Map<string, string>([[LEAD_ROLE, tr("common.projectLead")]]);
  for (const t of s.templates) for (const r of t.roles) if (r.kind === "person" && !out.has(r.key)) out.set(r.key, r.label);
  for (const p of s.projects) for (const r of p.roles) if (r.kind === "person" && !out.has(r.key)) out.set(r.key, r.label);
  const chosen = unassignedRole(s);
  if (chosen && !out.has(chosen)) out.set(chosen, chosen);
  return [...out].map(([key, label]) => ({ key, label }));
}
