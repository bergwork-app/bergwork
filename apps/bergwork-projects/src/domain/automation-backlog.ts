// Auslöser, die nichts verlieren (Rückmeldung 21.11.2026: Auslöser müssen Verpasstes nachholen, auch viele Mails nach
// langer Abwesenheit). Reines Modell; Ausführung in features/automations/catchup.ts und engine.ts.
//
// - Mail eingegangen: dauerhafter Cursor je Automation und Postfach (`since` + die Mails genau auf dieser Zeit). Das
//   Nachholen liest direkt aus Microsoft 365 (nicht aus dem Abgleichsfenster) – ohne Zeitgrenze, in Reihenfolge, in
//   Stapeln. Jede Mail wird genau einmal ausgeführt: Marke an der Mail in Microsoft 365 (marks.ts), das erste Gerät
//   gewinnt. Nach Absturz/Neustart geht es am Cursor weiter; schon markierte Mails werden übersprungen.
// - Lawinenschutz: sind mehr als SCHWELLE Mails nachzuholen, wartet der Cursor auf eine Entscheidung (alle / ab Datum
//   / überspringen) – mit Vorschau, nie still verworfen; die Entscheidung steht im Protokoll.
// - Ereignisse aus eigenen Änderungen (Projekt angelegt, Aufgabe, Datei): dauerhafte Warteschlange im Zustand, auch
//   nach einem Absturz abgearbeitet; erledigte Schlüssel verhindern Doppelte.

import type { ID, ISO, State } from "./types";

/** Ab so vielen nachzuholenden Ereignissen fragt die App, bevor sie läuft */
export const AVALANCHE = 50;
/** Beim Zählen höchstens so viele (darüber „mehr als …“) */
export const COUNT_LIMIT = 5000;
const MAX_DONE = 5000;

export type CursorStatus = "idle" | "counting" | "running" | "waiting" | "error";

export interface CatchUpDecision {
  how: "all" | "from" | "skip";
  /** „ab Datum“ bzw. bei „überspringen“ die neueste übersprungene Mail */
  from?: ISO;
  at: ISO;
  by: ID;
  /** wie viele es zur Entscheidung waren */
  count: number;
}

export interface MailCursor {
  automationId: ID;
  mailboxId: ID;
  /** Mails mit Eingang ab hier sind noch zu prüfen (einschließlich) */
  since: ISO;
  /** Graph-IDs der Mails genau auf `since`, die schon erledigt sind */
  boundary: string[];
  status: CursorStatus;
  /** Fortschritt des laufenden Nachholens */
  progress?: { done: number; total: number; more?: boolean };
  /** wartet auf Entscheidung (Lawinenschutz) */
  preview?: { count: number; more: boolean; oldest: ISO; newest: ISO; subjects: string[] };
  /** bis zu dieser Eingangszeit freigegeben (Entscheidung „alle“ bzw. „ab Datum“) */
  allowedUntil?: ISO;
  decisions?: CatchUpDecision[];
  error?: string;
  /** von Hand angehalten (⚡-Menü) – läuft erst nach „Fortsetzen“ weiter */
  paused?: boolean;
  /**
   * Bauart: 2 = „zugeordnet“ zählt nur Mails in Projekt-Gesprächen und beginnt ab dem Update (#241); ältere Cursor
   * werden beim nächsten Durchgang einmal auf „ab jetzt“ begrenzt
   */
  v?: 2;
  /**
   * „zugeordnet“: eben eingegangen, Gespräch (noch) ohne Projekt – die Zuordnung kann mit dem nächsten Abgleich kommen
   * (Projektdaten eines Kollegen, neue Outlook-Konversation); bis zu 30 min noch einmal geprüft
   */
  late?: { id: string; at: ISO; conv?: string }[];
  updatedAt: ISO;
}

export interface QueuedEvent {
  /** Ereignis + Objekt + Automation – gleiche Schlüssel laufen nur einmal */
  key: string;
  automationId: ID;
  trigger: string;
  target: { kind: "project" | "mail" | "file" | "task"; id: ID };
  at: ISO;
  depth: number;
  tries?: number;
  /** Nicht vor diesem Zeitpunkt (Mail unter ihrer Outlook-ID gerade nicht da, #293) */
  retryAt?: ISO;
  /** Sperre über Geräte hinweg (Datei aus dem Explorer, die OneDrive auf jeden Rechner bringt) */
  lock?: string;
  /** Wann es geschah, wenn es erst später bemerkt wurde (Prüfung auf Änderungen anderer); fehlt = `at` */
  von?: ISO;
  /** Entscheidung „alle nachholen“ ist gefallen: nicht noch einmal zurückhalten */
  frei?: true;
  /** Zurückgehalten bis zur Entscheidung (Lawinenschutz „Datei dazu“ nach Neustart/Urlaub): Gruppe */
  held?: string;
}

export const cursorKey = (automationId: ID, mailboxId: ID) => `${automationId}|${mailboxId}`;

/**
 * Zweiter Cursor je Postfach für „Gesendete Elemente“ (#195): `mailboxId` des Cursors ist dann `<postfach>#sent`. Alle
 * Cursor-Funktionen nehmen diese ID wie eine Postfach-ID; `laneOf` trennt sie wieder (Anzeige, Quelle).
 */
const SENT = "#sent";
export const sentLane = (mailboxId: ID): ID => `${mailboxId}${SENT}`;
export const laneOf = (cursorMailboxId: ID): { mailboxId: ID; sent: boolean } => (cursorMailboxId.endsWith(SENT) ? { mailboxId: cursorMailboxId.slice(0, -SENT.length), sent: true } : { mailboxId: cursorMailboxId, sent: false });
export const eventKey = (automationId: ID, trigger: string, id: ID) => `${automationId}|${trigger}|${id}`;

export function cursorOf(s: State, automationId: ID, mailboxId: ID): MailCursor | undefined {
  return s.automationCursors?.[cursorKey(automationId, mailboxId)];
}

/** Cursor anlegen: neue Automation fängt bei ihrem Start an (nichts Altes ungefragt) */
export function ensureCursor(s: State, automationId: ID, mailboxId: ID, start: ISO, now = new Date()): MailCursor {
  s.automationCursors ??= {};
  const key = cursorKey(automationId, mailboxId);
  return (s.automationCursors[key] ??= { automationId, mailboxId, since: start, boundary: [], status: "idle", updatedAt: now.toISOString() });
}

export function patchCursor(s: State, automationId: ID, mailboxId: ID, patch: Partial<MailCursor>, now = new Date()) {
  const c = s.automationCursors?.[cursorKey(automationId, mailboxId)];
  if (!c) return;
  Object.assign(c, patch, { updatedAt: now.toISOString() });
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (c as unknown as Record<string, unknown>)[k];
}

/** Eine Mail ist erledigt (ausgeführt, schon markiert oder übersprungen): Cursor rückt vor */
export function advanceCursor(s: State, automationId: ID, mailboxId: ID, mail: { id: string; at: ISO }, now = new Date()) {
  const c = s.automationCursors?.[cursorKey(automationId, mailboxId)];
  if (!c) return;
  if (mail.at > c.since) {
    c.since = mail.at;
    c.boundary = [mail.id];
  } else if (mail.at === c.since && !c.boundary.includes(mail.id)) c.boundary.push(mail.id);
  if (c.progress) c.progress = { ...c.progress, done: c.progress.done + 1 };
  c.updatedAt = now.toISOString();
}

/** Noch zu prüfen? (vor `since` = erledigt, auf `since` nur, wenn nicht in `boundary`) */
export const isPending = (c: Pick<MailCursor, "since" | "boundary">, mail: { id: string; at: ISO }) => mail.at > c.since || (mail.at === c.since && !c.boundary.includes(mail.id));

/** Entscheidung zum Lawinenschutz; „überspringen“ rückt den Cursor hinter die neueste wartende Mail */
export function decideCatchUp(s: State, automationId: ID, mailboxId: ID, how: CatchUpDecision["how"], from: ISO | undefined, now = new Date()) {
  const c = s.automationCursors?.[cursorKey(automationId, mailboxId)];
  if (!c?.preview) return;
  const decision: CatchUpDecision = { how, at: now.toISOString(), by: s.me, count: c.preview.count, ...(how === "from" && from ? { from } : how === "skip" ? { from: c.preview.newest } : {}) };
  c.decisions = [...(c.decisions ?? []), decision].slice(-20);
  if (how === "skip") {
    // bewusst übersprungen: hinter die neueste (nicht still – steht in decisions und im Protokoll)
    c.since = new Date(Date.parse(c.preview.newest) + 1).toISOString();
    c.boundary = [];
    delete c.allowedUntil;
  } else {
    if (how === "from" && from && from > c.since) {
      c.since = from;
      c.boundary = [];
    }
    c.allowedUntil = c.preview.newest;
  }
  delete c.preview;
  c.status = "idle";
  c.updatedAt = now.toISOString();
}

// ---------------------------------------------------------------- Warteschlange eigener Ereignisse

export function enqueueEvents(s: State, events: QueuedEvent[]) {
  const done = new Set(s.automationDone ?? []);
  const queue = (s.automationQueue ??= []);
  const have = new Set(queue.map((q) => q.key));
  for (const e of events) if (!done.has(e.key) && !have.has(e.key)) (queue.push(e), have.add(e.key));
}

/** Erledigt (auch gescheitert – der Lauf steht im Protokoll und lässt sich dort wiederholen) */
/** Abstand und Höchstzahl der Wiederholungen, wenn die Mail unter ihrer Outlook-ID gerade nicht da ist (ungemessen) */
export const GONE_RETRY_MS = 60_000;
export const GONE_TRIES = 5;

/**
 * Nicht gelaufen, weil die Mail unter ihrer Outlook-ID nicht da war (#293): später erneut statt „erledigt“. Nach
 * `GONE_TRIES` aus der Warteschlange – ohne Eintrag als erledigt. Liefert, ob er wiederkommt.
 */
export function retryLater(s: State, key: string, now: Date): boolean {
  const q = (s.automationQueue ?? []).find((x) => x.key === key);
  endInflight(s, key);
  if (!q) return false;
  q.tries = (q.tries ?? 0) + 1;
  if (q.tries > GONE_TRIES) {
    s.automationQueue = (s.automationQueue ?? []).filter((x) => x.key !== key);
    return false;
  }
  q.retryAt = new Date(now.getTime() + GONE_RETRY_MS).toISOString();
  return true;
}

/** Von vor dem Wiederherstellen eines älteren Stands (#402): ob dafür schon etwas hinausging, weiß dieser Stand nicht */
export const vorWiederherstellung = (s: Pick<State, "wiederhergestellt">, at: ISO): boolean => !!s.wiederhergestellt && at <= s.wiederhergestellt;

/** Jetzt dran (nicht zurückgehalten, keine Wartezeit offen) */
export const dueNow = (q: QueuedEvent, now: Date) => !q.held && (!q.retryAt || Date.parse(q.retryAt) <= now.getTime());

export function finishEvent(s: State, key: string) {
  s.automationQueue = (s.automationQueue ?? []).filter((q) => q.key !== key);
  markDone(s, key);
  endInflight(s, key);
}

// ------------------------------------------------ Begonnene Läufe (Absturzschutz)
//
// Ein Lauf für ein Ereignis (Warteschlange, Nachholen) bekommt vor dem Start eine Lauf-ID, die sofort gespeichert wird.
// Wird er erledigt, fällt die Marke in derselben Änderung wie die Buchhaltung (Ereignis erledigt bzw. Cursor weiter).
// Steht sie nach einem Neustart noch da, war der Lauf unterbrochen: Lauf schon im Protokoll → nur die Buchhaltung
// fehlte; sonst prüfend wiederholen (Dateien/Ordner übernehmen statt „(2)“) oder nachfragen.

export interface InflightRun {
  runId: ID;
  automationId: ID;
  at: ISO;
}

/** Marken, die so lange stehen, gehören zu nichts mehr (Automation gelöscht, Nachholen übersprungen) */
const INFLIGHT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export function beginInflight(s: State, key: string, run: InflightRun) {
  const all = (s.automationInflight ??= {});
  const cut = new Date(new Date(run.at).getTime() - INFLIGHT_MAX_AGE_MS).toISOString();
  for (const [k, v] of Object.entries(all)) if (v.at < cut) delete all[k];
  all[key] = run;
}

export function endInflight(s: State, key: string) {
  if (!s.automationInflight?.[key]) return;
  delete s.automationInflight[key];
  if (!Object.keys(s.automationInflight).length) delete s.automationInflight;
}

export const inflightOf = (s: State, key: string): InflightRun | undefined => s.automationInflight?.[key];

/** Marke eines Laufs beim Nachholen „Mail eingegangen“ (fällt mit dem Cursor) */
export const catchUpKey = (automationId: ID, mailId: ID) => `${automationId}|catchup|${mailId}`;

export function markDone(s: State, key: string) {
  const done = (s.automationDone ??= []);
  if (!done.includes(key)) done.push(key);
  if (done.length > MAX_DONE) done.splice(0, done.length - MAX_DONE);
}

export const isDone = (s: State, key: string) => (s.automationDone ?? []).includes(key);

/** Zurückgehaltene Gruppen (je Automation und Nachhol-Moment) mit Zahl und Beispielen */
export function heldGroups(s: State): { group: string; automationId: ID; count: number; at: ISO; targets: ID[] }[] {
  const out = new Map<string, { group: string; automationId: ID; count: number; at: ISO; targets: ID[] }>();
  for (const q of s.automationQueue ?? []) {
    if (!q.held) continue;
    const g = out.get(q.held) ?? { group: q.held, automationId: q.automationId, count: 0, at: q.at, targets: [] };
    g.count++;
    g.targets.push(q.target.id);
    out.set(q.held, g);
  }
  return [...out.values()];
}

/** Entscheidung: alle nachholen (freigeben) oder überspringen (als erledigt merken, nie wieder angeboten) */
export function decideHeld(s: State, group: string, how: "all" | "skip") {
  const queue = s.automationQueue ?? [];
  if (how === "all") {
    for (const q of queue)
      if (q.held === group) {
        delete q.held;
        q.frei = true;
      }
    return;
  }
  const keys = queue.filter((q) => q.held === group).map((q) => q.key);
  s.automationQueue = queue.filter((q) => q.held !== group);
  for (const k of keys) markDone(s, k);
}
