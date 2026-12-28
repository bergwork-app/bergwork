// Termin eines Projekts (Spalte „Abgabe/Termin“ der Projekttabelle, N13): welche Datums-Eigenschaft als Termin gilt,
// legt das Unternehmen fest (`setup.deadlineVariable`, auch aus einer Unternehmensvorlage); ohne Einstellung gilt die
// erste Datums-Eigenschaft des Projekts. Kein fester Variablenschlüssel im Code.

import type { Project, State, Variable } from "./types";

/** Datums-Eigenschaften aus Vorlagen und Projekten (Schlüssel einmal, Name der ersten Fundstelle) */
export function dateVariables(s: State): { key: string; label: string }[] {
  const out = new Map<string, string>();
  for (const v of [...s.templates.flatMap((t) => t.variables), ...s.projects.flatMap((p) => p.variables)]) if (v.type === "date" && !out.has(v.key)) out.set(v.key, v.label);
  return [...out].map(([key, label]) => ({ key, label }));
}

/** Variable, die bei diesem Projekt als Termin gilt */
export function deadlineVariable(s: State, p: Pick<Project, "variables">): Variable | undefined {
  const key = s.setup?.deadlineVariable;
  return key ? p.variables.find((v) => v.key === key) : p.variables.find((v) => v.type === "date");
}

/** Termin als Tag `YYYY-MM-DD` (leer = keiner) */
export function deadlineOf(s: State, p: Pick<Project, "variables">): string {
  const v = deadlineVariable(s, p)?.value ?? "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "";
}

/** Spaltenkopf: Name der eingestellten Eigenschaft, sonst null (Standardbeschriftung) */
export function deadlineLabel(s: State): string | null {
  const key = s.setup?.deadlineVariable;
  return key ? dateVariables(s).find((x) => x.key === key)?.label ?? null : null;
}

export function setDeadlineVariable(s: State, key: string | undefined) {
  if (!s.setup) return;
  if (key) s.setup.deadlineVariable = key;
  else delete s.setup.deadlineVariable;
}
