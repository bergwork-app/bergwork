// Doppelte Buckets (Rückmeldung 23.11.2026: Buckets erscheinen doppelt, ohne dass sie jemand doppelt angelegt hat): Zwei
// Geräte bzw. Personen haben denselben Ablauf eines Projekts ohne Buckets je selbst in Planner angelegt (0.1.19 legt
// blind an; interne Notiz buckets-doppelt-0120). Hier: gleichnamige Buckets eines Projekts erkennen und nach
// Bestätigung zusammenführen – Aufgaben in den ersten, danach nur leere Doppel löschen. Nie still.

import type { Bucket, ID, State } from "./types";
import { bucketsOf } from "./selectors";
import { assignDef, normalizeDefault, workflowGaps } from "./status";
import { moveTask } from "./tasks";
import { rawItems, where } from "./draft";

/** Vergleichsschlüssel eines Bucket-Namens: Groß/klein, Leerraum am Rand und doppelte Leerzeichen zählen nicht */
export const bucketKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase("de");

export interface BucketDuplicate {
  /** bleibt: der erste (Reihenfolge im Board) */
  keep: Bucket;
  /** gleichnamige weitere */
  extra: Bucket[];
  /** Aufgaben in den Doppeln (wandern in `keep`) */
  tasks: number;
}

/** Gleichnamige Buckets eines Projekts (je Name eine Gruppe, nur ab zwei) */
export function duplicateBuckets(s: State, projectId: ID): BucketDuplicate[] {
  const groups = new Map<string, Bucket[]>();
  for (const b of bucketsOf(s, projectId)) groups.set(bucketKey(b.name), [...(groups.get(bucketKey(b.name)) ?? []), b]);
  const out: BucketDuplicate[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const [keep, ...extra] = list;
    const ids = new Set(extra.map((b) => b.id));
    out.push({ keep: keep!, extra, tasks: s.tasks.filter((t) => ids.has(t.bucketId) && !t.deleted).length });
  }
  return out;
}

/**
 * Beim Zusammenführen entfernte Buckets dieser Sitzung (lokale ID → Planner-ID): Rückgängig bringt sie mit ihrer
 * Planner-ID zurück; der Abgleich legt sie dann neu an, statt sie für „aus Microsoft 365 gekommen“ zu halten
 * (graph/ops.ts `bucket.restore`).
 */
const mergedAway = new Map<ID, string>();

export function wasMergedAway(id: ID): boolean {
  return mergedAway.has(id);
}

/** Nur für Tests */
export function resetMergedAway(): void {
  mergedAway.clear();
}

export interface MergeResult {
  /** verschobene Aufgaben */
  moved: number;
  /** gelöschte (leere) Doppel */
  removed: number;
  /** Doppel, die nicht leer wurden (Aufgabe ließ sich nicht verschieben) und darum bleiben */
  kept: number;
}

/**
 * Doppelte Buckets eines Projekts zusammenführen: Aufgaben der Doppel in den ersten gleichnamigen Bucket, dann jedes
 * Doppel löschen, das danach leer ist (in Planner prüft `bucket.delete` vorher noch einmal, ob er dort leer ist).
 * Trägt nur ein Doppel die bestätigte Bedeutung (der erste ist ein geratener fremder Bucket), übernimmt der erste sie.
 */
export function mergeDuplicateBuckets(s: State, projectId: ID, now = new Date()): MergeResult {
  const result: MergeResult = { moved: 0, removed: 0, kept: 0 };
  for (const dup of duplicateBuckets(s, projectId)) {
    const keep = s.buckets.find((b) => b.id === dup.keep.id)!;
    const confirmed = keep.unconfirmed ? dup.extra.find((b) => !b.unconfirmed) : undefined;
    if (confirmed) {
      assignDef(keep, { ...confirmed, name: keep.name, isDefault: keep.isDefault || confirmed.isDefault || undefined });
      delete keep.unconfirmed;
    } else if (dup.extra.some((b) => b.isDefault)) keep.isDefault = true;
    for (const extra of dup.extra) {
      for (const t of where(s.tasks, (x) => x.bucketId === extra.id)) {
        if (t.deleted) {
          t.bucketId = keep.id;
          continue;
        }
        if (moveTask(s, t.id, keep.id, null, now).ok && t.bucketId === keep.id) result.moved += 1;
      }
      if (s.tasks.some((t) => t.bucketId === extra.id)) {
        result.kept += 1;
        continue;
      }
      if (extra.graph) mergedAway.set(extra.id, extra.graph.id);
      s.buckets = rawItems(s.buckets).filter((b) => b.id !== extra.id);
      result.removed += 1;
    }
  }
  const rest = bucketsOf(s, projectId);
  rest.forEach((b, i) => (b.order = i));
  // genau ein Startstatus, wenn der Ablauf vollständig ist (status.ts `workflowGaps`; Lücken füllt erst das neue Projekt)
  const gaps = workflowGaps(rest);
  if (rest.length && gaps.doneAt === undefined && !gaps.addDone && !gaps.addStart) normalizeDefault(rest);
  return result;
}
