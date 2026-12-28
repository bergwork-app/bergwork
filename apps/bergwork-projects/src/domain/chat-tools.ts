// Teams-Funktionen, die man jeden Monat braucht: Nachrichten anheften, Datei aus dem Chat in die Ablage
// speichern, Aufgabe aus einer Nachricht. Antworten mit Zitat läuft über `sendChat(…, { replyTo })`.

import type { ChatMessage, FileNode, ID, State } from "./types";
import { withExtension } from "./file-ext";
import { uid } from "./id";
import { uniqueName, type Target } from "./files";
import { addTask, bucketForTarget } from "./tasks";
import { taskBlocker } from "./tasks-access";
import { sendChat } from "./chat";
import { linkLabels } from "./chat-links";
import { chatTextFor } from "./app-links-aussen";
import { chatIndex } from "./indexes";
import { t } from "../i18n";
import { findIn, rawItems, where } from "./draft";

/** Angeheftete Nachrichten eines Chats/Kanals, zuletzt angeheftete zuerst */
export function pinnedOf(s: State, channelId: ID): ChatMessage[] {
  const list = chatIndex(s)?.byChannel.get(channelId) ?? (chatIndex(s) ? [] : s.chat);
  return list.filter((m) => m.channelId === channelId && m.pinned && !m.deleted).sort((a, b) => b.pinned!.at.localeCompare(a.pinned!.at));
}

export function setPinned(s: State, messageId: ID, pinned: boolean, now = new Date()) {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.deleted) return;
  if (pinned) m.pinned = { by: s.me, at: now.toISOString() };
  else delete m.pinned;
}

/** Datei aus einer Chatnachricht in einen Ordner der Ablage speichern */
export function saveChatAttachmentTo(s: State, messageId: ID, attachmentId: ID, target: Target, now = new Date()): FileNode | null {
  const m = findIn(s.chat, (x) => x.id === messageId);
  const att = m?.attachments?.find((a) => a.id === attachmentId);
  if (!m || !att || !s.fileRoots.some((r) => r.id === target.rootId)) return null;
  const iso = now.toISOString();
  const file: FileNode = {
    id: uid("f"),
    rootId: target.rootId,
    parentId: target.parentId,
    name: uniqueName(s, target.rootId, target.parentId, withExtension(att.name, att.mime)),
    kind: "file",
    mime: att.mime,
    size: att.size,
    createdAt: iso,
    modifiedAt: iso,
    modifiedBy: s.me,
    content: att.content,
  };
  s.files.push(file);
  return file;
}

/** Aufgabe aus einer Nachricht (Titel = erste Zeile, Notiz = ganzer Text mit Absender) */
export function createTaskFromChat(s: State, messageId: ID, target: ID | ChatTaskTarget, now = new Date()): ID | null {
  const m = findIn(s.chat, (x) => x.id === messageId);
  // nur Projekt (Schnittstelle, ältere Aufrufer): wie bisher ohne Zuständigen und nur in vorhandene Buckets
  const tg: ChatTaskTarget = typeof target === "string" ? { projectId: target, assigneeIds: [] } : target;
  const { projectId } = tg;
  if (!m || m.deleted || !s.projects.some((p) => p.id === projectId)) return null;
  if (typeof target === "string" ? !rawItems(s.buckets).some((b) => b.projectId === projectId) : taskBlocker(s, projectId)) return null;
  const author = s.people.find((p) => p.id === m.authorId)?.name ?? "Teams";
  const first = linkLabels(m.text).split("\n")[0]!.replace(/\s+/g, " ").trim();
  const title = first.length > 80 ? `${first.slice(0, 77)}…` : first || t("chat.taskFromTeams");
  // Spalte des künftigen Ablaufs: Buckets mit festen IDs anlegen (domain/task-pick.ts, nie doppelt)
  const bucketId = bucketForTarget(s, tg);
  return addTask(s, { projectId, bucketId, title, notes: `${author} in Teams:\n${m.text}`, assigneeIds: tg.assigneeIds ?? [s.me] }, now);
}

/** Ziel einer Aufgabe aus einer Chat-Nachricht (wie domain/dnd.ts `TaskTarget`) */
export interface ChatTaskTarget {
  projectId: ID;
  bucketId?: ID;
  bucketIndex?: number;
  assigneeIds?: ID[];
}

/**
 * Nachricht in einen anderen Chat/Kanal weiterleiten. Text und Anhänge werden übernommen (Teams sieht eine normale
 * Nachricht), `forwardedFrom` merkt den ursprünglichen Absender. Ein Kommentar geht als eigene Nachricht davor.
 */
export function forwardChat(s: State, messageId: ID, channelId: ID, comment = "", now = new Date()): ID | null {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.deleted || !s.channels.some((c) => c.id === channelId)) return null;
  if (comment.trim()) sendChat(s, channelId, comment, { now });
  // außenwirkung: Weiterleiten in einen Chat mit Gästen ohne App-Links (domain/app-links-aussen.ts)
  const text = chatTextFor(s, s.channels.find((c) => c.id === channelId)!, m.text);
  const id = sendChat(s, channelId, text, { now, attachments: m.attachments?.map((a) => ({ ...a, id: uid("att") })) });
  const copy = findIn(s.chat, (x) => x.id === id);
  if (copy) copy.forwardedFrom = m.forwardedFrom ?? { authorId: m.authorId, at: m.at, channelId: m.channelId };
  return id;
}
