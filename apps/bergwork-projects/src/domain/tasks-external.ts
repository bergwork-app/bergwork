// Externe Zuständige: Aufgaben können zusätzlich Kontakten zugewiesen werden („fiktiver Mitarbeiter“),
// damit sichtbar ist, wo eine Aufgabe gerade außer Haus liegt (Kunde, Partner, Dienstleister …).
// Interne Zuständige (`assigneeIds`) bleiben unberührt – sie zählen weiter für „Meine“ Arbeit.

import type { Contact, ID, State, Task } from "./types";
import { isCompleted, isOpenTask, taskFlag, taskKind } from "./selectors";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";

const now = () => new Date().toISOString();

function log(s: State, t: Task, text: string, at: string) {
  t.history = [...(t.history ?? []), { at, by: s.me, text }].slice(-50);
}

/** „Privat“ als Organisation (Beispieldaten deutsch, neue Daten ggf. englisch) heißt: keine Firma */
export const isPrivateOrg = (org: string | undefined) => !org || org === "Privat" || org === "Private"; // i18n-ignore

export const contactLabel = (c: Pick<Contact, "name" | "organization">) => (!isPrivateOrg(c.organization) ? `${c.name} (${c.organization})` : c.name);

/** Externe der Aufgabe in Zuweisungsreihenfolge (gelöschte Kontakte fallen weg) */
export function externalsOf(s: State, t: Pick<Task, "externalIds">): Contact[] {
  return (t.externalIds ?? []).map((id) => findIn(s.contacts, (c) => c.id === id)).filter((c): c is Contact => !!c);
}

export function setExternals(s: State, taskId: ID, ids: ID[], at = now()) {
  const t = findIn(s.tasks, (x) => x.id === taskId);
  if (!t) return;
  const before = t.externalIds ?? [];
  const next = [...new Set(ids)].filter((id) => rawItems(s.contacts).some((c) => c.id === id));
  const added = next.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !next.includes(id));
  if (!added.length && !removed.length) return;
  if (next.length) t.externalIds = next;
  else delete t.externalIds;
  const name = (id: ID) => {
    const c = findIn(s.contacts, (x) => x.id === id);
    return c ? contactLabel(c) : tr("common.contact");
  };
  if (added.length) log(s, t, tr("tasks.externalWith", { join: added.map(name).join(", ") }), at);
  if (removed.length) log(s, t, tr("tasks.noLongerExternalWith", { join: removed.map(name).join(", ") }), at);
}

export function toggleExternal(s: State, taskId: ID, contactId: ID, at = now()) {
  const t = findIn(s.tasks, (x) => x.id === taskId);
  if (!t) return;
  const ids = t.externalIds ?? [];
  setExternals(s, taskId, ids.includes(contactId) ? ids.filter((x) => x !== contactId) : [...ids, contactId], at);
}

/**
 * Kontakte für die Auswahl: zuerst die des Projekts (Rollen, Projektkontakte), dann alle übrigen bestätigten.
 * Vorschläge aus Mails erscheinen nur, wenn sie schon zugewiesen sind.
 */
export function externalCandidates(s: State, projectId: ID | null, selected: ID[] = []): { project: Contact[]; others: Contact[] } {
  const p = s.projects.find((x) => x.id === projectId);
  const roleIds = new Set(p?.roles.flatMap((r) => r.contactIds) ?? []);
  const visible = where(s.contacts, (c) => (c.status === "confirmed" || selected.includes(c.id)) && (!c.ownerId || c.ownerId === s.me));
  const inProject = (c: Contact) => !!projectId && (roleIds.has(c.id) || c.projectIds.includes(projectId));
  const byName = (a: Contact, b: Contact) => a.name.localeCompare(b.name, "de");
  return { project: visible.filter(inProject).sort(byName), others: visible.filter((c) => !inProject(c)).sort(byName) };
}

/** Aufgaben, die gerade bei diesem Kontakt liegen; offene zuerst (nach Fälligkeit), dann erledigte */
export function tasksAtContact(s: State, contactId: ID): { open: Task[]; done: Task[] } {
  const all = where(s.tasks, (t) => !t.deleted && t.externalIds?.includes(contactId));
  const due = (t: Task) => t.due ?? "9999";
  const open = all.filter((t) => !isCompleted(s, t)).sort((a, b) => due(a).localeCompare(due(b)) || a.title.localeCompare(b.title, "de"));
  const done = all.filter((t) => isCompleted(s, t)).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  return { open, done };
}

/**
 * Liegt in einem Status, in dem gerade niemand im Haus etwas tun kann (begonnen oder wartend, nicht handlungsfähig),
 * aber niemand Externes ist eingetragen – dann bietet die UI die Zuweisung an
 */
export function wantsExternal(s: State, taskId: ID): boolean {
  const t = findIn(s.tasks, (x) => x.id === taskId);
  return !!t && !t.deleted && isOpenTask(s, t) && taskKind(s, t) !== "open" && !taskFlag(s, t, "actionable") && !(t.externalIds ?? []).length;
}

/** Filterschlüssel für Externe in der Personenliste */
export const EXT_PREFIX = "ext:";
export const extKey = (contactId: ID) => `${EXT_PREFIX}${contactId}`;

/** Personenfilter: interne IDs, `none` (niemand) oder `ext:<Kontakt>` */
export function matchesPeople(t: Pick<Task, "assigneeIds" | "externalIds">, keys: string[]): boolean {
  if (!keys.length) return true;
  return keys.some((k) => (k === "none" ? !t.assigneeIds.length && !(t.externalIds ?? []).length : k.startsWith(EXT_PREFIX) ? (t.externalIds ?? []).includes(k.slice(EXT_PREFIX.length)) : t.assigneeIds.includes(k)));
}

/** Kontakte, bei denen mindestens eine der Aufgaben liegt (für Personenspalten und Filter) */
export function externalsInUse(s: State, tasks: Pick<Task, "externalIds">[]): Contact[] {
  const ids = new Set(tasks.flatMap((t) => t.externalIds ?? []));
  return where(s.contacts, (c) => ids.has(c.id)).sort((a, b) => a.name.localeCompare(b.name, "de"));
}
