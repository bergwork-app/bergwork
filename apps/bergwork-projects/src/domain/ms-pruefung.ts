// Eine Prüfstelle für alles, woran berg:work bei Microsoft hängt (Rückmeldung 24.11.2026: zeigen, an welcher
// Microsoft-Einstellung etwas hängt, ohne die Oberfläche zu überladen, mit Knopf zum erneuten Prüfen).
// Stand und Plan (Übersicht, Orga-Diagramm): interne Notiz microsoft-abhaengigkeiten.
//
// Ergebnisse liegen lokal in `graph.msChecks` (je Gerät, nie in geteilten Dateien): ok, Zeitpunkt, HTTP-Status und
// Microsoft-Code. Ein Fehlschlag gilt nur MS_RECHECK_MS lang; danach prüft die betroffene Ansicht beim Öffnen neu
// (gedrosselt, features/voraussetzungen/NeuPruefen.tsx) und spätestens der nächste Abgleich (graph/map.ts) – gemerkte
// Fehlschläge stehen nie für immer da (0.1.21: Kalender „nicht freigegeben“, obwohl Outlook die Freigabe zeigte).
// Rein, damit testbar; die Live-Prüfungen stehen in graph/ms-pruefen.ts.

import type { ISO, State } from "./types";
import type { HinweisWer } from "../platform/hinweise";

/** Was geprüft wird; mit Argument (Adresse) je Kalender bzw. Postfach */
export type MsArt = "zugriff" | "firmenteam" | "ablage" | "postfach" | "kalender" | "planner";

export interface MsPruefung {
  ok: boolean;
  at: ISO;
  /** HTTP-Status der Antwort (0 = keine Antwort) */
  status?: number;
  /** Microsoft-Fehlercode (`ErrorAccessDenied` …) bzw. eigene Marke („scope“, „admin“, „lizenz“) */
  code?: string;
  /**
   * Kalender: was statt „Details“ freigegeben ist (aus Frei/Gebucht abgeleitet); `none` = auch Frei/Gebucht verweigert
   * (geprüft, nicht nur unbekannt – ein älteres „nur Frei/Gebucht“ bleibt dann nicht stehen)
   */
  teil?: "freeBusy" | "limited" | "none";
  /** keine Aussage möglich (Netz, Drosselung, Störung): zählt nicht als „fehlt“ */
  temp?: boolean;
}

/** Ein gemerkter Fehlschlag gilt so lange, danach wird neu geprüft */
export const MS_RECHECK_MS = 10 * 60_000;

// i18n-ignore-start (Kennungen)
export const msId = (art: MsArt, arg?: string): string => (arg ? `${art}:${arg.trim().toLowerCase()}` : art);
export const msArtOf = (id: string): MsArt => id.split(":")[0] as MsArt;
export const msArgOf = (id: string): string | undefined => (id.includes(":") ? id.slice(id.indexOf(":") + 1) : undefined);
// i18n-ignore-end

export const msPruefung = (s: State, id: string): MsPruefung | undefined => s.graph?.msChecks?.[id];

/**
 * Ergebnis merken. Eine Antwort ohne Aussage (`temp`) überschreibt kein Urteil; bei gleichem Fehlschlag bleibt die
 * genauere Ursache (`teil`) stehen, wenn der Abgleich nur „403“ weiß.
 */
export function setMsPruefung(s: State, id: string, r: MsPruefung): void {
  const cur = s.graph?.msChecks?.[id];
  if (r.temp && cur && !cur.temp) return;
  const next: MsPruefung = !r.ok && !r.teil && cur && !cur.ok && cur.teil && cur.status === r.status ? { ...r, teil: cur.teil } : r;
  // gleiches Ergebnis: Zeitpunkt nur alle 5 min nachziehen (der Abgleich prüft eingebundene Kalender bei jedem Lauf)
  const { at: _a, ...a } = cur ?? ({} as MsPruefung);
  const { at: _b, ...b } = next;
  if (cur && JSON.stringify(a) === JSON.stringify(b) && Date.parse(next.at) - Date.parse(cur.at) < 5 * 60_000) return;
  s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, msChecks: { ...(s.graph?.msChecks ?? {}), [id]: next } };
}

/** Muss neu geprüft werden: nie geprüft, keine Aussage, oder Fehlschlag älter als MS_RECHECK_MS */
export function faellig(r: MsPruefung | undefined, now = Date.now()): boolean {
  if (!r || r.temp) return true;
  return !r.ok && now - Date.parse(r.at) >= MS_RECHECK_MS;
}

/** Ursache in Büro-Sprache (Schlüssel `ms.grund.*`) */
export type MsGrund = "anmeldung" | "berechtigung" | "admin" | "lizenz" | "nichtFreigegeben" | "nurFreiGebucht" | "nurTitel" | "kontoFehlt" | "keinPostfach" | "keinVollzugriff" | "keinMitglied" | "keinZugriff" | "nichtGefunden" | "gedrosselt" | "stoerung" | "unbekannt";

const KONTO_FEHLT = /ErrorInvalidUser|Request_ResourceNotFound|ErrorMailRecipientNotFound|UserNotFound/i;
// ErrorGroupIsUsedInNonGroupURI: die Adresse ist eine Microsoft-365-Gruppe, kein Postfach einer Person
const KEIN_POSTFACH = /MailboxNotEnabledForRESTAPI|MailboxNotHostedInExchangeOnline|ErrorNonExistentMailbox|ResourceNotFound.*mailbox|ErrorGroupIsUsedInNonGroupURI/i;

// i18n-ignore-start (Ursachen-Kennungen, Texte in i18n/voraussetzungen.ts „ms.grund.*“)
/** Microsoft-Antwort → Ursache. Ein Fehlschlag wird nie als „nicht freigegeben“ gemeldet, wenn er etwas anderes ist */
export function msGrund(art: MsArt, r: MsPruefung): MsGrund | null {
  if (r.ok) return null;
  const code = r.code ?? "";
  const status = r.status ?? 0;
  // eigene Marken zuerst (ohne Anfrage an Microsoft festgestellt, daher ohne Status)
  if (code === "scope") return "berechtigung";
  if (code === "admin") return "admin";
  if (code === "lizenz") return "lizenz";
  if (r.temp || status === 0 || status >= 500) return status === 429 ? "gedrosselt" : "stoerung";
  if (status === 429) return "gedrosselt";
  if (status === 401 || /InvalidAuthenticationToken|signin/i.test(code)) return "anmeldung";
  // vor Frei/Gebucht: auch eine Gruppe antwortet dort, ist aber kein Kalender eines Kollegen
  if (KEIN_POSTFACH.test(code)) return "keinPostfach";
  if (r.teil === "freeBusy") return "nurFreiGebucht";
  if (r.teil === "limited") return "nurTitel";
  if (status === 404 && KONTO_FEHLT.test(code)) return "kontoFehlt";
  switch (art) {
    case "kalender":
      return status === 403 || status === 404 ? "nichtFreigegeben" : "unbekannt";
    case "postfach":
      return status === 403 ? "keinVollzugriff" : status === 404 || status === 400 ? "keinPostfach" : "unbekannt";
    case "firmenteam":
      return "keinMitglied";
    case "ablage":
    case "planner":
      return status === 403 ? "keinZugriff" : status === 404 ? "nichtGefunden" : "unbekannt";
    case "zugriff":
      return "berechtigung";
  }
}

// i18n-ignore-end

/**
 * Konto ohne Exchange-Postfach bzw. nicht (mehr) im Mandanten (Cloud-Admin u. ä.): hat keinen Kalender, berg:work bietet
 * ihn nicht zum Einbinden an (#203). Bekannt aus der Prüfstelle (Kalender-Prüfung bzw. Abgleich).
 */
export function ohnePostfach(s: State, email: string | undefined): boolean {
  const r = email ? msPruefung(s, msId("kalender", email)) : undefined;
  const g = r ? msGrund("kalender", r) : null;
  return g === "keinPostfach" || g === "kontoFehlt";
}

/** Wer es beheben kann */
export function msWer(art: MsArt, grund: MsGrund | null): HinweisWer {
  switch (grund) {
    case "anmeldung":
    case "berechtigung":
      return "du";
    case "admin":
    case "lizenz":
    case "keinPostfach":
    case "kontoFehlt":
      return "it";
    case "gedrosselt":
    case "stoerung":
      return "microsoft";
    default:
      break;
  }
  switch (art) {
    case "kalender":
      return "kollege";
    case "postfach":
      return "it";
    case "firmenteam":
    case "ablage":
    case "planner":
      return "teambesitzer";
    case "zugriff":
      return "du";
  }
}
