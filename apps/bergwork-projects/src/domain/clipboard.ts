// Einfügen aus dem App-Zwischenspeicher (Strg V) als reine Zustandsfunktionen:
// Aufgaben in andere Projekte/Buckets, Termine auf einen anderen Tag/Zeitpunkt, Kontakte in Projekte,
// fremder Text als neue Aufgaben. Ausschneiden = verschieben (über Projektgrenzen: Kopie + Löschen des Originals,
// damit Planner/Outlook es als Neuanlage sehen).

import { unlinkCopy } from "./event-copy";
import type { CalendarEvent, ID, NotePage, State, StatusKind, Task } from "./types";
import { uid } from "./id";
import { bucketsOf } from "./selectors";
import { addTask, anhaengeFuerNeueAufgabe, bucketOfKind, defaultBucketOf, deleteTask, moveTask } from "./tasks";
import { eventAccess, eventById, parseOccurrence } from "./calendar-series";
import { moveEvent } from "./calendar";
import { addDays, allDayRange, daysBetween } from "./dates";
import { assignToProject, createContact, removeFromProject } from "./contacts";
import { pagesOf } from "./notes";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";

export interface TaskPasteTarget {
  projectId: ID;
  /** fehlt = Bucket gleicher Klasse wie die Quelle, sonst „Zu erledigen“ */
  bucketId?: ID;
  /** direkt hinter dieser Aufgabe einsortieren */
  afterId?: ID;
}

/** Ziel: gewählter Bucket, sonst gleicher Name, sonst gleiche Grundart, sonst Startstatus */
function targetBucket(s: State, projectId: ID, from: { name: string; kind: StatusKind } | undefined, bucketId?: ID) {
  const buckets = bucketsOf(s, projectId);
  return (
    buckets.find((b) => b.id === bucketId) ??
    (from && (buckets.find((b) => b.name === from.name && b.kind === from.kind) ?? bucketOfKind(s, projectId, from.kind))) ??
    defaultBucketOf(s, projectId)
  );
}

/** Die Quelldatei in To Do muss auch nach dem Einfügen noch lesbar sein. */
export function kopieStattVerschieben(t: Task, projectId: ID) {
  return t.projectId !== projectId && t.attachments?.some((a) => a.todo?.kind === "file" || a.todoSource);
}

/** Aufgaben einfügen; liefert die IDs am Ziel (bei Ausschneiden im selben Projekt die Originale) */
export function pasteTasks(s: State, ids: ID[], target: TaskPasteTarget, mode: "copy" | "cut", now = new Date()): ID[] {
  const out: ID[] = [];
  let after = target.afterId ?? null;
  for (const id of ids) {
    const src = findIn(s.tasks, (t) => t.id === id && !t.deleted);
    if (!src) continue;
    const bucket = targetBucket(s, target.projectId, findIn(s.buckets, (b) => b.id === src.bucketId), target.bucketId);
    if (!bucket) continue;
    const before = nextAfter(s, bucket.id, after);
    if (mode === "cut" && src.projectId === target.projectId) {
      moveTask(s, src.id, bucket.id, before, now);
      out.push(src.id);
      after = src.id;
      continue;
    }
    const copyId = addTask(s, { projectId: target.projectId, bucketId: bucket.id, title: src.title, notes: src.notes, due: src.due, color: src.color, assigneeIds: [...src.assigneeIds] }, now);
    const copy = findIn(s.tasks, (t) => t.id === copyId)!;
    copyDetails(src, copy);
    if (before) moveTask(s, copyId, bucket.id, before, now);
    if (mode === "cut" && !kopieStattVerschieben(src, target.projectId)) deleteTask(s, src.id, now);
    out.push(copyId);
    after = copyId;
  }
  return out;
}

/** Nächste Aufgabe hinter `afterId` im Bucket (für `moveTask(…, beforeId)`) */
function nextAfter(s: State, bucketId: ID, afterId: ID | null): ID | null {
  if (!afterId) return null;
  const list = where(s.tasks, (t) => t.bucketId === bucketId && !t.deleted).sort((a, b) => a.order - b.order);
  const i = list.findIndex((t) => t.id === afterId);
  return i < 0 ? null : (list[i + 1]?.id ?? null);
}

function copyDetails(src: Task, copy: Task) {
  copy.checklist = src.checklist.map((c) => ({ ...c, id: uid("cl") }));
  if (src.externalIds?.length) copy.externalIds = [...src.externalIds];
  if (src.priority) copy.priority = src.priority;
  if (src.attachments?.length) copy.attachments = anhaengeFuerNeueAufgabe(src.attachments, src.graph);
}

/** Fremder Text: jede nicht leere Zeile wird eine Aufgabe (Aufzählungszeichen und Haken werden entfernt) */
export function tasksFromText(s: State, text: string, target: TaskPasteTarget, now = new Date()): ID[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)]|\[[ xX]?\])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 100);
  const bucket = targetBucket(s, target.projectId, undefined, target.bucketId);
  if (!bucket) return [];
  return lines.map((title) => addTask(s, { projectId: target.projectId, bucketId: bucket.id, title: title.slice(0, 255) }, now));
}

// ---------------------------------------------------------------- Termine

/**
 * Termine einfügen: der früheste beginnt bei `start`, die anderen behalten ihren Abstand und alle ihre Dauer.
 * Kopie = neuer Einzeltermin (Serien werden nicht mitkopiert), Ausschneiden = verschieben.
 */
export function pasteEvents(s: State, ids: ID[], start: Date, mode: "copy" | "cut", opts: { ownerId?: ID } = {}): ID[] {
  const events = ids.map((id) => eventById(s, id)).filter((e): e is CalendarEvent => !!e);
  if (!events.length) return [];
  const t0 = Math.min(...events.map((e) => new Date(e.start).getTime()));
  const out: ID[] = [];
  for (const ev of events) {
    const offset = new Date(ev.start).getTime() - t0;
    const dur = Math.max(0, new Date(ev.end).getTime() - new Date(ev.start).getTime());
    const from = new Date(start.getTime() + offset);
    const to = new Date(from.getTime() + dur);
    if (ev.allDay) {
      // ganze Tage, nicht Stunden (über die Zeitumstellung hat ein Tag 23 bzw. 25 Stunden)
      const r = allDayRange(ev.start, ev.end);
      from.setHours(0, 0, 0, 0);
      to.setTime(addDays(from, daysBetween(r.start, r.end)).getTime());
    }
    if (mode === "cut") {
      const r = moveEvent(s, ev.id, from, to);
      if (r.ok) out.push(r.id ?? ev.id);
      continue;
    }
    const copy: CalendarEvent = unlinkCopy({ ...structuredClone(ev), id: uid("ev"), start: from.toISOString(), end: to.toISOString(), response: "accepted" });
    delete copy.recurrence;
    delete copy.doneDays;
    delete copy.seriesId;
    delete copy.graph;
    if (eventAccess(s, ev).readOnly) {
      copy.ownerId = opts.ownerId && opts.ownerId !== ev.ownerId ? opts.ownerId : s.me;
      delete copy.readOnly;
      delete copy.isOrganizer;
      delete copy.organizer;
    } else if (opts.ownerId) copy.ownerId = opts.ownerId;
    s.events.push(copy);
    out.push(copy.id);
  }
  return out;
}

/**
 * Strg D auf einem Termin: Kopie direkt im Anschluss (Beginn = Ende des Originals; ganztägig: nächster Tag),
 * damit sie sichtbar neben dem Original liegt. Vorkommen einer Serie → Einzeltermin.
 */
export function duplicateEvents(s: State, ids: ID[]): ID[] {
  return ids.flatMap((id) => {
    const ev = eventById(s, id);
    if (!ev) return [];
    const start = new Date(ev.start).getTime();
    const end = new Date(ev.end).getTime();
    const next = ev.allDay ? start + Math.max(86_400_000, end - start) : end > start ? end : start + 3_600_000;
    return pasteEvents(s, [id], new Date(next), "copy");
  });
}

/** Ist der Termin ein Vorkommen einer Serie? (für Hinweise beim Ausschneiden) */
export const isOccurrence = (id: ID) => !!parseOccurrence(id);

// ---------------------------------------------------------------- Kontakte

/**
 * Kontakte in ein Projekt einfügen (Zuordnung, kein Duplikat). Ausschneiden aus Projekt A nach B hängt um.
 * Ohne Projekt (persönlich/Unternehmen): Kopieren legt einen neuen Kontakt mit denselben Angaben an.
 */
export function pasteContacts(s: State, ids: ID[], projectId: ID | null, mode: "copy" | "cut", fromProjectId: ID | null = null, now = new Date()): ID[] {
  const out: ID[] = [];
  for (const id of ids) {
    const c = findIn(s.contacts, (x) => x.id === id);
    if (!c) continue;
    if (projectId) {
      assignToProject(s, id, projectId);
      if (mode === "cut" && fromProjectId && fromProjectId !== projectId) removeFromProject(s, id, fromProjectId);
      out.push(id);
    } else if (mode === "copy") out.push(duplicateContact(s, id, now)!);
    else out.push(id);
  }
  return out;
}

export function duplicateContact(s: State, id: ID, now = new Date()): ID | undefined {
  const c = findIn(s.contacts, (x) => x.id === id);
  if (!c) return undefined;
  // i18n-ignore – Nutzeraktion in der geladenen Oberfläche, der Name steht danach sichtbar zum Ändern da
  const copy = createContact(s, { name: tr("common.copy2", { name: c.name }), organization: c.organization, jobTitle: c.jobTitle, emails: [...c.emails], phones: [...c.phones], address: c.address, notes: c.notes, ownerId: c.ownerId }, now);
  const created = findIn(s.contacts, (x) => x.id === copy)!;
  created.projectIds = [...c.projectIds];
  return copy;
}

/** „Name <mail@firma.de>“ oder nur eine Adresse → Kontakt (fremder Text beim Einfügen) */
export function contactFromText(s: State, text: string, opts: { ownerId?: ID; projectId?: ID } = {}, now = new Date()): ID | undefined {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return undefined;
  const m = line.match(/^(.*?)\s*<\s*([^>\s]+@[^>\s]+)\s*>$/) ?? line.match(/^()([^\s@]+@[^\s@]+\.[^\s@]+)$/);
  if (!m) return undefined;
  const email = m[2]!.toLowerCase();
  const existing = findIn(s.contacts, (c) => c.emails.some((e) => e.toLowerCase() === email));
  if (existing) {
    if (opts.projectId) assignToProject(s, existing.id, opts.projectId);
    return existing.id;
  }
  const name = m[1]!.replace(/^["']|["']$/g, "").trim() || email.split("@")[0]!;
  return createContact(s, { name, emails: [email], ownerId: opts.ownerId, projectId: opts.projectId }, now);
}

// ---------------------------------------------------------------- Notizseiten

/** Seite duplizieren (Strg D) bzw. in einen anderen Abschnitt kopieren */
export function copyPage(s: State, pageId: ID, sectionId?: ID, now = new Date()): ID | undefined {
  const p = findIn(s.pages, (x) => x.id === pageId);
  if (!p) return undefined;
  const target = sectionId ?? p.sectionId;
  const at = now.toISOString();
  const copy: NotePage = {
    ...structuredClone(p),
    id: uid("pg"),
    sectionId: target,
    title: target === p.sectionId ? tr("shell.copy", { value: p.title || tr("common.untitled2") }) : p.title,
    createdAt: at,
    updatedAt: at,
    updatedBy: s.me,
    order: Math.max(-1, ...pagesOf(s, target).map((x) => x.order)) + 1,
  };
  delete copy.graph;
  s.pages.push(copy);
  return copy.id;
}
