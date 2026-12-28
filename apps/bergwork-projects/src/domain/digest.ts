// Auszug für den Start (docs/PERFORMANCE.md, „Phase D3“). Große Stände parsen Mails und Tätigkeiten erst bei Bedarf
// (platform/sections.ts); die erste Ansicht braucht aber Gruppe und offene Zahl je Projekt, Eingang-Zahlen, die Zahl am
// Reiter Mail, die laufende Tätigkeit und die erfasste Zeit je Aufgabe. Diese Werte werden mit jedem Speichern genau
// für den gespeicherten Stand mitgeschrieben (Schnappschuss ganz, Journal nur Änderungen) und gelten, solange ihr
// Bereich im geladenen Zustand noch nicht geparst ist. Danach rechnen die Selektoren selbst – mit denselben Ergebnissen.

import type { State } from "./types";
import { currentAppVersion } from "./doc-format";

/** Erhöhen, wenn sich die Bedeutung eines Werts ändert (alte Auszüge gelten dann nicht) */
// 0.1.17 ohne Erhöhung: Termin-Werte gelten nur mit `eventsUntil` (ältere Auszüge haben keinen – nur sie fallen weg)
export const DIGEST_VERSION = 10; // 10: 0.1.15 (7 abgehakte Mails nicht unsortiert, 8 Mail-Vorschau, 10 Absender info@ im eigenen Postfach offen)

export type Digest = Record<string, unknown>;

/**
 * Gilt nur mit derselben Bedeutung (`v`) und derselben App-Fassung (`app`): eine geänderte Zählregel ohne erhöhte
 * `DIGEST_VERSION` zeigt nach dem Update keine alten Zahlen (Wahrheitsquellen-Plan Schritt 12, Karte #30). Kostet
 * einmal je Update einen langsameren ersten Start (die Selektoren rechnen selbst).
 */
export const digestFits = (d: Digest | null | undefined): d is Digest => !!d && d.v === DIGEST_VERSION && (d.app ?? "") === currentAppVersion();

/** Kopf eines neuen Auszugs */
export const digestHead = (): Digest => ({ v: DIGEST_VERSION, app: currentAppVersion() });

/** Bereich, aus dem ein Wert abgeleitet ist */
export type DigestSource = "mails" | "activities" | "events" | "files";

let boot: { state: object; values: Digest; pending: (key: DigestSource) => boolean } | null = null;

/** Auszug des geladenen Zustands; `pending(bereich)` = noch nicht geparst */
export function setBootDigest(state: object, values: Digest | null | undefined, pending: (key: DigestSource) => boolean) {
  boot = digestFits(values) ? { state, values, pending } : null;
}

/** Wert aus dem Auszug (nur für den geladenen Zustand, solange sein Bereich aussteht), sonst undefined */
export function fromDigest<T>(s: State, key: string, source: DigestSource = "mails"): T | undefined {
  if (!boot || boot.state !== s || !boot.pending(source)) return undefined;
  // Termin-Werte hängen an der Uhr: nach ihrem Ablauf (Ende eines gezählten Termins, spätestens Mitternacht des
  // Speichertags) gelten sie nicht mehr – dann rechnen die Selektoren aus den Terminen selbst
  if (source === "events") {
    const until = boot.values[digestKey.eventsUntil];
    if (typeof until !== "number" || Date.now() >= until) return undefined;
  }
  return boot.values[key] as T | undefined;
}

export const digestKey = {
  personalGroup: (projectId: string) => `pg|${projectId}`,
  /** Aufgaben-/Mail-Teil der Offen-Zahl (`openBaseOf`) */
  openCount: (projectId: string, scope: string) => `oc|${scope}|${projectId}`,
  /** Termine in der Offen-Zahl (Anzahl) */
  openEvents: (projectId: string, scope: string) => `oe|${scope}|${projectId}`,
  /** eigene Termine eines Projekts für „Meine“: "ahead" (kommender) | "past" (nur vergangene) | "none" */
  myEvents: (projectId: string) => `me|${projectId}`,
  /** Gruppe unter „Alle“ aus Aufgaben und Mails (`circleGroupBase`) */
  allGroup: (projectId: string) => `ag|${projectId}`,
  /** Termine unter „Alle“ (`circleEventsState`) */
  allEvents: (projectId: string) => `ae|${projectId}`,
  /** Termin-Werte gelten bis (ms): nächste Änderung durch die Uhr, spätestens Mitternacht (`nextEventCountChange`) */
  eventsUntil: "ev<",
  unsorted: (mailboxId: string) => `um|${mailboxId}`,
  /** offene Downloads der Person (domain/downloads.ts); fehlt = aus der Dateiliste rechnen */
  downloads: (userId: string) => `dl|${userId}`,
  mailTab: (scope: string, projectId: string | null) => `mt|${scope}|${projectId ?? ""}`,
  /** laufende Tätigkeit des Benutzers: `{ a: Tätigkeit | null }` */
  openActivity: (userId: string) => `oa|${userId}`,
  /** erfasste Zeit einer Aufgabe: `[ms abgeschlossener Tätigkeiten, Beginn laufender …]`; fehlt = keine */
  taskTime: (taskId: string) => `tt|${taskId}`,
  /** Aufgaben mit erfasster Zeit stehen im Auszug (sonst ist „fehlt“ nicht „keine“) */
  taskTimes: "tt*",
};
