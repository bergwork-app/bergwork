// Kopierte App-Objekte (gemeinsamer Zwischenspeicher) als Chat-Verweise, und Chatnachrichten als Text/Link.

import type { ChatChannel, ChatMessage, State } from "../../domain/types";
import { refFor, type ChatRef, type RefKind } from "../../domain/chat-refs";
import { channelTitle } from "../../domain/chat";
import { fmtDate, fmtTime } from "../../domain/dates";
import { linkHtml, objectLink, type ClipKind, type ClipPayload, type ClipText } from "../../ui/clipboard";
import { t } from "../../i18n";
import { linksSpelledOut, splitChatLinks } from "../../domain/chat-links";

const KIND: Partial<Record<ClipKind, RefKind>> = { task: "task", file: "file", mail: "mail", event: "event", contact: "contact", note: "note", project: "project" };

export function clipRefs(s: State, clip: ClipPayload): ChatRef[] {
  const kind = KIND[clip.kind];
  if (!kind) return [];
  return clip.ids.map((id) => refFor(s, kind, id)).filter((r): r is ChatRef => !!r);
}

/** Link zur Nachricht (öffnet den Chat und springt hin; Teams-IDs, auf jedem Gerät gleich) */
export function messageLink(s: State, m: ChatMessage): string {
  return objectLink(s, "chat", m.id);
}

const escHtml = (v: string) => v.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
/** Nachrichtentext als HTML; Links mit eigenem Text bleiben Links */
const textHtml = (text: string) => splitChatLinks(text).map((p) => ("text" in p ? escHtml(p.text) : linkHtml(p.url, p.label))).join("").replace(/\n/g, "<br>");

/** Strg C auf Nachrichten: „Name, Datum Uhrzeit: Text“ plus Link */
export function describeMessages(s: State, ids: string[]): ClipText | null {
  const list = ids.map((id) => s.chat.find((m) => m.id === id && !m.deleted)).filter((m): m is ChatMessage => !!m);
  if (!list.length) return null;
  const head = (m: ChatMessage) => `${s.people.find((p) => p.id === m.authorId)?.name ?? t("common.unknown")}, ${fmtDate(m.at)} ${fmtTime(m.at)}`;
  const files = (m: ChatMessage) => (m.attachments?.length ? `\n${m.attachments.map((a) => `📎 ${a.name}`).join("\n")}` : "");
  const where = (m: ChatMessage) => {
    const c = s.channels.find((x) => x.id === m.channelId) as ChatChannel | undefined;
    return c ? channelTitle(s, c) : "Chat";
  };
  return {
    label: list.length === 1 ? t("common.message") : t("common.messages2", { count: list.length }),
    text: list.map((m) => `${head(m)} (${where(m)}):\n${linksSpelledOut(m.text)}${files(m)}\n${messageLink(s, m)}`).join("\n\n"),
    html: list.map((m) => `<p>${linkHtml(messageLink(s, m), head(m))}<br>${textHtml(m.text)}</p>`).join(""),
  };
}
