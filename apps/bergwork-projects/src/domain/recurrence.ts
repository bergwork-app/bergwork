// Serien-Vorkommen ohne Oberflächentexte (klein, liegt im Startpfad: die Offen-Zahl der Projektleiste braucht das
// aktuelle Vorkommen jeder Serie). Bearbeiten, Ausnahmen und Beschreibungen stehen in domain/calendar-series.ts.

import type { CalendarEvent, ID, Recurrence } from "./types";
import { addDays, dayKey, daysBetween, startOfDay } from "./dates";

const DAY_MS = 86_400_000;
const ms = (iso: string) => new Date(iso).getTime();

export const occurrenceId = (masterId: ID, day: string) => `${masterId}@${day}`;

export function parseOccurrence(id: ID): { masterId: ID; day: string } | null {
  const m = id.match(/^(.+)@(\d{4}-\d{2}-\d{2})$/);
  return m ? { masterId: m[1]!, day: m[2]! } : null;
}

const weekStart = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));

/** n-ter (bzw. letzter bei −1) Wochentag seines Monats? */
function isNth(day: Date, nth: { index: number; weekday: number }): boolean {
  if (day.getDay() !== nth.weekday) return false;
  if (nth.index === -1) return addDays(day, 7).getMonth() !== day.getMonth();
  return Math.ceil(day.getDate() / 7) === nth.index;
}

/** Fällt eine Serie auf diesen Tag? (ohne Ausnahmen/Ende zu prüfen) */
function hits(r: Recurrence, first: Date, day: Date): boolean {
  const n = Math.max(1, r.interval || 1);
  const diffDays = Math.round((startOfDay(day).getTime() - startOfDay(first).getTime()) / DAY_MS);
  if (diffDays < 0) return false;
  switch (r.freq) {
    case "daily":
      return diffDays % n === 0;
    case "weekdays": {
      const dow = day.getDay();
      return dow !== 0 && dow !== 6;
    }
    case "weekly": {
      if (!r.days?.length) return diffDays % 7 === 0 && (diffDays / 7) % n === 0;
      // mehrere Wochentage (Outlook): Wochen ab dem Montag der ersten Woche zählen
      const weeks = Math.round((weekStart(day).getTime() - weekStart(first).getTime()) / (7 * DAY_MS));
      return weeks % n === 0 && r.days.includes(day.getDay());
    }
    case "monthly": {
      const months = (day.getFullYear() - first.getFullYear()) * 12 + day.getMonth() - first.getMonth();
      if (r.nth) return months % n === 0 && isNth(day, r.nth);
      return day.getDate() === first.getDate() && months % n === 0;
    }
    case "yearly":
      if (r.nth) return day.getMonth() === first.getMonth() && (day.getFullYear() - first.getFullYear()) % n === 0 && isNth(day, r.nth);
      return day.getDate() === first.getDate() && day.getMonth() === first.getMonth() && (day.getFullYear() - first.getFullYear()) % n === 0;
  }
}

/**
 * Vorkommen einer Serie im Zeitraum (inkl. erstem Termin); ohne Serie das Ereignis selbst, falls es den Zeitraum berührt.
 * Abgehakt ist ein Vorkommen, wenn sein Tag in `doneDays` der Serie steht (Outlook-Art: nur dieses Vorkommen).
 */
export function expandEvent(e: CalendarEvent, from: Date, to: Date): CalendarEvent[] {
  const r = e.recurrence;
  if (!r) return ms(e.start) < to.getTime() && ms(e.end) > from.getTime() ? [e] : [];
  // Muster aus Outlook, das Bergwork nicht abbilden kann: die Vorkommen liefert Outlook einzeln (graph/map.ts)
  if (r.foreign) return [];
  const first = new Date(e.start);
  const length = ms(e.end) - ms(e.start);
  const tage = Math.max(1, daysBetween(first, new Date(e.end)));
  const out: CalendarEvent[] = [];
  const skip = new Set(r.exceptions ?? []);
  // Abhaken gilt je Vorkommen; ein `doneAt` am Stammtermin (bis 0.1.16: „ganze Serie“) gilt für kein Vorkommen
  const marks = e.doneAt !== undefined || e.doneDays !== undefined;
  // Termine, die vor `from` beginnen, aber hineinragen
  let day = startOfDay(new Date(Math.max(first.getTime(), from.getTime() - length)));
  for (let i = 0; day.getTime() < to.getTime() && i < 800; i += 1, day = addDays(day, 1)) {
    const key = dayKey(day);
    if (r.until && key > r.until) break;
    if (skip.has(key) || !hits(r, first, day)) continue;
    const start = new Date(day);
    start.setHours(first.getHours(), first.getMinutes(), 0, 0);
    // ganztägig in Kalendertagen: über die Zeitumstellung (23- bzw. 25-Stunden-Tag) bleiben es ganze Tage (#424 Fund 1)
    const end = e.allDay ? addDays(start, tage) : new Date(start.getTime() + length);
    if (start.getTime() >= to.getTime() || end.getTime() <= from.getTime()) continue;
    const occ: CalendarEvent = { ...e, id: occurrenceId(e.id, key), start: start.toISOString(), end: end.toISOString(), seriesId: e.id };
    if (marks) {
      delete occ.doneDays;
      const done = e.doneDays?.[key];
      if (done) occ.doneAt = done;
      else delete occ.doneAt;
    }
    out.push(occ);
  }
  return out;
}

// ---------------------------------------------------------------- aktuelles Vorkommen (Offen-Zahl)

/** Gemerkt je Stammtermin (unveränderliche Objekte): gilt von `from` bis `until` (Ende des Vorkommens bzw. Suchfenster) */
const current = new WeakMap<CalendarEvent, { from: number; until: number; occ: CalendarEvent | null }>();

/**
 * Das Vorkommen, das eine Serie gerade vertritt: das erste, das noch nicht vorbei ist (auch wenn es abgehakt ist –
 * dann zählt die Serie bis zu seinem Ende nicht). Ohne Serie der Termin selbst, solange er nicht vorbei ist.
 * Outlook-Muster, die Bergwork nicht abbilden kann, haben keins (ihre Vorkommen stehen einzeln in der Liste).
 */
export function currentOccurrence(e: CalendarEvent, now: Date): CalendarEvent | null {
  const t = now.getTime();
  if (!e.recurrence) return ms(e.end) > t ? e : null;
  if (e.recurrence.foreign) return null;
  const hit = current.get(e);
  if (hit && t >= hit.from && t < hit.until) return hit.occ;
  // erst eine Woche (fast alle Serien), dann weit (monatlich, jährlich; expandEvent geht höchstens 800 Tage)
  for (const days of [8, 800]) {
    const to = addDays(now, days);
    const occ = expandEvent(e, now, to)[0] ?? null;
    if (occ || days === 800) {
      current.set(e, { from: t, until: occ ? ms(occ.end) : to.getTime(), occ });
      return occ;
    }
  }
  return null;
}

/** Ist der Termin (bei einer Serie: ihr aktuelles Vorkommen, bei einem Vorkommen: dieses) abgehakt? */
export function eventDone(e: CalendarEvent, now = new Date()): boolean {
  if (e.recurrence && !e.recurrence.foreign && !parseOccurrence(e.id)) return !!currentOccurrence(e, now)?.doneAt;
  return !!e.doneAt;
}
