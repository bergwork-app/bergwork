// Mehrere gewählte Aufgaben in eine Spalte ziehen: die ganze Auswahl ändert sich (Explorer, Planner), in einem Schritt.
// Status, Vorschauspalte, Fälligkeitsgruppe oder Person – je Aufgabe wie beim Ziehen einer einzelnen. Was nicht geht
// (Freigabe, fehlender Status, „überfällig“), kommt mit Grund zurück, statt still zu verschwinden.

import type { ID, State } from "../../domain/types";
import { bucketsOf, isCompleted, project } from "../../domain/selectors";
import { addBucket, bucketAt, bucketOfKind, completeTask, placeTask, setAssignees, setDue } from "../../domain/tasks";
import { flagOf } from "../../domain/status";
import { setExternals } from "../../domain/tasks-external";
import { columnTarget, dueForSlot, type Column } from "./model";
import { t as tr } from "../../i18n";
import "../../i18n/planung";

export interface GroupOutcome {
  moved: number;
  /** Prüfstatus, in dem Aufgaben ohne Freigaberecht gelandet sind */
  review?: string;
  /** nicht geändert, mit Grund; `missing`: dem Projekt fehlt der Status der Spalte (Ausweg: `addColumnStatus`) */
  failed: { id: ID; reason: string; missing?: ID }[];
}

/**
 * Status der Spalte im Projekt anlegen (Ausweg, wenn ein Projekt die Grundart bzw. den Statusnamen nicht hat): Name der
 * Spalte, ihre Grundart; vor den erledigten/verworfenen, erledigte/verworfene ans Ende.
 */
export function addColumnStatus(d: State, projectId: ID, to: Column): ID {
  const kind = to.kind ?? "open";
  const list = bucketsOf(d, projectId);
  const end = kind === "done" || kind === "canceled" ? -1 : list.findIndex((b) => b.kind === "done" || b.kind === "canceled" || flagOf(b, "countsDone"));
  const after = end > 0 ? list[end - 1]!.id : end === 0 ? undefined : list.at(-1)?.id;
  const id = addBucket(d, projectId, { name: to.statusName ?? to.title, kind }, after);
  if (end === 0) {
    // vor allen anderen (Ablauf beginnt mit Erledigtem): an den Anfang
    const all = bucketsOf(d, projectId);
    const b = all.find((x) => x.id === id)!;
    all.splice(all.indexOf(b), 1);
    all.unshift(b);
    all.forEach((x, i) => (x.order = i));
  }
  return id;
}

/** Alle `ids` nach `to` (aus der Spalte `from` der gezogenen Aufgabe); ändert `d` (Immer-Entwurf) */
export function dropGroup(d: State, ids: ID[], from: Column, to: Column, above: ID | null, below: ID | null, now = new Date()): GroupOutcome {
  const out: GroupOutcome = { moved: 0, failed: [] };
  const fail = (id: ID, reason: string) => void out.failed.push({ id, reason });
  for (const id of ids) {
    const t = d.tasks.find((x) => x.id === id && !x.deleted);
    if (!t) continue;
    if (to.due) {
      const due = dueForSlot(to.due, t.due);
      if (due === null) {
        fail(id, tr("planung.noDropOverdue"));
        continue;
      }
      const reopen = isCompleted(d, t) ? bucketOfKind(d, t.projectId, "open") : undefined;
      if (due === t.due && !reopen) continue;
      setDue(d, id, due);
      if (reopen) {
        const r = placeTask(d, id, reopen.id, null, null, now);
        if (!r.ok) fail(id, r.reason);
      }
      out.moved += 1;
      continue;
    }
    if (to.draft !== undefined || to.bucket || to.kind) {
      const b =
        to.draft !== undefined
          ? bucketAt(d, t.projectId, to.draft)
          : to.bucket
            ? to.bucket.projectId === t.projectId
              ? to.bucket
              : undefined
            : columnTarget(d, to, t.projectId, t.id);
      if (!b) {
        // Projekt ohne erledigten Status: abhaken wie der Haken
        if (to.kind === "done") {
          const r = completeTask(d, id, now);
          if (r.ok) out.moved += 1;
          else fail(id, r.reason);
        } else if (to.bucket) fail(id, tr("tasks.bucketBelongsToADifferent"));
        else out.failed.push({ id, reason: tr("tasks.hasNoBucket", { name: project(d, t.projectId)?.name, title: to.title }), missing: t.projectId });
        continue;
      }
      const r = placeTask(d, id, b.id, above, below, now);
      if (!r.ok) fail(id, r.reason);
      else {
        out.moved += 1;
        if (r.review) out.review = r.review;
      }
      continue;
    }
    // Personenspalte: wie bei einer Aufgabe – Externe kommen dazu, zwischen Personen wird umgehängt
    let people = t.assigneeIds.filter((p) => p !== from.personId || !!to.externalId);
    if (to.personId && !people.includes(to.personId)) people = [...people, to.personId];
    if (to.personId === null) people = [];
    setAssignees(d, id, people);
    let ext = (t.externalIds ?? []).filter((c) => c !== from.externalId);
    if (to.externalId && !ext.includes(to.externalId)) ext = [...ext, to.externalId];
    if (to.personId === null) ext = [];
    setExternals(d, id, ext);
    out.moved += 1;
  }
  return out;
}

/** Ausweg nach `dropGroup`: fehlende Status der Spalte in den betroffenen Projekten anlegen und dorthin verschieben */
export function dropIntoNewStatus(d: State, out: GroupOutcome, from: Column, to: Column, above: ID | null, below: ID | null, now = new Date()): GroupOutcome {
  const missing = out.failed.filter((f) => f.missing);
  for (const pid of new Set(missing.map((f) => f.missing!))) addColumnStatus(d, pid, to);
  return dropGroup(d, missing.map((f) => f.id), from, to, above, below, now);
}
