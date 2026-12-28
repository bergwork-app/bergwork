// Ansichtsmodell des Aufgabenreiters: welche Aufgaben, welche Spalten, welche Filter.

import type { Bucket, ID, Scope, State, StatusDef, StatusKind, Task, TaskColor } from "../../domain/types";
import { bucketOf, bucketsOf, isCompleted, project, remindsOf, taskKind, visibleProjects, waitExpired } from "../../domain/selectors";
import { STATUS_KINDS, canBeDefault, kindLabel } from "../../domain/status";
import { bucketOfKind, defaultBucketOf, workflowFor } from "../../domain/tasks";
import { addDays, dayKey, startOfWeek } from "../../domain/dates";
import { trackedTime } from "../../domain/time";
import { externalsInUse, matchesPeople } from "../../domain/tasks-external";
import { t as tr } from "../../i18n";
import { countsFor } from "../../domain/responsibility";
import "../../i18n/mobil";

/** bucket = Status eines Projekts; kind = Grundart (projektübergreifend); status = gleichnamige Status zusammen; due = Fälligkeit */
export type Grouping = "bucket" | "kind" | "status" | "person" | "due";
/** Fälligkeitsgruppe am Desktop (Board, Tabelle); erledigte Aufgaben stehen unter Erledigt (Grundart-Spalte) */
export type DueSlot = "overdue" | "today" | "week" | "later" | "none";
export const DUE_SLOTS: DueSlot[] = ["overdue", "today", "week", "later", "none"];
export type DueFilter = "all" | "overdue" | "today" | "week" | "none";

export interface Filters {
  q: string;
  people: ID[];
  due: DueFilter;
  colors: TaskColor[];
}

export const NO_FILTERS: Filters = { q: "", people: [], due: "all", colors: [] };

export const DUE_LABEL: Record<DueFilter, string> = {
  get all() { return tr("common.all"); },
  get overdue() { return tr("tasks.overdue"); },
  get today() { return tr("tasks.dueToday"); },
  get week() { return tr("common.thisWeek"); },
  get none() { return tr("tasks.noDate"); },
};

export interface Column {
  id: string;
  title: string;
  /** Grundart-Spalte (auch: Grundart aller Status einer Statusname-Spalte) */
  kind?: StatusKind;
  /** Aussehen der Spalte (Symbol, Farbe) */
  status?: StatusDef;
  /** Statusname-Spalte: Status mit diesem Namen je Projekt */
  statusName?: string;
  bucket?: Bucket;
  /** Personenspalte; null = nicht zugewiesen */
  personId?: ID | null;
  /** Spalte eines externen Zuständigen (Kontakt) */
  externalId?: ID;
  /** Vorschau (Projekt ohne Buckets): Position im Ablauf, der Bucket entsteht mit der ersten Aufgabe (`bucketAt`) */
  draft?: number;
  /** Fälligkeitsgruppe: Ablegen setzt das Datum */
  due?: DueSlot;
  tasks: Task[];
}

/** Aufgaben im Kontext: Projekt, meine (persönlich) oder alle (Unternehmen) */
export function scopeTasks(s: State, scope: Scope, projectId: ID | null): Task[] {
  if (projectId) return s.tasks.filter((t) => t.projectId === projectId && !t.deleted);
  const projects = new Set(visibleProjects(s).map((p) => p.id));
  return s.tasks.filter((t) => !t.deleted && projects.has(t.projectId) && (scope === "company" || countsFor(s, t)));
}

export function applyFilters(s: State, tasks: Task[], f: Filters): Task[] {
  const q = f.q.trim().toLowerCase();
  const today = dayKey(new Date());
  const weekEnd = dayKey(addDays(startOfWeek(new Date()), 6));
  return tasks.filter((t) => {
    if (q) {
      const p = project(s, t.projectId);
      const hay = `${t.title} ${t.notes} ${p?.name ?? ""} ${t.checklist.map((c) => c.text).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (!matchesPeople(t, f.people)) return false;
    if (f.colors.length && !f.colors.includes(t.color)) return false;
    switch (f.due) {
      case "overdue":
        return !!t.due && t.due < today && remindsOf(s, t);
      case "today":
        return t.due === today;
      case "week":
        return !!t.due && t.due <= weekEnd;
      case "none":
        return !t.due;
      default:
        return true;
    }
  });
}

// ein Collator für alle Vergleiche (gleiches Ergebnis wie `localeCompare` ohne Argumente, ohne je Aufruf einen anzulegen)
const compareText = new Intl.Collator().compare;
const byOrder = (a: Task, b: Task) => a.order - b.order || compareText(a.createdAt, b.createdAt);

export function buildColumns(s: State, tasks: Task[], grouping: Grouping, projectId: ID | null, now = new Date()): Column[] {
  if (grouping === "due") return dueColumns(s, tasks, now);
  if (grouping === "bucket" && projectId) {
    const buckets = bucketsOf(s, projectId);
    // noch keine Buckets (leere Vorlage, Ordner-Projekt): den Ablauf zeigen, den die erste Aufgabe anlegt – erst dann
    // entstehen die Buckets (ein unberührtes Ordner-Projekt bleibt so in Microsoft 365 unsichtbar)
    if (!buckets.length) {
      const flow = workflowFor(s, projectId);
      const marked = flow.findIndex((b) => b.isDefault && canBeDefault(b));
      const start = marked >= 0 ? marked : Math.max(0, flow.findIndex(canBeDefault));
      return flow.map((b, i) => ({ id: `draft:${i}`, title: b.name, kind: b.kind, status: b, draft: i, tasks: i === start ? [...tasks].sort(byOrder) : [] }));
    }
    // Aufgaben ohne (gültigen) Bucket – z. B. Bucket in Planner gelöscht – stehen im ersten offenen Bucket
    const known = new Set(buckets.map((b) => b.id));
    const home = defaultBucketOf(s, projectId);
    return buckets.map((b) => ({ id: b.id, title: b.name, kind: b.kind, status: b, bucket: b, tasks: tasks.filter((t) => t.bucketId === b.id || (b === home && !known.has(t.bucketId))).sort(byOrder) }));
  }
  if (grouping === "person") {
    const people = [...s.people].sort((a, b) => (a.id === s.me ? -1 : b.id === s.me ? 1 : a.name.localeCompare(b.name)));
    // wie Planner „Zugewiesen an“: Offenes oben (Fälligkeit zuerst), Erledigtes am Ende
    const today = dayKey(now);
    const rank = (t: Task) => (isCompleted(s, t) ? 2 : t.due && t.due.slice(0, 10) < today ? 0 : 1);
    const byWork = (a: Task, b: Task) => rank(a) - rank(b) || (rank(a) < 2 ? compareText(a.due ?? "9999", b.due ?? "9999") : 0) || byOrder(a, b);
    return [
      ...people.map((p) => ({ id: `person:${p.id}`, title: p.name, personId: p.id, tasks: tasks.filter((t) => t.assigneeIds.includes(p.id)).sort(byWork) })),
      // Externe nur, wenn bei ihnen gerade etwas liegt – sonst wären es Dutzende leere Spalten
      ...externalsInUse(s, tasks).map((c) => ({ id: `ext:${c.id}`, title: c.name, externalId: c.id, tasks: tasks.filter((t) => t.externalIds?.includes(c.id)).sort(byWork) })),
      { id: "person:none", title: tr("tasks.unassigned"), personId: null, tasks: tasks.filter((t) => !t.assigneeIds.length && !t.externalIds?.length).sort(byWork) },
    ];
  }
  // projektübergreifend: Status der sichtbaren Projekte (bzw. der gezeigten Aufgaben)
  const projects = new Set([...visibleProjects(s).map((p) => p.id), ...tasks.map((t) => t.projectId)]);
  const statuses = s.buckets.filter((b) => projects.has(b.projectId));
  if (grouping === "status") return statusColumns(s, tasks, statuses);
  // einmal über alle Aufgaben gruppieren (Unternehmen: Tausende), Reihenfolge innerhalb der Gruppe wie in `tasks`
  const byKind = new Map<string, Task[]>();
  for (const t of tasks) {
    // Warten abgelaufen: wieder bei den offenen (nicht in der eingeklappten Wartet-Gruppe)
    const k = waitExpired(s, t) ? "open" : taskKind(s, t);
    const list = byKind.get(k);
    if (list) list.push(t);
    else byKind.set(k, [t]);
  }
  const used = new Set([...statuses.map((b) => b.kind), ...byKind.keys()]);
  return STATUS_KINDS.filter((k) => used.has(k) || k === "open" || k === "done").map((k) => {
    const title = kindLabel(k, s);
    return { id: `kind:${k}`, title, kind: k, status: { name: title, kind: k }, tasks: (byKind.get(k) ?? []).sort(byOrder) };
  });
}

/** Gleichnamige Status verschiedener Projekte als eine Spalte (Linear-artig); Reihenfolge nach Grundart, dann Position */
function statusColumns(s: State, tasks: Task[], statuses: Bucket[]): Column[] {
  const key = (b: Pick<StatusDef, "name">) => b.name.trim().toLowerCase();
  const groups = new Map<string, Bucket[]>();
  for (const b of statuses) groups.set(key(b), [...(groups.get(key(b)) ?? []), b]);
  const rank = (list: Bucket[]) => Math.min(...list.map((b) => STATUS_KINDS.indexOf(b.kind) * 1000 + b.order));
  return [...groups.entries()]
    .sort((a, b) => rank(a[1]) - rank(b[1]))
    .map(([k, list]) => {
      const first = [...list].sort((a, b) => a.order - b.order)[0]!;
      const ids = new Set(list.map((b) => b.id));
      return { id: `status:${k}`, title: first.name, kind: first.kind, status: first, statusName: first.name, tasks: tasks.filter((t) => ids.has(t.bucketId)).sort(byOrder) };
    })
    .filter((c) => c.tasks.length || statuses.some((b) => key(b) === key(c.status)));
}

export type SortKey = "manual" | "title" | "due" | "status" | "time" | "project";

export function sortTasks(s: State, tasks: Task[], key: SortKey, dir: 1 | -1): Task[] {
  if (key === "manual") return tasks;
  const order = (t: Task) => STATUS_KINDS.indexOf(taskKind(s, t));
  const val = (t: Task): string | number => {
    switch (key) {
      case "title":
        return t.title.toLowerCase();
      case "due":
        return t.due ?? (dir === 1 ? "9999" : "0000");
      case "status":
        return order(t) * 1000 + (bucketOf(s, t)?.order ?? 0);
      case "time":
        return trackedTime(s, { taskId: t.id });
      case "project":
        return project(s, t.projectId)?.number ?? "";
    }
  };
  // Schlüssel je Aufgabe einmal berechnen (nicht bei jedem Vergleich)
  const keys = new Map(tasks.map((t) => [t, val(t)] as const));
  return [...tasks].sort((a, b) => {
    const x = keys.get(a)!;
    const y = keys.get(b)!;
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });
}

/**
 * Ziel-Status einer Spalte im Projekt einer Aufgabe: Bucket-Spalte direkt; Statusname-Spalte → gleichnamiger Status,
 * sonst wie Grundart; Grundart-Spalte → aktueller Status, wenn er passt, sonst Startstatus bzw. erster dieser Art.
 */
export function columnTarget(s: State, col: Column, projectId: ID, taskId?: ID): Bucket | undefined {
  if (col.bucket) return col.bucket.projectId === projectId ? col.bucket : undefined;
  const current = taskId ? bucketOf(s, s.tasks.find((t) => t.id === taskId)!) : undefined;
  if (col.statusName) {
    const name = col.statusName.trim().toLowerCase();
    if (current?.name.trim().toLowerCase() === name) return current;
    const same = bucketsOf(s, projectId).find((b) => b.name.trim().toLowerCase() === name);
    if (same) return same;
  }
  if (!col.kind) return undefined;
  if (current?.kind === col.kind && !col.statusName) return current;
  return bucketOfKind(s, projectId, col.kind);
}

// ---------------------------------------------------------------- Fälligkeit (Board und Tabelle)

const SLOT_TITLE: Record<DueSlot, string> = {
  get overdue() { return tr("mobil.dueOverdue"); },
  get today() { return tr("mobil.dueToday"); },
  get week() { return tr("mobil.dueWeek"); },
  get later() { return tr("mobil.dueLater"); },
  get none() { return tr("mobil.dueNone"); },
};

/** Tage der Gruppen: heute, letzter Tag dieser Woche (Sonntag) */
function dueBounds(now: Date) {
  return { today: dayKey(now), weekEnd: dayKey(addDays(startOfWeek(now), 6)) };
}

export function dueSlotOf(due: string | undefined, now = new Date()): DueSlot {
  if (!due) return "none";
  const { today, weekEnd } = dueBounds(now);
  return due < today ? "overdue" : due === today ? "today" : due <= weekEnd ? "week" : "later";
}

/**
 * Überfällig, Heute, Diese Woche (ab morgen; sonntags leer und ausgeblendet), Später, Ohne Datum, Erledigt. Innerhalb
 * einer Gruppe nach Datum, dann wie im Board.
 */
export function dueColumns(s: State, tasks: Task[], now = new Date()): Column[] {
  const { today, weekEnd } = dueBounds(now);
  const by = new Map<DueSlot | "done", Task[]>();
  for (const t of tasks) {
    const k = isCompleted(s, t) ? "done" : dueSlotOf(t.due, now);
    const list = by.get(k);
    if (list) list.push(t);
    else by.set(k, [t]);
  }
  const sorted = (list: Task[] = []) => list.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || byOrder(a, b));
  const doneTitle = kindLabel("done", s);
  return [
    ...DUE_SLOTS.filter((k) => k !== "week" || today < weekEnd).map((k): Column => ({ id: `due:${k}`, title: SLOT_TITLE[k], due: k, tasks: sorted(by.get(k)) })),
    { id: "due:done", title: doneTitle, kind: "done", status: { name: doneTitle, kind: "done" }, tasks: sorted(by.get("done")) },
  ];
}

/**
 * Datum beim Ablegen in eine Gruppe: Heute = heute, Diese Woche = morgen, Später = Montag nächster Woche, Ohne Datum =
 * keins. Liegt das bisherige Datum schon in der Gruppe, bleibt es. Überfällig ergibt sich nur aus dem Datum (`null`).
 */
export function dueForSlot(slot: DueSlot, current: string | undefined, now = new Date()): string | undefined | null {
  if (slot === "overdue") return null;
  if (slot === "none") return undefined;
  if (current && dueSlotOf(current, now) === slot) return current;
  if (slot === "today") return dayKey(now);
  if (slot === "week") return dayKey(addDays(now, 1));
  return dayKey(addDays(startOfWeek(now), 7));
}
