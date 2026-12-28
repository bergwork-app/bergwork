// Lesesicht der Schnittstelle (REST/MCP): stabile, flache JSON-Formen aus dem Zustand. Keine eigene Fachlogik –
// Fortschritt, offene Arbeit, Konversationen, Serien und Zeitsegmente kommen aus den Selektoren der Oberfläche.

import type { CalendarEvent, Contact, ID, MailMessage, Project, State, Task } from "./types";
import { bucketOf, companyGroup, isCompleted, nextEventOf, openCountOf, person, personalGroup, progressOf, projectTitle, taskKind } from "./selectors";
import { STATUS_FLAGS, flagOf, kindLabel, statusColor, statusIcon } from "./status";
import { projectLastActivity } from "./chat";
import type { Bucket } from "./types";
import { stripPrefix, type Conversation } from "./mail-actions";
import { FOLDER_ROLES, roleFolderId } from "./folder-roles";

const name = (s: State, id: ID | undefined) => person(s, id)?.name;

export function projectSummary(s: State, p: Project) {
  const open = openCountOf(s, p.id, "company");
  const mine = openCountOf(s, p.id, "personal");
  return {
    id: p.id,
    number: p.number,
    name: p.name,
    title: projectTitle(p, s),
    archived: p.archived,
    status: companyGroup(s, p),
    personal: personalGroup(s, p.id),
    ownerId: p.ownerId,
    owner: name(s, p.ownerId),
    memberIds: p.memberIds,
    templateId: p.templateId,
    createdAt: p.createdAt,
    lastActivity: projectLastActivity(s, p),
    progress: progressOf(s, p.id),
    open: { tasks: open.tasks, waiting: open.waiting, mails: open.mails, events: open.events },
    mine: { tasks: mine.tasks, waiting: mine.waiting, mails: mine.mails, events: mine.events },
    /** nächster eigener Termin, der noch nicht zählt (zählt an seinem Tag) */
    nextEventAt: nextEventOf(s, p.id)?.start ?? null,
  };
}

function folderPathOf(s: State, id: ID | null): string | null {
  const out: string[] = [];
  for (let n = s.files.find((f) => f.id === id); n; n = s.files.find((f) => f.id === n!.parentId)) out.unshift(n.name);
  return id ? out.join("/") : null;
}

export function projectDetail(s: State, p: Project) {
  const contactName = (id: ID) => s.contacts.find((c) => c.id === id)?.name;
  return {
    ...projectSummary(s, p),
    members: p.memberIds.map((id) => ({ id, name: name(s, id) })),
    variables: p.variables.map((v) => ({ key: v.key, label: v.label, type: v.type, value: v.value })),
    roles: p.roles.map((r) => ({
      key: r.key,
      label: r.label,
      kind: r.kind ?? "contact",
      contacts: r.contactIds.map((id) => ({ id, name: contactName(id) })),
      ...(r.kind === "person" ? { people: (r.personIds ?? []).map((id) => ({ id, name: name(s, id) })) } : {}),
    })),
    /** Ordner mit Bedeutung (Pfad ab Projektordner); null = Projektwurzel */
    folders: Object.fromEntries(FOLDER_ROLES.map((role) => [role, folderPathOf(s, roleFolderId(s, p.id, role))])),
    buckets: s.buckets
      .filter((b) => b.projectId === p.id)
      .sort((a, b) => a.order - b.order)
      .map((b) => ({ ...statusView(s, b), tasks: s.tasks.filter((t) => t.bucketId === b.id && !t.deleted).length })),
    links: { outlookFolderIds: p.outlookFolderIds, teamsChannelId: p.teamsChannelId || undefined, notebookId: p.notebookId || undefined, webUrl: p.graph?.webUrl },
    budget: p.budget,
    costCenter: p.costCenter,
  };
}

/** Status mit Grundart und wirksamen Eigenschaften (Standard der Grundart oder eigener Wert) */
export function statusView(s: State, b: Bucket) {
  return {
    id: b.id,
    name: b.name,
    category: b.kind,
    /** Alias von `category` (bis Schnittstelle 1.x hieß das Feld so) */
    status: b.kind,
    icon: statusIcon(b),
    color: statusColor(b),
    isDefault: !!b.isDefault,
    order: b.order,
    properties: Object.fromEntries(STATUS_FLAGS.map((f) => [f, flagOf(b, f)])),
    categoryLabel: kindLabel(b.kind, s),
  };
}

export function taskView(s: State, t: Task) {
  const bucket = bucketOf(s, t);
  const kind = taskKind(s, t);
  return {
    id: t.id,
    projectId: t.projectId,
    title: t.title,
    notes: t.notes,
    /** Grundart (open, active, waiting, done, canceled) – Alias `category` */
    status: kind,
    category: kind,
    statusId: t.bucketId,
    statusLabel: bucket?.name ?? kindLabel(kind, s),
    done: isCompleted(s, t),
    bucketId: t.bucketId,
    bucket: bucket?.name,
    assigneeIds: t.assigneeIds,
    assignees: t.assigneeIds.map((id) => name(s, id)).filter(Boolean),
    externalIds: t.externalIds ?? [],
    due: t.due,
    priority: t.priority ?? "medium",
    color: t.color,
    checklist: t.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done })),
    createdAt: t.createdAt,
    completedAt: t.completedAt,
    deleted: t.deleted ?? false,
    webUrl: t.graph?.webUrl,
  };
}

export function mailView(s: State, m: MailMessage, withBody = false) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    projectId: s.conversations[m.conversationId],
    mailboxId: m.mailboxId,
    folderId: m.folderId,
    direction: m.direction,
    from: m.from,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    date: m.date,
    read: m.read,
    done: m.done,
    flagged: m.flagged,
    flagDue: m.flagDue,
    categories: m.categories ?? [],
    draft: m.isDraft ?? false,
    attachments: m.attachments.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size })),
    ...(withBody ? { body: m.body } : { preview: m.body.replace(/\s+/g, " ").slice(0, 200) }),
  };
}

export function conversationView(s: State, c: Conversation) {
  return {
    id: c.id,
    subject: c.subject || stripPrefix(c.latest.subject),
    projectId: c.projectId,
    latestMailId: c.latest.id,
    latestDate: c.latest.date,
    from: c.latest.from,
    messages: c.mails.length,
    unread: c.unread,
    open: c.open,
    flagged: c.flagged,
    attachments: c.attachments,
    draftOnly: c.draftOnly,
  };
}

export function eventView(s: State, e: CalendarEvent) {
  return {
    id: e.id,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay ?? false,
    location: e.location,
    online: e.online ?? false,
    ownerId: e.ownerId,
    owner: name(s, e.ownerId),
    attendees: e.attendeeIds.map((id) => ({ id, name: name(s, id) })),
    external: e.external ?? [],
    projectId: e.projectId,
    response: e.response,
    seriesId: e.seriesId ?? (e.id.includes("@") ? e.id.split("@")[0] : undefined),
    description: e.description,
  };
}

export function contactView(s: State, c: Contact) {
  return {
    id: c.id,
    name: c.name,
    organization: c.organization,
    jobTitle: c.jobTitle,
    emails: c.emails,
    phones: c.phones,
    address: c.address,
    notes: c.notes,
    status: c.status,
    personal: !!c.ownerId,
    projectIds: c.projectIds,
    projects: c.projectIds.map((id) => s.projects.find((p) => p.id === id)?.name).filter(Boolean),
  };
}

/** Projekt aus ID, Nummer oder exaktem Namen (Agenten nennen oft die Nummer oder den Namen) */
export function findProject(s: State, ref: string): Project | undefined {
  const r = ref.trim().toLowerCase();
  return (
    s.projects.find((p) => p.id === ref) ??
    s.projects.find((p) => p.number.trim().toLowerCase() === r) ??
    s.projects.find((p) => p.name.trim().toLowerCase() === r) ??
    s.projects.find((p) => projectTitle(p, s).toLowerCase() === r) ??
    s.projects.find((p) => !!p.number && `${p.number} ${p.name}`.trim().toLowerCase() === r) ??
    // ein Teil des Namens („Muster“ für „Neubau Muster“; Agenten nennen Projekte, wie Menschen sie nennen): nur eindeutig
    only(projectsMatching(s, ref))
  );
}

const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const only = <T>(list: T[]): T | undefined => (list.length === 1 ? list[0] : undefined);

/** Aktive Projekte, deren Titel den Text enthält (ohne Groß/klein und Akzente) – Vorschläge bei „nicht gefunden“ */
export function projectsMatching(s: State, ref: string): Project[] {
  const r = fold(ref);
  if (r.length < 3) return [];
  return s.projects.filter((p) => !p.archived && fold(`${p.number} ${projectTitle(p, s)}`).includes(r));
}

/** Person aus ID, E-Mail, Name oder „me“ */
export function findPerson(s: State, ref: string) {
  if (ref === "me") return person(s, s.me);
  const r = ref.trim().toLowerCase();
  return (
    s.people.find((p) => p.id === ref) ??
    s.people.find((p) => p.email.toLowerCase() === r) ??
    s.people.find((p) => p.name.toLowerCase() === r) ??
    // Vorname oder Nachname allein, nur eindeutig
    only(s.people.filter((p) => fold(p.name).split(/\s+/).includes(fold(ref))))
  );
}
