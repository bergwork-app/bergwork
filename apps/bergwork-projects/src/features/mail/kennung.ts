// Eine neue Mail hat bis zum nächsten Abgleich eine eigene Kennung der Konversation (`uid("conv")`), danach die von
// Exchange (graph/map.ts übernimmt `conversationId`). Die Auswahl der Ansicht steht mit der alten Kennung in der Adresse:
// Ohne Nachführen ist der Lesebereich leer, und „Nicht gesendet · In Outlook geändert“ verschwindet ungesehen.

import type { ID, MailMessage } from "../../domain/types";

type Kopf = Pick<MailMessage, "id" | "conversationId">;

/** zuletzt gezeigte Konversation: Adresse der Auswahl und ihre Nachrichten */
export interface Gezeigt {
  item: ID;
  conv: ID;
  /** Schlüssel der Leseansicht: bleibt beim Wechsel der Kennung, sonst verlöre ein offenes Schreibfeld Text und Cursor */
  sitz: ID;
  mails: ReadonlySet<ID>;
}

/**
 * Konversation zur Auswahl `item` (ID einer Mail oder einer Konversation). Gibt es die Konversation nicht mehr, ihre
 * zuletzt gezeigten Nachrichten aber schon: deren neue Konversation (bei mehreren die der letzten Nachricht).
 */
export function konversationZu(mails: readonly Kopf[], item: ID | null, gezeigt: Gezeigt | null, jetzt: (id: ID) => ID = (id) => id): ID | null {
  if (!item) return null;
  const mail = mails.find((m) => m.id === item);
  if (mail) return mail.conversationId;
  if (mails.some((m) => m.conversationId === item)) return item;
  const folgt = gezeigt?.item === item ? mails.filter((m) => gezeigt.mails.has(m.id)).at(-1)?.conversationId : undefined;
  // nicht gezeigt, als sie umzog (anderer Reiter, Neustart): der gemerkte Wechsel
  const neu = folgt ?? jetzt(item);
  return folgt || (neu !== item && mails.some((m) => m.conversationId === neu)) ? neu : null;
}

/** Nachrichten der gezeigten Konversation merken, damit `konversationZu` ihnen folgen kann */
export function merke(mails: readonly Kopf[], item: ID | null, conv: ID | null, sitz = conv): Gezeigt | null {
  return item && conv && sitz ? { item, conv, sitz, mails: new Set(mails.filter((m) => m.conversationId === conv).map((m) => m.id)) } : null;
}

/** Schlüssel der Leseansicht zu `conv`: derselbe, solange dieselbe Unterhaltung offen ist, auch mit neuer Kennung */
export const sitzVon = (gezeigt: Gezeigt | null, item: ID | null, conv: ID | null): ID | null => (gezeigt && conv && (gezeigt.conv === conv || gezeigt.item === item) ? gezeigt.sitz : conv);
