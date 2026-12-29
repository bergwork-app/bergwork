// Wirkungen beim Ablegen von Objekten auf andere Objekte/Reiter (Drag & Drop und „Senden an …“).
// Reine Zustandsfunktionen; die Matrix Quelle × Ziel steht in docs/INTERAKTION.md, Abschnitt 5.

import type { ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { addTask, bucketForTarget } from "./tasks";
import { addEvent } from "./calendar";
import { assignConversation } from "./mail";
import { stripPrefix } from "./mail-actions";
import { mailAsEml, saveAttachmentTo } from "./mail-tools";
import { assignToProject } from "./contacts";
import { setExternals } from "./tasks-external";
import { pasteTasks } from "./clipboard";
import { projectSectionIds } from "./workspace";
import { pagesOf } from "./notes";
import { uniqueName, type Target } from "./files";
import { fmtDate } from "./dates";
import { behaviorOn, TASK_FROM_MAIL_COMPLETES_MAIL } from "./behavior";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { taskBlocker } from "./tasks-access";

const DAY = 86_400_000;

/** Mails einer Konversation (ohne Entwürfe), älteste zuerst */
export function conversationMails(s: State, conversationId: ID): MailMessage[] {
  return where(s.mails, (m) => m.conversationId === conversationId && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date));
}

/** Neueste eingehende (sonst neueste) Mail der Konversation */
export function leadMail(s: State, conversationId: ID): MailMessage | undefined {
  const list = conversationMails(s, conversationId);
  return [...list].reverse().find((m) => m.direction === "in") ?? list.at(-1);
}

/** Neueste Nachricht der Konversation (gesendet oder empfangen) – „bei einer ganzen Konversation die neueste“ */
export function newestMail(s: State, conversationId: ID): MailMessage | undefined {
  return conversationMails(s, conversationId).at(-1);
}

const who = (m: MailMessage) => (m.direction === "in" ? m.from.name || m.from.email : m.to[0]?.name || m.to[0]?.email || "");
const excerpt = (m: MailMessage, n = 400) => m.body.replace(/\n{3,}/g, "\n\n").trim().slice(0, n);

/** Projekt einer Konversation (zugeordnet) */
export const projectOfConversation = (s: State, conversationId: ID): ID | undefined => s.conversations[conversationId];

// ---------------------------------------------------------------- Mail → Aufgaben

export interface TaskTarget {
  projectId: ID;
  bucketId?: ID;
  /** Vorschauspalte eines Projekts ohne Buckets: Position im Ablauf (`bucketAt` legt die Buckets dafür an) */
  bucketIndex?: number;
  assigneeIds?: ID[];
  externalId?: ID;
}

/** Bucket des Ziels; bei einer Vorschauspalte entsteht der Ablauf des Projekts, die Aufgabe kommt in diese Spalte */
const targetBucket = (s: State, target: TaskTarget): ID | undefined => bucketForTarget(s, target);

/**
 * Aufgabe aus Mail – derselbe Weg für Ziehen, Menü, Einfügen und API: neue Aufgabe, die auf die Konversation
 * verweist; die Konversation ist danach dem Projekt zugeordnet. Mit der Einstellung „Mail danach als erledigt“
 * (Standardregel `std.task-from-mail.complete-mail`, Voreinstellung an) gilt die Mail als erledigt – die Arbeit
 * läuft in der Aufgabe weiter, die Mail verlässt so den Posteingang (Inbox Zero). `mailId`: die gezogene bzw. gewählte
 * Nachricht, aus der Titel, Auszug und Verweis kommen; ohne sie die neueste der Konversation – auch eine eigene,
 * gesendete Antwort (Rückmeldung 24.11.2026: gesendete Antwort auf „Wartet extern“ gezogen, die Aufgabe nahm die
 * ursprüngliche Mail, weil hier „neueste eingehende“ galt).
 */
export function taskFromConversation(s: State, conversationId: ID, target: TaskTarget, now = new Date(), mailId?: ID): ID | null {
  const m = (mailId && findIn(s.mails, (x) => x.id === mailId && x.conversationId === conversationId)) || newestMail(s, conversationId);
  if (!m || !s.projects.some((p) => p.id === target.projectId)) return null;
  // Planner-Plan ungelesen (nicht im Firmenteam …) oder Aufgaben aus: nichts anlegen – der Aufrufer nennt den Grund
  // (`taskBlocker`); ohne Plan legt die erste Aufgabe die Buckets an (wie „Neu“ im Board)
  if (taskBlocker(s, target.projectId)) return null;
  const bucketId = targetBucket(s, target);
  if (!s.conversations[conversationId]) assignConversation(s, conversationId, target.projectId);
  const id = addTask(
    s,
    {
      projectId: target.projectId,
      bucketId,
      title: stripPrefix(m.subject) || tr("common.taskFromEmail"),
      // eigene, gesendete Antwort: „Eigene Mail an …“ (darauf wartet man), sonst „Aus Mail von …“
      notes: tr(m.direction === "out" ? "dnd.fromOwnEmail" : "dnd.fromEmailBy", { who: who(m), date: fmtDate(m.date, { year: true }), excerpt: excerpt(m) }),
      assigneeIds: target.assigneeIds ?? [s.me],
    },
    now,
  );
  const t = findIn(s.tasks, (x) => x.id === id)!;
  t.attachments = [{ id: uid("ta"), name: mailRefName(m), conversationId, ...(m.internetMessageId ? { messageId: m.internetMessageId } : {}) }];
  if (target.externalId) setExternals(s, id, [target.externalId]);
  completeAfterHandover(s, conversationId);
  return id;
}

/** Name des Mail-Verweises einer Aufgabe: Betreff; eine eigene Antwort mit „gesendet am …“ (sie ist gemeint, nicht die erste Mail) */
function mailRefName(m: MailMessage): string {
  const subject = stripPrefix(m.subject) || "Mail";
  return m.direction === "out" ? tr("dnd.ownReplyRef", { subject, date: fmtDate(m.date, { year: true }) }) : subject;
}

/** Aufgabe oder Termin aus Mail: Die Arbeit läuft dort weiter, die Mail gilt als erledigt (Einstellung, Voreinstellung an) */
function completeAfterHandover(s: State, conversationId: ID) {
  if (behaviorOn(s, TASK_FROM_MAIL_COMPLETES_MAIL)) for (const x of s.mails) if (x.conversationId === conversationId && x.direction === "in" && !x.isDraft) x.done = true;
}

/**
 * Warum `taskFromConversation` nichts anlegen würde (Protokoll statt stillem Abbruch, platform/teamlog.ts `abbruch`):
 * Code ohne Namen bzw. null, wenn es ginge.
 */
export function taskFromMailBlocker(s: State, conversationId: ID | undefined, projectId: ID, mailId?: ID): "mail-fehlt" | "projekt-unbekannt" | "projekt-ohne-buckets" | null {
  const m = (mailId && findIn(s.mails, (x) => x.id === mailId)) || (conversationId ? leadMail(s, conversationId) : undefined);
  if (!m) return "mail-fehlt";
  if (!s.projects.some((p) => p.id === projectId)) return "projekt-unbekannt";
  if (!rawItems(s.buckets).some((b) => b.projectId === projectId)) return "projekt-ohne-buckets";
  return null;
}

/** Kennzahlen zum Abbruch ohne Namen: Plan bekannt? Ordner-Projekt? Buckets/Aufgaben des Projekts */
export function taskBlockDetail(s: State, projectId: ID): string {
  const p = s.projects.find((x) => x.id === projectId);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (!p) return "Projekt nicht im Zustand";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const plan = p.graph?.extra?.planId ? "Plan bekannt" : p.graph?.extra?.todoListId ? "To-Do-Liste bekannt" : "kein Plan bekannt";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  return `${plan}, ${p.folderOnly ? "Ordner-Projekt ohne projekt.json" : "mit projekt.json"}, Buckets ${rawItems(s.buckets).filter((b) => b.projectId === projectId).length}, Aufgaben ${rawItems(s.tasks).filter((t) => t.projectId === projectId && !t.deleted).length}`;
}

/** Aufgabe aus einer bestimmten Mail (Menü, API) – wie `taskFromConversation` */
export function taskFromMail(s: State, mailId: ID, projectId: ID, now = new Date(), assigneeIds?: ID[]): ID | null {
  const mail = findIn(s.mails, (m) => m.id === mailId);
  return mail ? taskFromConversation(s, mail.conversationId, { projectId, ...(assigneeIds ? { assigneeIds } : {}) }, now, mailId) : null;
}

/** Mail auf eine Aufgabe: als Notiz und Verweis anheften (Mail bleibt, wie sie ist); `mailId` = die gezogene Nachricht, sonst die neueste */
export function attachConversationToTask(s: State, taskId: ID, conversationId: ID, mailId?: ID): boolean {
  const t = findIn(s.tasks, (x) => x.id === taskId && !x.deleted);
  const m = (mailId && findIn(s.mails, (x) => x.id === mailId && x.conversationId === conversationId)) || newestMail(s, conversationId);
  if (!t || !m) return false;
  const list = (t.attachments ??= []);
  if (list.some((a) => a.conversationId === conversationId)) return false;
  list.push({ id: uid("ta"), name: mailRefName(m), conversationId, ...(m.internetMessageId ? { messageId: m.internetMessageId } : {}) });
  const note = tr(m.direction === "out" ? "dnd.emailTo" : "dnd.emailFrom", { who: who(m), date: fmtDate(m.date, { year: true }), stripPrefix: stripPrefix(m.subject), excerpt: excerpt(m, 300) });
  t.notes = t.notes.trim() ? `${t.notes.trimEnd()}\n\n${note}` : note;
  if (!s.conversations[conversationId]) assignConversation(s, conversationId, t.projectId);
  return true;
}

/** Dateien auf eine Aufgabe: als Anhang (Verweis auf die Datei in der Ablage) */
export function attachFilesToTask(s: State, taskId: ID, fileIds: ID[]): number {
  const t = findIn(s.tasks, (x) => x.id === taskId && !x.deleted);
  if (!t) return 0;
  const list = (t.attachments ??= []);
  let n = 0;
  for (const id of fileIds) {
    const f = findIn(s.files, (x) => x.id === id && !x.trashedAt);
    if (!f || list.some((a) => a.fileId === id)) continue;
    list.push({ id: uid("ta"), name: f.name, fileId: f.id });
    n += 1;
  }
  return n;
}

/** Dateien auf Aufgabenliste/Bucket: neue Aufgabe mit den Dateien als Anhang */
export function taskFromFiles(s: State, fileIds: ID[], target: TaskTarget, now = new Date()): ID | null {
  const files = fileIds.map((id) => findIn(s.files, (f) => f.id === id && !f.trashedAt)).filter((f) => !!f);
  if (!files.length || !s.projects.some((p) => p.id === target.projectId)) return null;
  const title = files.length === 1 ? files[0]!.name.replace(/\.[^.]+$/, "") : tr("dnd.reviewFiles", { count: files.length });
  const id = addTask(s, { projectId: target.projectId, bucketId: targetBucket(s, target), title, assigneeIds: target.assigneeIds ?? [s.me] }, now);
  attachFilesToTask(s, id, files.map((f) => f.id));
  if (target.externalId) setExternals(s, id, [target.externalId]);
  return id;
}

/** Notizseite oder Termin auf Aufgabenliste: neue Aufgabe mit Verweis im Text */
export function taskFromText(s: State, title: string, notes: string, target: TaskTarget, now = new Date()): ID | null {
  if (!s.projects.some((p) => p.id === target.projectId)) return null;
  const id = addTask(s, { projectId: target.projectId, bucketId: targetBucket(s, target), title, notes, assigneeIds: target.assigneeIds ?? [s.me] }, now);
  if (target.externalId) setExternals(s, id, [target.externalId]);
  return id;
}

/** Kontakt auf Aufgabe: extern zuständig („fiktiver Mitarbeiter“) */
export function contactOnTask(s: State, taskId: ID, contactId: ID): boolean {
  const t = findIn(s.tasks, (x) => x.id === taskId && !x.deleted);
  if (!t || !rawItems(s.contacts).some((c) => c.id === contactId)) return false;
  if ((t.externalIds ?? []).includes(contactId)) return false;
  setExternals(s, taskId, [...(t.externalIds ?? []), contactId]);
  return true;
}

// ---------------------------------------------------------------- → Kalender

/** Aufgabe auf den Kalender: Termin (Arbeitsblock) mit Verweis auf die Aufgabe */
export function eventFromTask(s: State, taskId: ID, start: Date, minutes = 60, allDay = false, draft = false): ID | null {
  const t = findIn(s.tasks, (x) => x.id === taskId && !x.deleted);
  if (!t) return null;
  const end = allDay ? new Date(start.getTime() + DAY) : new Date(start.getTime() + minutes * 60_000);
  return addEvent(s, { draft: draft || undefined, title: t.title, start: start.toISOString(), end: end.toISOString(), allDay: allDay || undefined, projectId: t.projectId, description: t.notes ? tr("dnd.task", { title: t.title, notes: t.notes }) : tr("dnd.task2", { title: t.title }) });
}

/**
 * Mail auf den Kalender: eigener Termin mit Betreff, OHNE Teilnehmer. Absender, An und CC sind nur Vorschläge
 * (`suggestedAttendees`), eingeladen wird erst, wenn der Nutzer sie hinzufügt und „Einladung senden“ drückt
 * (Rückmeldung 24.11.2026: CC als Teilnehmer übernommen, Entfernen schickte allen eine Absage). `draft` = lokaler
 * Entwurf bis „Speichern“ (Oberfläche); die API legt direkt an (ohne Teilnehmer, also ohne Post an andere).
 */
export function eventFromConversation(s: State, conversationId: ID, start: Date, minutes = 60, allDay = false, draft = false): ID | null {
  const m = leadMail(s, conversationId);
  if (!m) return null;
  const end = allDay ? new Date(start.getTime() + DAY) : new Date(start.getTime() + minutes * 60_000);
  const own = new Set([...s.mailboxes.map((b) => b.address.toLowerCase()), (s.people.find((p) => p.id === s.me)?.email ?? "").toLowerCase()]);
  const people = [m.from, ...m.to, ...m.cc].filter((a) => a.email && !own.has(a.email.toLowerCase()));
  const suggested = people.filter((a, i) => people.findIndex((b) => b.email.toLowerCase() === a.email.toLowerCase()) === i);
  const id = addEvent(s, {
    title: stripPrefix(m.subject) || tr("common.event"),
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: allDay || undefined,
    projectId: s.conversations[conversationId],
    attendeeIds: [],
    suggestedAttendees: suggested.length ? suggested.map((a) => ({ name: a.name, email: a.email })) : undefined,
    description: tr("dnd.fromEmailBy", { who: who(m), date: fmtDate(m.date, { year: true }), excerpt: excerpt(m, 600) }),
    fromConversation: conversationId,
    draft: draft || undefined,
  });
  completeAfterHandover(s, conversationId);
  return id;
}

/** Kontakt auf den Kalender: Termin mit dem Kontakt als (externem) Teilnehmer */
export function eventWithContact(s: State, contactId: ID, start: Date, minutes = 60, projectId?: ID, draft = false): ID | null {
  const c = findIn(s.contacts, (x) => x.id === contactId);
  if (!c) return null;
  const email = c.emails[0];
  // Kontakt als Teilnehmer: Einladung erst mit „Einladung senden“ (Empfänger sichtbar) bzw. Rückfrage (domain/aussen.ts)
  return addEvent(s, {
    draft: draft || undefined,
    title: tr("common.meetingWith", { name: c.name }),
    start: start.toISOString(),
    end: new Date(start.getTime() + minutes * 60_000).toISOString(),
    projectId,
    external: email ? [{ name: c.name, email }] : undefined,
    location: c.address,
  });
}

// ---------------------------------------------------------------- → Ablage

/** Mail in einen Ordner: Nachricht als .eml und alle Anhänge daneben. Gibt die neuen Datei-IDs zurück. */
export function fileConversation(s: State, conversationId: ID, target: Target, now = new Date()): ID[] {
  const m = leadMail(s, conversationId);
  if (!m || !s.fileRoots.some((r) => r.id === target.rootId)) return [];
  const eml = mailAsEml(m);
  const iso = now.toISOString();
  const out: ID[] = [];
  const id = uid("f");
  s.files.push({ id, rootId: target.rootId, parentId: target.parentId, name: uniqueName(s, target.rootId, target.parentId, eml.name), kind: "file", mime: eml.mime, size: eml.size, createdAt: iso, modifiedAt: iso, modifiedBy: s.me, content: eml.content, sourceMailId: m.id });
  out.push(id);
  for (const a of m.attachments) {
    const f = saveAttachmentTo(s, m.id, a.id, target, now);
    if (f) out.push(f.id);
  }
  return out;
}

/** Notizseite in einen Ordner: als Markdown-Datei */
export function fileNotePage(s: State, pageId: ID, target: Target, now = new Date()): ID | null {
  const p = findIn(s.pages, (x) => x.id === pageId);
  if (!p || !s.fileRoots.some((r) => r.id === target.rootId)) return null;
  const md = [`# ${p.title || tr("common.untitled2")}`, "", ...p.blocks.map((b) => (b.type === "h1" ? `# ${b.text}` : b.type === "h2" ? `## ${b.text}` : b.type === "h3" ? `### ${b.text}` : b.type === "todo" ? `- [${b.checked ? "x" : " "}] ${b.text}` : b.type === "bullet" ? `- ${b.text}` : b.type === "number" ? `1. ${b.text}` : b.text))].join("\n");
  const iso = now.toISOString();
  const id = uid("f");
  const name = uniqueName(s, target.rootId, target.parentId, `${(p.title || tr("common.note")).replace(/[\\/:*?"<>|]+/g, " ").trim()}.md`);
  s.files.push({ id, rootId: target.rootId, parentId: target.parentId, name, kind: "file", mime: "text/markdown", size: new TextEncoder().encode(md).length, createdAt: iso, modifiedAt: iso, modifiedBy: s.me, content: { type: "text", text: md } });
  return id;
}

// ---------------------------------------------------------------- → anderes Projekt (Seitenleiste)

export type MovableKind = "task" | "event" | "contact" | "note" | "mail";

/** Objekt einem anderen Projekt zuordnen. Gibt false zurück, wenn es dort schon war bzw. nicht geht. */
export function moveToProject(s: State, kind: MovableKind, id: ID, projectId: ID, now = new Date()): boolean {
  if (!s.projects.some((p) => p.id === projectId)) return false;
  switch (kind) {
    case "task": {
      const t = findIn(s.tasks, (x) => x.id === id && !x.deleted);
      if (!t || t.projectId === projectId) return false;
      return pasteTasks(s, [id], { projectId }, "cut", now).length > 0;
    }
    case "event": {
      const ev = findIn(s.events, (x) => x.id === id || id.startsWith(`${x.id}@`));
      if (!ev || ev.projectId === projectId) return false;
      ev.projectId = projectId;
      return true;
    }
    case "contact": {
      const c = findIn(s.contacts, (x) => x.id === id);
      if (!c || c.projectIds.includes(projectId)) return false;
      assignToProject(s, id, projectId);
      return true;
    }
    case "note": {
      const page = findIn(s.pages, (x) => x.id === id);
      const section = projectSectionIds(s, projectId)[0];
      if (!page || !section || page.sectionId === section || projectSectionIds(s, projectId).includes(page.sectionId)) return false;
      page.sectionId = section;
      page.order = Math.max(-1, ...pagesOf(s, section).filter((x) => x.id !== id).map((x) => x.order)) + 1;
      page.updatedAt = now.toISOString();
      return true;
    }
    case "mail": {
      if (s.conversations[id] === projectId) return false;
      assignConversation(s, id, projectId);
      return true;
    }
  }
}
