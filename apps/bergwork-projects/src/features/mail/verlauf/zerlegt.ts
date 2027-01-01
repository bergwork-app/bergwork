// Zerlegung für den Verlauf: Aufbau (Zwischenmails, Hops, Betreff) aus dem Klartext bzw. dem in berg:work geschriebenen
// HTML – das ist sofort da. Die Anzeige einer offenen Karte wechselt auf das HTML aus Outlook, sobald es geladen ist
// (features/mail/mailContent.ts). Beides je Nachricht und Inhaltsstand nur einmal (KONZEPT 13).

import { useMemo } from "react";
import type { ID, MailMessage, State } from "../../../domain/types";
import { conversationThread, isTrash } from "../../../domain/mail-actions";
import { showsCopy } from "../../../domain/mail-share";
import { baueVerlauf, kette, ordneZu, zerlege, zerlegeMail, type Eingebettet, type VerlaufEintrag, type Zerlegung } from "../../../domain/mail-zerleger";
import { eintragKey, leereZaehlung, sichtbareEintraege, zaehle, zerlegerZeile } from "./logic";
import { appLog, kurz } from "../../../platform/applog";

const html = new Map<string, { len: number; head: string; z: Zerlegung }>();
const HTML_MAX = 400;

/** Zerlegung mit dem HTML aus Outlook (gemerkt je Nachricht und Inhalt); ohne HTML die des Klartexts */
export function zerlegtHtml(m: MailMessage, content: string | undefined): Zerlegung {
  if (!content) return zerlegeMail(m);
  const head = content.slice(0, 64);
  const hit = html.get(m.id);
  if (hit && hit.len === content.length && hit.head === head) return hit.z;
  const z = zerlege({ html: content, text: m.body });
  if (html.size > HTML_MAX) html.delete(html.keys().next().value!);
  html.set(m.id, { len: content.length, head, z });
  return z;
}

let alleCache: { mails: State["mails"]; boxes: string; list: MailMessage[] } | null = null;

/** Alle sichtbaren Nachrichten der Ansicht (für Hops: nur Threads, die man selbst sehen darf) */
export function sichtbare(s: State, boxes: readonly ID[]): MailMessage[] {
  const key = boxes.join("|");
  if (alleCache && alleCache.mails === s.mails && alleCache.boxes === key) return alleCache.list;
  const list = s.mails.filter((m) => !m.isDraft && !isTrash(m) && boxes.includes(m.mailboxId) && showsCopy(s, m));
  alleCache = { mails: s.mails, boxes: key, list };
  return list;
}

/** Verlauf eines Threads (älteste zuerst) mit Zwischenmails und Hops */
export function verlaufVon(s: State, convId: ID, boxes: readonly ID[], inTrash = false): { thread: MailMessage[]; eintraege: VerlaufEintrag[] } {
  const thread = conversationThread(s, convId, [...boxes], inTrash);
  const started = performance.now();
  // nie leere Zwischenmails als Karte (logic.ts alsKarte): sie bleiben im Zitat ihrer Nachricht
  const roh = baueVerlauf(thread, sichtbare(s, boxes), zerlegeMail);
  const eintraege = sichtbareEintraege(roh);
  // Protokoll-Lücke (Bild 05b, 27.11.): dass der Kern leere Zwischenmails liefert, stand nirgends – jetzt als Zählung
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (roh.length !== eintraege.length) appLog("warn", "zerleger", `${roh.length - eintraege.length} empty intermediate mail(s) kept in the quote (${thread.length} messages)`);
  const ms = performance.now() - started;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (ms > 50) appLog("info", "mail", `Verlauf aufgebaut: ${thread.length} Nachrichten, ${eintraege.length} Einträge in ${Math.round(ms)} ms`);
  protokolliere(roh);
  meldeAndereUnterhaltung(convId, eintraege, thread.length);
  return { thread, eintraege };
}

// Protokoll-Lücke #277: dass eine Karte aus einer anderen Unterhaltung stammt (Microsoft vergab der Antwort eine eigene
// conversationId), stand nirgends – je Thread einmal je Sitzung, nur Zahlen und gekürzte IDs
const gemeldet = new Set<string>();
function meldeAndereUnterhaltung(convId: ID, eintraege: readonly VerlaufEintrag[], n: number) {
  const andere = eintraege.filter((e) => e.art === "nachricht" && e.mail.conversationId !== convId).length;
  if (!andere || gemeldet.has(convId) || gemeldet.size > 500) return;
  gemeldet.add(convId);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "zerleger", `thread ${kurz(convId)}: ${andere} answered message(s) from another conversation shown as card (${n} messages in thread)`);
}

// Erkennungsquote im Protokoll (Florian: Protokoll-Lücken mitloggen): je Sitzung gesammelt, höchstens alle 10 Minuten
// eine Zeile – nur Zählungen je Basis und Stil, nie Namen, Adressen, Betreffe oder Texte (logic.ts zerlegerZeile)
const ZEILE_ALLE_MS = 10 * 60_000;
const zaehlung = leereZaehlung();
const gezaehlt = new Set<string>();
let ersteDaten = 0;
let letzteZeile = 0;
function protokolliere(roh: readonly VerlaufEintrag[]) {
  zaehle(zaehlung, roh, gezaehlt);
  const now = Date.now();
  if (!ersteDaten) ersteDaten = now;
  const faellig = letzteZeile ? now - letzteZeile >= ZEILE_ALLE_MS : zaehlung.n >= 20 || now - ersteDaten >= ZEILE_ALLE_MS;
  if (!faellig || !zaehlung.n) return;
  letzteZeile = now;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "zerleger", zerlegerZeile(zaehlung));
}

/** Hook: Verlauf des offenen Threads, neu nur bei geänderten Mails */
export function useVerlauf(s: State, convId: ID | null, boxes: readonly ID[], inTrash = false) {
  return useMemo(() => (convId ? verlaufVon(s, convId, boxes, inTrash) : { thread: [], eintraege: [] }), [s.mails, convId, boxes.join("|"), inTrash]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Eintrag im Verlauf zu einer eingebetteten Nachricht: eine Karte (Zuordnung des Zerlegers) oder eine Zwischenmail mit
 * gleichem Absender und gleicher Zitatzeit. Liefert den Schlüssel des Eintrags (Sprungziel von „↑“), sonst null.
 */
export function eintragFinder(eintraege: readonly VerlaufEintrag[], thread: readonly MailMessage[]): (e: Eingebettet, aus: ID) => string | null {
  const zwischen = new Map<string, string>();
  eintraege.forEach((x, i) => {
    if (x.art !== "zwischen") return;
    zwischen.set(`${x.e.kopf.from?.email?.toLowerCase() ?? x.e.kopf.from?.name ?? ""}|${x.e.kopf.date?.text ?? ""}`, eintragKey(x, i));
  });
  const shown = new Set(eintraege.filter((x) => x.art === "nachricht").map((x) => (x as { mail: MailMessage }).mail.id));
  return (e, aus) => {
    const hit = ordneZu(e, thread.filter((m) => m.id !== aus && shown.has(m.id)), zerlegeMail);
    if (hit) return hit.mailId;
    return zwischen.get(`${e.kopf.from?.email?.toLowerCase() ?? e.kopf.from?.name ?? ""}|${e.kopf.date?.text ?? ""}`) ?? null;
  };
}

const kopfSchluessel = (x: Eingebettet) => `${x.kopf.from?.email?.toLowerCase() || x.kopf.from?.name || ""}|${(x.kopf.date?.text ?? "").replace(/\s+/g, " ").trim()}`;

/**
 * Dieselbe eingebettete Nachricht in der Zerlegung des HTML der zitierenden Nachricht (gleicher Absender, gleiche
 * Zitatzeit): dort stehen ihre Formatierung und eingebetteten Bilder, im Text aus dem Abgleich nicht (#279).
 */
export function gleicheEingebettete(e: Eingebettet, z: Zerlegung): Eingebettet | null {
  const key = kopfSchluessel(e);
  return kette(z).find((x) => kopfSchluessel(x) === key) ?? null;
}
