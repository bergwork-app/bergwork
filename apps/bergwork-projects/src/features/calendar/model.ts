// Ansichtsmodell Kalender: welche Kalender sichtbar, welche Blöcke in welcher Spur, Titel und Zeiträume.

import type { FreeBusyItem, ID, Scope, State } from "../../domain/types";
import { activitiesBetween, eventsBetween, workBetween } from "../../domain/calendar";
import { addDays, fmtDate, fmtMonth, isoWeek, sameDay, startOfDay, startOfMonth, startOfWeek, fmtDateRange, fmtDayMonth, wallMinutes } from "../../domain/dates";
import { dateFormat } from "../../i18n/format";
import { t as tr } from "../../i18n";

/** `three`: drei Tage ab dem Fokustag (nur am Handy, Outlook/Google mobil) */
export type CalView = "day" | "three" | "week" | "month" | "agenda";

export interface Layers {
  events: boolean;
  work: boolean;
  acts: boolean;
  /** sichtbare Personen; persönlich: weitere Kollegen (nur Termine) */
  people: ID[];
  /** Unternehmen: Personen nebeneinander statt überlagert */
  split: boolean;
}

export type Ctx = "personal" | "company" | "project";

export function ctxOf(scope: Scope, projectId: ID | null): Ctx {
  return projectId ? "project" : scope;
}

export function defaultLayers(s: State, ctx: Ctx): Layers {
  if (ctx === "personal") return { events: true, work: true, acts: true, people: [], split: false };
  // Unternehmen: zuerst die Termine aller (wie geteilte Outlook-Kalender); Zeiten zuschaltbar
  if (ctx === "company") return { events: true, work: false, acts: false, people: s.people.map((p) => p.id), split: false };
  return { events: true, work: false, acts: true, people: s.people.map((p) => p.id), split: false };
}

/** `freebusy`: belegte Zeit eines Kollegen, dessen Kalender nur Frei/Gebucht freigegeben ist – kein Termin, nur Anzeige */
export type BlockKind = "event" | "activity" | "work" | "freebusy";

export interface Block {
  kind: BlockKind;
  /** Hauptkopie (bei zusammengefassten Terminen die eigene, sonst die erste) */
  id: ID;
  userId: ID;
  /** zusammengefasste identische Termine mehrerer Personen (gleicher Titel, Beginn, Ende) */
  ids: ID[];
  userIds: ID[];
  start: number;
  end: number;
  running: boolean;
  allDay: boolean;
  /** nur `freebusy`: Status (und bei „Titel und Orte“ Betreff/Ort) aus Outlook */
  fb?: FreeBusyItem;
}

/** Nur anzeigen: kein Öffnen, Verschieben, Kopieren (Frei/Gebucht eines Kollegen) */
export const isFreeBusy = (b: Pick<Block, "kind">): boolean => b.kind === "freebusy";

export function collectBlocks(s: State, ctx: Ctx, projectId: ID | null, layers: Layers, from: Date, to: Date, now: Date): Block[] {
  const out: Block[] = [];
  const t = (iso: string) => new Date(iso).getTime();
  const people = new Set(layers.people);
  const evOwner = (owner: ID) => (ctx === "personal" ? owner === s.me || people.has(owner) : people.has(owner));
  if (layers.events || (ctx === "personal" && layers.people.length)) {
    // Gleicher Titel, Beginn und Ende in mehreren Kalendern = eine Besprechung → ein Block mit allen Personen
    const merged = new Map<string, Block>();
    const events = eventsBetween(s, from, to, (e) => {
      if (ctx === "personal" && e.ownerId === s.me && !layers.events) return false;
      // Widerspruch (zwei Projekte): in beiden Projektkalendern; nur aus den Projektdaten: nur im Projektkalender
      if (ctx === "project" && e.projectId !== projectId && !e.projectConflict?.some((c) => c.projectId === projectId)) return false;
      if (ctx !== "project" && e.linked) return false;
      return evOwner(e.ownerId);
    }).sort((a, b) => (a.ownerId === s.me ? -1 : b.ownerId === s.me ? 1 : 0));
    for (const e of events) {
      const k = `${e.title}|${t(e.start)}|${t(e.end)}|${!!e.allDay}`;
      // Nur Kalender verschiedener Personen: zwei gleiche Termine derselben Person (eingefügte Kopie, Duplikat) sind zwei
      // Termine und bleiben beide sichtbar
      const same = merged.get(k);
      if (same && !same.userIds.includes(e.ownerId)) {
        same.ids.push(e.id);
        same.userIds.push(e.ownerId);
        continue;
      }
      const b: Block = { kind: "event", id: e.id, userId: e.ownerId, ids: [e.id], userIds: [e.ownerId], start: t(e.start), end: t(e.end), running: false, allDay: !!e.allDay };
      if (!same) merged.set(k, b);
      out.push(b);
    }
  }
  // Frei/Gebucht der Kollegen, deren Kalender nur so freigegeben ist (#178): wie Outlook grau mit Status statt Termin
  if (ctx !== "project" && (layers.events || ctx === "personal")) {
    const fb = s.graph?.freeBusy?.people ?? {};
    const from0 = from.getTime();
    const to0 = to.getTime();
    for (const id of layers.people) {
      if (id === s.me || s.graph?.calendarAccess?.[id] !== "denied") continue;
      for (const x of fb[id] ?? [])
        if (x.end > from0 && x.start < to0) out.push({ kind: "freebusy", id: `fb:${id}:${x.start}:${x.end}:${x.showAs}`, userId: id, ids: [], userIds: [id], start: x.start, end: x.end, running: false, allDay: false, fb: x });
    }
  }
  const timeUsers = ctx === "personal" ? [s.me] : layers.people;
  if (layers.acts) {
    for (const a of activitiesBetween(s, from, to, now, (a) => timeUsers.includes(a.userId) && (ctx !== "project" || a.projectId === projectId)))
      out.push({ kind: "activity", id: a.id, userId: a.userId, ids: [a.id], userIds: [a.userId], start: t(a.start), end: a.end ? t(a.end) : now.getTime(), running: !a.end, allDay: false });
  }
  if (layers.work && ctx !== "project") {
    for (const w of workBetween(s, from, to, now, timeUsers)) out.push({ kind: "work", id: w.id, userId: w.userId, ids: [w.id], userIds: [w.userId], start: t(w.start), end: w.end ? t(w.end) : now.getTime(), running: !w.end, allDay: false });
  }
  return out;
}

export function rangeOf(view: CalView, cursor: Date): { from: Date; to: Date; days: Date[] } {
  if (view === "day") {
    const from = startOfDay(cursor);
    return { from, to: addDays(from, 1), days: [from] };
  }
  if (view === "three") {
    const from = startOfDay(cursor);
    return { from, to: addDays(from, 3), days: [0, 1, 2].map((i) => addDays(from, i)) };
  }
  if (view === "week") {
    const from = startOfWeek(cursor);
    return { from, to: addDays(from, 7), days: Array.from({ length: 7 }, (_, i) => addDays(from, i)) };
  }
  if (view === "month") {
    const from = startOfWeek(startOfMonth(cursor));
    return { from, to: addDays(from, 42), days: Array.from({ length: 42 }, (_, i) => addDays(from, i)) };
  }
  const from = startOfDay(cursor);
  return { from, to: addDays(from, 30), days: Array.from({ length: 30 }, (_, i) => addDays(from, i)) };
}

export function stepCursor(view: CalView, cursor: Date, dir: -1 | 1): Date {
  if (view === "day") return addDays(cursor, dir);
  if (view === "three") return addDays(cursor, 3 * dir);
  if (view === "week") return addDays(cursor, 7 * dir);
  if (view === "month") return new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
  return addDays(cursor, 30 * dir);
}

export function titleOf(view: CalView, cursor: Date, short = false): { title: string; sub?: string } {
  // mobil: kurzer Monat („Nov.“, anderes Jahr „11.2027“), damit der Titel neben den Knöpfen ganz zu lesen ist
  if (short) {
    if (view === "day") return { title: fmtDayMonth(cursor, { weekday: true }) };
    const thisYear = cursor.getFullYear() === new Date().getFullYear();
    return { title: dateFormat(thisYear ? { month: "short" } : { month: "2-digit", year: "numeric" }).format(cursor) };
  }
  if (view === "day") return { title: fmtDate(cursor, { weekday: true, year: true }), sub: tr("common.w", { isoWeek: isoWeek(cursor) }) };
  if (view === "week") {
    const from = startOfWeek(cursor);
    return { title: spanTitle(from, addDays(from, 6)), sub: tr("common.w", { isoWeek: isoWeek(from) }) };
  }
  if (view === "month") return { title: fmtMonth(cursor) };
  const to = addDays(cursor, 29);
  return { title: `${fmtDate(cursor)} – ${fmtDate(to, { year: true })}` };
}

/** „9.–15. November 2026“ / „November 9 – 15, 2026“ */
export function spanTitle(from: Date, to: Date): string {
  if (sameDay(from, to)) return fmtDate(from, { weekday: true, year: true });
  return from.getMonth() === to.getMonth() ? fmtDateRange(from, to) : `${fmtDate(from)} – ${fmtDate(to, { year: true })}`;
}

/**
 * Woche bei wenig Platz: zuerst leere Wochenendtage ausblenden, reicht das nicht, nur so viele Tage um den
 * Fokustag zeigen, wie lesbar hineinpassen.
 */
export function fitDays(days: Date[], fit: number, focus: Date, busy: (d: Date) => boolean): { days: Date[]; windowed: boolean } {
  if (days.length <= fit) return { days, windowed: false };
  const shown = days.filter((d) => ![0, 6].includes(d.getDay()) || busy(d) || sameDay(d, focus));
  if (shown.length <= fit) return { days: shown, windowed: false };
  const n = Math.max(1, fit);
  const i = Math.max(0, shown.findIndex((d) => sameDay(d, focus)));
  const start = Math.max(0, Math.min(i - Math.floor((n - 1) / 2), shown.length - n));
  return { days: shown.slice(start, start + n), windowed: true };
}

/** Beginn und Ende eines Tages (je Datumsobjekt gemerkt: Raster fragen je Tag für Tausende Blöcke) */
const dayBounds = new WeakMap<Date, readonly [number, number, number]>();
export function boundsOf(day: Date): readonly [number, number] {
  let b = dayBounds.get(day);
  // Datum seitdem verändert (setHours …): neu rechnen
  if (!b || b[2] !== day.getTime()) {
    b = [startOfDay(day).getTime(), addDays(startOfDay(day), 1).getTime(), day.getTime()];
    dayBounds.set(day, b);
  }
  return [b[0], b[1]];
}

/**
 * Teil eines Blocks an einem Tag als Minuten der Wanduhr (0–1440): Das Raster beschriftet Stunden nach der Uhr, am Tag
 * der Zeitumstellung (23 bzw. 25 Stunden) stünde ein Termin sonst eine Stunde neben seiner Uhrzeit.
 */
export function clipToDay(b: { start: number; end: number }, day: Date): { top: number; bottom: number } | null {
  const [d0, d1] = boundsOf(day);
  if (b.end <= d0 || b.start >= d1) return null;
  const top = b.start <= d0 ? 0 : wallMinutes(new Date(b.start));
  const bottom = b.end >= d1 ? 24 * 60 : wallMinutes(new Date(b.end));
  return { top, bottom: Math.max(top, bottom) };
}

/** Echte Dauer (ms) eines Blocks an einem Tag – für Summen, nicht für die Lage im Raster */
export function overlapMs(b: { start: number; end: number }, day: Date): number {
  const [d0, d1] = boundsOf(day);
  return Math.max(0, Math.min(b.end, d1) - Math.max(b.start, d0));
}
