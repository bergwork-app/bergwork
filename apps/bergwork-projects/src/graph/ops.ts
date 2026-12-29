// Schreiben nach Microsoft 365: `diffToOps(prev, next)` vergleicht zwei Zustände Sammlung für Sammlung und
// erzeugt fachliche Operationen (Mail verschoben → move, Aufgabe geändert → Planner-PATCH …). Die Ansichten
// bleiben, wie sie sind – sie ändern nur den Zustand. Operationen tragen lokale IDs; die Graph-IDs werden erst
// beim Ausführen aufgelöst (exec.ts), damit abhängige Objekte (neuer Ordner → Mail hinein) warten können.
// `fields`/`base`: neue und vorherige Werte der geänderten Felder – für Zusammenfassen und Konfliktprüfung.

import type { CalendarEvent, ChatMessage, Contact, FileNode, ID, MailMessage, Project, State, Task } from "../domain/types";
import { personalToDoc, projectToDoc, setupToDoc, teamToDoc, timeToDoc } from "./docs";
import { hoursOps } from "./hours-share";
import { noticeOps } from "./notice-share";
import { attachmentSig, removedData, unpushed } from "./task-attachments";
import { ablagenView, companyReverted } from "../domain/ablagen";
import { segmentFields, type SegKind, type TimeSyncContext } from "./timecal";
import { folderOnlyAsleep } from "../domain/folder-projects";
import { ancestorsOf, childrenOf, isInTrash, projectRootId } from "../domain/files";
import { bestaetigungWeg, heldBack } from "../domain/delete-guard";
import { appLog } from "../platform/applog";
import { privateMarks, type PrivateMark } from "../domain/mail-links";
import { kurz, schluessel } from "../platform/teamlog";
import { wasMergedAway } from "../domain/bucket-dups";
import { EVENT_NOTIFY_FIELDS, eventAussen, eventRecipients, gastStand, responseAussen, taskAussen } from "../domain/aussen";
import { addDays, fromDayKey } from "../domain/dates";
import { expandEvent, occurrenceId } from "../domain/recurrence";

export type OpKind =
  | "mailFolder.create"
  | "mailFolder.patch"
  | "mailFolder.delete"
  | "mail.draft"
  | "mail.send"
  | "mail.move"
  | "mail.patch"
  | "mail.delete"
  /** eigene verwaiste Entwürfe einer gesendeten Mail aufräumen (#283) */
  | "mail.orphans"
  | "mailShare.put"
  | "mailShare.patch"
  | "mailShare.delete"
  | "event.create"
  | "event.patch"
  | "event.respond"
  | "event.cancelOccurrence"
  | "event.detach"
  | "event.delete"
  | "eventLink.set"
  | "mailLink.set"
  | "contact.create"
  | "contact.patch"
  | "contact.delete"
  | "channel.create"
  | "chat.create"
  | "chat.rename"
  | "message.post"
  | "message.edit"
  | "message.delete"
  | "message.restore"
  | "message.react"
  | "message.pin"
  | "project.folder"
  | "project.templateFolders"
  | "project.plan"
  | "project.rename"
  | "project.move"
  | "group.rename"
  | "project.doc"
  | "project.team"
  | "project.done"
  | "project.hours"
  | "project.hoursOff"
  | "notice.put"
  | "notice.clear"
  | "bucket.create"
  | "bucket.patch"
  | "bucket.delete"
  | "bucket.restore"
  | "plan.delete"
  | "task.create"
  | "task.patch"
  | "task.delete"
  | "task.restore"
  | "task.attachments"
  | "notebook.create"
  | "section.create"
  | "page.create"
  | "doc.setup"
  | "doc.ablagen"
  | "doc.personal"
  | "doc.time"
  | "doc.prefs"
  | "chat.read"
  | "file.create"
  | "file.upload"
  | "file.patch"
  /** Einmal nach dem Start: online angelegt, Umbenennung nie angekommen (Geisterordner, #370) */
  | "file.geist"
  | "file.delete"
  | "segment.create"
  | "segment.patch"
  | "segment.delete"
  | "workSegment.create"
  | "workSegment.patch"
  | "workSegment.delete";

/** Am Auftrag: nach dem Start aus dem Zustand nachgereiht (graph/sync.ts `pendingCreates`, #401); bleibt über Rückfragen */
export const NACHGEREIHT = "nachgereiht";

export interface GraphOp {
  /** Idempotenz-/Zusammenfass-Schlüssel, z. B. `task.patch:t-1` */
  key: string;
  kind: OpKind;
  /** lokale ID des Eintrags */
  ref: ID;
  /** Ursprünglicher Platz bis zum Online-Löschen, auch nach dem Leeren des Papierkorbs. */
  papierkorb?: Pick<FileNode, "rootId" | "parentId" | "name"> & { vorfahren: ID[] };
  /** geänderte Felder (neuer Stand) */
  fields?: Record<string, unknown>;
  /** dieselben Felder vor der Änderung (Konfliktprüfung bei 412) */
  base?: Record<string, unknown>;
  /** Zusatz, z. B. Graph-ID gelöschter Einträge, Tag eines Vorkommens */
  data?: Record<string, any>;
}

/** Hebt eine noch nicht begonnene Operation auf (Eintrag lokal wieder entfernt) */
export interface CancelOp {
  cancel: string;
  /** Gegenauftrag nur, wenn der erste Auftrag schon begonnen haben kann. */
  sonst?: GraphOp;
}

export interface DiffContext {
  /** Ablage-Wurzeln, deren Dateien direkt online (Graph) statt über den lokalen Sync-Ordner geändert werden */
  onlineRoots?: Set<ID>;
  /** Zeitsegmente als Termine im Outlook-Zeitkalender (fehlt = aus) */
  timeSync?: TimeSyncContext;
  /**
   * Einträge, deren Anlegen in Microsoft 365 gerade läuft (`file.create`/`file.upload` gestartet): ein Umbenennen bzw.
   * Verschieben jetzt geht nicht mehr in der Neuanlage auf und braucht ein eigenes `file.patch` danach (#370)
   */
  laufend?: Set<ID>;
}

/** Ausführungsreihenfolge: erst Behälter (Ordner, Pläne, Kanäle), dann Inhalte, zuletzt Löschungen und Dateien */
export const PRIORITY: Record<OpKind, number> = {
  "project.folder": 0,
  "mailFolder.create": 1,
  "mailFolder.patch": 1,
  "project.plan": 2,
  "channel.create": 2,
  "chat.create": 2,
  "notebook.create": 2,
  "section.create": 3,
  "bucket.create": 3,
  // Rückgängig nach „Doppelte Buckets zusammenführen“: vor den Aufgaben, die wieder hinein wandern
  "bucket.restore": 3,
  "file.create": 3,
  // nach den Ordnern einer Neuanlage (die sind dann schon da und werden nicht doppelt angelegt)
  "project.templateFolders": 4,
  "chat.rename": 4,
  "project.rename": 4,
  // Gruppe vor dem Verschieben umbenennen (das Ziel heißt dann schon richtig)
  "group.rename": 4,
  "project.move": 5,
  "bucket.patch": 4,
  "task.create": 5,
  "task.patch": 6,
  "mail.draft": 5,
  "mail.send": 6,
  "mail.move": 6,
  "mail.patch": 6,
  "event.create": 5,
  "event.patch": 6,
  "event.respond": 6,
  "event.detach": 6,
  "event.cancelOccurrence": 7,
  "contact.create": 5,
  "contact.patch": 6,
  "message.post": 5,
  "message.edit": 6,
  "message.react": 6,
  "message.pin": 7,
  "page.create": 6,
  "file.upload": 6,
  "file.patch": 6,
  "file.geist": 6,
  "project.doc": 8,
  "project.team": 8,
  "project.done": 8,
  // nach dem Anlegen der Aufgaben (Verweis über ihre Planner-ID)
  "project.hours": 8,
  "project.hoursOff": 9,
  // nach dem Anlegen des Objekts (Verweis über seine Kennung aus Microsoft 365)
  "notice.put": 9,
  "notice.clear": 9,
  "doc.setup": 8,
  // nach der Einrichtung (liegt neben ihr; Ort erst nach deren erstem Schreiben bekannt)
  "doc.ablagen": 9,
  "doc.personal": 8,
  "doc.time": 8,
  "doc.prefs": 8,
  "chat.read": 7,
  "message.delete": 9,
  "message.restore": 5,
  "task.delete": 9,
  // Rückgängig nach Löschen: nach dem Löschen prüfen, ob es in Planner/To Do noch da ist, sonst neu anlegen
  "task.restore": 10,
  // nach Anlegen der Aufgabe und Hochladen der Dateien (Planner verweist auf ihre Adresse)
  "task.attachments": 7,
  "bucket.delete": 10,
  // zweiter Plan eines Projekts: nach dem Umzug seiner Aufgaben (task.create/task.delete), nur leer
  "plan.delete": 11,
  "event.delete": 9,
  // nach Anlegen/Lösen in Outlook (braucht den Schlüssel der Besprechung)
  "eventLink.set": 8,
  // nach dem Verschieben im Postfach (braucht die Message-IDs der eigenen Kopien)
  "mailLink.set": 8,
  "contact.delete": 9,
  "mail.delete": 9,
  // nach allem anderen (nur Aufräumen)
  "mail.orphans": 11,
  // geteilte Projektmail: nach dem Original (braucht dessen Graph-ID) und dem Projektordner
  "mailShare.put": 7,
  "mailShare.patch": 8,
  "mailShare.delete": 9,
  "file.delete": 9,
  "segment.create": 5,
  "workSegment.create": 5,
  "segment.patch": 6,
  "workSegment.patch": 6,
  "segment.delete": 9,
  "workSegment.delete": 9,
  "mailFolder.delete": 11,
};

export const MAIL_FIELDS = ["read", "flagged", "flagDue", "done", "categories", "item"] as const;
/** `html`: reine Formatierung ändert den Klartext nicht */
export const DRAFT_FIELDS = ["subject", "body", "html", "to", "cc", "bcc", "attachments"] as const;
export const EVENT_FIELDS = ["title", "start", "end", "allDay", "location", "online", "attendeeIds", "external", "optional", "extraAttendees", "doneAt", "doneDays", "fromConversation", "description", "reminderMin", "showAs", "room", "projectId", "recurrence"] as const;
export const LEUTE_FELDER = ["attendeeIds", "external", "optional"] as const;
export const istLeuteFeld = (k: string) => LEUTE_FELDER.some((f) => f === k);
export const CONTACT_FIELDS = ["name", "organization", "jobTitle", "emails", "phones", "address", "notes", "projectIds"] as const;
export const TASK_FIELDS = ["title", "bucketId", "order", "assigneeIds", "due", "color", "priority", "completedAt", "notes", "checklist"] as const;

const json = (v: unknown) => JSON.stringify(v ?? null);
const eq = (a: unknown, b: unknown) => json(a) === json(b);

/** Geänderte Felder; Serien ohne Ausnahmen vergleichen (die laufen über eigene Operationen) */
function changed<T extends object>(a: T, b: T, fields: readonly (keyof T)[]): { fields: Record<string, unknown>; base: Record<string, unknown> } | null {
  const f: Record<string, unknown> = {};
  const base: Record<string, unknown> = {};
  for (const k of fields) {
    let x: unknown = a[k];
    let y: unknown = b[k];
    if (k === "recurrence") {
      // Muster aus Outlook, das Bergwork nicht abbilden kann: nie zurückschreiben (Outlook verlöre Vorkommen)
      if ((x as { foreign?: boolean } | undefined)?.foreign || (y as { foreign?: boolean } | undefined)?.foreign) continue;
      x = x ? { ...(x as object), exceptions: undefined } : x;
      y = y ? { ...(y as object), exceptions: undefined } : y;
    }
    if (k === "completedAt") {
      x = !!x;
      y = !!y;
    }
    if (k === "attachments") {
      x = (x as { id: string }[] | undefined)?.map((t) => t.id);
      y = (y as { id: string }[] | undefined)?.map((t) => t.id);
    }
    if (!eq(x, y)) {
      f[k as string] = clone(y);
      // Verglichen wird nur das Muster. Bei „Nicht senden“ braucht die Serie auch die bisherigen Ausnahmen.
      base[k as string] = clone(k === "recurrence" ? a[k] : x);
    }
  }
  return Object.keys(f).length ? { fields: f, base } : null;
}

/** Die bearbeitete Fassung, auch wenn ein vorangehendes Umbenennen den ETag wechselt. */
export function dateiFassung(f: FileNode) {
  return { etag: f.graph?.etag ?? null, cTag: f.graph?.extra?.cTag ?? null };
}

/** Nur die beim Löschen sichtbaren Kinder gehören zur Bestätigung. Der eTag
 * eines SharePoint-Ordners allein sagt nichts über seinen Inhalt aus. */
function ordnerInhalt(s: State, ordner: FileNode) {
  const inhalt: [ID, ReturnType<typeof dateiFassung> | null][] = [];
  const offen = [ordner];
  const besucht = new Set<ID>();
  for (const f of offen) {
    if (besucht.has(f.id)) continue;
    besucht.add(f.id);
    for (const kind of childrenOf(s, f.rootId, f.id)) {
      if (!kind.graph) continue;
      inhalt.push([kind.graph.id, kind.kind === "folder" ? null : dateiFassung(kind)]);
      if (kind.kind === "folder") offen.push(kind);
    }
  }
  return inhalt;
}

type Ort = Pick<FileNode, "name" | "parentId"> & Partial<Pick<FileNode, "rootId">>;

/** Auch für das Nachziehen nach verlorener Antwort beim Anlegen (#370). */
export function dateiAenderung(vorher: Ort, nachher: Ort) {
  // `rootId`: in eine andere Ablage – auf deren oberster Ebene bleibt `parentId` gleich (leer)
  return changed(vorher, nachher, vorher.rootId ? ["name", "parentId", "rootId"] : ["name", "parentId"]);
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

function index<T extends { id: ID }>(list: T[] | undefined): Map<ID, T> {
  return new Map((list ?? []).map((x) => [x.id, x]));
}

/**
 * Alle Operationen, die `prev` → `next` nach Microsoft 365 überträgt.
 * Einträge mit `graph` in `next`, die in `prev` fehlen, kamen aus Microsoft 365 und erzeugen nichts.
 * Mit `prev = emptyState()` liefert die Funktion alle noch nicht übertragenen Neuanlagen (Neustart).
 */
/** Hat das Projekt Buckets oder Aufgaben (Grund für einen Plan)? */
const hasWork = (s: State, projectId: ID) => s.buckets.some((b) => b.projectId === projectId) || s.tasks.some((t) => t.projectId === projectId);

/** Auch für die Eingabe zwischen dem Absenden und der Antwort auf eine Neuanlage. */
export function eventPatch(next: State, before: CalendarEvent, e: CalendarEvent): GraphOp | undefined {
  const diff = changed(before, e, EVENT_FIELDS);
  // Kalender anderer (Freigabe): die Zuordnung steht nur in den Projektdaten, in deren Kalender wird nichts geschrieben
  if (diff && e.ownerId !== next.me && "projectId" in diff.fields) {
    delete diff.fields.projectId;
    delete diff.base.projectId;
  }
  if (diff && Object.keys(diff.fields).length) {
    // außenwirkung: Aktualisierung/Absage an Teilnehmer – nur nach Rückfrage (graph/sync.ts)
    const w = eventAussen(next, before, e, Object.keys(diff.fields));
    // Graph ersetzt die Liste einschließlich der Rollen. Auch die unveränderten Teile
    // der Liste gehören zur Freigabe, sonst ginge ein späterer Rollenwechsel mit.
    const leute = Object.keys(diff.fields).some(istLeuteFeld)
      ? { attendeeIds: e.attendeeIds, external: e.external ?? [], optional: e.optional ?? [] }
      : undefined;
    return { kind: "event.patch", key: `event.patch:${e.id}`, ref: e.id, ...diff,
      ...(w || leute ? { data: { ...(w ? { aussen: w, stand: gastStand(e) } : {}), ...(leute ? { leute } : {}) } } : {}) };
  }
}

export function diffToOps(prev: State, next: State, ctx: DiffContext = {}): (GraphOp | CancelOp)[] {
  next = stripCopies(prev, next).state;
  const ops: (GraphOp | CancelOp)[] = [];
  const add = (kind: OpKind, ref: ID, extra: Omit<GraphOp, "key" | "kind" | "ref"> = {}, keySuffix = "") => ops.push({ key: `${kind}:${ref}${keySuffix}`, kind, ref, ...extra });
  const cancel = (kind: OpKind, ref: ID) => ops.push({ cancel: `${kind}:${ref}` });

  // ------------------------------------------------------------ Projekte (zuerst: alles andere hängt daran)
  const prevProjects = index(prev.projects);
  for (const p of next.projects) {
    const before = prevProjects.get(p.id);
    // Automatisch aus einem Ordner übernommen (domain/folder-projects.ts adoptMainFolder): der Ordner existiert schon.
    // Plan erst mit der ersten Aufgabe, projekt.json erst bei einer eigenen Änderung – sonst schriebe das Einrichten
    // einer Ablage mit 300 Ordnern 600 Mal nach Microsoft 365
    if (p.folderOnly) {
      const asleep = folderOnlyAsleep(next, p);
      if (!asleep && !p.graph?.extra?.planId && (!before || folderOnlyAsleep(prev, before))) add("project.plan", p.id);
      const diff = before ? docDiff(projectToDoc(prev, before), projectToDoc(next, p)) : null;
      if (p.graph?.extra?.folderId && (diff || (!asleep && !p.graph.id))) add("project.doc", p.id, p.graph.id ? diff ?? {} : {});
      // Ordner (noch) ohne Microsoft-365-Zuordnung, z. B. nur aus dem synchronisierten Ordner dieses Geräts bekannt: die
      // Änderung (Projektleitung, Mitglieder …) nie still liegen lassen – exec.ts sucht den Ordner in Microsoft 365, sonst
      // bleibt sie sichtbar „nur auf diesem Gerät“ und wird nachgeholt (Team-Protokoll 23.11.)
      // (Netzlaufwerk: bewusst keine projekt.json)
      else if (!p.graph?.extra?.folderId && diff && next.fileRoots.find((r) => r.id === projectRootId(p.id))?.storage?.kind !== "network") add("project.doc", p.id, diff);
      // still ohne Wirkung fürs Team (Netzlaufwerk): protokollieren (Rückmeldung 23.11.: die Projektleitung kam auf dem zweiten Konto nicht an)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      else if (diff) appLog("warn", "schreiben", `projekt.json ${kurz(p.id)}: nicht geschrieben – Projektordner auf einem Netzlaufwerk, Änderung ${schluessel(Object.keys(diff.fields))} bleibt auf diesem Gerät`);
      // Bezeichnung = Ordnername: der Ordner gibt es schon, also auch ohne projekt.json umbenennen
      if (before && p.graph?.extra?.folderId && before.name !== p.name) add("project.rename", p.id, { fields: { name: p.name }, base: { name: before.name } });
      continue;
    }
    if (!before && !p.graph?.extra?.folderId) add("project.folder", p.id);
    // „In Microsoft 365 anlegen“ (OneDrive lädt den lokal angelegten Ordner nicht hoch, platform/filesync.ts): jetzt per
    // Graph, vorhandener Ordner wird übernommen (409)
    if (before && !p.graph?.extra?.folderId && next.graph?.cloudFolders?.includes(p.id) && !prev.graph?.cloudFolders?.includes(p.id)) add("project.folder", p.id);
    // Neustart (prev leer): Vorlagenordner bestehender Projekte einmal prüfen (`templateFoldersDue`)
    if (!before && templateFoldersDue(next, p)) add("project.templateFolders", p.id);
    // Plan bei neuem Projekt, aber auch mit dem ersten Bucket bzw. der ersten Aufgabe eines Projekts ohne Plan: ein
    // Ordner-Projekt, das eine Einstellung (z. B. die Projektleitung) geweckt hat, hat projekt.json, aber keinen Plan –
    // seine Aufgaben warteten sonst für immer auf „Plan wird noch angelegt“ (interne Notiz buckets-doppelt-0120)
    if (!p.graph?.extra?.planId && (!before || (!hasWork(prev, p.id) && hasWork(next, p.id)))) add("project.plan", p.id);
    // Bezeichnung = Ordnername und Titel von Plan/Liste; die Nummer steht nur in projekt.json
    if (before && before.name !== p.name && p.graph) add("project.rename", p.id, { fields: { name: p.name }, base: { name: before.name } });
    // Projektdatei: bei jeder Änderung der Bergwork-eigenen Projektdaten (inkl. neuer Verknüpfungen)
    if (!before) {
      if (!p.graph?.id) add("project.doc", p.id);
    } else {
      const diff = docDiff(projectToDoc(prev, before), projectToDoc(next, p));
      if (diff) add("project.doc", p.id, diff);
    }
  }

  // persönliche Projektkontakte, Widerspruch erledigt/behalten (`.bergwork/projekt-team.json`, graph/docs.ts `TeamDoc`)
  for (const p of next.projects) {
    const before = prevProjects.get(p.id);
    if (!before || !p.graph?.id || !p.graph.extra?.folderId) continue;
    const diff = docDiff(teamToDoc(prev, before), teamToDoc(next, p));
    if (diff) add("project.team", p.id, diff);
  }

  // von Hand erledigt bzw. zurückgenommen (domain/project-done.ts): eigener Schritt, der spätere Zeitpunkt gilt
  for (const p of next.projects) {
    const before = prevProjects.get(p.id);
    if (!before || !p.manualDone || before.manualDone === p.manualDone || p.manualDone.by !== next.me) continue;
    if (before.manualDone?.at === p.manualDone.at && before.manualDone.on === p.manualDone.on) continue;
    add("project.done", p.id, { fields: { done: p.manualDone }, base: { done: before.manualDone ?? null } });
  }

  // ------------------------------------------------------------ Gruppen (Projekte N Ebenen tiefer) und Verschieben
  const prevGroups = index(prev.projectGroups);
  for (const g of next.projectGroups ?? []) {
    const before = prevGroups.get(g.id);
    if (before?.graph && g.graph && before.name !== g.name) add("group.rename", g.id, { fields: { name: g.name }, base: { name: before.name } });
  }
  for (const p of next.projects) {
    const before = prevProjects.get(p.id);
    if (before && p.graph?.extra?.folderId && (before.groupId ?? null) !== (p.groupId ?? null) && p.groupId) add("project.move", p.id, { fields: { groupId: p.groupId }, base: { groupId: before.groupId ?? null } });
  }

  // ------------------------------------------------------------ Outlook-Ordner
  const prevFolders = index(prev.mailFolders);
  const nextFolders = index(next.mailFolders);
  for (const f of next.mailFolders) {
    const before = prevFolders.get(f.id);
    if (!f.graph) {
      // nur in echten Postfächern (nie im gedachten `share:<Projekt>` der geteilten Kopien)
      if (!before && ["project", "projects", "custom"].includes(f.kind) && next.mailboxes.some((b) => b.id === f.mailboxId)) add("mailFolder.create", f.id);
      continue;
    }
    if (before?.graph && (before.name !== f.name || before.parentId !== f.parentId)) add("mailFolder.patch", f.id, { fields: { name: f.name, parentId: f.parentId }, base: { name: before.name, parentId: before.parentId } });
  }
  for (const f of prev.mailFolders) {
    if (nextFolders.has(f.id)) continue;
    if (f.graph) add("mailFolder.delete", f.id, { data: { graphId: f.graph.id, mailboxId: f.mailboxId, address: prev.mailboxes.find((m) => m.id === f.mailboxId)?.address } });
    else cancel("mailFolder.create", f.id);
  }

  // ------------------------------------------------------------ Mail
  const prevMails = index(prev.mails);
  const nextMails = index(next.mails);
  const sentFolder = (s: State, m: MailMessage) => s.mailFolders.find((f) => f.id === m.folderId)?.kind === "sent" || m.folderId.endsWith(":sent");
  for (const m of next.mails) {
    const before = prevMails.get(m.id);
    // Geteilte Projektmail (Kopie als .eml im Projektordner, domain/mail-share.ts): eigene neu ablegen, Erledigt im Index
    if (m.shared) {
      if (!m.graph && !before && m.shared.by === next.me) add("mailShare.put", m.id);
      else if (before && before.done !== m.done) add("mailShare.patch", m.id, { fields: { done: m.done }, base: { done: before.done } });
      continue;
    }
    // Senden abgebrochen (Mail wieder Entwurf): wartendes Senden aufheben; ein Outlook-Entwurf liegt noch in Entwürfe
    if (before && !before.isDraft && m.isDraft && m.direction === "out") {
      cancel("mail.send", m.id);
      if (m.graph) continue;
    }
    if (!m.graph) {
      if (m.isDraft) {
        if (!before || !before.isDraft || before.graph || before.mailboxId !== m.mailboxId || changed(before, m, DRAFT_FIELDS)) add("mail.draft", m.id);
      } else if (m.direction === "out" && sentFolder(next, m) && (!before || before.isDraft)) add("mail.send", m.id);
      continue;
    }
    if (!before) continue;
    if (before.isDraft && !m.isDraft) {
      add("mail.send", m.id);
      continue;
    }
    const postfach = before.mailboxId !== m.mailboxId;
    if (m.isDraft && (postfach || changed(before, m, DRAFT_FIELDS))) add("mail.draft", m.id);
    if (!postfach && before.folderId !== m.folderId) add("mail.move", m.id, { fields: { folderId: m.folderId }, base: { folderId: before.folderId } });
    const diff = changed(before, m, MAIL_FIELDS);
    if (diff) add("mail.patch", m.id, diff);
  }
  for (const m of prev.mails) {
    if (nextMails.has(m.id)) continue;
    if (m.shared) {
      if (m.shared.by !== prev.me) continue;
      if (m.graph) add("mailShare.delete", m.id, { data: { graphId: m.graph.id, driveId: m.graph.extra?.driveId, projectId: m.shared.projectId, file: m.shared.file, sharedAt: m.shared.at } });
      else cancel("mailShare.put", m.id);
      continue;
    }
    // Absender gewechselt und verworfen: auch der bisherige Entwurf, nur in unserer letzten Fassung
    for (const a of m.alteEntwuerfe ?? []) if (a.graph.entwurf?.fassung) add("mail.delete", m.id, { data: { graphId: a.graph.id, mailboxId: a.mailboxId, etag: a.graph.entwurf.fassung } }, `:${a.graph.id}`);
    if (m.graph) add("mail.delete", m.id, { data: { graphId: m.graph.id, mailboxId: m.mailboxId, address: prev.mailboxes.find((b) => b.id === m.mailboxId)?.address, permanent: prev.mailFolders.find((f) => f.id === m.folderId)?.kind === "trash" || m.folderId.endsWith(":trash") } });
    else {
      cancel("mail.draft", m.id);
      cancel("mail.send", m.id);
    }
  }

  // Mail-Zuordnung fürs ganze Team (domain/mail-links.ts): eigene Wahl in die Projektdaten; was aus den Projektdaten
  // übernommen wurde (`mailLinkApplied`) und „nur für mich“ nicht
  if (prev.conversations !== next.conversations) {
    const applied = next.mailLinkApplied ?? {};
    const own = next.personalSetup?.[next.me]?.privateMail;
    for (const c of new Set([...Object.keys(prev.conversations), ...Object.keys(next.conversations)])) {
      const from = prev.conversations[c];
      const to = next.conversations[c];
      if (from === to || applied[c] === (to ?? "") || (to && own?.includes(c))) continue;
      add("mailLink.set", c, { fields: { projectId: to ?? null }, base: { projectId: from ?? null } });
    }
  }

  // „nur für mich“ einer Firmenpostfach-Unterhaltung sofort fürs Team vermerken (FUND 91; Nachtrag: graph/sync.ts)
  const privPrev = prev.personalSetup?.[prev.me]?.privateMail ?? [];
  const privNext = next.personalSetup?.[next.me]?.privateMail ?? [];
  if (privPrev !== privNext || prev.conversations !== next.conversations) {
    const changed = new Set([...privPrev, ...privNext].filter((c) => privPrev.includes(c) !== privNext.includes(c)));
    // neu zugeordnet: eine anderswo bekannte Sperre kommt mit ins Projekt (FUND 94)
    if (prev.conversations !== next.conversations)
      for (const c of new Set([...Object.keys(prev.conversations), ...Object.keys(next.conversations)])) if (prev.conversations[c] !== next.conversations[c]) changed.add(c);
    if (changed.size) for (const m of privateMarks(next, changed)) ops.push(privateMarkOp(m));
  }

  // ------------------------------------------------------------ Kalender
  const prevEvents = index(prev.events);
  const nextEvents = index(next.events);
  const detachedDays = new Map<ID, Set<string>>();
  // Projektzuordnung fürs ganze Team: in die Projektdaten (domain/event-links.ts), auch für Kopien anderer
  const link = (e: CalendarEvent, from: ID | undefined, extra: Record<string, unknown> = {}) =>
    add("eventLink.set", e.id, { fields: { projectId: e.projectId ?? null }, base: { projectId: from ?? null }, data: { key: e.linkKey, ...(e.projectId && e.ownerId === next.me && e.graph ? { graphId: e.graph.id } : {}), ...extra } });
  for (const e of next.events) {
    const before = prevEvents.get(e.id);
    // nur aus den Projektdaten (keine eigene Kopie): nie nach Outlook, nur die Zuordnung
    if (e.linked) {
      if (before && (before.projectId ?? null) !== (e.projectId ?? null)) link(e, before.projectId);
      continue;
    }
    // Lokaler Entwurf (domain/aussen.ts): geht erst mit „Speichern“/„Einladung senden“ nach Microsoft 365
    if (e.draft) continue;
    if (!e.graph) {
      if (before && !before.draft) {
        if ((before.projectId ?? null) !== (e.projectId ?? null)) link(e, before.projectId);
        continue;
      }
      const master = e.seriesId ? nextEvents.get(e.seriesId) : undefined;
      // Nach einem Neustart kann der gelesene Stamm den zuvor gelösten Tag wieder enthalten.
      // Der vorhandene Auftrag kennt den Ursprungstag. Ohne ihn nie als neuen Einzeltermin senden.
      if (e.seriesId && !prevEvents.has(e.seriesId) && (!master || master.graph)) continue;
      const day = master?.graph ? detachedDay(prevEvents.get(master.id), master, e) : undefined;
      if (master && day) {
        // außenwirkung: Teilnehmer der Serie bekommen eine Aktualisierung, Entfernte eine Absage, Neue eine Einladung – nur nach Rückfrage (graph/sync.ts)
        // Bis zur Ausführung kann sich die Serie ändern. Auch nach einer weiteren lokalen Bearbeitung des gelösten Termins
        // gilt der Stand beim Lösen. Teilnehmer separat wie in 0.1.103 (auch für „Nicht senden“).
        const serie = prevEvents.get(master.id) ?? master;
        const leute = { attendeeIds: serie.attendeeIds, external: serie.external ?? [], optional: serie.optional ?? [] };
        const vorher = vorkommenVorher(serie, day);
        const alt = { ...vorher, ...leute, id: e.id, ownerId: e.ownerId, isOrganizer: serie.isOrganizer } as CalendarEvent;
        const diff = changed(alt, e, EVENT_FIELDS);
        const w = eventAussen(next, alt, e, Object.keys(diff?.fields ?? {}));
        add("event.detach", e.id, { data: { masterId: master.id, day, leute, vorher, ...(w ? { aussen: w, stand: gastStand(e) } : {}) } });
        detachedDays.set(master.id, new Set([...(detachedDays.get(master.id) ?? []), day]));
      } else {
        // außenwirkung: Teilnehmer bekommen eine Einladung – nur nach „Einladung senden“ bzw. Rückfrage
        const w = eventAussen(next, undefined, e);
        add("event.create", e.id, w ? { data: { aussen: w, stand: gastStand(e) } } : {});
      }
      // neuer Termin mit Projekt; gelöstes Vorkommen nur, wenn es ein anderes Projekt als die Serie bekam
      if (e.projectId && (!master || master.projectId !== e.projectId)) link(e, master?.projectId);
      continue;
    }
    if (!before) {
      // die Zuordnung hängt am Löschauftrag, ein vorher wartendes Umordnen gilt weiter (#441)
      cancel("event.delete", e.id);
      continue;
    }
    const patch = eventPatch(next, before, e);
    if (patch) ops.push(patch);
    if ((before.projectId ?? null) !== (e.projectId ?? null)) link(e, before.projectId);
    if (before.response !== e.response && (!e.response || e.response === "none")) cancel("event.respond", e.id);
    else if (before.response !== e.response) {
      // außenwirkung: Antwort-Mail an den Organisator – Rückfrage „Antwort senden?“ (Nicht senden = sendResponse false)
      const w = responseAussen(e);
      add("event.respond", e.id, { fields: { response: e.response }, base: { response: before.response }, ...(w ? { data: { aussen: w, stand: gastStand(e) } } : {}) });
    }
  }
  for (const e of next.events) {
    const before = prevEvents.get(e.id);
    if (!e.graph || !before?.recurrence || !e.recurrence || e.recurrence.foreign) continue;
    const had = new Set(before.recurrence.exceptions ?? []);
    for (const day of had) if (!e.recurrence.exceptions?.includes(day)) cancel("event.cancelOccurrence", e.id + "@" + day);
    for (const day of e.recurrence.exceptions ?? []) {
      if (had.has(day) || detachedDays.get(e.id)?.has(day)) continue;
      // außenwirkung: Absage dieses Vorkommens an die Teilnehmer – nur nach Rückfrage (graph/sync.ts)
      const an = eventRecipients(next, e).map((x) => ({ ...x, art: "cancel" as const }));
      add("event.cancelOccurrence", e.id, { data: { day, ...(an.length ? { aussen: { an }, stand: vorkommenVorher(before, day) } : {}) } }, `@${day}`);
    }
  }
  for (const e of prev.events) {
    if (nextEvents.has(e.id)) continue;
    if (e.linked) continue;
    if (e.graph) {
      // eigener Termin gelöscht: Zuordnung für alle lösen (sonst stünde er bei Mitgliedern ohne Kopie weiter da), aber erst,
      // wenn das Löschen in Outlook angekommen ist (exec-termine.ts, #441)
      const zuordnung = e.projectId && e.linkKey && e.ownerId === prev.me && e.isOrganizer !== false && !e.seriesId ? { projectId: e.projectId, key: e.linkKey } : undefined;
      // außenwirkung: Absage an alle Teilnehmer – nur nach Rückfrage (graph/sync.ts)
      const w = eventAussen(prev, e, undefined);
      add("event.delete", e.id, { data: { graphId: e.graph.id, ownerId: e.ownerId, ownerEmail: prev.people.find((p) => p.id === e.ownerId)?.email, ...(zuordnung ? { zuordnung } : {}), ...(w ? { aussen: w, stand: gastStand(e) } : {}) } });
    }
    else {
      cancel("event.create", e.id);
      cancel("event.detach", e.id);
    }
  }

  // ------------------------------------------------------------ Kontakte (Vorschläge erst nach Bestätigung)
  const prevContacts = index(prev.contacts);
  const nextContacts = index(next.contacts);
  for (const c of next.contacts) {
    const before = prevContacts.get(c.id);
    // aus den Projektdaten (Kontakt eines Kollegen): nie nach Outlook
    if (c.status !== "confirmed" || c.fromProject) continue;
    if (!c.graph) {
      if (!before || before.status !== "confirmed") add("contact.create", c.id);
      continue;
    }
    const diff = before && changed<Contact>(before, c, CONTACT_FIELDS);
    if (diff) add("contact.patch", c.id, diff);
  }
  for (const c of prev.contacts) {
    if (nextContacts.has(c.id)) continue;
    if (c.graph) add("contact.delete", c.id, { data: { graphId: c.graph.id, mailbox: c.graph.extra?.mailbox } });
    else cancel("contact.create", c.id);
  }

  // ------------------------------------------------------------ Teams: Kanäle, Chats, Nachrichten
  const prevChannels = index(prev.channels);
  for (const c of next.channels) {
    const before = prevChannels.get(c.id);
    if (!c.graph) {
      // „Nicht angelegt“ bzw. „Nicht gesendet“: wartet auf den Nutzer – bis 0.1.101 ging beides beim nächsten Start von
      // selbst hinaus (#401)
      if (!before) {
        if (!c.createError) add(c.kind === "channel" ? "channel.create" : "chat.create", c.id);
      }
      // „Erneut versuchen“ nach aufgegebener Anlage (#261): zuerst nachsehen, ob es ihn schon gibt
      else if (c.kind === "chat" && before.createError && !c.createError) add("chat.create", c.id, { data: { check: true } });
      continue;
    }
    if (before?.graph && c.kind === "chat" && before.name !== c.name) add("chat.rename", c.id, { fields: { name: c.name }, base: { name: before.name } });
  }
  const prevChat = index(prev.chat);
  for (const m of next.chat) {
    const before = prevChat.get(m.id);
    if (!m.graph) {
      if (!before && !m.deleted && !m.sendError) add("message.post", m.id);
      continue;
    }
    if (!before) continue;
    if (m.deleted && !before.deleted) {
      add("message.delete", m.id);
      continue;
    }
    if (before.deleted && !m.deleted) {
      // Die Warteschlange nimmt ein noch wartendes Löschen zurück, sonst stellt Teams selbst wieder her.
      ops.push({ cancel: `message.delete:${m.id}`, sonst: { kind: "message.restore", ref: m.id, key: `message.restore:${m.id}` } });
      continue;
    }
    if (before.text !== m.text && !m.deleted) add("message.edit", m.id, { fields: { text: m.text }, base: { text: before.text } });
    const mine = (x: ChatMessage) => x.reactions.filter((r) => r.userIds.includes(next.me)).map((r) => r.emoji).sort();
    if (!eq(mine(before), mine(m))) add("message.react", m.id, { fields: { reactions: mine(m) }, base: { reactions: mine(before) } });
    if (!!before.pinned !== !!m.pinned && next.channels.find((c) => c.id === m.channelId)?.kind === "chat") add("message.pin", m.id, { fields: { pinned: !!m.pinned }, base: { pinned: !!before.pinned } });
  }
  for (const m of prev.chat) if (!next.chat.some((x) => x.id === m.id) && !m.graph) cancel("message.post", m.id);

  // ------------------------------------------------------------ Zweite Pläne (0.1.19): Zusammenführen bestätigt → leeren Plan löschen
  const prevDup = prev.graph?.duplicatePlans ?? {};
  for (const [projectId, list] of Object.entries(next.graph?.duplicatePlans ?? {}))
    for (const d of list) {
      const was = prevDup[projectId]?.find((x) => x.id === d.id)?.merging;
      // ref = Plan-ID (nicht das Projekt: sonst hielte die Wartezeit fremde Änderungen an projekt.json zurück)
      if (d.merging && !was) add("plan.delete", d.id, { data: { planId: d.id, projectId, title: d.title } });
      else if (!d.merging && was) cancel("plan.delete", d.id);
    }

  // ------------------------------------------------------------ Planner
  const prevBuckets = index(prev.buckets);
  const nextBuckets = index(next.buckets);
  for (const b of next.buckets) {
    const before = prevBuckets.get(b.id);
    if (!b.graph) {
      // ohne Vorgänger neu; mit Vorgänger samt Planner-ID: derselbe Ablauf neu angelegt (stabile ID, domain/tasks.ts
      // flowBucketId) – `createFlow` übernimmt den noch vorhandenen gleichnamigen Planner-Bucket
      if (!before || before.graph) add("bucket.create", b.id);
      continue;
    }
    // Rückgängig nach dem Zusammenführen: der Bucket ist mit seiner (evtl. schon gelöschten) Planner-ID zurück
    if (!before && wasMergedAway(b.id)) {
      cancel("bucket.delete", b.id);
      add("bucket.restore", b.id);
      continue;
    }
    if (before?.graph && (before.name !== b.name || before.order !== b.order)) add("bucket.patch", b.id, { fields: { name: b.name, order: b.order }, base: { name: before.name, order: before.order } });
  }
  for (const b of prev.buckets) {
    if (nextBuckets.has(b.id)) continue;
    if (b.graph) add("bucket.delete", b.id, { data: { graphId: b.graph.id, etag: b.graph.etag, planId: prev.projects.find((p) => p.id === b.projectId)?.graph?.extra?.planId } });
    else cancel("bucket.create", b.id);
  }
  // Vor dem Löschen gesehene Inhalte bleiben am Auftrag, auch wenn er erst nach einem Neustart ausgeführt wird.
  const loeschen = (t: Task, gesehen = t) => {
    const data = { graphId: t.graph!.id, etag: t.graph!.etag };
    if (t.graph!.extra?.todoListId) return add("task.delete", t.id, { data });
    // Fassung der Details, die man sah; `null` = nie gelesen (z. B. gedrosselt), dann zählen Notiz und Checkliste nicht (#419)
    Object.assign(data, { detailsEtag: t.graph!.detailsEtag ?? null });
    const { title, notes, due, assigneeIds, checklist } = gesehen;
    add("task.delete", t.id, { data, base: clone({ title, notes, due, assigneeIds, checklist }) });
  };
  const prevTasks = index(prev.tasks);
  const nextTasks = index(next.tasks);
  for (const t of next.tasks) {
    const before = prevTasks.get(t.id);
    if (!t.graph) {
      if (t.deleted) {
        if (before && !before.deleted) cancel("task.create", t.id);
      } else if (!before || before.deleted) {
        // außenwirkung: Planner mailt neu Zuständigen – nur nach Freigabe (Zuweisen im Personenwähler) bzw. Rückfrage
        const w = taskAussen(next, undefined, t);
        add("task.create", t.id, w ? { data: { aussen: w } } : {});
      }
      continue;
    }
    if (!before) continue;
    if (t.deleted && !before.deleted) {
      loeschen(t, before);
      continue;
    }
    if (!t.deleted && before.deleted) {
      cancel("task.delete", t.id);
      add("task.restore", t.id);
      continue;
    }
    if (t.deleted) continue;
    const diff = changed<Task>(before, t, TASK_FIELDS);
    if (diff) {
      // außenwirkung: Planner mailt neu Zuständigen – nur nach Freigabe bzw. Rückfrage
      const w = "assigneeIds" in diff.fields ? taskAussen(next, before, t) : null;
      add("task.patch", t.id, w ? { ...diff, data: { ...(diff as { data?: Record<string, unknown> }).data, aussen: w } } : diff);
    }
  }
  // Anhänge nach Planner/To Do (graph/task-attachments.ts): neu, entfernt oder „Erneut versuchen“
  for (const t of next.tasks) {
    if (t.deleted || !t.attachments?.some(unpushed)) continue;
    const before = prevTasks.get(t.id);
    // neue Aufgabe: nur eigene (aus Microsoft 365 gelesene erzeugen nichts – Nachtrag über graph/sync.ts)
    if (before ? attachmentSig(before.attachments) !== attachmentSig(t.attachments) : !t.graph) add("task.attachments", t.id);
  }
  for (const t of next.tasks) {
    const before = prevTasks.get(t.id);
    if (!before || t.deleted || !t.graph) continue;
    const removed = removedData(before.attachments, t.attachments);
    if (Object.keys(removed).length) add("task.attachments", t.id, { data: removed });
  }
  for (const t of prev.tasks) {
    if (nextTasks.has(t.id)) continue;
    if (t.graph && !t.deleted) loeschen(t);
    else if (!t.graph) cancel("task.create", t.id);
  }

  // ------------------------------------------------------------ OneNote (Notizbuch/Abschnitt beim Projekt, neue Seite)
  const prevNotebooks = index(prev.notebooks);
  for (const nb of next.notebooks) if (!nb.graph && !prevNotebooks.has(nb.id)) add("notebook.create", nb.id);
  const prevSections = index(prev.sections);
  for (const sec of next.sections) if (!sec.graph && !prevSections.has(sec.id)) add("section.create", sec.id);
  const prevPages = index(prev.pages);
  for (const pg of next.pages) if (!pg.graph && !prevPages.has(pg.id)) add("page.create", pg.id);

  // ------------------------------------------------------------ Bergwork-Dateien
  const docOp = (kind: OpKind, a: object | null, b: object | null) => {
    const diff = docDiff(a, b);
    if (diff) add(kind, kind.slice(4), diff);
  };
  if (next.setup) docOp("doc.setup", setupToDoc(prev), setupToDoc(next));
  // Unternehmensablage und weitere Projektordner fürs Team (domain/ablagen.ts); gelöst = null (bleibt beim Speichern
  // der Warteschlange erhalten, undefined fiele weg)
  if (prev.fileRoots !== next.fileRoots || prev.projects !== next.projects) {
    const a = ablagenView(prev);
    const b = ablagenView(next);
    const fields: Record<string, unknown> = {};
    const base: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (eq(a[k], b[k])) continue;
      // Unternehmensablage: für alle zurück nur, wenn sie bewusst auf die Hauptablage zurückgesetzt wurde (Menü der Ablage);
      // „nur hier“ bzw. ein lokaler Ordner auf einem Gerät setzt sie nie für alle zurück
      if (k === "company" && !b[k] && !companyReverted(next)) continue;
      fields[k] = b[k] ? clone(b[k]) : null;
      base[k] = a[k] ? clone(a[k]) : null;
    }
    if (Object.keys(fields).length) add("doc.ablagen", "ablagen", { fields, base });
  }
  if (prev.me === next.me) {
    docOp("doc.personal", personalToDoc(prev), personalToDoc(next));
    docOp("doc.time", timeToDoc(prev), timeToDoc(next));
    // eigene Segmente zusätzlich je Projekt in den Projektordner (graph/hours-share.ts)
    ops.push(...hoursOps(prev, next));
    // „Benachrichtigen“ (#174): eigene Benachrichtigungen in den Projektordner (graph/notice-share.ts)
    ops.push(...noticeOps(prev, next));
  }

  // ------------------------------------------------------------ Zeitsegmente ↔ Outlook-Zeitkalender
  const ts = ctx.timeSync;
  if (ts && prev.me === next.me) {
    const segOps = <T extends { id: ID; userId: ID; start: string; end?: string; graph?: { id: string } }>(kind: SegKind, before: T[], after: T[]) => {
      const op = kind === "activity" ? "segment" : "workSegment";
      const mine = (list: T[]) => list.filter((x) => x.userId === next.me);
      const prevIdx = index(mine(before));
      const nextIdx = index(mine(after));
      for (const x of mine(after)) {
        const old = prevIdx.get(x.id);
        if (!x.end || x.start < ts.from) continue;
        if (!x.graph) {
          // neu bzw. gerade beendet (laufende Segmente stehen erst nach dem Ende im Kalender)
          if (!old || !old.end) add(`${op}.create` as OpKind, x.id);
          continue;
        }
        if (!old?.end) continue;
        const diff = docDiff(segmentFields(prev, old as never, kind), segmentFields(next, x as never, kind));
        if (diff) add(`${op}.patch` as OpKind, x.id, diff);
      }
      for (const x of mine(before)) {
        if (nextIdx.has(x.id)) continue;
        if (x.graph) add(`${op}.delete` as OpKind, x.id, { data: { graphId: x.graph.id } });
        else cancel(`${op}.create` as OpKind, x.id);
      }
    };
    segOps("activity", prev.activities, next.activities);
    if (ts.work) segOps("work", prev.work, next.work);
  }

  // ------------------------------------------------------------ Dateien (nur online geführte Wurzeln)
  const inPapierkorb = (f: FileNode) => {
    const { id, rootId, parentId, name } = f;
    add("file.delete", id, {
      data: { graphId: f.graph!.id, driveId: f.graph!.extra?.driveId, ...(f.kind === "file" ? { fassung: dateiFassung(f) } : { inhalt: ordnerInhalt(prev, f) }) },
      papierkorb: { rootId, parentId, name, vorfahren: ancestorsOf(prev, f).map((a) => a.id) },
    });
  };
  const online = ctx.onlineRoots;
  if (online?.size) {
    const prevFiles = index(prev.files);
    const nextFiles = index(next.files);
    const neuOnline = (f: FileNode) => add(f.kind === "folder" ? "file.create" : "file.upload", f.id);
    for (const f of next.files) {
      if (!online.has(f.rootId)) continue;
      const before = prevFiles.get(f.id);
      if (f.trashedAt) {
        if (f.graph && !f.onlineGeloescht && before && !before.trashedAt) inPapierkorb(f);
        continue;
      }
      if (before?.trashedAt) {
        cancel("file.delete", f.id);
        // Im Ordner kann inzwischen Fremdes liegen. Die frühere Bestätigung gilt nicht mehr.
        bestaetigungWeg(f.id);
      }
      // schon gelöscht: nachsehen (`zurueckgeholt`), nichts anlegen, umbenennen oder verschieben
      if (f.onlineGeloescht) {
        if (before?.trashedAt) neuOnline(f);
        continue;
      }
      if (!f.graph) {
        if (!before || before.trashedAt) neuOnline(f);
        else {
          // Mailanhang: Inhalt aus Outlook nachgeladen – jetzt erst hochladen (vorher ohne Inhalt übersprungen)
          if (f.kind === "file" && !before.content && f.content) add("file.upload", f.id);
          // umbenannt bzw. verschoben, während das Anlegen läuft (#370): danach nachziehen – sonst bliebe online der alte Name
          const anders = ctx.laufend?.has(f.id) && dateiAenderung(before, f);
          if (anders) add("file.patch", f.id, anders);
        }
        continue;
      }
      if (!before) continue;
      // was in einem mitgezogenen Ordner liegt, zieht mit ihm um
      const mitgezogen = before.rootId !== f.rootId && before.parentId === f.parentId && !!f.parentId;
      const anders = dateiAenderung(mitgezogen ? { ...before, rootId: f.rootId } : before, f);
      if (anders) add("file.patch", f.id, anders);
      if (f.kind === "file" && !eq(before.content, f.content) && f.content && f.content.type !== "generated") add("file.upload", f.id, { base: dateiFassung(before) });
    }
    // Ordner, der zum Projektordner wurde (domain/folder-projects `adoptFolder`), ist jetzt die Wurzel – nicht löschen
    const rootItems = new Set(next.fileRoots.map((r) => r.graph?.id).filter(Boolean));
    // Den Papierkorb leeren erzeugt auch für Kinder keinen zweiten, ungeschützten Löschauftrag.
    // ganz entfernt (nicht Papierkorb) und aus einer Mail abgelegt: Ablegen zurückgenommen (#407) – online nur diese Fassung
    for (const f of prev.files) if (!nextFiles.has(f.id) && f.graph && online.has(f.rootId) && !isInTrash(prev, f) && !rootItems.has(f.graph.id)) add("file.delete", f.id, { data: { graphId: f.graph.id, driveId: f.graph.extra?.driveId, ...ablageFassung(f) } });
  }

  // Ordner neuer Projekte (`viaCloud`, domain/templates.ts `instantiate`) auch in Ablagen, die hier nicht online geführt
  // werden: ob Microsoft 365 oder die Platte anlegt, entscheidet graph/exec.ts beim Ausführen (synchronisiert dieses
  // Gerät die Ablage: die Platte, `file.create` entfällt) – immer nur eine Seite (Rückmeldung 26.11.2026)
  const cloudNew = next.files.filter((f) => f.viaCloud && f.kind === "folder" && !f.graph && !f.trashedAt && !online?.has(f.rootId));
  const cloudOld = prev.files !== next.files ? prev.files.filter((f) => f.viaCloud && !f.graph && !online?.has(f.rootId)) : [];
  if (cloudNew.length || cloudOld.length) {
    const prevIds = new Set(prev.files.map((f) => f.id));
    const nextIds = new Set(next.files.map((f) => f.id));
    for (const f of cloudNew) if (!prevIds.has(f.id)) add("file.create", f.id);
    for (const f of cloudOld) if (!nextIds.has(f.id)) cancel("file.create", f.id);
  }
  // Dateien einer Aufgabe zuerst in Microsoft 365 (`cloudFirst`, #308): direkt hochladen, auch wenn der OneDrive-Client
  // dieses Geräts die Ablage synchronisiert – der Verweis in Planner/To Do braucht ihre Adresse sofort. Ordner entstehen
  // mit dem Pfad-Upload (graph/exec-dateien.ts `uploadCloudFirst`)
  const firstNew = prev.files !== next.files ? next.files.filter((f) => f.cloudFirst && f.kind === "file" && (f.content || f.kopieVon) && !f.graph && !f.trashedAt && !online?.has(f.rootId)) : [];
  const firstOld = prev.files !== next.files ? prev.files.filter((f) => f.cloudFirst && f.kind === "file" && !f.graph && !online?.has(f.rootId)) : [];
  if (firstNew.length || firstOld.length) {
    const before = new Map(prev.files.map((f) => [f.id, f]));
    const nextLive = new Set(next.files.filter((f) => !f.trashedAt).map((f) => f.id));
    // neu, oder Mailanhang, dessen Inhalt eben aus Outlook kam
    for (const f of firstNew) {
      const b = before.get(f.id);
      // … oder aus dem Papierkorb der App zurückgeholt, nachdem sie in Microsoft 365 gelöscht wurde (Wache 09:13)
      // … oder ohne Beleg erneut online abgelegt (#339, `nachgeholt` erhöht)
      if (!b || (!b.content && (f.content || !b.kopieVon)) || !b.cloudFirst || b.trashedAt || (b.nachgeholt ?? 0) !== (f.nachgeholt ?? 0)) add("file.upload", f.id);
    }
    for (const f of firstOld) if (!nextLive.has(f.id)) cancel("file.upload", f.id);
  }
  // schon über Graph oben, aber noch nicht vom OneDrive-Client gebracht (`cloudFirst` mit Graph-ID), und gelöscht: in
  // Microsoft 365 löschen – die Platte kennt sie nicht, sonst brächte OneDrive sie wieder (Wache 08:43, #308)
  const firstUp = prev.files !== next.files ? prev.files.filter((f) => f.cloudFirst && !f.cloudFailed && f.graph && !f.trashedAt && !online?.has(f.rootId)) : [];
  if (firstUp.length) {
    const after = new Map(next.files.map((f) => [f.id, f]));
    for (const b of firstUp) {
      const a = after.get(b.id);
      if (a?.trashedAt) inPapierkorb(b);
      else if (!a && !isInTrash(prev, b)) add("file.delete", b.id, { data: { graphId: b.graph!.id, driveId: b.graph!.extra?.driveId, ...ablageFassung(b) } });
    }
  }
  // zuerst in Microsoft 365 angelegt und vom OneDrive-Client noch nicht gebracht (`cloudFirst`, #308/#346), dann
  // umbenannt bzw. verschoben: geht an Microsoft 365, die Platte kennt den Eintrag noch nicht – OneDrive bringt ihn unter
  // dem neuen Namen. Läuft das Anlegen noch nicht, nimmt es den neuen Namen ohnehin (Pfad beim Ausführen); läuft es
  // gerade, zieht `file.patch` danach nach (#370, Rückmeldung 21.12.2026: Umbenennung ging ins Leere, Geisterordner)
  if (prev.files !== next.files) {
    const before = new Map(prev.files.map((f) => [f.id, f]));
    for (const f of next.files) {
      if (!f.cloudFirst || f.cloudFailed || f.trashedAt || online?.has(f.rootId)) continue;
      const b = before.get(f.id);
      if (b?.trashedAt) {
        cancel("file.delete", f.id);
        bestaetigungWeg(f.id);
      }
      if (!b || !b.cloudFirst || (b.name === f.name && b.parentId === f.parentId)) continue;
      if (f.graph || ctx.laufend?.has(f.id)) add("file.patch", f.id, dateiAenderung(b, f)!);
    }
  }
  // Ordner, die wegen des Schreibschutzes online entstehen (#334, `onlineAbgelegt`): über den Pfad anlegen (auch leere,
  // z. B. Ordner je Mail ohne Anhang); neu bzw. eben umgestellt
  const safeDirs = prev.files !== next.files ? next.files.filter((f) => f.onlineAbgelegt && f.kind === "folder" && !f.graph && !f.trashedAt && !online?.has(f.rootId)) : [];
  if (safeDirs.length) {
    const before = new Map(prev.files.map((f) => [f.id, f]));
    for (const f of safeDirs) {
      const b = before.get(f.id);
      if (!b || !b.onlineAbgelegt || b.trashedAt) add("file.create", f.id);
    }
  }
  return ops;
}

/** Ziel einer bestätigten Ersetzung, fest am Verschieben. Ohne gesehene Fassung niemals löschen. */
export interface Ersetzung {
  ref: ID;
  graphId: string;
  etag?: string;
  name: string;
  parentId: ID | null;
}

/**
 * Erst nach der Lösch-Bremse verbinden: es darf keinen eigenständigen Löschauftrag geben, der nach einem
 * gescheiterten Verschieben noch läuft. Für gespeicherte Paare aus älteren Fassungen fehlt der Ausgangsstand.
 */
export function verbindeErsetzen<T extends GraphOp | CancelOp>(ops: T[], next: State, prev?: State): T[] {
  // Nur innerhalb derselben Änderung ersetzen. Eine spätere Verschiebung an den frei werdenden Platz wartet.
  const weg = ops.filter((o): o is T & GraphOp => !isCancel(o) && o.kind === "file.delete" && (!!prev || !o.papierkorb));
  if (!weg.length || !ops.some((o) => !isCancel(o) && o.kind === "file.patch")) return ops;
  const nachher = index(next.files);
  const vorher = prev && index(prev.files);
  const verbunden = new Set<T>();
  for (const op of ops) {
    if (isCancel(op) || op.kind !== "file.patch" || op.data?.ersatz || !("parentId" in (op.base ?? {}) || "rootId" in (op.base ?? {}))) continue;
    const f = nachher.get(op.ref);
    if (!f || f.trashedAt || (!("rootId" in op.base!) && f.parentId === op.base!.parentId)) continue;
    const ziel = weg.find((del) => {
      const z = nachher.get(del.ref);
      return !verbunden.has(del) && z?.trashedAt && z.kind === "file" && z.graph?.id === del.data?.graphId
        && z.rootId === f.rootId && z.parentId === f.parentId && z.name.toLowerCase() === f.name.toLowerCase();
    });
    if (!ziel) continue;
    const z = nachher.get(ziel.ref)!;
    const alt = vorher?.get(z.id)?.graph;
    const ersatz: Ersetzung = { ref: z.id, graphId: ziel.data!.graphId, etag: alt?.id === z.graph?.id ? alt?.etag : undefined, name: z.name, parentId: z.parentId };
    op.data = { ...op.data, ersatz };
    verbunden.add(ziel);
  }
  return verbunden.size ? ops.filter((o) => !verbunden.has(o)) : ops;
}

/**
 * Projekt, dessen Vorlagenordner dieses Gerät einmal in Microsoft 365 prüft und – fehlen sie dort alle – nachholt
 * (graph/exec.ts `project.templateFolders`): bis 0.1.35 entstanden sie auf einem Gerät mit synchronisierter Bibliothek
 * nur auf der Platte, teils gar nicht (Rückmeldung 26.11.2026).
 */
export function templateFoldersDue(s: State, p: Project): boolean {
  if (p.folderOnly || p.archived || !p.templateId || !p.graph?.extra?.folderId || !p.graph.extra.driveId) return false;
  if (s.graph?.templateFolders?.includes(p.id)) return false;
  const root = s.fileRoots.find((r) => r.id === projectRootId(p.id));
  if (!root || root.linked || !root.storage || root.storage.kind === "network") return false;
  return !!s.templates.find((t) => t.id === p.templateId)?.folders.length;
}

/**
 * Nach dem Start einmal prüfen (graph/exec-dateien.ts `file.geist`): Einträge, die zuerst in Microsoft 365 entstanden und
 * vom OneDrive-Client noch nicht gebracht sind (`cloudFirst` mit Graph-ID) – bis 0.1.92 ging ein Umbenennen solcher
 * Einträge nur an die Platte und dort ins Leere (#370). Nicht, solange ein eigenes Umbenennen wartet.
 */
export function geisterOps(s: State, online: Set<ID>, queued: readonly { key: string }[]): GraphOp[] {
  const busy = new Set(queued.map((q) => q.key));
  return s.files
    .filter((f) => f.cloudFirst && !f.cloudFailed && !f.trashedAt && !!f.graph?.id && !!f.graph.extra?.driveId && !online.has(f.rootId) && !busy.has(`file.patch:${f.id}`))
    .map((f) => ({ key: `file.geist:${f.id}`, kind: "file.geist" as const, ref: f.id }));
}

/**
 * Abgelegter Mailanhang (#407): online vor dem Löschen frisch lesen, nur unbearbeitet löschen – in der bekannten Fassung
 * bzw. ohne bekannten ETag nur, wenn sie nach dem Hochladen bloß nachgezogen wurde (graph/exec-dateien.ts `file.delete`)
 */
function ablageFassung(f: FileNode): { ablage?: true; etag?: string } {
  if (f.kind !== "file" || !f.sourceMailId) return {};
  return { ablage: true, ...(f.graph?.etag ? { etag: f.graph.etag } : {}) };
}

/**
 * Lösch-Bremse für Ablagen ohne lokalen Ordner (gleiche Regeln wie auf der Platte, domain/delete-guard): Ordner und
 * Massen nur nach Rückfrage. Liefert die zurückgehaltenen `file.delete`.
 */
export function heldFileDeletes(ops: (GraphOp | CancelOp)[], prev: State): Set<ID> {
  const deletes = ops.filter((o): o is GraphOp => "ref" in o && o.kind === "file.delete");
  if (!deletes.length) return new Set();
  const byId = new Map(prev.files.map((f) => [f.id, f]));
  // leerer Ordner (`markEmptyFolderDeletes`): wie eine Datei, Microsoft 365 prüft beim Ausführen „leer?“
  return heldBack(deletes.map((o) => ({ id: o.ref, count: 1, folder: byId.get(o.ref)?.kind !== "file" && !o.data?.ifEmpty })));
}

/**
 * Online-Ordner, die nach der Änderung samt mitgelöschter Unterordner leer sind (Quelle nach dem Zusammenführen
 * gleichnamiger Ordner, Rückmeldung 26.11.2026): wie im Explorer ohne Rückfrage, aber nur, wenn Microsoft 365 ihn beim
 * Ausführen leer meldet (`ifEmpty`, exec.ts `file.delete`) – die tiefsten zuerst, damit jeder leer ist, wenn er drankommt.
 */
export function markEmptyFolderDeletes(ops: (GraphOp | CancelOp)[], prev: State, next: State): (GraphOp | CancelOp)[] {
  const isDelete = (o: GraphOp | CancelOp): o is GraphOp => "ref" in o && o.kind === "file.delete";
  const kind = new Map(prev.files.map((f) => [f.id, f.kind]));
  const doomed = new Set(ops.filter(isDelete).filter((o) => kind.get(o.ref) === "folder").map((o) => o.ref));
  if (!doomed.size) return ops;
  const kids = new Map<ID, { id: ID; kind: string }[]>();
  const parent = new Map<ID, ID | null>();
  for (const f of next.files) {
    parent.set(f.id, f.parentId);
    if (f.parentId) kids.set(f.parentId, [...(kids.get(f.parentId) ?? []), f]);
  }
  const memo = new Map<ID, boolean>();
  const empty = (id: ID): boolean => {
    if (!memo.has(id)) {
      memo.set(id, false);
      memo.set(id, (kids.get(id) ?? []).every((k) => k.kind === "folder" && doomed.has(k.id) && empty(k.id)));
    }
    return memo.get(id)!;
  };
  const depth = (id: ID) => {
    let n = 0;
    for (let cur = parent.get(id); cur && n < 100; cur = parent.get(cur)) n += 1;
    return n;
  };
  const marked: GraphOp[] = [];
  const rest = ops.filter((o) => {
    if (!isDelete(o) || !doomed.has(o.ref) || !empty(o.ref)) return true;
    marked.push({ ...o, data: { ...o.data, ifEmpty: true } });
    return false;
  });
  return [...rest, ...marked.sort((a, b) => depth(b.ref) - depth(a.ref))];
}

const COPYABLE = ["projects", "buckets", "tasks", "mailFolders", "mails", "events", "contacts", "channels", "chat", "notebooks", "sections", "pages", "files"] as const;

/**
 * Domänenfunktionen kopieren Einträge mit `structuredClone` (Vorkommen lösen, Aufgabe duplizieren …) – samt der
 * Graph-Verknüpfung des Originals. Solche neuen Einträge mit fremder Graph-ID sind lokale Neuanlagen.
 * Liefert den bereinigten Zustand und die betroffenen IDs je Sammlung (sync.ts entfernt sie auch im Store).
 */
export function stripCopies(prev: State, next: State): { state: State; copies: Partial<Record<(typeof COPYABLE)[number], ID[]>> } {
  const copies: Partial<Record<(typeof COPYABLE)[number], ID[]>> = {};
  let out = next;
  for (const key of COPYABLE) {
    const before = prev[key] as { id: ID; graph?: { id: string } }[];
    const after = next[key] as { id: ID; graph?: { id: string } }[];
    const prevIds = new Set(before.map((x) => x.id));
    const owner = new Map<string, ID>();
    for (const x of before) if (x.graph?.id) owner.set(x.graph.id, x.id);
    for (const x of after) if (x.graph?.id && prevIds.has(x.id)) owner.set(x.graph.id, x.id);
    const hit = after.filter((x) => x.graph?.id && !prevIds.has(x.id) && owner.has(x.graph.id) && owner.get(x.graph.id) !== x.id).map((x) => x.id);
    if (!hit.length) continue;
    copies[key] = hit;
    const set = new Set(hit);
    out = { ...out, [key]: after.map((x) => (set.has(x.id) ? { ...x, graph: undefined } : x)) };
  }
  return { state: out, copies };
}

/** zeiten.json neu schreiben (z. B. nachdem Outlook Segmente geändert hat – das läuft nicht über `mutate`) */
export function timeDocOp(prev: State, next: State): GraphOp | null {
  const diff = docDiff(timeToDoc(prev), timeToDoc(next));
  return diff ? { key: "doc.time:time", kind: "doc.time", ref: "time", ...diff } : null;
}

/** Geänderte oberste Schlüssel einer Bergwork-Datei (für das Zusammenführen bei gleichzeitigen Änderungen) */
function docDiff(a: object | null, b: object | null): { fields: Record<string, unknown>; base: Record<string, unknown> } | null {
  if (!b) return null;
  const x = (a ?? {}) as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  const base: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (eq(x[k], y[k])) continue;
    fields[k] = clone(y[k]);
    base[k] = clone(x[k]);
  }
  return Object.keys(fields).length ? { fields, base } : null;
}

/** Das aufgeklappte Vorkommen von vor dem Lösen, mit seinen eigenen Zeiten und seinem Haken. */
function vorkommenVorher(serie: CalendarEvent, day: string) {
  const von = fromDayKey(day);
  const occ = expandEvent(serie, von, addDays(von, 1)).find((e) => e.id === occurrenceId(serie.id, day));
  if (!occ) return undefined;
  return Object.fromEntries(EVENT_FIELDS.filter((k) => k !== "recurrence" && !istLeuteFeld(k) && occ[k] !== undefined).map((k) => [k, clone(occ[k])]));
}

/** Tag des Vorkommens, das in diesem Schritt aus der Serie gelöst wurde (neue Ausnahme, die dem Termin am nächsten liegt) */
function detachedDay(before: CalendarEvent | undefined, master: CalendarEvent, single: CalendarEvent): string | undefined {
  const had = new Set(before?.recurrence?.exceptions ?? []);
  const added = (master.recurrence?.exceptions ?? []).filter((d) => !had.has(d));
  if (!added.length) return undefined;
  const at = new Date(single.start).getTime();
  return added.sort((a, b) => Math.abs(new Date(a).getTime() - at) - Math.abs(new Date(b).getTime() - at))[0];
}

/**
 * Operation in die Warteschlange einreihen: gleicher Schlüssel → zusammenfassen (neueste Felder, älteste Basis),
 * Felder, die wieder auf ihrer Basis stehen, fallen weg; Änderungen an noch nicht angelegten Einträgen gehen in
 * der Neuanlage auf (die liest beim Ausführen den aktuellen Stand).
 */
/** Ohne `fields` schreiben diese Operationen den ganzen eigenen Stand (bei `project.rename` dagegen heißt es „nur Titel“) */
const WHOLE_WITHOUT_FIELDS = new Set<OpKind>(["project.doc"]);

export function mergeOp<T extends GraphOp>(queue: T[], op: GraphOp, make: (op: GraphOp) => T): T[] {
  const createOf: Partial<Record<OpKind, OpKind>> = {
    "mail.patch": "mail.draft",
    "mailShare.patch": "mailShare.put",
    "mail.move": "mail.draft",
    "event.patch": "event.create",
    "event.respond": "event.create",
    "contact.patch": "contact.create",
    "message.edit": "message.post",
    "message.react": "message.post",
    "bucket.patch": "bucket.create",
    "task.patch": "task.create",
    "file.patch": "file.create",
    "mailFolder.patch": "mailFolder.create",
    "project.rename": "project.folder",
    "segment.patch": "segment.create",
    "workSegment.patch": "workSegment.create",
  };
  const creator = createOf[op.kind];
  if (creator && queue.some((q) => q.key === `${creator}:${op.ref}` && !(q as { started?: boolean }).started)) {
    // Der Termin prüft später den ganzen Inhalt samt Empfängern. Keine Freigaben addieren.
    if (creator === "event.create") return queue;
    // Die Neuanlage schreibt den ganzen Stand; eine freigegebene Außenwirkung der Änderung (neue Teilnehmer) geht auf sie über
    const w = op.data?.aussen as { an: { email: string; art: string }[]; ok?: boolean } | undefined;
    if (!w?.ok) return queue;
    return queue.map((q) => {
      if (q.key !== `${creator}:${op.ref}`) return q;
      // Neuanlage ohne Empfänger galt als harmlos; mit Empfängern zählt nur ihre eigene Freigabe
      const old = (q.data?.aussen as { an: { email: string; art: string }[]; ok?: boolean } | undefined) ?? { an: [], ok: true };
      const an = [...old.an, ...w.an.filter((x) => x.art !== "cancel" && !old.an.some((y) => y.email.toLowerCase() === x.email.toLowerCase()))].map((x) => ({ ...x, art: "invite" }));
      return { ...q, data: { ...(q.data ?? {}), aussen: { an, ok: old.ok === true } } };
    });
  }
  const idx = queue.findIndex((q) => q.key === op.key && !(q as { started?: boolean }).started);
  if (idx < 0) return [...queue, make(op)];
  const old = queue[idx]!;
  // Ganzer Stand (erste projekt.json, ohne `fields`): bleibt beim Zusammenführen ganz. Sonst machte eine spätere
  // Änderung mit Feldern (z. B. „Letzte Aktivität“ durch Play) daraus ein Teil-Op, und writeDoc schriebe in eine schon
  // vorhandene Datei nur noch dieses eine Feld – Plan-Verweis und Status gingen verloren.
  if (WHOLE_WITHOUT_FIELDS.has(op.kind) && (!old.fields || !op.fields)) {
    const { fields: _fields, base: _base, ...rest } = old;
    const data = old.data || op.data ? { data: { ...(old.data ?? {}), ...(op.data ?? {}) } } : {};
    return queue.map((q, i) => (i === idx ? ({ ...rest, ...data } as T) : q));
  }
  const fields = { ...(old.fields ?? {}), ...(op.fields ?? {}) };
  const base = { ...(op.base ?? {}), ...(old.base ?? {}) };
  for (const k of Object.keys(fields)) if (k in base && eq(fields[k], base[k])) {
    delete fields[k];
    delete base[k];
  }
  const merged = { ...old, fields, base, data: { ...(old.data ?? {}), ...(op.data ?? {}) } };
  // gelöstes Vorkommen (#417): wie bei `base` gilt der älteste Stand
  if (op.kind === "event.detach") {
    merged.data.leute = old.data?.leute;
    merged.data.vorher = old.data?.vorher;
  }
  // Neue Antwort samt Versandwahl ersetzt die wartende, nie beides gemischt (#439)
  if (op.kind === "event.respond") merged.data = { ...op.data };
  // Eine gemeinsame Freigabe ist nur bei unveränderter Außenwirkung möglich.
  const wa = old.data?.aussen as { an: { email: string; art: string }[]; ok?: boolean } | undefined;
  const wb = op.data?.aussen as { an: { email: string; art: string }[]; ok?: boolean } | undefined;
  // Zwei Änderungen ergeben einen neuen Inhalt, zu dem es noch keine gemeinsame Antwort gibt.
  const post = (o: GraphOp) => Object.keys(o.fields ?? {}).some((k) => EVENT_NOTIFY_FIELDS.has(k));
  if (op.kind === "event.patch" && post(old) && post(op)) {
    delete merged.data.aussen;
  } else if (op.kind.startsWith("event.")) {
    if (wb) merged.data.aussen = wb;
  } else if (wa && wb) {
    const same = json(wa.an.map((x) => `${x.art}:${x.email.toLowerCase()}`).sort()) === json(wb.an.map((x) => `${x.art}:${x.email.toLowerCase()}`).sort());
    merged.data.aussen = { an: [...wa.an, ...wb.an.filter((x) => !wa.an.some((y) => y.email.toLowerCase() === x.email.toLowerCase() && y.art === x.art))], ok: !!wb.ok && (!!wa.ok || same) || (!!wa.ok && same) };
  }
  // Eine Antwort mit unklarem Ausgang kann schon in Outlook stehen: dann auch die frühere senden
  const unklar = op.kind === "event.respond" && (old as { unknown?: boolean }).unknown;
  if (op.fields && !Object.keys(fields).length && !unklar) return queue.filter((_, i) => i !== idx);
  return queue.map((q, i) => (i === idx ? merged : q));
}

/** Nur der Inhalt ist dauerhaft. Auch aus alten Warteschlangen nie eine Antwort übernehmen. */
export function ohneGastfreigabe<T extends GraphOp>(op: T): T {
  if (!op.kind.startsWith("event.") || !op.data?.aussen) return op;
  const data = { ...op.data };
  delete data.aussen;
  delete data.aussenVorher;
  return { ...op, data };
}

export const isCancel = (op: GraphOp | CancelOp): op is CancelOp => "cancel" in op;

/** mails.json: „nur für mich“ einer Firmenpostfach-Unterhaltung eintragen bzw. zurücknehmen (graph/exec-mail.ts setMailLink) */
export function privateMarkOp(m: PrivateMark): GraphOp {
  return { key: `mailLink.set:private:${m.conversationId}:${m.projectId}`, kind: "mailLink.set", ref: `private:${m.conversationId}:${m.projectId}`, fields: { projectId: m.projectId }, base: { projectId: m.projectId }, data: m.lapse ? { private: false, lapse: m.lapse, lapseKeys: m.keys ?? [], convs: [] } : { private: m.private, convs: [m.conversationId], ...(m.copy ? { copy: m.copy } : {}) } };
}
