// Gemeinsame Drop-Ziele: was passiert, wenn ein Objekt auf einem Reiter, einem Projekt, dem offenen Mailentwurf,
// einer Aufgabe, einer Aufgabenliste, dem Kalender oder einem Ordner landet. Dieselben Wirkungen bietet das
// Kontextmenü „Senden an …“ (Tastatur/Touch, `sendToEntries`). Matrix: docs/INTERAKTION.md, Abschnitt 5.

import { fmtDateShort, fmtDayMonth, fmtTime } from "../../domain/dates";
import type { Address, Attachment, ID, State, TabId } from "../../domain/types";
import { getState, mutate } from "../../store/store";
import { behaviorOn, TASK_FROM_MAIL_COMPLETES_MAIL } from "../../domain/behavior";
import { getNav, navigate, selectItem } from "../../store/nav";
import { toast } from "../../store/ui";
import { openProjectPick, openTaskPick } from "../../store/projectPick";
import { dropDone, type DragItem, type DragPayload, type DropAction } from "../../ui/dnd";
import { publishClip, type ClipKind } from "../../ui/clipboard";
import { objectLink } from "../../ui/clipboard";
import { linksSpelledOut } from "../../domain/chat-links";
import { contextMailboxes, stripPrefix } from "../../domain/mail-actions";
import { personalMailboxId, projectTitle } from "../../domain/selectors";
import { linkOutlookFolder } from "../../domain/mail";
import { nodeById, personalRootId, projectRootId, resolveTarget, rootById, type Target } from "../../domain/files";
import { ensureDropTarget, projectDropTarget } from "../../domain/files-drop";
import { mailAsEml } from "../../domain/mail-tools";
import { createContact } from "../../domain/contacts";
import { toVCard } from "../../domain/vcard";
import { importVCards } from "../../domain/vcard";
import { createPage } from "../../domain/notes";
import { projectSectionIds } from "../../domain/workspace";
import { refFor, type RefKind } from "../../domain/chat-refs";
import { uid } from "../../domain/id";
import { kopieStattVerschieben } from "../../domain/clipboard";
import { toggleAssignee } from "../../domain/tasks";
import { addComment } from "../../domain/tasks-planner";
import {
  attachConversationToTask, attachFilesToTask, contactOnTask, eventFromConversation, eventFromTask, eventWithContact, fileConversation, fileNotePage, leadMail, moveToProject,
  taskBlockDetail, taskFromConversation, taskFromFiles, taskFromMailBlocker, taskFromText, type MovableKind, type TaskTarget,
} from "../../domain/dnd";
import { taskBlocker } from "../../domain/tasks-access";
import { logAbbruch } from "../../platform/abbruch";
import { addToOpenDraft, liveComposer, peekParked } from "../mail/draftSession";
import { requestCompose } from "../mail/outbox";
// Signatur direkt aus der Domäne: der Mail-Entwurf (Composer) und die Anhang-Werkzeuge bleiben aus dem Startpfad
// (Seitenleiste und Reiterkopf laden diese Datei beim Start; scripts/bundle-budget.mjs)
import { mailSignature } from "../../domain/signature";
import { fromDataTransfer, fromFileList, type Incoming } from "../files/incoming";
import { addTaskImages, imageFiles } from "../tasks/pasteImages";
import { markCloudFirst } from "../../domain/task-images";

/** Anlegen nachgeladen (upload.ts mit Kodierungs-Kern liegt nicht im Startpfad, docs/PERFORMANCE.md) */
const importIncoming = (...a: Parameters<typeof import("../files/upload").importIncoming>) => import("../files/upload").then((m) => m.importIncoming(...a));
import { Send } from "../../ui/icons";
import type { MenuEntry } from "../../ui/menu";
import { t as tr } from "../../i18n";
import "../../i18n/adressen";
import { MOVABLE, projectMoveLabel } from "./moveLabel";
import { kbd } from "../../i18n/keys";

import { aussenFreigeben } from "../../domain/aussen-freigabe";

// ---------------------------------------------------------------- Hilfen

const n = (p: DragPayload, one: string, many: string) => (p.items.length > 1 ? `${p.items.length} ${many}` : one);
const ids = (p: DragPayload) => p.items.map((i) => i.id);
const files = (s: State, p: DragPayload) => p.items.map((i) => nodeById(s, i.id)).filter((f) => !!f && !f.trashedAt);
const onlyFiles = (p: DragPayload) => p.kind === "file" && p.items.every((i) => !i.folder);

/** Dateien aus dem Betriebssystem: muss synchron im drop-Ereignis gelesen werden */
function osFiles(p: DragPayload): File[] {
  return Array.from(p.data?.files ?? []);
}

/** Mailanhänge (DragItem kind "attachment") als Anhänge */
function attachmentsOf(s: State, p: DragPayload): Attachment[] {
  return p.items
    .map((i) => s.mails.find((m) => m.id === i.mailId)?.attachments.find((a) => a.id === i.id))
    .filter((a): a is Attachment => !!a)
    .map((a) => ({ ...a, id: uid("att") }));
}

/** Kontakte/Mitarbeiter als Empfänger */
function addressesOf(s: State, p: DragPayload): Address[] {
  return p.items
    .map((i) => {
      const c = s.contacts.find((x) => x.id === i.id);
      if (c?.emails[0]) return { name: c.name, email: c.emails[0] };
      const person = s.people.find((x) => x.id === i.id);
      return person ? { name: person.name, email: person.email } : null;
    })
    .filter((a): a is Address => !!a);
}

/** Verweis (Link) auf ein Objekt für Mail- und Chattext */
function refKind(kind: DragItem["kind"]): RefKind | null {
  return kind === "task" || kind === "file" || kind === "mail" || kind === "event" || kind === "contact" || kind === "note" ? kind : null;
}
export function linkText(s: State, p: DragPayload): string {
  return p.items
    .map((i) => {
      if (i.kind === "chat") return chatQuote(s, i.id) ?? i.title;
      const k = refKind(i.kind);
      const ref = k && refFor(s, k, i.id);
      return ref ? `${i.title}: ${objectLink(s, ref.kind, i.id)}` : i.title;
    })
    .join("\n");
}

/** Chatnachricht als Zitat: „Lukas Brandt, 11.11. 09:12: Text“ */
function chatQuote(s: State, id: ID): string | null {
  const m = s.chat.find((x) => x.id === id && !x.deleted);
  if (!m) return null;
  const who = s.people.find((x) => x.id === m.authorId)?.name ?? tr("common.unknown");
  const at = new Date(m.at);
  return `${who}, ${fmtDayMonth(at)} ${fmtTime(at)}: ${tr("common.quoted", { text: linksSpelledOut(m.text).trim() })}`;
}

const ctxProject = () => getNav().projectId;

/** Projekt eines Objekts (für Ziele, die eines brauchen) */
function projectOf(s: State, i: DragItem): ID | null {
  switch (i.kind) {
    case "task":
      return s.tasks.find((t) => t.id === i.id)?.projectId ?? null;
    case "mail":
      return s.conversations[i.id] ?? null;
    case "file": {
      const f = nodeById(s, i.id);
      return (f && rootById(s, f.rootId)?.projectId) ?? null;
    }
    case "event":
      return s.events.find((e) => e.id === i.id || i.id.startsWith(`${e.id}@`))?.projectId ?? null;
    case "note": {
      const page = s.pages.find((x) => x.id === i.id);
      return page ? s.projects.find((pr) => projectSectionIds(s, pr.id).includes(page.sectionId))?.id ?? null : null;
    }
    default:
      return null;
  }
}

/** Nächste volle Stunde (heute, sonst morgen 9 Uhr) */
export function nextSlot(now = new Date()): Date {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  if (d.getHours() >= 18 || d.getHours() < 7) {
    if (d.getHours() >= 18) d.setDate(d.getDate() + 1);
    d.setHours(9);
  }
  return d;
}

// ---------------------------------------------------------------- Mail

/** In den offenen Entwurf, sonst neuer Entwurf (Mail-Reiter wird geöffnet) */
export function sendToMail(p: DragPayload, opts: { navigate?: boolean } = {}) {
  const s = getState();
  const go = () => opts.navigate !== false && getNav().tab !== "mail" && navigate({ tab: "mail" });
  const deliver = (patch: { attachments?: Attachment[]; to?: Address[]; text?: string }, label: string) => {
    if (addToOpenDraft(patch, label)) return go();
    const scope = getNav().scope;
    const box = scope === "company" && !ctxProject() ? s.company.sharedMailboxId : contextMailboxes(s, { scope, projectId: ctxProject() })[0] ?? personalMailboxId(s);
    requestCompose({
      to: patch.to,
      attachments: patch.attachments,
      subject: patch.attachments?.length === 1 ? patch.attachments[0]!.name.replace(/\.[^.]+$/, "") : patch.to?.length ? "" : p.items[0]?.title ?? "",
      body: `${patch.text ? `${patch.text}\n` : ""}\n\n${mailSignature(s, box)}`,
      projectId: ctxProject() ?? (p.items[0] ? projectOf(s, p.items[0]) : null),
    });
    if (getNav().tab === "mail") navigate({ tab: "mail", item: null });
    else go();
    toast(patch.attachments?.length ? tr("dnd.newDraftWithAttachment") : patch.to?.length ? tr("dnd.newDraftTo", { join: patch.to.map((a) => a.name || a.email).join(", ") }) : tr("dnd.newDraft"));
  };
  switch (p.kind) {
    case "file":
      void import("../mail/attachments")
        .then(({ nodesToAttachments }) => nodesToAttachments(files(s, p).filter((f) => f!.kind === "file").map((f) => f!)))
        .then((attachments) => attachments.length && deliver({ attachments }, n(p, tr("dnd.addedAsAttachment"), tr("dnd.filesAttached"))));
      return;
    case "attachment":
      return deliver({ attachments: attachmentsOf(s, p) }, n(p, tr("dnd.addedAsAttachment"), tr("dnd.attachmentsAttached")));
    case "os": {
      const list = osFiles(p);
      if (!list.length) return;
      void import("../mail/attachments")
        .then(({ fileToAttachment }) => Promise.all(list.map(fileToAttachment)))
        .then((attachments) => deliver({ attachments }, list.length > 1 ? tr("dnd.filesAttached2", { count: list.length }) : tr("dnd.addedAsAttachment")));
      return;
    }
    case "mail": {
      const atts = p.items.map((i) => leadMail(s, i.id)).filter((m) => !!m).map((m) => mailAsEml(m!));
      return deliver({ attachments: atts }, n(p, tr("dnd.addedAsAttachment2"), tr("dnd.emailsAddedAsAttachments")));
    }
    case "contact":
      return deliver({ to: addressesOf(s, p) }, n(p, tr("dnd.addedAsRecipient"), tr("dnd.recipientsAdded")));
    default:
      return deliver({ text: linkText(s, p) }, p.kind === "chat" ? tr("dnd.quoteInserted") : tr("dnd.referenceInserted"));
  }
}

function mailLabel(p: DragPayload, open: boolean): string | null {
  const into = open ? tr("dnd.intoTheDraft") : tr("dnd.asANewEmail");
  switch (p.kind) {
    case "file":
      return onlyFiles(p) ? (open ? tr("common.addAsAttachment") : tr("dnd.newEmailWithAttachment")) : p.items.some((i) => !i.folder) ? tr("dnd.attachFiles") : null;
    case "attachment":
    case "os":
      return open ? tr("common.addAsAttachment") : tr("dnd.newEmailWithAttachment");
    case "mail":
      return open ? tr("dnd.addAsAttachment") : tr("common.forwardAsAttachment");
    case "contact":
      return open ? tr("dnd.addAsRecipient") : tr("dnd.emailContact");
    case "task":
    case "event":
    case "note":
      return tr("dnd.reference", { into });
    case "chat":
      return tr("dnd.quote", { into });
    default:
      return null;
  }
}

/** Offener Composer (Hauptentwurf oder Antwort) */
export function composerDrop(p: DragPayload): DropAction | null {
  const label = mailLabel(p, true);
  if (!label) return null;
  return { key: "composer", label, effect: p.kind === "contact" ? "link" : "copy", run: (q) => sendToMail(q, { navigate: false }) };
}

/** Mailliste (ohne offenen Entwurf): neuer Entwurf */
export function mailListDrop(p: DragPayload): DropAction | null {
  if (p.kind === "mail") return null;
  const label = mailLabel(p, !!liveComposer());
  if (!label) return null;
  return { key: "mail-list", label, effect: "copy", run: (q) => sendToMail(q, { navigate: false }) };
}

// ---------------------------------------------------------------- Aufgaben

/** Auf eine Aufgabe: Mail als Notiz anheften, Dateien als Anhang, Kontakt extern zuständig */
export function taskDrop(taskId: ID, p: DragPayload): DropAction | null {
  const s = getState();
  const t = s.tasks.find((x) => x.id === taskId);
  if (!t) return null;
  const key = `task:${taskId}`;
  switch (p.kind) {
    case "mail":
      return {
        key,
        label: tr("dnd.pinAsNote"),
        effect: "link",
        run: (q) => {
          let n = 0;
          mutate(tr("dnd.emailPinnedToTask"), (d) => {
            for (const i of q.items) if (attachConversationToTask(d, taskId, i.id, i.mailId)) n += 1;
          });
          if (n) dropDone(tr("dnd.pinnedTo", { title: t.title }));
          else toast(tr("dnd.alreadyPinned"));
        },
      };
    case "file":
      if (!onlyFiles(p)) return null;
      return {
        key,
        label: tr("common.addAsAttachment"),
        effect: "link",
        run: (q) => {
          let n = 0;
          mutate(tr("dnd.fileAttachedToTask"), (d) => void (n = attachFilesToTask(d, taskId, ids(q))));
          if (n) dropDone(n > 1 ? tr("dnd.attachmentsTo", { count: n, title: t.title }) : tr("dnd.attachmentTo", { title: t.title }));
          else toast(tr("dnd.alreadyAttached"));
        },
      };
    case "attachment":
    case "os":
      return {
        key,
        label: tr("common.addAsAttachment"),
        effect: "copy",
        run: (q) => void dropOnTask(q, taskId, t.projectId, t.title).catch((err: unknown) => meldeAblegen(err)),
      };
    case "chat":
      return {
        key,
        label: tr("dnd.pinAsComment"),
        effect: "link",
        run: (q) => {
          const st = getState();
          let n = 0;
          mutate(tr("dnd.chatMessageToTask"), (d) => {
            for (const i of q.items) if (addComment(d, taskId, chatQuote(st, i.id) ?? i.title)) n += 1;
          });
          if (n) dropDone(tr("dnd.pinnedTo", { title: t.title }));
        },
      };
    case "contact": {
      // Mitarbeiter = zuweisen, Kontakt = extern zuständig („fiktiver Mitarbeiter“)
      const people = p.items.every((i) => s.people.some((x) => x.id === i.id));
      return {
        key,
        label: people ? tr("common.assign2") : tr("dnd.assignedExternally"),
        effect: "link",
        run: (q) => {
          let n = 0;
          mutate(people ? tr("dnd.assigned") : tr("common.assignedExternally"), (d) => {
            for (const id of ids(q)) {
              const task = d.tasks.find((x) => x.id === taskId);
              if (people && task && !task.assigneeIds.includes(id)) {
                // Person ausdrücklich auf die Aufgabe gezogen („Zuweisen“): Freigabe für die Planner-Mail (domain/aussen.ts)
                // außenwirkung: Planner mailt der gezogenen Person – ausdrücklich gezogen; Freigabe vor dem Übertragen, nur für sie (#356)
                if (id !== d.me) aussenFreigeben(taskId, { art: "assign", an: [id] });
                toggleAssignee(d, taskId, id);
                n += 1;
              } else if (!people && contactOnTask(d, taskId, id)) n += 1;
            }
          });
          if (n) dropDone(`${q.items[0]!.title} ${people ? tr("dnd.assigned2") : tr("dnd.assignedExternally2")}: „${t.title}“`);
          else toast(tr("dnd.alreadyAssigned"));
        },
      };
    }
    default:
      return null;
  }
}

/** Ablegen gescheitert (nicht still, #303) */
function meldeAblegen(err: unknown) {
  void import("../../platform/hinweis-melden").then((m) => m.meldeFehler(err, { key: "dateien:ablegen", bereich: "dateien", was: tr("files.uploadFailed"), laut: true }));
}

/** Dateien aus dem System bzw. Mailanhänge erst in der Projektablage (Eingang) speichern */
/**
 * Aus Explorer bzw. Mail auf eine Aufgabe: Bilder aus dem Explorer wie eingefügte Bilder (#300 – kein Doppel, To Do ohne
 * Ablage als To-Do-Anhang, Vorschaubild unter der Notiz), alles andere als Datei im Eingangsordner und Anhang
 */
async function dropOnTask(p: DragPayload, taskId: ID, projectId: ID, title: string) {
  const all = p.kind === "os" && p.data ? await fromDataTransfer(p.data) : [];
  const images = imageFiles(all.filter((i) => !i.path.includes("/")).map((i) => i.file));
  const rest = p.kind === "os" ? all.filter((i) => !images.includes(i.file)) : null;
  if (images.length) {
    const placed = await addTaskImages(taskId, images, "drop");
    if (!rest?.length && placed.some((x) => x.kind === "file" || x.kind === "todo")) dropDone(tr("dnd.attachmentTo", { title }));
  }
  if (rest && !rest.length) return;
  await storeAndAttach(p, projectId, (fileIds) => {
    mutate(tr("dnd.fileAttachedToTask"), (d) => void attachFilesToTask(d, taskId, fileIds));
    dropDone(tr("dnd.attachmentTo", { title }));
  }, rest ?? undefined);
}

async function storeAndAttach(p: DragPayload, projectId: ID, done: (fileIds: ID[]) => void, given?: Incoming[]) {
  const target = projectInbox(projectId);
  if (!target) return toast(tr("dnd.projectHasNoStorage"));
  if (p.kind === "attachment") {
    const created: ID[] = [];
    mutate(tr("common.attachmentFiled"), (d) => {
      for (const i of p.items) {
        const f = saveAtt(d, i, target);
        if (f) created.push(f);
      }
      // zuerst in Microsoft 365, sobald der Inhalt aus Outlook da ist (#308)
      markCloudFirst(d, created);
    });
    return done(created);
  }
  const incoming: Incoming[] = given ?? (p.data ? await fromDataTransfer(p.data) : []);
  if (!incoming.length) return;
  // für eine Aufgabe: einzelne Dateien zuerst in Microsoft 365 (direkter Upload, Verweis ohne Warten auf den Sync-Ordner,
  // #308); ganze Ordner gehen weiter über die Platte
  const files = !incoming.some((i) => i.path.includes("/"));
  const { tops } = await importIncoming(incoming, target, "keep-both", tr("dnd.filesFiled"), (d, ids) => void (files && markCloudFirst(d, ids)));
  // nichts Lesbares dabei: schon gemeldet (upload.ts), kein „angehängt“
  if (tops.length) done(tops);
}

function saveAtt(d: State, i: DragItem, target: Target): ID | null {
  const m = d.mails.find((x) => x.id === i.mailId);
  const a = m?.attachments.find((x) => x.id === i.id);
  if (!m || !a) return null;
  const iso = new Date().toISOString();
  const id = uid("f");
  let name = a.name;
  for (let k = 2; d.files.some((f) => f.rootId === target.rootId && f.parentId === target.parentId && f.name === name && !f.trashedAt); k += 1) name = a.name.replace(/(\.[^.]+)?$/, ` (${k})$1`);
  d.files.push({ id, rootId: target.rootId, parentId: target.parentId, name, kind: "file", mime: a.mime, size: a.size, createdAt: iso, modifiedAt: iso, modifiedBy: d.me, content: a.content, sourceMailId: m.id });
  return id;
}

/** Auf eine Aufgabenliste/Spalte: neue Aufgabe aus dem Objekt (Mail gilt danach als erledigt) */
export function taskListDrop(target: TaskTarget | null, label: string, p: DragPayload, key = "tasks"): DropAction | null {
  const what = p.kind === "mail" ? tr("dnd.newTaskFromEmail") : p.kind === "file" && onlyFiles(p) ? tr("dnd.newTaskWithAttachment") : p.kind === "note" || p.kind === "event" || p.kind === "chat" ? tr("common.newTask") : p.kind === "attachment" || p.kind === "os" ? tr("dnd.newTaskWithAttachment") : null;
  if (!what) return null;
  return { key, label: label ? tr("dnd.in", { what, label }) : what, effect: "copy", run: (q) => toTasks(q, target) };
}

/** Aufgabe(n) aus dem Objekt anlegen (Ziel: Spalte, sonst Projekt der Ansicht/des Objekts) */
export function toTasks(p: DragPayload, target: TaskTarget | null) {
  const run = (t: TaskTarget): ID | null => {
    const s = getState();
    const created: ID[] = [];
    if (p.kind === "attachment" || p.kind === "os") {
      void storeAndAttach(p, t.projectId, (fileIds) => {
        let id: ID | null = null;
        mutate(tr("common.taskCreated"), (d) => void (id = taskFromFiles(d, fileIds, t)));
        if (id) dropDone(tr("dnd.taskWithAttachmentCreated"));
      }).catch((err: unknown) => meldeAblegen(err));
      return null;
    }
    mutate(p.kind === "mail" ? tr("common.taskFromEmail") : tr("common.taskCreated"), (d) => {
      // genau die gezogene Nachricht (Rückmeldung 24.11.2026: gesendete Antwort gezogen, Aufgabe nahm die ursprüngliche Mail)
      if (p.kind === "mail") for (const i of p.items) {
        const x = taskFromConversation(d, i.id, t, undefined, i.mailId);
        if (x) created.push(x);
      }
      else if (p.kind === "file") {
        const x = taskFromFiles(d, ids(p), t);
        if (x) created.push(x);
      } else
        for (const i of p.items) {
          const k = refKind(i.kind);
          const ref = k && refFor(s, k, i.id);
          const x = taskFromText(d, i.title, ref ? `${i.kind === "note" ? tr("common.note") : i.kind === "event" ? tr("common.event") : tr("common.reference")}: ${objectLink(s, ref.kind, i.id)}` : i.kind === "chat" ? chatQuote(s, i.id) ?? "" : "", t);
          if (x) created.push(x);
        }
    });
    if (!created.length) {
      const st = getState();
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const why = p.kind === "mail" ? (taskFromMailBlocker(st, ids(p)[0], t.projectId) ?? "unbekannt") : p.kind === "file" ? "dateien-fehlen-oder-projekt-unbekannt" : "kein-eintrag-angelegt";
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logAbbruch(`aufgabe-aus-${p.kind}-ziehen`, why, { ids: { projekt: t.projectId }, detail: taskBlockDetail(st, t.projectId), meldung: true });
      // Grund nennen (Planner ungelesen, Aufgaben aus), nicht nur „keine Aufgabe“ – nachgeladen (Startpfad)
      const block = taskBlocker(st, t.projectId);
      if (block) void import("../tasks/gap").then((m) => m.blockedToast(getState(), t.projectId, block));
      else toast(tr("dnd.noTaskCreated"));
      return null;
    }
    dropDone(p.kind === "mail" ? (created.length > 1 ? tr("dnd.tasksCreatedEmailsDone", { count: created.length }) : tr("dnd.taskCreatedEmailDone")) : created.length > 1 ? tr("dnd.tasksCreated", { count: created.length }) : tr("common.taskCreated"));
    return created[0] ?? null;
  };
  if (target) return void run(target);
  const s = getState();
  const pid = ctxProject() ?? (p.items.length ? projectOf(s, p.items[0]!) : null);
  if (pid) return void run({ projectId: pid });
  // Projekt unbekannt: dasselbe Fenster wie „Aufgabe erstellen“ an der Mail – Projekt, Zuständige, Bucket (Rückmeldung 24.11.)
  openTaskPick({ title: tr("common.newTask"), subtitle: p.items.length === 1 ? p.items[0]!.title : undefined, onCreate: run });
}

// ---------------------------------------------------------------- Kalender

export function calendarLabel(p: DragPayload): string | null {
  return p.kind === "task" || p.kind === "mail" ? tr("dnd.addAsEvent") : p.kind === "contact" ? tr("dnd.meetingWithContact") : null;
}

/** Objekt als Termin zur gegebenen Zeit (Ganztag = Monatsansicht) */
export function toCalendar(p: DragPayload, start: Date, opts: { allDay?: boolean; select?: boolean } = {}) {
  const created: ID[] = [];
  mutate(tr("common.eventCreated"), (d) => {
    for (const i of p.items) {
      // lokaler Entwurf (domain/aussen.ts): nach Outlook erst mit „Speichern“ bzw. „Einladung senden“ im Termin
      const id = p.kind === "task" ? eventFromTask(d, i.id, start, 60, opts.allDay, true) : p.kind === "mail" ? eventFromConversation(d, i.id, start, 60, opts.allDay, true) : p.kind === "contact" ? eventWithContact(d, i.id, start, 60, ctxProject() ?? undefined, true) : null;
      if (id) created.push(id);
    }
  });
  if (!created.length) return;
  const msg = created.length > 1 ? tr("dnd.eventDraftsCreated", { count: created.length }) : tr("dnd.eventDraftCreated", { title: p.items[0]!.title });
  dropDone(p.kind === "mail" && behaviorOn(getState(), TASK_FROM_MAIL_COMPLETES_MAIL) ? `${msg} · ${tr("dnd.emailDone")}` : msg);
  if (opts.select !== false) selectItem(created[0]!);
}

// ---------------------------------------------------------------- Ablage

/** Nicht-Datei-Objekte in einen Ordner: Mail = .eml + Anhänge, Anhang, Notiz = .md, Kontakt = .vcf */
export function folderDrop(target: Target, p: DragPayload, key: string): DropAction | null {
  const label = p.kind === "mail" ? tr("dnd.dropEmailHere") : p.kind === "attachment" ? n(p, tr("dnd.saveAttachmentHere"), tr("dnd.saveAttachmentsHere")) : p.kind === "note" ? tr("dnd.saveAsFile") : p.kind === "contact" ? tr("dnd.saveAsContactCard") : null;
  if (!label) return null;
  return { key, label, effect: "copy", run: (q) => toFolder(q, target) };
}

export function toFolder(p: DragPayload, target0: Target) {
  let count = 0;
  mutate(tr("dnd.filed"), (d) => {
    // Ordner, der eine andere Ablage ist (Projektordner in der Unternehmensablage): dorthin
    const target = resolveTarget(d, target0);
    for (const i of p.items) {
      if (p.kind === "mail") count += fileConversation(d, i.id, target).length;
      else if (p.kind === "attachment") count += saveAtt(d, i, target) ? 1 : 0;
      else if (p.kind === "note") count += fileNotePage(d, i.id, target) ? 1 : 0;
      else if (p.kind === "contact") {
        const c = d.contacts.find((x) => x.id === i.id);
        if (!c) continue;
        const text = toVCard(c);
        const iso = new Date().toISOString();
        let name = `${c.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || tr("common.contact")}.vcf`;
        for (let k = 2; d.files.some((f) => f.rootId === target.rootId && f.parentId === target.parentId && f.name === name && !f.trashedAt); k += 1) name = `${c.name} (${k}).vcf`;
        d.files.push({ id: uid("f"), rootId: target.rootId, parentId: target.parentId, name, kind: "file", mime: "text/vcard", size: new TextEncoder().encode(text).length, createdAt: iso, modifiedAt: iso, modifiedBy: d.me, content: { type: "text", text } });
        count += 1;
      }
    }
  });
  if (!count) return toast(tr("dnd.nothingFiled"));
  const s = getState();
  const where = target0.parentId ? nodeById(s, target0.parentId)?.name : rootById(s, target0.rootId)?.label;
  dropDone(`${count > 1 ? tr("common.files2", { count }) : tr("common.file")} abgelegt${where ? ` in ${where}` : ""}`);
}

/**
 * Eingangsordner eines Projekts als Ablageziel (Muster der Unternehmenseinstellung, domain/files-drop.ts); passt kein
 * Ordner, wird er angelegt. Für den Moment des Ablegens – zur Anzeige `projectDropTarget`.
 */
export function projectInbox(projectId: ID): Target | null {
  const now = projectDropTarget(getState(), projectId);
  if (!now || now.parentId) return now;
  let out: Target | null = now;
  mutate(tr("projects.folderCreated"), (d) => {
    out = ensureDropTarget(d, projectId);
  });
  return out;
}

/** Ablageziel des Kontexts (Projekt: Eingang, sonst Meine Dateien); `create`: fehlenden Eingangsordner anlegen */
export function contextFolder(create = false): Target | null {
  const s = getState();
  const pid = ctxProject();
  if (pid) return create ? projectInbox(pid) : projectDropTarget(s, pid);
  const nav = getNav();
  if (nav.scope === "personal") return { rootId: personalRootId(s.me), parentId: null };
  return null;
}

// ---------------------------------------------------------------- Kontakte, Notizen, Chat

/**
 * Adressen (Empfänger-Chips, Absender, Empfänger einer gelesenen Mail; #301) als Kontakte: fehlende anlegen, vorhandene
 * bleiben. `open`: den ersten zeigen – wie „Neuer Kontakt“, nur schon ausgefüllt (Outlook: „Zu Outlook-Kontakten
 * hinzufügen“). Ziehen legt nur an (der Entwurf bleibt offen) und meldet es mit Rückgängig.
 */
export function addressesToContacts(list: readonly Address[], opts: { open?: boolean } = {}): void {
  const s = getState();
  const pid = ctxProject();
  const personal = getNav().scope === "personal" && !pid;
  const known = (email: string) => s.contacts.find((c) => c.emails.some((e) => e.toLowerCase() === email.toLowerCase()));
  const fresh = list.filter((a, i) => a.email.includes("@") && !known(a.email) && !s.people.some((x) => x.email.toLowerCase() === a.email.toLowerCase()) && list.findIndex((b) => b.email.toLowerCase() === a.email.toLowerCase()) === i);
  let first: ID | null = list.map((a) => known(a.email)?.id).find(Boolean) ?? null;
  if (fresh.length) {
    const ids: ID[] = [];
    mutate(tr("common.contactCreated"), (d) => {
      for (const a of fresh) ids.push(createContact(d, { name: a.name && a.name.toLowerCase() !== a.email.toLowerCase() ? a.name : a.email, emails: [a.email], ownerId: personal ? d.me : undefined, projectId: pid ?? undefined }));
    });
    first = ids[0] ?? first;
    dropDone(fresh.length > 1 ? tr("dnd.contactsCreated", { count: fresh.length }) : tr("dnd.contactCreated", { created: fresh[0]!.name || fresh[0]!.email }));
  } else if (!opts.open || !first) toast(tr("adr.alreadyContact"));
  if (opts.open && first) navigate(pid ? { projectId: pid, tab: "contacts", item: first } : { scope: "personal", projectId: null, tab: "contacts", item: first });
}

export function toContacts(p: DragPayload) {
  const s = getState();
  if (p.kind === "address") return addressesToContacts(p.items.map((i) => ({ name: i.title, email: i.id })));
  if (p.kind === "mail") {
    const created: string[] = [];
    mutate(tr("common.contactCreated"), (d) => {
      for (const i of p.items) {
        const m = leadMail(d, i.id);
        if (!m || m.direction !== "in") continue;
        const email = m.from.email.toLowerCase();
        if (d.contacts.some((c) => c.emails.some((e) => e.toLowerCase() === email)) || d.people.some((x) => x.email.toLowerCase() === email)) continue;
        createContact(d, { name: m.from.name || m.from.email, emails: [m.from.email], ownerId: getNav().scope === "personal" && !ctxProject() ? d.me : undefined, projectId: ctxProject() ?? d.conversations[i.id] });
        created.push(m.from.name || m.from.email);
      }
    });
    if (created.length) dropDone(created.length > 1 ? tr("dnd.contactsCreated", { count: created.length }) : tr("dnd.contactCreated", { created: created[0] }));
    else toast(tr("dnd.senderIsAlreadySavedAs"));
    return;
  }
  if (p.kind === "file") {
    const texts = files(s, p).filter((f) => f!.name.toLowerCase().endsWith(".vcf") && f!.content?.type === "text").map((f) => (f!.content as { text: string }).text);
    let created = 0;
    mutate(tr("common.contactsImported"), (d) => {
      for (const t of texts) created += importVCards(d, t, { projectId: ctxProject() ?? undefined }).created.length;
    });
    if (created) dropDone(tr("dnd.contactImported", { count: created }));
    return;
  }
  if (p.kind === "os") {
    const list = osFiles(p).filter((f) => f.name.toLowerCase().endsWith(".vcf"));
    void import("../../domain/text-encoding").then(({ blobText }) => Promise.all(list.map(blobText))).then((texts) => {
      let created = 0;
      mutate(tr("common.contactsImported"), (d) => {
        for (const t of texts) created += importVCards(d, t, { projectId: ctxProject() ?? undefined }).created.length;
      });
      if (created) dropDone(tr("dnd.contactImported", { count: created }));
      else toast(tr("dnd.noContactCardVcfFound"));
    });
  }
}

export function contactsLabel(p: DragPayload): string | null {
  if (p.kind === "address") return tr("adr.asContact");
  if (p.kind === "mail") return tr("dnd.senderAsContact");
  if (p.kind === "file" && p.items.some((i) => i.title.toLowerCase().endsWith(".vcf"))) return tr("dnd.importContactCard");
  if (p.kind === "os") return tr("dnd.importContactCard");
  return null;
}

/** Mail/Aufgabe als neue Notizseite (Projektabschnitt bzw. erster Abschnitt) */
export function toNotes(p: DragPayload, sectionId?: ID) {
  const s = getState();
  const pid = ctxProject();
  const section = sectionId ?? (pid ? projectSectionIds(s, pid)[0] : s.sections.find((x) => s.notebooks.find((nb) => nb.id === x.notebookId)?.scope === "personal")?.id);
  if (!section) return toast(tr("dnd.noNotesSection"));
  let pageId: ID | null = null;
  mutate(tr("dnd.notesPageCreated"), (d) => {
    for (const i of p.items) {
      const page = createPage(d, section, p.kind === "mail" ? stripPrefix(i.title) : i.title);
      pageId ??= page.id;
      const k = refKind(i.kind);
      const ref = k && refFor(d, k, i.id);
      const m = p.kind === "mail" ? leadMail(d, i.id) : undefined;
      const text = m ? `${m.from.name || m.from.email}, ${fmtDateShort(m.date)}:\n${m.body.trim().slice(0, 2000)}` : "";
      page.blocks = [
        ...(ref ? [{ id: uid("blk"), type: "p" as const, text: objectLink(d, ref.kind, i.id) }] : []),
        ...text.split(/\n{2,}/).filter(Boolean).map((t) => ({ id: uid("blk"), type: "p" as const, text: t })),
        ...(page.blocks.length ? [] : [{ id: uid("blk"), type: "p" as const, text: "" }]),
      ];
    }
  });
  if (pageId) {
    dropDone(n(p, tr("dnd.notesPageCreated"), tr("dnd.notesPagesCreated")));
    if (getNav().tab === "notes") selectItem(pageId);
  }
}

/**
 * Chat (wird gerade neu gebaut, Dateien dort nicht anfassen): Verweis über den gemeinsamen App-Zwischenspeicher.
 * Der Chat-Komponist kann Strg V (Verweiskarte) – und künftig direkt `useDropZone` mit `chatRefsOf` nutzen.
 */
export function toChat(p: DragPayload) {
  const s = getState();
  const k = p.kind === "attachment" || p.kind === "os" || p.kind === "chat" ? null : (p.kind as ClipKind);
  if (!k) return toast(tr("dnd.onlyProjectItemsCanBe"));
  publishClip(k, "copy", ids(p), { label: n(p, tr("common.reference"), tr("dnd.references")), text: linkText(s, p) });
  if (getNav().tab !== "chat") navigate({ tab: "chat" });
  toast(tr("dnd.referenceReadyPasteItIn", { keys: kbd("Mod V") }));
}

/** Schmale Schnittstelle für den Chat-Komponisten: gezogene Objekte als Chat-Verweise */
export function chatRefsOf(p: DragPayload) {
  const s = getState();
  return p.items.map((i) => {
    const k = refKind(i.kind);
    return k ? refFor(s, k, i.id) : null;
  }).filter((r) => !!r);
}

// ---------------------------------------------------------------- Projekt (Seitenleiste)

// Beschriftung und verschiebbare Arten: features/dnd/moveLabel.ts (leicht, für die Projektleiste im Startpfad)
export { projectMoveLabel };

export function moveItemsToProject(p: DragPayload, projectId: ID) {
  const k = MOVABLE[p.kind];
  const s = getState();
  const pr = s.projects.find((x) => x.id === projectId);
  if (p.kind === "mailFolder" && pr) {
    let linked = 0;
    mutate(tr("mail.folderLinkedUndo"), (d) => {
      for (const i of p.items) if (linkOutlookFolder(d, i.id, projectId)) linked += 1;
    });
    if (linked) dropDone(`„${p.items[0]!.title}“ → ${projectTitle(pr, s)}`);
    return;
  }
  if (!k || !pr) return;
  let moved = 0;
  mutate(tr("dnd.movedToProject"), (d) => {
    for (const i of p.items) if (moveToProject(d, k, i.id, projectId)) moved += 1;
  });
  if (!moved) return toast(tr("common.alreadyIn", { name: pr.name }));
  const kopiert = k === "task" && s.tasks.some((t) => !t.deleted && p.items.some((i) => i.id === t.id) && kopieStattVerschieben(t, projectId));
  dropDone(`${moved > 1 ? tr("dnd.items", { count: moved }) : `„${p.items[0]!.title}“`} → ${pr.name}${kopiert ? " · " + tr("common.copied") : ""}`);
}

// ---------------------------------------------------------------- Reiter

/** Was ein Reiter beim direkten Ablegen tut (ohne zu warten); null = nur federn */
export function tabDropLabel(tab: TabId, p: DragPayload): string | null {
  switch (tab) {
    case "mail":
      return mailLabel(p, !!liveComposer() || !!peekParked());
    case "tasks":
      return taskListDrop(null, "", p)?.label ?? null;
    case "calendar":
      return calendarLabel(p);
    case "files":
      return p.kind === "mail" ? tr("common.saveToStorage") : p.kind === "attachment" ? tr("common.saveToStorage") : p.kind === "note" || p.kind === "contact" ? tr("dnd.saveAsFile") : p.kind === "os" ? tr("dnd.uploadToStorage") : null;
    case "contacts":
      return contactsLabel(p);
    case "notes":
      return p.kind === "mail" || p.kind === "task" ? tr("dnd.asNotesPage") : null;
    case "chat":
      return refKind(p.kind as DragItem["kind"]) ? tr("dnd.asReferenceInChat") : null;
    default:
      return null;
  }
}

export function runTabDrop(tab: TabId, p: DragPayload) {
  switch (tab) {
    case "mail":
      return sendToMail(p);
    case "tasks":
      return toTasks(p, null);
    case "calendar": {
      // Entwurf gleich offen: dort „Speichern“ bzw. „Einladung senden“
      navigate({ tab: "calendar" });
      return toCalendar(p, nextSlot());
    }
    case "files": {
      const target = contextFolder(true);
      if (!target) return toast(tr("dnd.openAProjectFirst"));
      if (p.kind === "os") {
        const incoming = p.data ? fromFileList(p.data.files) : [];
        void importIncoming(incoming, target, "keep-both", tr("dnd.filesUploaded")).then(({ count }) => count && dropDone(tr("dnd.fileFiled", { count })), (err: unknown) => meldeAblegen(err));
        return;
      }
      return toFolder(p, target);
    }
    case "contacts":
      return toContacts(p);
    case "notes":
      return toNotes(p);
    case "chat":
      return toChat(p);
  }
}

export function tabDrop(tab: TabId, p: DragPayload, open: () => void): DropAction {
  const label = tabDropLabel(tab, p);
  return { key: `tab:${tab}`, label: label ?? "", spring: open, run: label ? (q) => runTabDrop(tab, q) : undefined, effect: "copy" };
}

// ---------------------------------------------------------------- „Senden an …“ (Kontextmenü, Tastatur, Touch)

export interface SendToEntry {
  label: string;
  onSelect?: () => void;
  items?: SendToEntry[];
  /** öffnet ein Fenster (Projektwahl): Menü zeigt „…“ */
  opens?: boolean;
}

/** Gleiche Wirkungen wie Ziehen auf einen Reiter bzw. ein Projekt (ohne Reiterwechsel, wo es nicht nötig ist) */
export function sendToEntries(p: DragPayload, opts: { exclude?: TabId[] } = {}): SendToEntry[] {
  const s = getState();
  const tabs: [TabId, string][] = [
    ["mail", "Mail"],
    ["tasks", tr("common.tasks")],
    ["calendar", tr("common.calendar")],
    ["files", tr("common.files")],
    ["contacts", tr("common.contacts")],
    ["notes", tr("common.notes")],
    ["chat", "Chat"],
  ];
  const out: SendToEntry[] = [];
  for (const [tab, name] of tabs) {
    if (opts.exclude?.includes(tab)) continue;
    const label = tabDropLabel(tab, p);
    if (!label || (tab === "files" && !contextFolder())) continue;
    out.push({ label: `${name}: ${label}`, onSelect: () => runTabDrop(tab, p) });
  }
  const move = projectMoveLabel(p);
  // gemeinsame Projektwahl (ui/projectPick.tsx): Tippsuche, Zuletzt; das Projekt, in dem man steht, fällt weg
  const here = getNav().projectId;
  if (move)
    out.push({
      label: tr("dnd.moveToProject"),
      opens: true,
      onSelect: () => openProjectPick({ title: tr("dnd.moveToProject"), subtitle: p.items.length === 1 ? p.items[0]!.title : undefined, exclude: here ? [here] : undefined, onPick: (id) => moveItemsToProject(p, id) }),
    });
  return out;
}

/** Kontextmenü-Eintrag „Senden an …“ (Untermenü); null, wenn es kein Ziel gibt */
export function sendToMenu(p: DragPayload, opts: { exclude?: TabId[] } = {}): MenuEntry {
  const conv = (list: SendToEntry[]): MenuEntry[] => list.map((x) => ({ label: x.label, onSelect: x.onSelect, opens: x.opens, items: x.items ? conv(x.items) : undefined }));
  const items = conv(sendToEntries(p, opts));
  return items.length ? { label: tr("common.sendTo"), icon: <Send size={16} />, items } : null;
}

export { projectRootId };
