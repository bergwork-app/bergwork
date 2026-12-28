// Feste Schnittstelle des Mail-Zerlegers (Spur Z). Spur V baut dagegen: erweitern ja, brechen nein.
// Änderungen, die brechen würden: ~/Workspace/mail-verlauf/schnittstelle-aenderungen.md
import type { Address, MailMessage, ID, ISO } from "../types";

export type Stil =
  | "outlook-de" | "outlook-en" | "outlook-andere"      // Desktop/Web/neues Outlook, Kopfblock Von:/Gesendet:/An:/Betreff:
  | "outlook-mobil"                                      // Outlook iOS/Android
  | "gmail" | "apple" | "android" | "thunderbird"
  | "gmx-webde" | "yahoo" | "lotus" | "exchange-alt"     // „-----Original Message-----“ u. ä.
  | "gt-zitat"                                           // „>“-Zeilen
  | "unbekannt";

export interface ZitatZeit {
  /** so wie im Zitat geschrieben */
  text: string;
  /** nur wenn sicher geparst; ohne Zeitzone als lokale Wanduhrzeit ohne Offset („2026-11-24T14:02“) */
  iso?: string;
  genau: "sekunde" | "minute" | "tag" | "unbekannt";
  zone: boolean;
}

export interface Teil {
  /** HTML-Ausschnitt aus der Quelle (unbereinigt – der Aufrufer bereinigt mit sanitizeMailHtml), fehlt bei Klartext */
  html?: string;
  /** Klartext dieses Teils */
  text: string;
}

export interface Eingebettet {
  art: "antwort" | "weiterleitung" | "anlage";           // anlage = als .eml/itemAttachment weitergeleitet
  stil: Stil;
  /** aus dem Zitatkopf; fehlende Felder bleiben leer, nichts wird geraten */
  kopf: { from?: Address; to: Address[]; cc: Address[]; date?: ZitatZeit; subject?: string };
  /** Kopfzeilen roh (Anzeige, wenn ein Feld nicht erkannt ist) */
  kopfRoh: string;
  /** Inhalt der eingebetteten Nachricht, selbst wieder zerlegt */
  inhalt: Zerlegung;
}

export interface Zerlegung {
  eigen: Teil;
  signatur?: Teil;
  /** lange Rechtshinweise am Ende des eigenen Teils */
  hinweis?: Teil;
  /** direkt eingebettete Nachricht (das Zitat bzw. das Weitergeleitete); null = nichts eingebettet */
  eingebettet: Eingebettet | null;
  /** worauf die Trennung beruht: Struktur-Marker (divRplyFwdMsg, gmail_quote, blockquote type=cite, moz-cite-prefix …),
   *  Textmuster oder nichts erkannt */
  basis: "struktur" | "muster" | "keine";
  /** Diagnose ohne Inhalte (für Protokoll/Statistik) */
  diag: { stile: Stil[]; tiefe: number; ms: number };
  /** Erweiterung: alle als Anlage (.eml) weitergeleiteten Nachrichten; die erste steht auch in `eingebettet`, wenn sonst nichts eingebettet ist */
  anlagen?: Eingebettet[];
}

export interface ZerlegeEingabe { html?: string; text?: string }

/** Verlauf eines Threads (chronologisch, älteste zuerst) */
export type VerlaufEintrag =
  | { art: "nachricht"; mail: MailMessage; z: Zerlegung }
  | { art: "zwischen"; e: Eingebettet; /** in welcher Nachricht zitiert (erste Fundstelle) */ aus: ID; zeit?: ISO;
      /** weitere Nachrichten, in denen dieselbe Zwischenmail zitiert ist */ auchIn: ID[] }
  | { art: "sprung"; richtung: "abzweig" | "herkunft"; nachThread: ID; nachMail: ID; /** nach welcher Karte (abzweig) */
      beiMail?: ID; grund: "kopf" | "zitat" };

/** Zuordnung einer eingebetteten Nachricht zu einer bekannten Nachricht */
export interface Treffer { mailId: ID; sicher: boolean; gruende: ("absender" | "zeit" | "betreff" | "text")[] }
