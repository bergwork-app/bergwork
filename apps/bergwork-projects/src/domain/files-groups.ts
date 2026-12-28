// Dateiliste gruppiert nach Datum (Explorer „Gruppieren nach › Änderungsdatum“). Rückmeldung 24.11.2026 zum Downloads-Ordner:
// es wird nicht nach Tagen gruppiert, ältere Ordner stehen ganz oben.
//
// - Gruppen wie im Explorer: Heute, Gestern, Anfang dieser Woche, Letzte Woche, Anfang dieses Monats, Früher in diesem
//   Jahr, Vor langer Zeit. Die Woche beginnt am Montag; Gruppen, die sich überschneiden (Montag: „Anfang dieser Woche“),
//   bleiben leer und erscheinen nicht. Neueste Gruppe zuerst, innerhalb der Gruppe gilt die Sortierung.
// - Ordner stehen innerhalb der Gruppe zwischen den Dateien (nicht oben), wie im Explorer.
// - Downloads gruppiert standardmäßig, alle anderen Ordner nur auf Wunsch (Ansicht › Gruppieren nach).
// Sehr große Ordner (Datei-Index) gruppiert der Index selbst mit denselben Grenzen (`dateBounds`, Rust `index.list`).

import type { FileNode } from "./types";
import { addDays, startOfDay, startOfMonth, startOfWeek } from "./dates";

export type FileGrouping = "none" | "date";

export const DATE_GROUPS = ["today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "thisYear", "older"] as const;
export type DateGroup = (typeof DATE_GROUPS)[number];

/** Untergrenzen der Gruppen (ms) in Rangfolge – Heute … Früher in diesem Jahr; was darunter liegt, ist „Vor langer Zeit“ */
export function dateBounds(now: Date): number[] {
  const today = startOfDay(now);
  const week = startOfWeek(now);
  return [today, addDays(today, -1), week, addDays(week, -7), startOfMonth(now), new Date(now.getFullYear(), 0, 1)].map((d) => d.getTime());
}

/** Gruppe eines Zeitpunkts: die erste Grenze, die er erreicht (Zukunft zählt als Heute) */
export function dateGroupIndex(ms: number, bounds: number[]): number {
  const i = bounds.findIndex((b) => ms >= b);
  return i < 0 ? bounds.length : i;
}

export interface FileGroup {
  key: DateGroup;
  items: FileNode[];
}

/** Datum, nach dem gruppiert wird: im Papierkorb das Löschdatum, sonst die Änderung */
export const groupDate = (n: FileNode) => Date.parse(n.trashedAt ?? n.modifiedAt) || 0;

/** In Gruppen teilen; die Reihenfolge innerhalb bleibt die der (sortierten) Eingabe. Leere Gruppen fehlen. */
export function groupByDate(nodes: FileNode[], now = new Date()): FileGroup[] {
  const bounds = dateBounds(now);
  const buckets: FileNode[][] = DATE_GROUPS.map(() => []);
  for (const n of nodes) buckets[dateGroupIndex(groupDate(n), bounds)]!.push(n);
  return DATE_GROUPS.map((key, i) => ({ key, items: buckets[i]! })).filter((g) => g.items.length);
}
