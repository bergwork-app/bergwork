// Outlook-Kalenderfunktionen, die man jeden Monat braucht: Serientermine (Vorkommen, Ausnahmen, einzeln
// verschieben), Teilnehmerverfügbarkeit mit Vorschlag der nächsten freien Zeit, Besprechungsräume.

import type { CalendarEvent, ID, Recurrence, State } from "./types";
import { uid } from "./id";
import { addDays, dayKey, fromDayKey, startOfDay, fmtDateLong, fmtDateShort, weekdayLong } from "./dates";
import { expandEvent, occurrenceId, parseOccurrence } from "./recurrence";
import { t as tr } from "../i18n";
import { scheduleOf } from "./regional";
import { eventIndex, isCommitted } from "./indexes";
import { findIn, rawItems, where } from "./draft";
import { unlinkCopy } from "./event-copy";

// Serien-Vorkommen (Muster, Aufklappen, aktuelles Vorkommen) liegen in domain/recurrence.ts – klein, im Startpfad
export { expandEvent, occurrenceId, parseOccurrence };

/** Termin per ID (Index je Version der Terminliste, sonst suchen) */
const findEvent = (s: State, id: ID) => (eventIndex(s) ? eventIndex(s)!.get(id) : findIn(s.events, (e) => e.id === id));

const ms = (iso: string) => new Date(iso).getTime();

// ---------------------------------------------------------------- Serien

/** Aufgeklappte Vorkommen je übernommener Terminliste (Kalender fragt je Block mehrmals, Unternehmen: Hunderte) */
const occurrences = new WeakMap<readonly CalendarEvent[], Map<ID, CalendarEvent | undefined>>();

/** Termin oder Vorkommen per ID */
export function eventById(s: State, id: ID | null | undefined): CalendarEvent | undefined {
  if (!id) return undefined;
  const direct = findEvent(s, id);
  if (direct) return direct;
  const occ = parseOccurrence(id);
  if (!occ) return undefined;
  const cache = isCommitted(s.events) ? occurrences.get(s.events) ?? occurrences.set(s.events, new Map()).get(s.events)! : null;
  if (cache?.has(id)) return cache.get(id);
  const master = findEvent(s, occ.masterId);
  const day = fromDayKey(occ.day);
  const out = master?.recurrence ? expandEvent(master, day, addDays(day, 1)).find((x) => x.id === id) : undefined;
  cache?.set(id, out);
  return out;
}

/** Stammtermin einer Serie (für Vorkommen und gelöste Einzeltermine) */
export function seriesMaster(s: State, id: ID): CalendarEvent | undefined {
  const occ = parseOccurrence(id);
  if (occ) return findEvent(s, occ.masterId);
  const e = findEvent(s, id);
  if (e?.recurrence) return e;
  return e?.seriesId ? findEvent(s, e.seriesId) : undefined;
}

/** Auch ein gelöstes Vorkommen kann noch das Muster seines Stammtermins ändern. */
export function eventAccess(s: State, ev: CalendarEvent) {
  const master = seriesMaster(s, ev.id);
  const readOnly = !!(ev.readOnly || master?.readOnly);
  const guest = ev.isOrganizer === false || master?.isOrganizer === false;
  return { master, readOnly, guest, canRespond: !readOnly && ev.isOrganizer !== true };
}

export function setRecurrence(s: State, id: ID, r: Recurrence | undefined) {
  const master = seriesMaster(s, id) ?? findIn(s.events, (e) => e.id === id);
  if (!master) return;
  if (r) master.recurrence = { ...r, exceptions: master.recurrence?.exceptions };
  else delete master.recurrence;
}

/** Ein Vorkommen aus der Serie entfernen (Outlook: „Dieses Vorkommen löschen“) */
export function deleteOccurrence(s: State, id: ID): boolean {
  const occ = parseOccurrence(id);
  const master = occ && findIn(s.events, (e) => e.id === occ.masterId);
  if (!occ || !master?.recurrence) return false;
  master.recurrence.exceptions = Array.from(new Set([...(master.recurrence.exceptions ?? []), occ.day])).sort();
  return true;
}

/**
 * Ändert „Ganze Serie“ hier Zeit, Dauer oder Ganztägig, und hat die Serie einzeln geänderte Termine? Exchange setzt diese
 * dann zurück (gelöste Einzeltermine, Ausnahmen; ob auch gelöschte Vorkommen wiederkommen, ist nicht belegt, sie zählen
 * mit). Dann fragt die App vorher (features/calendar/commands.ts `serieAendern`, #424).
 */
export function serienZeitSetztZurueck(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">>): boolean {
  if (!("start" in patch) && !("end" in patch) && !("allDay" in patch)) return false;
  const master = parseOccurrence(id) ? seriesMaster(s, id) : findEvent(s, id);
  if (!master?.recurrence) return false;
  return !!master.recurrence.exceptions?.length || s.events.some((e) => e.seriesId === master.id);
}

/** Ein Vorkommen als eigenen Termin lösen (z. B. diese Woche eine Stunde später). Gibt die neue ID zurück. */
export function detachOccurrence(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">> = {}): ID | undefined {
  const occ = eventById(s, id);
  if (!occ || !deleteOccurrence(s, id)) return undefined;
  const single: CalendarEvent = unlinkCopy({ ...structuredClone(occ), ...patch, id: uid("ev") });
  // Erinnerung „Keine“ heißt leer (#424 Fund 6)
  if (single.reminderMin !== undefined && single.reminderMin < 0) delete single.reminderMin;
  delete single.recurrence;
  s.events.push(single);
  return single.id;
}

export const RECURRENCE_OPTIONS: { value: Recurrence["freq"] | "none"; label: string }[] = [
  { value: "none", get label() { return tr("calendar.doesnTRepeat"); } },
  { value: "daily", get label() { return tr("common.daily"); } },
  { value: "weekdays", get label() { return tr("calendar.everyWeekdayMonFri"); } },
  { value: "weekly", get label() { return tr("common.weekly"); } },
  { value: "monthly", get label() { return tr("common.monthly"); } },
  { value: "yearly", get label() { return tr("common.yearly"); } },
];

/** „Jede Woche am Montag“, „Alle 2 Wochen am Montag bis 31.12.2026“ … */
export function describeRecurrence(r: Recurrence, start: string | Date): string {
  const d = new Date(start);
  const n = Math.max(1, r.interval || 1);
  let text: string;
  switch (r.freq) {
    case "daily":
      text = n === 1 ? tr("common.daily") : tr("calendar.everyDays", { count: n });
      break;
    case "weekdays":
      text = tr("calendar.everyWeekday");
      break;
    case "weekly": {
      const day = r.days?.length ? [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => weekdayLong(addDays(d, x - d.getDay()))).join(", ") : weekdayLong(d);
      text = n === 1 ? tr("calendar.everyWeekOn", { day }) : tr("calendar.everyWeeksOn", { count: n, day });
      break;
    }
    case "monthly":
      if (r.nth) {
        text = tr("calendar.everyMonthOnNth", { nth: r.nth.index === -1 ? tr("calendar.nthLast") : `${r.nth.index}.`, day: weekdayLong(addDays(d, r.nth.weekday - d.getDay())) });
        break;
      }
      text = n === 1 ? tr("calendar.everyMonthOn", { day: d.getDate() }) : tr("calendar.everyMonthsOn", { count: n, day: d.getDate() });
      break;
    case "yearly":
      text = tr("calendar.yearlyOn", { date: fmtDateLong(d, { year: false }) });
      break;
  }
  return r.until ? tr("calendar.until", { text, date: fmtDateShort(fromDayKey(r.until)) }) : text;
}

// ---------------------------------------------------------------- Verfügbarkeit

export interface Busy {
  start: number;
  end: number;
  showAs: NonNullable<CalendarEvent["showAs"]>;
  eventId: ID;
  title?: string;
}

/** Dieselbe Besprechung (eigene Kopie oder Kopie im Kalender eines Teilnehmers) */
function sameMeeting(x: CalendarEvent, target: CalendarEvent | undefined, masterId: ID | undefined): boolean {
  if (!target) return false;
  if (x.id === target.id || (masterId && (x.id === masterId || x.seriesId === masterId))) return true;
  return x.title === target.title && x.start === target.start && x.end === target.end;
}

/** Belegte Zeiten einer Person (abgesagte und „Frei“ zählen nicht; `ignore` = der gerade geplante Termin) */
export function busyOf(s: State, personId: ID, from: Date, to: Date, ignore?: CalendarEvent): Busy[] {
  const masterId = ignore ? seriesMaster(s, ignore.id)?.id : undefined;
  const out: Busy[] = [];
  for (const e of s.events) {
    if (e.ownerId !== personId || e.response === "declined" || e.showAs === "free") continue;
    for (const x of expandEvent(e, from, to)) {
      if (sameMeeting(x, ignore, masterId)) continue;
      out.push({ start: ms(x.start), end: ms(x.end), showAs: x.showAs ?? (x.response === "tentative" ? "tentative" : "busy"), eventId: x.id, title: x.title });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Nächste Zeit, in der alle Personen frei sind: gemeinsame Arbeitstage und -zeiten (Outlook-Arbeitszeiten bzw.
 * persönliche Einrichtung, sonst Mo–Fr 8–17 Uhr; `dayStart`/`dayEnd` in Stunden überschreiben), Raster 30 Min
 */
export function findFreeSlot(
  s: State,
  personIds: ID[],
  durationMs: number,
  after: Date,
  opts: { dayStart?: number; dayEnd?: number; days?: number; step?: number; ignore?: CalendarEvent; extraBusy?: { start: number; end: number }[] } = {},
): { start: Date; end: Date } | null {
  const { days = 14, step = 30, ignore } = opts;
  const plans = (personIds.length ? personIds : [s.me]).map((id) => scheduleOf(s, id));
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const dayStart = opts.dayStart !== undefined ? opts.dayStart * 60 : Math.max(...plans.map((x) => mins(x.start)));
  const dayEnd = opts.dayEnd !== undefined ? opts.dayEnd * 60 : Math.min(...plans.map((x) => mins(x.end)));
  const workdays = (n: number) => plans.every((x) => x.days.includes(n));
  const horizon = addDays(startOfDay(after), days + 1);
  // `extraBusy`: Frei/Gebucht aus Outlook (getSchedule) für Personen, deren Kalender Bergwork nicht liest
  const busy = [...personIds.flatMap((p) => busyOf(s, p, startOfDay(after), horizon, ignore)), ...(opts.extraBusy ?? [])];
  for (let d = 0; d <= days; d += 1) {
    const day = addDays(startOfDay(after), d);
    if (!workdays(day.getDay())) continue;
    const open = new Date(day);
    open.setHours(0, dayStart, 0, 0);
    const close = new Date(day);
    close.setHours(0, dayEnd, 0, 0);
    let t = Math.max(open.getTime(), Math.ceil(after.getTime() / (step * 60_000)) * step * 60_000);
    for (; t + durationMs <= close.getTime(); t += step * 60_000) {
      if (!busy.some((b) => b.start < t + durationMs && b.end > t)) return { start: new Date(t), end: new Date(t + durationMs) };
    }
  }
  return null;
}

// ---------------------------------------------------------------- Räume

/** Raumpostfächer des Unternehmens */
export const ROOMS = ["Besprechungsraum", "Kleiner Besprechungsraum"];  // i18n-ignore – simulierte Räume aus Microsoft 365

/** Termine, die einen Raum im Zeitraum belegen (über alle Kalender, Serien eingeschlossen; `ignore` = geplanter Termin) */
export function roomConflicts(s: State, room: string, start: Date, end: Date, ignore?: CalendarEvent): CalendarEvent[] {
  const masterId = ignore ? seriesMaster(s, ignore.id)?.id : undefined;
  const seen = new Set<string>();
  const out: CalendarEvent[] = [];
  for (const e of s.events) {
    if ((e.room ?? e.location) !== room || e.response === "declined") continue;
    for (const x of expandEvent(e, start, end)) {
      if (sameMeeting(x, ignore, masterId)) continue;
      // Dieselbe Besprechung steht in mehreren Kalendern
      const key = `${x.title}|${x.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(x);
    }
  }
  return out;
}
