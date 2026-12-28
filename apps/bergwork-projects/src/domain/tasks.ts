// Aufgaben und Buckets als reine Zustandsfunktionen (Planner-Ersatz).
// Regeln: Status = Bucket; Grundart und Eigenschaften des Status tragen die Bedeutung (domain/status.ts):
// „zählt als erledigt“ setzt completedAt, nicht handlungsfähige Status beenden eine laufende Tätigkeit daran.
// Neue und wieder geöffnete Aufgaben landen im Startstatus. Gelöschte Aufgaben bleiben als Tombstone.

import type { Bucket, ChecklistItem, ID, State, StatusDef, StatusKind, Task, TaskAttachment, TaskColor } from "./types";
import { bucketsOf } from "./selectors";
import { canBeDefault, companyWorkflow, completeWorkflow, copyDef, flagOf, kindLabel, moveInList, normalizeDefault, patchStatusList, type StatusPatch } from "./status";
import { stableId, uid } from "./id";
import { nextDue } from "./tasks-planner";
import { fromDayKey } from "./dates";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { approvalGate } from "./approval";

/** `review`: statt erledigt zur Freigabe in diesen Prüfstatus gelegt (domain/approval.ts) */
export type TaskResult = { ok: true; review?: string } | { ok: false; reason: string };

const stamp = (now: Date) => now.toISOString();

function log(s: State, t: Task, text: string, now: Date, fromBucketId?: ID) {
  t.history = [...(t.history ?? []), { at: stamp(now), by: s.me, text, ...(fromBucketId ? { fromBucketId } : {}) }].slice(-50);
}

const findTask = (s: State, id: ID) => findIn(s.tasks, (t) => t.id === id);
const bucketName = (s: State, id: ID) => findIn(s.buckets, (b) => b.id === id)?.name ?? "?";

/** Startstatus eines Projekts (neue Aufgaben, Wiedereröffnen) */
export function defaultBucketOf(s: State, projectId: ID): Bucket | undefined {
  const list = bucketsOf(s, projectId);
  return list.find((b) => b.isDefault && canBeDefault(b)) ?? list.find(canBeDefault) ?? list[0];
}

/** Status einer Grundart im Projekt: der Startstatus, wenn er passt, sonst der erste dieser Grundart */
export function bucketOfKind(s: State, projectId: ID, kind: StatusKind): Bucket | undefined {
  const list = bucketsOf(s, projectId);
  const start = defaultBucketOf(s, projectId);
  if (start?.kind === kind) return start;
  return list.find((b) => b.kind === kind && (kind !== "done" || flagOf(b, "countsDone"))) ?? list.find((b) => b.kind === kind) ?? (kind === "done" ? doneBucketOf(s, projectId) : undefined);
}

/** Erster Status, der als erledigt zählt (Erledigt-Haken) */
export function doneBucketOf(s: State, projectId: ID): Bucket | undefined {
  const list = bucketsOf(s, projectId);
  return list.find((b) => b.kind === "done" && flagOf(b, "countsDone")) ?? list.find((b) => flagOf(b, "countsDone"));
}

/** Laufende Tätigkeiten (aller Personen) an einer Aufgabe beenden */
export function stopTaskActivities(s: State, taskId: ID, now = new Date()) {
  const nowIso = stamp(now);
  for (const a of where(s.activities, (x) => x.taskId === taskId && !x.end)) {
    if (new Date(nowIso) <= new Date(a.start)) s.activities = rawItems(s.activities).filter((x) => x !== a);
    else a.end = nowIso;
  }
  if (s.timerMemory?.taskId === taskId) s.timerMemory = null;
}

/** Bedeutung des Status auf die Aufgabe übertragen */
function applyStatus(s: State, t: Task, st: StatusDef, now: Date) {
  if (flagOf(st, "stopsTimer")) stopTaskActivities(s, t.id, now);
  if (flagOf(st, "countsDone")) t.completedAt ??= stamp(now);
  else delete t.completedAt;
}

/** Reihenfolge innerhalb eines Buckets neu durchnummerieren */
function renumber(s: State, bucketId: ID) {
  s.tasks
    .filter((t) => t.bucketId === bucketId && !t.deleted)
    .sort((a, b) => a.order - b.order)
    .forEach((t, i) => (t.order = (i + 1) * 10));
}

export interface NewTask {
  projectId: ID;
  bucketId?: ID;
  title: string;
  assigneeIds?: ID[];
  due?: string;
  color?: TaskColor;
  notes?: string;
  /** oben statt unten einfügen */
  top?: boolean;
}

/** Ablauf, den ein Projekt ohne Buckets bekommt: der seiner Vorlage, sonst der des Unternehmens */
export function workflowFor(s: State, projectId: ID): StatusDef[] {
  const templateId = s.projects.find((p) => p.id === projectId)?.templateId;
  const own = templateId ? s.templates.find((t) => t.id === templateId)?.buckets : undefined;
  return own?.length ? completeWorkflow(own) : companyWorkflow(s);
}

/**
 * ID eines Buckets, den der Ablauf eines leeren Projekts anlegt: aus Projekt und Stelle, auf jedem Gerät gleich. Legen
 * zwei Geräte im selben leeren Projekt gleichzeitig eine Aufgabe an, entstehen so dieselben Buckets statt zweier Abläufe
 * (To Do: `projekt.json` `statuses` je `id`; Planner: `createFlow` übernimmt gleichnamige).
 */
export const flowBucketId = (projectId: ID, order: number) => stableId("b", `${projectId}|ablauf|${order}`);

/** Projekt ohne Buckets (leere Vorlage, alles gelöscht, nur Ordner): beim ersten Bedarf den Ablauf anlegen */
export function ensureBuckets(s: State, projectId: ID): void {
  if (bucketsOf(s, projectId).length || !s.projects.some((p) => p.id === projectId)) return;
  workflowFor(s, projectId).forEach((b, order) => s.buckets.push({ ...b, id: flowBucketId(projectId, order), projectId, order }));
}

/** Bucket an Position `index` des Ablaufs; legt die Buckets eines Projekts ohne Buckets dafür an (Vorschauspalte) */
export function bucketAt(s: State, projectId: ID, index: number): Bucket | undefined {
  ensureBuckets(s, projectId);
  return bucketsOf(s, projectId)[index];
}

/**
 * Bucket eines Ziels: angegeben, sonst die Spalte des künftigen Ablaufs (`bucketIndex`; legt die Buckets mit festen IDs
 * an), sonst keiner (Startstatus)
 */
export function bucketForTarget(s: State, target: { projectId: ID; bucketId?: ID; bucketIndex?: number }): ID | undefined {
  if (target.bucketId || target.bucketIndex === undefined) return target.bucketId;
  return bucketAt(s, target.projectId, target.bucketIndex)?.id;
}

/** Neue Aufgabe; ohne Bucket landet sie im Startstatus. */
export function addTask(s: State, input: NewTask, now = new Date()): ID {
  ensureBuckets(s, input.projectId);
  const buckets = bucketsOf(s, input.projectId);
  const bucket = buckets.find((b) => b.id === input.bucketId) ?? defaultBucketOf(s, input.projectId);
  if (!bucket) throw new Error(tr("common.projectHasNoBuckets"));
  const siblings = where(s.tasks, (t) => t.bucketId === bucket.id && !t.deleted);
  const order = input.top ? Math.min(0, ...siblings.map((t) => t.order)) - 10 : Math.max(0, ...siblings.map((t) => t.order)) + 10;
  const id = uid("task");
  const task: Task = {
    id,
    projectId: input.projectId,
    bucketId: bucket.id,
    title: input.title.trim() || tr("common.newTask"),
    notes: input.notes ?? "",
    assigneeIds: input.assigneeIds ?? [],
    createdBy: s.me,
    due: input.due,
    color: input.color ?? "default",
    order,
    checklist: [],
    createdAt: stamp(now),
  };
  log(s, task, tr("files.created2"), now);
  if (flagOf(bucket, "countsDone")) task.completedAt = stamp(now);
  s.tasks.push(task);
  touchProject(s, input.projectId, now);
  return id;
}

function touchProject(s: State, projectId: ID, now: Date) {
  const p = s.projects.find((x) => x.id === projectId);
  if (p) p.lastActivity = stamp(now);
}

export function renameTask(s: State, id: ID, title: string, now = new Date()) {
  const t = findTask(s, id);
  if (!t || !title.trim() || t.title === title.trim()) return;
  t.title = title.trim();
  log(s, t, tr("tasks.renamedTo", { title: t.title }), now);
}

export function setNotes(s: State, id: ID, notes: string) {
  const t = findTask(s, id);
  if (t) t.notes = notes;
}

export function setDue(s: State, id: ID, due: string | undefined, now = new Date()) {
  const t = findTask(s, id);
  if (!t || t.due === due) return;
  if (due) t.due = due;
  else delete t.due;
  // von Hand verlegt: der neue Tag gilt für die Serie
  delete t.repeatDay;
  log(s, t, due ? tr("tasks.due", { join: due.split("-").reverse().join(".") }) : tr("tasks.dueDateRemoved"), now);
}

export function setColor(s: State, id: ID, color: TaskColor) {
  const t = findTask(s, id);
  if (t) t.color = color;
}

export function setAssignees(s: State, id: ID, assigneeIds: ID[], now = new Date()) {
  const t = findTask(s, id);
  if (!t) return;
  const added = assigneeIds.filter((p) => !t.assigneeIds.includes(p));
  const removed = t.assigneeIds.filter((p) => !assigneeIds.includes(p));
  if (!added.length && !removed.length) return;
  t.assigneeIds = [...assigneeIds];
  const name = (p: ID) => s.people.find((x) => x.id === p)?.name ?? p;
  if (added.length) log(s, t, tr("tasks.assigned2", { join: added.map(name).join(", ") }), now);
  if (removed.length) log(s, t, tr("tasks.assignmentRemoved", { join: removed.map(name).join(", ") }), now);
}

export function toggleAssignee(s: State, id: ID, personId: ID, now = new Date()) {
  const t = findTask(s, id);
  if (!t) return;
  setAssignees(s, id, t.assigneeIds.includes(personId) ? t.assigneeIds.filter((p) => p !== personId) : [...t.assigneeIds, personId], now);
}

/**
 * Aufgabe in einen Bucket verschieben, vor `beforeId` (oder ans Ende).
 * Bucket muss zum Projekt der Aufgabe gehören.
 */
export function moveTask(s: State, id: ID, bucketId: ID, beforeId: ID | null = null, now = new Date()): TaskResult {
  const t = findTask(s, id);
  let bucket = findIn(s.buckets, (b) => b.id === bucketId);
  if (!t || !bucket) return { ok: false, reason: tr("tasks.notFound") };
  if (bucket.projectId !== t.projectId) return { ok: false, reason: tr("tasks.bucketBelongsToADifferent") };
  // Freigabe: ohne Recht landet „erledigt“ im Prüfstatus (bzw. bleibt dort)
  const gate = approvalGate(s, t, bucket);
  if (gate.kind === "blocked") return { ok: false, reason: gate.reason };
  if (gate.kind === "review") {
    bucket = gate.bucket;
    bucketId = bucket.id;
    beforeId = null;
  }
  const from = t.bucketId;
  const siblings = where(s.tasks, (x) => x.bucketId === bucketId && !x.deleted && x.id !== id).sort((a, b) => a.order - b.order);
  const index = beforeId ? siblings.findIndex((x) => x.id === beforeId) : -1;
  siblings.splice(index < 0 ? siblings.length : index, 0, t);
  siblings.forEach((x, i) => (x.order = (i + 1) * 10));
  t.bucketId = bucketId;
  if (from !== bucketId) {
    log(s, t, `${bucketName(s, from)} → ${bucket.name}`, now, from);
    applyStatus(s, t, bucket, now);
    renumber(s, from);
    touchProject(s, t.projectId, now);
  }
  return gate.kind === "review" ? { ok: true, review: bucket.name } : { ok: true };
}

/**
 * Drag & Drop: Aufgabe in einen Bucket legen, zwischen die angezeigten Nachbarn `aboveId`/`belowId`
 * (können aus anderen Projekten stammen – die Reihenfolge wird über ihre `order`-Werte gemittelt).
 */
export function placeTask(s: State, id: ID, bucketId: ID, aboveId: ID | null, belowId: ID | null, now = new Date()): TaskResult {
  const t = findTask(s, id);
  const bucket = findIn(s.buckets, (b) => b.id === bucketId);
  if (!t || !bucket) return { ok: false, reason: tr("tasks.notFound") };
  if (bucket.projectId !== t.projectId) return { ok: false, reason: tr("tasks.bucketBelongsToADifferent") };
  // Freigabe: ohne Recht ans Ende des Prüfstatus statt zwischen die erledigten Nachbarn
  const gate = approvalGate(s, t, bucket);
  if (gate.kind === "blocked") return { ok: false, reason: gate.reason };
  if (gate.kind === "review") {
    const r = moveTask(s, id, gate.bucket.id, null, now);
    return r.ok ? { ok: true, review: gate.bucket.name } : r;
  }
  const above = aboveId ? findTask(s, aboveId) : undefined;
  const below = belowId ? findTask(s, belowId) : undefined;
  if (above && below) t.order = above.order < below.order ? (above.order + below.order) / 2 : above.order + 0.5;
  else if (above) t.order = above.order + 10;
  else if (below) t.order = below.order - 10;
  else t.order = Math.max(0, ...s.tasks.filter((x) => x.bucketId === bucketId && x.id !== id && !x.deleted).map((x) => x.order)) + 10;
  const from = t.bucketId;
  t.bucketId = bucketId;
  if (from !== bucketId) {
    log(s, t, `${bucketName(s, from)} → ${bucket.name}`, now, from);
    applyStatus(s, t, bucket, now);
    touchProject(s, t.projectId, now);
  }
  return { ok: true };
}

/** Bucket für eine Grundart-Spalte: aktueller, falls gleiche Grundart, sonst Startstatus bzw. erster dieser Art */
export function bucketForKind(s: State, id: ID, kind: StatusKind): Bucket | undefined {
  const t = findTask(s, id);
  if (!t) return undefined;
  const current = findIn(s.buckets, (b) => b.id === t.bucketId);
  return current?.kind === kind ? current : bucketOfKind(s, t.projectId, kind);
}

/** In einen Status der Grundart verschieben (persönliche/Unternehmensansicht, API) */
export function moveTaskToKind(s: State, id: ID, kind: StatusKind, beforeId: ID | null = null, now = new Date()): TaskResult {
  const t = findTask(s, id);
  if (!t) return { ok: false, reason: tr("tasks.notFound") };
  const target = bucketForKind(s, id, kind);
  // ohne erledigten Status (Zwischenstand beim Bearbeiten): abhaken markiert nur, wie der Erledigt-Haken
  if (!target && kind === "done") return completeTask(s, id, now);
  if (!target) return { ok: false, reason: tr("tasks.projectHasNoBucket", { label: kindLabel(kind, s) }) };
  return moveTask(s, id, target.id, beforeId, now);
}

/** Erledigt-Haken: in den ersten Status, der als erledigt zählt; wiederkehrende Aufgaben legen die nächste an */
export function completeTask(s: State, id: ID, now = new Date()): TaskResult {
  const t = findTask(s, id);
  if (!t) return { ok: false, reason: tr("tasks.notFound") };
  const current = findIn(s.buckets, (b) => b.id === t.bucketId);
  const wasOpen = !flagOf(current, "countsDone") && !t.completedAt;
  const target = wasOpen ? doneBucketOf(s, t.projectId) : current;
  // Ohne Erledigt-Spalte (z. B. Teams-Standardplan): nur als erledigt markieren (Planner: percentComplete 100)
  if (!target && wasOpen) {
    t.completedAt = stamp(now);
    // wie ein erledigter Status: laufende Zeit daran endet (sonst hielt die Uhr das Projekt unter „Meine“ aktiv)
    stopTaskActivities(s, t.id, now);
    if (t.repeat) nextOccurrence(s, t, now);
    return { ok: true };
  }
  if (!target) return { ok: false, reason: tr("status.needsDone") };
  const r = moveTask(s, id, target.id, null, now);
  if (r.ok && !r.review && wasOpen && t.repeat) nextOccurrence(s, t, now);
  return r;
}

/**
 * Anhänge für eine neue Aufgabe (kopiert, dupliziert, wiederholt): neue Kennung, ohne die Merkmale aus Planner bzw. To Do.
 * Sonst gälte der Anhang dort schon als übertragen, ginge nie an die neue Aufgabe und verschwände beim nächsten Abgleich (#424)
 */
export function anhaengeFuerNeueAufgabe(list: TaskAttachment[], graph: Task["graph"]): TaskAttachment[] {
  return list.map((a) => {
    const { inM365: _m, ref, todo, error: _e, ...rest } = structuredClone(a);
    void _m, _e;
    // Erst der Abgleich kann die Bytes lesen. Die Kennung der Quelle gilt nie als Bestätigung am Ziel.
    if (todo?.kind === "file" && !rest.fileId && !rest.blob && graph?.extra?.todoListId) {
      rest.todoSource = { listId: graph.extra.todoListId, taskId: graph.id, id: todo.id, mime: todo.mime };
    }
    // Stand er schon als Verweis in Planner, geht derselbe Verweis an die neue Aufgabe, ohne die Datei erneut freizugeben.
    // Hat jemand das Leserecht inzwischen entzogen, bleibt es entzogen (#427 G)
    return { ...rest, ...(ref && !rest.url ? { url: ref } : {}), id: uid("att") };
  });
}

/** Nächste Aufgabe einer Wiederholung (gleiche Eigenschaften, Checkliste offen, neue Fälligkeit) */
function nextOccurrence(s: State, t: Task, now: Date): ID {
  const buckets = bucketsOf(s, t.projectId);
  const from = [...(t.history ?? [])].reverse().find((h) => h.fromBucketId)?.fromBucketId;
  const bucket = buckets.find((b) => b.id === from && canBeDefault(b)) ?? defaultBucketOf(s, t.projectId);
  // Tag im Monat der Serie merken (monatlich „am 31.“ rutscht sonst nach dem Februar auf den 28.)
  const anchorDay = t.repeatDay ?? (t.due ? fromDayKey(t.due).getDate() : undefined);
  const due = nextDue(t.repeat!, t.due, now, anchorDay);
  const id = addTask(s, { projectId: t.projectId, bucketId: bucket?.id, title: t.title, notes: t.notes, assigneeIds: [...t.assigneeIds], due, color: t.color }, now);
  const next = findTask(s, id)!;
  next.checklist = t.checklist.map((c) => ({ id: uid("cl"), text: c.text, done: false }));
  next.repeat = t.repeat;
  if (anchorDay !== undefined && (t.repeat === "monthly" || t.repeat === "yearly")) next.repeatDay = anchorDay;
  // Erinnerung wandert mit: gleicher Abstand zur Fälligkeit (ohne Fälligkeit: gleiche Uhrzeit am neuen Tag)
  if (t.reminder) {
    const old = new Date(t.reminder);
    const offset = t.due ? old.getTime() - fromDayKey(t.due).getTime() : (old.getHours() * 60 + old.getMinutes()) * 60_000;
    next.reminder = new Date(fromDayKey(due).getTime() + offset).toISOString();
  }
  if (t.priority) next.priority = t.priority;
  if (t.attachments) next.attachments = anhaengeFuerNeueAufgabe(t.attachments, t.graph);
  // Wiederholung wandert zur neuen Aufgabe
  delete t.repeat;
  delete t.repeatDay;
  return id;
}

/** Wieder öffnen: zurück in den Status vor dem Abschluss, sonst in den Startstatus */
export function reopenTask(s: State, id: ID, now = new Date()): TaskResult {
  const t = findTask(s, id);
  if (!t) return { ok: false, reason: tr("tasks.notFound") };
  const buckets = bucketsOf(s, t.projectId);
  const prev = [...(t.history ?? [])].reverse().find((h) => h.fromBucketId && buckets.some((b) => b.id === h.fromBucketId && canBeDefault(b)));
  const fallback = defaultBucketOf(s, t.projectId);
  const target = buckets.find((b) => b.id === prev?.fromBucketId) ?? (fallback && canBeDefault(fallback) ? fallback : undefined);
  if (!target) return { ok: false, reason: tr("tasks.noOpenBucket") };
  return moveTask(s, id, target.id, null, now);
}

export function duplicateTask(s: State, id: ID, now = new Date()): ID | undefined {
  const t = findTask(s, id);
  if (!t) return undefined;
  const copy: Task = {
    ...structuredClone(t),
    id: uid("task"),
    title: tr("tasks.copy", { title: t.title }),
    createdAt: stamp(now),
    checklist: t.checklist.map((c) => ({ ...c, id: uid("cl") })),
    history: [],
  };
  if (t.attachments) copy.attachments = anhaengeFuerNeueAufgabe(t.attachments, t.graph);
  delete copy.completedAt;
  if (flagOf(findIn(s.buckets, (b) => b.id === t.bucketId), "countsDone")) copy.completedAt = stamp(now);
  log(s, copy, tr("tasks.duplicatedFrom", { title: t.title }), now);
  s.tasks.push(copy);
  // direkt unter dem Original einsortieren
  const siblings = where(s.tasks, (x) => x.bucketId === t.bucketId && !x.deleted && x !== copy).sort((a, b) => a.order - b.order);
  siblings.splice(siblings.indexOf(t) + 1, 0, copy);
  siblings.forEach((x, i) => (x.order = (i + 1) * 10));
  return copy.id;
}

/** Löschen = Tombstone (Zeitbuchungen behalten ihre Zuordnung) */
export function deleteTask(s: State, id: ID, now = new Date()) {
  const t = findTask(s, id);
  if (!t) return;
  stopTaskActivities(s, id, now);
  t.deleted = true;
  log(s, t, tr("common.deleted"), now);
}

export function restoreTask(s: State, id: ID, now = new Date()) {
  const t = findTask(s, id);
  if (!t?.deleted) return;
  delete t.deleted;
  log(s, t, tr("common.restored"), now);
}

// ---------------------------------------------------------------- Checkliste

export function addChecklistItem(s: State, taskId: ID, text: string): ID | undefined {
  const t = findTask(s, taskId);
  if (!t || !text.trim()) return undefined;
  const item: ChecklistItem = { id: uid("cl"), text: text.trim(), done: false };
  t.checklist.push(item);
  return item.id;
}

export function toggleChecklistItem(s: State, taskId: ID, itemId: ID) {
  const item = findTask(s, taskId)?.checklist.find((c) => c.id === itemId);
  if (item) item.done = !item.done;
}

export function renameChecklistItem(s: State, taskId: ID, itemId: ID, text: string) {
  const t = findTask(s, taskId);
  const item = t?.checklist.find((c) => c.id === itemId);
  if (!t || !item) return;
  if (!text.trim()) t.checklist = t.checklist.filter((c) => c !== item);
  else item.text = text.trim();
}

export function removeChecklistItem(s: State, taskId: ID, itemId: ID) {
  const t = findTask(s, taskId);
  if (t) t.checklist = t.checklist.filter((c) => c.id !== itemId);
}

export function checklistProgress(t: Task) {
  return { done: t.checklist.filter((c) => c.done).length, total: t.checklist.length };
}

// ---------------------------------------------------------------- Buckets

/** Neuer Status im Projekt (hinter `afterId` oder am Ende); nie Startstatus */
export function addBucket(s: State, projectId: ID, def: Partial<StatusDef> & { name: string }, afterId?: ID): ID {
  const buckets = bucketsOf(s, projectId);
  const id = uid("bucket");
  const { isDefault: _, ...rest } = copyDef({ kind: "open", ...def });
  const bucket: Bucket = { ...rest, id, projectId, name: def.name.trim() || kindLabel(rest.kind, s), order: 0 };
  const index = afterId ? buckets.findIndex((b) => b.id === afterId) + 1 : buckets.length;
  buckets.splice(index <= 0 ? buckets.length : index, 0, bucket);
  s.buckets.push(bucket);
  buckets.forEach((b, i) => (b.order = i));
  return id;
}

export function renameBucket(s: State, id: ID, name: string) {
  const b = findIn(s.buckets, (x) => x.id === id);
  if (b && name.trim()) b.name = name.trim();
}

/**
 * Status ändern (Symbol, Farbe, Grundart, Eigenschaften, Startstatus). Prüft die Invarianten des Projektablaufs;
 * Aufgaben darin übernehmen die neue Bedeutung (Erledigt-Zeitpunkt, laufende Tätigkeit).
 */
export function setBucketStatus(s: State, id: ID, patch: StatusPatch, now = new Date()): TaskResult {
  const b = findIn(s.buckets, (x) => x.id === id);
  if (!b) return { ok: false, reason: tr("tasks.notFound") };
  const list = bucketsOf(s, b.projectId);
  const r = patchStatusList(list, list.indexOf(b), patch);
  if (!r.ok) return r;
  for (const t of where(s.tasks, (x) => x.bucketId === id && !x.deleted)) applyStatus(s, t, b, now);
  return { ok: true };
}

/** Bucket nach links (-1) oder rechts (+1) */
export function moveBucket(s: State, id: ID, dir: -1 | 1) {
  const b = findIn(s.buckets, (x) => x.id === id);
  if (!b) return;
  reorderBucket(s, id, bucketsOf(s, b.projectId).indexOf(b) + dir);
}

/** Bucket an Position `index` setzen (Ziehen zum Sortieren) */
export function reorderBucket(s: State, id: ID, index: number) {
  const b = findIn(s.buckets, (x) => x.id === id);
  if (!b) return;
  const buckets = bucketsOf(s, b.projectId);
  const from = buckets.indexOf(b);
  if (index < 0 || index >= buckets.length || index === from) return;
  moveInList(buckets, from, index);
  buckets.forEach((x, k) => (x.order = k));
}

/** Bucket löschen; enthaltene Aufgaben wandern in `targetId`, der Startstatus wird nachgezogen. Sperrt nicht wegen
 * Lücken im Ablauf (letzter erledigter Status weg: Abhaken markiert nur noch, `completeTask`). */
export function deleteBucket(s: State, id: ID, targetId: ID | null, now = new Date()): TaskResult {
  const b = findIn(s.buckets, (x) => x.id === id);
  if (!b) return { ok: false, reason: tr("tasks.notFound") };
  const rest = bucketsOf(s, b.projectId).filter((x) => x.id !== id);
  const tasks = where(s.tasks, (t) => t.bucketId === id);
  const live = tasks.filter((t) => !t.deleted);
  const target = rest.find((x) => x.id === targetId);
  if (live.length && !target) return { ok: false, reason: tr("tasks.chooseTargetBucket") };
  for (const t of tasks) {
    if (target) {
      if (!t.deleted) moveTask(s, t.id, target.id, null, now);
      else t.bucketId = target.id;
    }
  }
  s.buckets = rawItems(s.buckets).filter((x) => x.id !== id);
  rest.forEach((x, k) => (x.order = k));
  normalizeDefault(rest);
  return { ok: true };
}
