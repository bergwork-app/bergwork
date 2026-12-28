// Mail-Filter „Ohne Antwort“ (Nice-to-have M6, Rückmeldung 22.11.2026: ebenfalls umsetzen; wie Gmail-Erinnerungen,
// Superhuman, Spark): eigene Mails an Externe, auf die seit N Tagen (Standard 3, in Meine Einstellungen › Mail) keine
// Antwort kam. Antwort = eine eingehende Nachricht später in derselben Konversation (gleich in welchem Ordner oder
// Postfach). „Erledigt“ nimmt die Mail heraus; eine neue eigene Mail in der Konversation zählt wieder von vorn.

import type { ID, ISO, MailMessage, State } from "./types";
import { externalRecipients, inConversation, isTrash } from "./mail-actions";
import { personalSetupOf, updatePersonalSetup } from "./onboarding";

export const NO_REPLY_DAYS = 3;
const DAY = 86_400_000;
/** Erledigt-Merker älter als das fallen beim nächsten Merken weg */
const KEEP_DONE_DAYS = 180;

export const noReplyDays = (s: State): number => personalSetupOf(s).noReply?.days ?? NO_REPLY_DAYS;

/** Merker je Mail: Message-ID (auf allen Geräten gleich), sonst die eigene ID */
export const noReplyKey = (m: Pick<MailMessage, "id" | "internetMessageId">) => m.internetMessageId ?? m.id;

/**
 * Eigene Mail einer Konversation, auf die noch keine Antwort kam – älter als `days` Tage, an mindestens einen Externen,
 * aus einem der Postfächer `boxes`, nicht erledigt. `null`: beantwortet, zu jung, intern oder erledigt.
 */
export function awaitingReply(s: State, conversationId: ID, opts: { boxes: readonly ID[]; days: number; now: Date; done: Readonly<Record<string, ISO>> }): MailMessage | null {
  let lastIn = "";
  let lastOut: MailMessage | null = null;
  for (const m of inConversation(s, conversationId)) {
    if (m.isDraft || m.conversationId !== conversationId) continue;
    if (m.direction === "in") {
      if (m.date > lastIn) lastIn = m.date;
    } else if (!m.shared && !isTrash(m) && opts.boxes.includes(m.mailboxId) && (!lastOut || m.date > lastOut.date) && externalRecipients(s, m).length) lastOut = m;
  }
  if (!lastOut || lastOut.date <= lastIn) return null;
  if (Date.parse(lastOut.date) > opts.now.getTime() - opts.days * DAY) return null;
  return opts.done[noReplyKey(lastOut)] ? null : lastOut;
}

/** Konversationen der Liste, die auf eine Antwort warten → die unbeantwortete eigene Mail */
export function awaitingReplies(s: State, conversationIds: readonly ID[], boxes: readonly ID[], now = new Date()): Map<ID, MailMessage> {
  const opts = { boxes, days: noReplyDays(s), now, done: personalSetupOf(s).noReply?.done ?? {} };
  const out = new Map<ID, MailMessage>();
  for (const id of conversationIds) {
    const m = awaitingReply(s, id, opts);
    if (m) out.set(id, m);
  }
  return out;
}

/** „Erledigt“: diese Mails nicht mehr als unbeantwortet zeigen */
export function markNoReplyDone(s: State, mails: readonly Pick<MailMessage, "id" | "internetMessageId">[], now = new Date()) {
  const cur = personalSetupOf(s).noReply ?? {};
  const cutoff = new Date(now.getTime() - KEEP_DONE_DAYS * DAY).toISOString();
  const done = Object.fromEntries(Object.entries(cur.done ?? {}).filter(([, at]) => at >= cutoff));
  for (const m of mails) done[noReplyKey(m)] = now.toISOString();
  updatePersonalSetup(s, { noReply: { ...cur, done } });
}

export function setNoReplyDays(s: State, days: number) {
  const cur = personalSetupOf(s).noReply ?? {};
  updatePersonalSetup(s, { noReply: { ...cur, days: days === NO_REPLY_DAYS ? undefined : days } });
}
