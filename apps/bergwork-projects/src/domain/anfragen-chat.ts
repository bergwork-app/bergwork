// Anfragen per Teams-Nachricht erkennen (0.1.21): Kann jemand `.bergwork/personen.json` nicht schreiben (kein Zugriff
// auf die Hauptablage), erreicht die Bitte den, der sie erfüllen kann, nur als Teams-Nachricht. Die App schreibt diese
// Nachrichten selbst (Vorlagen in i18n/voraussetzungen.ts) und erkennt sie beim Empfänger wieder – in beiden Sprachen.
// So sieht der Teambesitzer bzw. Kollege die Bitte als Hinweis mit Knopf, auch ohne geteilte Datei. Rein, testbar.

import type { ID, ISO, State } from "./types";
import { voraussetzungenDe, voraussetzungenEn } from "../i18n/voraussetzungen";
import "../i18n/voraussetzungen";

export type ChatAnfrageArt = "team" | "storage" | "calendar" | "mailbox";

export interface ChatAnfrage {
  art: ChatAnfrageArt;
  /** Nachricht (für „erledigt“) */
  messageId: ID;
  /** wer bittet (Person) */
  from: ID;
  at: ISO;
}

const KEYS: Record<ChatAnfrageArt, "vor.requestMessage" | "vor.storageMessage" | "vor.calendarMessage" | "vor.mailboxMessage"> = {
  team: "vor.requestMessage",
  storage: "vor.storageMessage",
  calendar: "vor.calendarMessage",
  mailbox: "vor.mailboxMessage",
};

const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Vorlage → Muster: Platzhalter passen auf alles, der feste Text muss stimmen (Leerraum großzügig) */
function pattern(template: string): RegExp {
  const parts = template.split(/\{\w+\}/).map((p) => escape(p.trim()).replace(/\s+/g, "\\s+"));
  return new RegExp(parts.join("[\\s\\S]*?"), "i");
}

const PATTERNS: [ChatAnfrageArt, RegExp][] = (Object.keys(KEYS) as ChatAnfrageArt[]).flatMap((art) => [
  [art, pattern(voraussetzungenDe[KEYS[art]])],
  [art, pattern(voraussetzungenEn[KEYS[art]])],
]);

/** Welche Bitte ist diese Nachricht (null = keine) */
export function anfrageArt(text: string): ChatAnfrageArt | null {
  const plain = text.replace(/\s+/g, " ").trim();
  return PATTERNS.find(([, rx]) => rx.test(plain))?.[0] ?? null;
}

const DAYS = 30;

/** Bitten an mich in den letzten 30 Tagen (1:1-Chats, nicht von mir, nicht erledigt), je Person und Art die neueste */
export function chatAnfragen(s: State, now = Date.now()): ChatAnfrage[] {
  const chats = new Set(s.channels.filter((c) => c.kind === "chat" && c.memberIds.includes(s.me) && c.memberIds.length === 2).map((c) => c.id));
  const handled = s.graph?.handledRequests ?? {};
  const out = new Map<string, ChatAnfrage>();
  for (const m of s.chat) {
    if (!chats.has(m.channelId) || m.authorId === s.me || m.deleted || m.parentId || handled[m.id]) continue;
    if (now - Date.parse(m.at) > DAYS * 86_400_000) continue;
    const art = anfrageArt(m.text);
    if (!art) continue;
    const key = `${art}:${m.authorId}`;
    if ((out.get(key)?.at ?? "") < m.at) out.set(key, { art, messageId: m.id, from: m.authorId, at: m.at });
  }
  return [...out.values()];
}
