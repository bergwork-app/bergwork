// Befehle auf Konversationen – dieselben Einträge für Kontextmenü, „…“-Knopf, Lesebereich und Tastatur.

import { automationEntry } from "../automations/menu-entry";
import { fmtDate } from "../../domain/dates";
import { Archive, ArchiveRestore, CalendarClock, CheckCircle2, Circle, CircleDashed, CornerUpLeft, CornerUpRight, Flag, FolderInput, FolderKanban, ListPlus, Mail, MailOpen, Paperclip, Printer, ReplyAll, Tag, Trash2, Undo2, X, Zap } from "../../ui/icons";
import type { ID, MailFolder, MailMessage, State } from "../../domain/types";
import { assignConversation, mailFolderName, setCountAnyway } from "../../domain/mail";
import { settledText, settledTip } from "../../domain/mail-why";
import { conversationSettledWhy, countAnyway, mailsCountAsOpen } from "../../domain/selectors";
import {
  archiveConversation,
  isArchived,
  isTrash,
  moveConversation,
  purgeMails,
  restoreMails,
  setConversationDone,
  setConversationFlag,
  setConversationRead,
  trashConversation,
  unarchiveConversation,
} from "../../domain/mail-actions";
import { clearConversationCategories, conversationCategories, flagConversation, flagDueFor, FLAG_PRESETS, mailCategories, categoryColor, printableHtml, setConversationCategory, unflagConversation } from "../../domain/mail-tools";
import { outlookMail, outlookSettings } from "../../domain/m365";
import { getState, mutate, useAppState, undoThis } from "../../store/store";
import { navigate } from "../../store/nav";
import { confirmAction, toast } from "../../store/ui";
import { colorVar } from "../../ui/primitives";
import type { MenuEntry } from "../../ui/menu";
import { openInEntry } from "../m365/OpenIn";
import { notifyMenuEntry } from "../notices/notifyEntries";
import { t } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { taskBlockDetail, taskFromConversation, taskFromMailBlocker, type TaskTarget } from "../../domain/dnd";
import { logAbbruch } from "../../platform/abbruch";
import { mailIndex } from "../../domain/indexes";
import { isShared, setConversationSharing, sharesProjectMails, showsCopy } from "../../domain/mail-share";
import { keepPrivate } from "./bulk";
import { openDialog } from "../../store/ui";
import { FolderPlus, Lock, Users } from "../../ui/icons";
import { taskBlocker } from "../../domain/tasks-access";
import "../../i18n/aufgaben-team";
import "../../i18n/aufgabe-anlegen";
import { openProjectPick, openTaskPick } from "../../store/projectPick";

export type ReplyMode = "reply" | "replyAll" | "forward";

export interface ConvRef {
  id: ID;
  /** Postfächer der Ansicht */
  boxes: ID[];
}

const convMails = (s: State, c: ConvRef) => (mailIndex(s)?.byConversation.get(c.id) ?? (mailIndex(s) ? [] : s.mails)).filter((m) => m.conversationId === c.id && c.boxes.includes(m.mailboxId) && showsCopy(s, m));

export function convState(s: State, c: ConvRef) {
  const mails = convMails(s, c).filter((m) => !m.isDraft);
  const incoming = mails.filter((m) => m.direction === "in");
  return {
    projectId: s.conversations[c.id] as ID | undefined,
    done: incoming.length > 0 && incoming.every((m) => m.done),
    hasIncoming: incoming.length > 0,
    flagged: mails.some((m) => m.flagged),
    unread: incoming.some((m) => !m.read),
    trashed: mails.length > 0 && mails.every(isTrash),
    archived: incoming.length > 0 && incoming.every(isArchived),
    subject: mails[0]?.subject ?? convMails(s, c)[0]?.subject ?? "",
    latestId: mails.sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.id,
    /** nur geteilte Kopien (Original im Postfach eines Kollegen): kein Verschieben/Archivieren/Löschen */
    sharedOnly: mails.length > 0 && mails.every((m) => !!m.shared),
    /** wer die Kopien geteilt hat (andere als ich) */
    sharedBy: Array.from(new Set(mails.filter((m) => m.shared && m.shared.by !== s.me).map((m) => m.shared!.by))),
    /** eigene Nachrichten sind mit dem Projektteam geteilt */
    sharedByMe: isShared(s, c.id, s.me),
    hasOwn: mails.some((m) => !m.shared),
  };
}

/** „Mit Projektteam teilen“ / „Nur für mich“ (eigene, zugeordnete Konversation; Unternehmenseinstellung an) */
export function shareEntry(s: State, c: ConvRef): MenuEntry {
  const st = convState(s, c);
  if (!st.projectId || !st.hasOwn || !sharesProjectMails(s)) return null;
  return st.sharedByMe
    ? { label: t("share.onlyMe"), icon: <Lock size={16} />, onSelect: () => keepPrivate([c.id]) }
    : { label: t("share.shareWithTeam"), icon: <Users size={16} />, onSelect: () => (mutate(t("share.madeShared"), (d) => setConversationSharing(d, c.id, true)), toast(t("share.madeShared"))) };
}

/**
 * Ausweg „Trotzdem zählen“ (bzw. aufheben) für eine nicht abgehakte Konversation, die wegen Alter bzw. Beginn mit
 * berg:work nicht zählt – domain/mail-why.ts. Vor dem Beginn ist der Beginn selbst wählbar. Am Rechner im Menü der Zeile,
 * am Handy im ⋯ der geöffneten Mail (#394; `hint`: der Grund als zweite Zeile, dort gibt es keinen Tooltip am Haken).
 */
export function countAnywayEntries(s: State, conversationId: ID, mails: readonly MailMessage[], opts: { hint?: boolean } = {}): MenuEntry[] {
  const on = countAnyway(s, conversationId);
  const why = on ? null : settledText(s, mails);
  if (!on && !why) return [];
  const label = on ? t("mailcount.countAnywayOff") : t("mailcount.countAnyway");
  const start: MenuEntry[] = !on && conversationSettledWhy(s, mails)?.why === "beforeStart" ? [{ label: t("mailcount.changeStart"), icon: <CalendarClock size={16} />, opens: true, onSelect: () => openDialog({ type: "personal-setup", section: "mail" }) }] : [];
  return [{ label, icon: <CircleDashed size={16} />, ...(opts.hint && why ? { hint: why } : {}), onSelect: () => mutate(label, (d) => setCountAnyway(d, conversationId, !on)) }, ...start];
}

/**
 * Oben im ⋯ der geöffneten Unterhaltung am Handy (#394; #411: klassisch und Verlauf, eine Abfrage): nur wenn sie nicht
 * abgehakt ist und nicht zählt bzw. trotzdem zählt – am Rechner steht es im Menü der Zeile (Tooltip am Haken).
 */
export function countAnywayTop(s: State, c: ConvRef, mails: readonly MailMessage[], mobile: boolean): MenuEntry[] {
  if (!mobile || !mailsCountAsOpen(s)) return [];
  const st = convState(s, c);
  if (!st.hasIncoming || st.done) return [];
  const entries = countAnywayEntries(s, c.id, mails, { hint: true });
  return entries.length ? [...entries, "divider"] : [];
}

/**
 * Gestrichelter Haken am Rechner (#394, #412: klassisch und Verlauf): nicht abgehakt, zählt aber nicht (Alter, Beginn mit
 * berg:work) – Grund und Ausweg als Tooltip; sonst null. Am Handy bleibt die Liste ohne Zeichen (Grund im ⋯).
 */
export function settledRowTip(s: State, c: { mails: readonly MailMessage[]; open: number | boolean }, st: { hasIncoming: boolean; done: boolean }, opts: { doneUi: boolean; noReply: boolean }): string | null {
  return opts.doneUi && !opts.noReply && st.hasIncoming && !st.done && !c.open ? settledTip(s, c.mails) : null;
}

/** „Neues Projekt aus Mail“ (auch per Ziehen auf die Projektleiste) */
export const newProjectFromMail = (conversationId: ID) => openDialog({ type: "new-project", fromConversation: conversationId });

export function toggleDone(s: State, c: ConvRef) {
  const { done } = convState(s, c);
  mutate(done ? t("mail.markedAsOpen") : t("mail.markedAsDone"), (d) => setConversationDone(d, c.id, c.boxes, !done));
}

export function toggleFlag(s: State, c: ConvRef) {
  const { flagged } = convState(s, c);
  mutate(flagged ? t("mail.flagRemoved") : t("mail.flagged"), (d) => setConversationFlag(d, c.id, c.boxes, !flagged));
}

export function markRead(c: ConvRef, read: boolean, undoable = true) {
  mutate(read ? t("mail.markedAsRead2") : t("common.markedAsUnread"), (d) => setConversationRead(d, c.id, c.boxes, read), { undoable });
}

/** Archiviert; `true`, wenn die Konversation die Ansicht verlässt (dann öffnet die Liste die nächste). */
export function archive(c: ConvRef): boolean {
  if (convState(getState(), c).sharedOnly) return false;
  mutate(t("common.archived"), (d) => archiveConversation(d, c.id, c.boxes));
  toast(t("common.archived"), { label: t("common.undo"), run: undoThis() });
  return true;
}

export function unarchive(c: ConvRef) {
  mutate(t("mail.restoredFromArchive"), (d) => unarchiveConversation(d, c.id, c.boxes));
  toast(t("mail.movedToInbox"), { label: t("common.undo"), run: undoThis() });
}

/** Löscht (im Papierkorb: endgültig nach Rückfrage); `true`, wenn die Konversation sofort in den Papierkorb ging. */
export function trash(s: State, c: ConvRef): boolean {
  if (convState(s, c).sharedOnly) return false;
  if (convState(s, c).trashed) {
    purge(s, c);
    return false;
  }
  mutate(t("common.deleted"), (d) => trashConversation(d, c.id, c.boxes));
  toast(t("mail.movedToDeletedItems"), { label: t("common.undo"), run: undoThis() });
  return true;
}

export function restore(s: State, c: ConvRef) {
  const ids = convMails(s, c).filter(isTrash).map((m) => m.id);
  mutate(t("common.restored"), (d) => restoreMails(d, ids));
  toast(t("common.restored"));
}

export function purge(s: State, c: ConvRef) {
  const ids = convMails(s, c).filter(isTrash).map((m) => m.id);
  confirmAction(t("mail.deletePermanently"), t("common.deletePermanently"), () => mutate(t("common.permanentlyDeleted"), (d) => purgeMails(d, ids)), { danger: true, body: t("mail.theMessagesAreRemovedIn") });
}

export function assign(s: State, c: ConvRef, projectId: ID | null) {
  const before = s.conversations[c.id] ?? null;
  if (before === projectId) return;
  const p = s.projects.find((x) => x.id === projectId);
  mutate(projectId ? t("common.projectAssigned") : t("mail.assignmentRemoved"), (d) => assignConversation(d, c.id, projectId));
  const undoIt = { label: t("common.undo"), run: () => mutate(t("mail.assignmentReverted"), (d) => assignConversation(d, c.id, before)) };
  // beim Zuordnen sichtbar, dass das Projektteam die Mail sieht – „Nur für mich“ direkt im Hinweis
  if (p && isShared(getState(), c.id, s.me)) toast(t("share.assignedShared", { label: t("mail.conversation2"), project: p.name }), undoIt, { label: t("share.onlyMe"), run: () => keepPrivate([c.id]) });
  else toast(p ? t("mail.conversation", { name: p.name }) : t("mail.assignmentRemoved"), undoIt);
}

/**
 * Aufgabe aus der Konversation. `target`: Projekt, dazu Zuständige (Vorgabe ich; leer = niemand) und Bucket aus der
 * Projektwahl (Rückmeldung 23.11.: Martin ordnet zu und weist Florian zu; 24.11.: Zuständige und Bucket im selben Fenster).
 * Gibt die neue Aufgabe zurück; sonst steht der Grund als Hinweis da.
 */
/** Grund und nächster Schritt als Hinweis (features/tasks/gap.tsx, erst dann geladen – #264: zieht Voraussetzungen und Einrichtung) */
const blockedToast = (...args: Parameters<typeof import("../tasks/gap").blockedToast>) => void import("../tasks/gap").then((m) => m.blockedToast(...args));

export function createTask(s: State, c: ConvRef, target: ID | TaskTarget): ID | null {
  const { projectId, ...rest } = typeof target === "string" ? { projectId: target } : target;
  const mailId = convState(s, c).latestId;
  const p = s.projects.find((x) => x.id === projectId);
  // nie still nichts: Grund und nächster Schritt (features/tasks/gap.tsx), dazu ins Protokoll (Rückmeldung 23.11.: Martin
  // kann keine Aufgaben aus Mails erstellen)
  if (!mailId) {
    logAbbruch("aufgabe-aus-mail", "keine-mail-in-der-konversation", { ids: { konversation: c.id, projekt: projectId }, meldung: true });
    blockedToast(s, projectId, null);
    return null;
  }
  const block = taskBlocker(s, projectId);
  if (block) {
    blockedToast(s, projectId, block);
    return null;
  }
  let taskId: ID | null = null;
  mutate(t("common.taskFromEmail"), (d) => {
    const conv = d.mails.find((m) => m.id === mailId)?.conversationId;
    taskId = conv ? taskFromConversation(d, conv, { projectId, ...rest }, undefined, mailId) : null;
  });
  if (!taskId) {
    const st = getState();
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logAbbruch("aufgabe-aus-mail", taskFromMailBlocker(st, c.id, projectId, mailId) ?? "unbekannt", { ids: { konversation: c.id, mail: mailId, projekt: projectId }, detail: taskBlockDetail(st, projectId), meldung: true });
    blockedToast(s, projectId, null);
    return null;
  }
  const id: ID = taskId;
  createdToast(s, projectId, id, rest.assigneeIds);
  return id;
}

/**
 * „Aufgabe in … erstellt“ mit „Öffnen“; für andere bzw. niemanden steht es dabei (Martin weist Florian zu). Auch für
 * Aufgaben aus Chat-Nachrichten und Dateien.
 */
export function createdToast(s: State, projectId: ID, taskId: ID, assigneeIds?: ID[]) {
  const name = s.projects.find((x) => x.id === projectId)?.name ?? t("common.project");
  const open = { label: t("common.open2"), run: () => navigate({ projectId, tab: "tasks", item: taskId }) };
  const ids = assigneeIds ?? [s.me];
  const others = ids.filter((x) => x !== s.me).map((x) => s.people.find((p) => p.id === x)?.name).filter((n): n is string => !!n);
  if (!ids.length) return toast(t("tp.createdNobody", { project: name }), open);
  if (!others.length) return toast(t("mail.taskCreatedIn", { value: name }), open);
  const names = ids.map((x) => (x === s.me ? t("tp.me") : s.people.find((p) => p.id === x)?.name)).filter(Boolean).join(", ");
  toast(others.length === 1 && ids.length === 1 ? t("team.task.createdFor", { name: others[0]!, project: name }) : t("tp.createdForMany", { names, project: name }), open);
}

export function moveTo(s: State, c: ConvRef, folder: MailFolder) {
  mutate(t("mail.movedTo", { name: mailFolderName(folder) }), (d) => moveConversation(d, c.id, c.boxes, folder.id));
  toast(t("mail.movedTo", { name: mailFolderName(folder) }), { label: t("common.undo"), run: undoThis() });
}

export function setFlagDue(c: ConvRef, due: string | undefined) {
  mutate(due ? t("mail.flagWithDueDate") : t("mail.flagged"), (d) => flagConversation(d, c.id, c.boxes, due));
}

/** Kennzeichnen wie in Outlook: Heute, Morgen, Diese Woche, Nächste Woche, ohne Datum, entfernen */
export function flagEntries(s: State, c: ConvRef): MenuEntry[] {
  const { flagged } = convState(s, c);
  return [
    ...FLAG_PRESETS.map((p) => ({ label: p.label, hint: p.value === "none" ? undefined : fmtDue(flagDueFor(p.value)), onSelect: () => setFlagDue(c, flagDueFor(p.value)) })),
    flagged ? "divider" : null,
    flagged ? { label: t("mail.removeFlag"), icon: <X size={16} />, onSelect: () => mutate(t("mail.flagRemoved"), (d) => unflagConversation(d, c.id, c.boxes)) } : null,
  ];
}

export const fmtDue = (day: string | undefined) => (day ? fmtDate(`${day}T12:00:00`, { weekday: true }) : "");

export function CategoryDot({ name }: { name: string }) {
  const color = categoryColor(useAppState(), name);
  return <span className="ml-cat-dot" style={{ background: colorVar(color) }} aria-hidden />;
}

/** Kategorisieren: Häkchen je Kategorie; Verwalten in Outlook */
export function categoryEntries(s: State, c: ConvRef): MenuEntry[] {
  const list = mailCategories(s, c.boxes);
  const current = conversationCategories(convMails(s, c), list);
  // Kategorien an der Mail, die (noch) nicht in der Hauptliste stehen, bleiben abwählbar
  const names = [...list.map((x) => x.displayName), ...current.filter((n) => !list.some((x) => x.displayName === n))];
  return [
    ...names.map((name) => ({
      label: name,
      icon: <CategoryDot name={name} />,
      checked: current.includes(name),
      keepOpen: true,
      onSelect: () => mutate(t("mail.categoryChanged"), (d) => setConversationCategory(d, c.id, c.boxes, name, !current.includes(name))),
    })),
    "divider",
    current.length ? { label: t("mail.clearAllCategories"), icon: <X size={16} />, onSelect: () => mutate(t("mail.categoriesRemoved"), (d) => clearConversationCategories(d, c.id, c.boxes)) } : null,
    openInEntry("outlook", outlookSettings("categories"), "In Outlook verwalten"),
  ];
}

/** Druckt die Konversation über den Druckdialog des Browsers (auch „Als PDF speichern“) */
export function printConversation(s: State, c: ConvRef) {
  const mails = convMails(s, c).filter((m) => !m.isDraft && !isTrash(m)).sort((a, b) => a.date.localeCompare(b.date));
  if (!mails.length) return;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  frame.srcdoc = printableHtml(s, mails);
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  document.body.appendChild(frame);
}

/** Outlook-Einstellungen, die Bergwork bewusst nicht nachbaut */
export function outlookSettingsEntries(): MenuEntry[] {
  return [
    openInEntry("outlook", outlookSettings("signatures"), t("mail.signatures")),
    openInEntry("outlook", outlookSettings("automaticReplies"), t("mail.automaticRepliesOutOfOffice")),
    openInEntry("outlook", outlookSettings("rules"), t("onboarding.rules")),
    openInEntry("outlook", outlookSettings("categories"), t("mail.categories")),
    openInEntry("outlook", outlookSettings("junk"), t("mail.junkEmailAndBlockedSenders")),
    "divider",
    openInEntry("outlook", outlookSettings("layout"), t("mail.allOutlookSettings")),
  ];
}


/**
 * Projekt zuordnen über die gemeinsame Projektwahl (ui/projectPick.tsx): Tippsuche, Vorschlag mit „Warum“, „Zuletzt“.
 * Desktop: Fenster wie Strg K, Handy: Zielwähler.
 */
export function pickAssign(s: State, c: ConvRef): void {
  const st = convState(s, c);
  const latest = convMails(s, c).filter((m) => !m.isDraft).sort((a, b) => b.date.localeCompare(a.date))[0];
  const who = latest ? (latest.direction === "in" ? latest.from.name || latest.from.email : (latest.to[0]?.name ?? "")) : "";
  openProjectPick({
    title: t("common.assignProject"),
    subtitle: [st.subject, who].filter(Boolean).join(" · "),
    current: st.projectId ?? null,
    suggestion: { conversation: c.id },
    onPick: (id) => assign(getState(), c, id),
    clear: st.projectId ? { label: t("mail.removeAssignment"), run: () => assign(getState(), c, null) } : undefined,
    create: !st.projectId && st.hasOwn ? { label: t("projects.newFromMail"), run: () => newProjectFromMail(c.id) } : undefined,
  });
}

/**
 * „Aufgabe erstellen“: ein Fenster für Projekt, Zuständige und Bucket (Rückmeldung 24.11.2026: beim Anlegen einer
 * Aufgabe aus einer Mail auch Zuständige und Bucket wählen). Vorgewählt: das zugeordnete Projekt, sonst der Vorschlag; ich; der Startstatus. Enter legt an. Ersetzt die
 * Untermenüs „Zuweisen an“/„Aufgabe für“ (23.11.), die nur einen Kollegen und nie den Bucket wählen ließen.
 */
export function pickTask(s: State, c: ConvRef): void {
  const st = convState(s, c);
  openTaskPick({ title: t("mail.createTask"), subtitle: st.subject, current: st.projectId ?? null, suggestion: { conversation: c.id }, onCreate: (target) => createTask(getState(), c, target) });
}

function taskEntries(s: State, c: ConvRef): MenuEntry[] {
  return [{ label: t("mail.createTask"), icon: <ListPlus size={16} />, opens: true, onSelect: () => pickTask(s, c) }];
}


/**
 * Menü einer Konversation. `flat` (Mobil): Untermenüs öffnen als eigenes Menü statt seitlich ausklappend.
 */
/** Automationen „von Hand“ für Mails (features/automations/menu.tsx); mobil als flache Liste wie die anderen Untermenüs */
function automation(s: State, mailId: ID | undefined, sub: (label: string, icon: JSX.Element, items: MenuEntry[]) => MenuEntry): MenuEntry | null {
  const e = automationEntry(s, "mail", mailId);
  if (!e || typeof e !== "object" || !("items" in e) || !e.items) return e;
  return sub(e.label, <Zap size={16} />, e.items);
}

export function convMenu(
  s: State,
  c: ConvRef,
  opts: { onReply?: (mode: ReplyMode) => void; onForwardAttachment?: () => void; folders: MailFolder[]; flat?: (entries: MenuEntry[], label: string) => void; onLeave?: () => void },
): MenuEntry[] {
  const st = convState(s, c);
  const reply = opts.onReply;
  const sub = (label: string, icon: JSX.Element, items: MenuEntry[]): MenuEntry => (opts.flat ? { label, icon, onSelect: () => setTimeout(() => opts.flat!(items, label)) } : { label, icon, items });
  return [
    reply && { label: t("common.reply"), icon: <CornerUpLeft size={16} />, shortcut: "R", onSelect: () => reply("reply") },
    reply && { label: t("mail.replyAll"), icon: <ReplyAll size={16} />, onSelect: () => reply("replyAll") },
    reply && { label: t("common.forward"), icon: <CornerUpRight size={16} />, onSelect: () => reply("forward") },
    opts.onForwardAttachment && { label: t("common.forwardAsAttachment"), icon: <Paperclip size={16} />, onSelect: opts.onForwardAttachment },
    reply && "divider",
    st.hasIncoming && { label: st.done ? t("mail.markAsOpen") : t("common.markAsDone"), icon: st.done ? <Circle size={16} /> : <CheckCircle2 size={16} />, onSelect: () => toggleDone(s, c) },
    st.hasIncoming && { label: st.unread ? t("common.markAsRead") : t("common.markAsUnread"), icon: st.unread ? <MailOpen size={16} /> : <Mail size={16} />, onSelect: () => markRead(c, st.unread) },
    sub(t("mail.flag"), <Flag size={16} />, flagEntries(s, c)),
    sub(t("mail.categorize"), <Tag size={16} />, categoryEntries(s, c)),
    "divider",
    !st.sharedOnly && { label: t("common.assignProject"), icon: <FolderKanban size={16} />, opens: true, onSelect: () => pickAssign(s, c) },
    !st.projectId && st.hasOwn && { label: t("projects.newFromMail"), icon: <FolderPlus size={16} />, opens: true, onSelect: () => newProjectFromMail(c.id) },
    shareEntry(s, c),
    // Kollegen auf die Mail hinweisen (#245), dieselbe Liste wie der Knopf im Lesebereich
    notifyMenuEntry(s, "mail", c.id),
    !st.sharedOnly && sub(t("common.move"), <FolderInput size={16} />, opts.folders.map((f) => ({ label: mailFolderName(f), onSelect: () => moveTo(s, c, f) }))),
    automation(s, st.latestId, sub),
    ...taskEntries(s, c),
    "divider",
    st.sharedOnly
      ? null
      : st.trashed
        ? { label: t("common.restore"), icon: <Undo2 size={16} />, onSelect: () => restore(s, c) }
        : st.archived
          ? { label: t("mail.moveToInbox"), icon: <ArchiveRestore size={16} />, onSelect: () => unarchive(c) }
          : { label: t("common.archive2"), icon: <Archive size={16} />, shortcut: "E", onSelect: () => archive(c) && opts.onLeave?.() },
    st.sharedOnly ? null : st.trashed ? { label: t("common.deletePermanently"), icon: <Trash2 size={16} />, danger: true, onSelect: () => purge(s, c) } : { label: t("common.delete"), icon: <Trash2 size={16} />, shortcut: kbd("Del"), onSelect: () => trash(s, c) && opts.onLeave?.() },
    "divider",
    { label: t("mail.print"), icon: <Printer size={16} />, shortcut: kbd("Mod P"), onSelect: () => printConversation(s, c) },
    st.latestId && openInEntry("outlook", outlookMail({ id: st.latestId })),
  ].filter((e) => e !== undefined && e !== false) as MenuEntry[];
}

