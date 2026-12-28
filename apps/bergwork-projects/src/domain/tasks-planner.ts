// Planner/To-Do-Funktionen, die man jeden Monat braucht: Priorität, Erinnerung, Wiederholung,
// Kommentare, Anlagen (Dateien aus der Ablage oder Links) und Checkliste umsortieren.

import type { ID, State, Task, TaskAttachment } from "./types";
import { uid } from "./id";
import { addDays, dayKey, fromDayKey } from "./dates";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";

const findTask = (s: State, id: ID) => findIn(s.tasks, (t) => t.id === id);

// ---------------------------------------------------------------- Priorität

export type Priority = NonNullable<Task["priority"]>;

export const PRIORITIES: { value: Priority; label: string }[] = [
  { value: "urgent", get label() { return tr("tasks.urgent"); } },
  { value: "important", get label() { return tr("common.important"); } },
  { value: "medium", get label() { return tr("tasks.medium"); } },
  { value: "low", get label() { return tr("tasks.low"); } },
];

export const priorityLabel = (p: Task["priority"]) => PRIORITIES.find((x) => x.value === (p ?? "medium"))!.label;
/** Sortierschlüssel: dringend zuerst */
export const priorityRank = (p: Task["priority"]) => PRIORITIES.findIndex((x) => x.value === (p ?? "medium"));

export function setPriority(s: State, id: ID, priority: Priority) {
  const t = findTask(s, id);
  if (!t) return;
  if (priority === "medium") delete t.priority;
  else t.priority = priority;
}

// ---------------------------------------------------------------- Erinnerung

export function setReminder(s: State, id: ID, at: string | undefined) {
  const t = findTask(s, id);
  if (!t) return;
  if (at) t.reminder = new Date(at).toISOString();
  else delete t.reminder;
}

// ---------------------------------------------------------------- Wiederholung

export type Repeat = NonNullable<Task["repeat"]>;

export const REPEATS: { value: Repeat; label: string }[] = [
  { value: "daily", get label() { return tr("common.daily"); } },
  { value: "weekdays", get label() { return tr("tasks.weekdays"); } },
  { value: "weekly", get label() { return tr("common.weekly"); } },
  { value: "monthly", get label() { return tr("common.monthly"); } },
  { value: "yearly", get label() { return tr("common.yearly"); } },
];

export function setRepeat(s: State, id: ID, repeat: Repeat | undefined) {
  const t = findTask(s, id);
  if (!t) return;
  if (repeat) t.repeat = repeat;
  else delete t.repeat;
}

/**
 * Nächste Fälligkeit nach `due` (ohne Fälligkeit: ab heute). `anchorDay` = gewünschter Tag im Monat (monatlich/jährlich):
 * „am 31.“ bleibt am 31. bzw. Monatsletzten statt nach dem Februar auf den 28. zu rutschen (Audit Aufgaben #12).
 */
export function nextDue(repeat: Repeat, due: string | undefined, now = new Date(), anchorDay?: number): string {
  const base = due ? fromDayKey(due) : now;
  const day = anchorDay ?? base.getDate();
  const clamped = (y: number, m: number) => new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));
  switch (repeat) {
    case "daily":
      return dayKey(addDays(base, 1));
    case "weekdays": {
      let d = addDays(base, 1);
      while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1);
      return dayKey(d);
    }
    case "weekly":
      return dayKey(addDays(base, 7));
    case "monthly":
      return dayKey(clamped(base.getFullYear(), base.getMonth() + 1));
    case "yearly":
      return dayKey(clamped(base.getFullYear() + 1, base.getMonth()));
  }
}

// ---------------------------------------------------------------- Kommentare

export function addComment(s: State, taskId: ID, text: string, now = new Date()): ID | undefined {
  const t = findTask(s, taskId);
  if (!t || !text.trim()) return undefined;
  const id = uid("cm");
  t.comments = [...(t.comments ?? []), { id, by: s.me, at: now.toISOString(), text: text.trim() }];
  return id;
}

/** Nur eigene Kommentare lassen sich löschen */
export function deleteComment(s: State, taskId: ID, commentId: ID): boolean {
  const t = findTask(s, taskId);
  const c = t?.comments?.find((x) => x.id === commentId);
  if (!t || !c || c.by !== s.me) return false;
  t.comments = t.comments!.filter((x) => x.id !== commentId);
  if (!t.comments.length) delete t.comments;
  return true;
}

// ---------------------------------------------------------------- Anlagen

export function attachFiles(s: State, taskId: ID, fileIds: ID[]) {
  const t = findTask(s, taskId);
  if (!t) return;
  const list = t.attachments ?? [];
  for (const fid of fileIds) {
    const f = findIn(s.files, (x) => x.id === fid);
    if (f && !list.some((a) => a.fileId === fid)) list.push({ id: uid("ta"), name: f.name, fileId: fid });
  }
  if (list.length) t.attachments = list;
}

export function attachLink(s: State, taskId: ID, url: string, name?: string): ID | undefined {
  const t = findTask(s, taskId);
  const href = url.trim();
  if (!t || !/^https?:\/\/\S+$/i.test(href)) return undefined;
  const a: TaskAttachment = { id: uid("ta"), name: name?.trim() || href.replace(/^https?:\/\//i, "").replace(/\/$/, ""), url: href };
  t.attachments = [...(t.attachments ?? []), a];
  return a.id;
}

/** Übertragung nach Planner/To Do gescheitert: Grund weg, der Abgleich versucht es erneut */
export function retryAttachment(s: State, taskId: ID, attachmentId: ID) {
  const a = findTask(s, taskId)?.attachments?.find((x) => x.id === attachmentId);
  if (!a?.error) return;
  // Freigabe für die Kollegen fehlte: Verweis steht, aber noch einmal durch (Freigabe erneut)
  if (a.error.code === "share") delete a.inM365;
  delete a.error;
}

export function removeAttachment(s: State, taskId: ID, attachmentId: ID) {
  const t = findTask(s, taskId);
  if (!t?.attachments) return;
  t.attachments = t.attachments.filter((a) => a.id !== attachmentId);
  if (!t.attachments.length) delete t.attachments;
}

// ---------------------------------------------------------------- Checkliste umsortieren

/** Punkt an Position `index` verschieben */
export function moveChecklistItem(s: State, taskId: ID, itemId: ID, index: number) {
  const t = findTask(s, taskId);
  const item = t?.checklist.find((c) => c.id === itemId);
  if (!t || !item) return;
  const rest = t.checklist.filter((c) => c !== item);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, item);
  t.checklist = rest;
}
