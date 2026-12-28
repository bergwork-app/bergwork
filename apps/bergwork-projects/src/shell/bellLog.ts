// Protokollzeilen der Glocke (#267, Rückmeldung 27.11.2026: nach dem Update kamen keine Benachrichtigungen mehr): was die Liste der
// Benachrichtigungen zählt (`Feed offen N`, features/notices/live.ts) und was die Glocke zuletzt gezeichnet hat
// (`gezeichnet: N`, shell/NoticesMenu.tsx, 2 s nach dem Zeichnen). Feed > 0, Glocke 0 → die Glocke hat nicht neu
// gezeichnet; beide 0 → die Liste ist leer (Startpunkt, Häkchen). Fehlt `gezeichnet` ganz, ist die Glocke nie geladen.
// Ohne Namen, nur Anzahlen, nur bei Änderung. Seit #278 mit Aufteilung nach Art – bleibt „Chat 0“, obwohl Nachrichten
// kamen, liegt es an Gelesen-Stand bzw. Haken, nicht am Abgleich (Gegenstück: `[meldung] Chat:` in notifyWatch.ts).

import { appLog } from "../platform/applog";
import type { FeedKind, MailTally } from "../domain/notices";

let feed: string | null = null;
let drawn: number | null = null;
let mails: string | null = null;
let mailsSync: string | undefined | null = null;

/** Zahl der offenen Einträge der Liste, je Art (bei jeder Neuberechnung, geschrieben nur bei Änderung) */
export function logFeedOpen(n: number, kinds?: Readonly<Record<FeedKind, number>>): void {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const line = `Feed offen ${n}${kinds ? ` (Kollegen ${kinds.ping}, Mail ${kinds.mail}, Chat ${kinds.chat}, unsicher ${kinds.unsure}, nicht gesendet ${kinds.unsent})` : ""}`;
  if (line === feed) return;
  feed = line;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "glocke", line);
}

/** Zahl an der Glocke, wie gezeichnet (nur bei Änderung) */
export function logBellDrawn(n: number): void {
  if (n === drawn) return;
  drawn = n;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "glocke", `gezeichnet: ${n}`);
}

/**
 * Mails in der Glocke (#285): je Abgleich (`sync` = Zeit des letzten Abgleichs) bzw. bei Änderung eine Zeile – geprüft,
 * gemeldet, als Kopie zusammengefasst, ausgeschlossen und warum. Nur Anzahlen.
 */
export function logMailTally(t: MailTally, sync: string | undefined): void {
  const k = t.skipped;
  const out = k.mailbox + k.folder + k.before + k.own + k.done + k.acked + k.read;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const line = `Mails: geprüft ${t.checked}, gemeldet ${t.shown}, als Kopie zusammengefasst ${t.copies}, ausgeschlossen ${out} (Postfach ${k.mailbox}, Ordner ${k.folder}, vor Start ${k.before}, eigene ${k.own}, gelesen ${k.read}, erledigt ${k.done}, abgehakt ${k.acked})`;
  if (line === mails && sync === mailsSync) return;
  mails = line;
  mailsSync = sync;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "glocke", line);
}

/** nur Tests: gemerkte Werte vergessen */
export function resetBellLog(): void {
  feed = null;
  drawn = null;
  mails = null;
  mailsSync = null;
}
