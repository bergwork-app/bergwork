// Datums- und Zeithilfen (lokale Anzeige über Intl in Nutzersprache, ISO-Speicherung).

import { capitalize, dateFormat, fmtNumber, fmtRelativeUnit } from "../i18n/format";

export const DAY = 86_400_000;

export function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Montag der Woche */
export function startOfWeek(date: Date): Date {
  const d = startOfDay(date);
  const day = (d.getDay() + 6) % 7;
  return addDays(d, -day);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function sameDay(a: Date | string, b: Date | string): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** `YYYY-MM-DD` in lokaler Zeit */
export function dayKey(date: Date | string): string {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fromDayKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

/** Lokale Uhrzeit an einem Tag relativ zu heute: at(-1, "07:30") */
export function at(dayOffset: number, time: string, base = new Date()): string {
  const [h, m] = time.split(":").map(Number);
  const d = addDays(startOfDay(base), dayOffset);
  d.setHours(h ?? 0, m ?? 0, 0, 0);
  return d.toISOString();
}

/** Bezugstag für Vergangenes in Beispieldaten: Deren „heute“ endet um 09:30. Ist es noch früher (nachts, morgens),
 *  spielt es am Vortag – so liegt nichts davon in der Zukunft; Reihenfolge und Tage bleiben gleich. */
export function pastBase(now = new Date()): Date {
  return now.getHours() * 60 + now.getMinutes() < 9 * 60 + 30 ? addDays(now, -1) : now;
}

/** n-ter Werktag vor/nach heute (0 = heute bzw. letzter Werktag, falls Wochenende) */
export function workday(offset: number, base = new Date()): number {
  let d = startOfDay(base);
  const step = offset < 0 ? -1 : 1;
  let remaining = Math.abs(offset);
  while ((d.getDay() + 6) % 7 >= 5) d = addDays(d, -1);
  while (remaining > 0) {
    d = addDays(d, step);
    if ((d.getDay() + 6) % 7 < 5) remaining -= 1;
  }
  return Math.round((d.getTime() - startOfDay(base).getTime()) / DAY);
}

/** Uhrzeit in Nutzersprache: 14:30 bzw. 2:30 PM */
export function fmtTime(iso: string | Date): string {
  const h12 = dateFormat({ hour: "numeric" }).resolvedOptions().hour12;
  return dateFormat({ hour: h12 ? "numeric" : "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** Maschinenlesbare Uhrzeit `HH:MM` (Eingabefelder, Speicherung) */
export function hhmm(iso: string | Date): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function fmtDate(iso: string | Date, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = new Date(iso);
  const year = opts.year || d.getFullYear() !== new Date().getFullYear();
  return dateFormat({ weekday: opts.weekday ? "short" : undefined, day: "numeric", month: "short", year: year ? "numeric" : undefined }).format(d);
}

/** Vollständiges Datum: „3. November 2026“ / „November 3, 2026“ */
export function fmtDateLong(iso: string | Date, opts: { weekday?: boolean; year?: boolean } = { year: true }): string {
  return dateFormat({ weekday: opts.weekday ? "long" : undefined, day: "numeric", month: "long", year: opts.year === false ? undefined : "numeric" }).format(new Date(iso));
}

/** Kurzes Zahlendatum: 03.11.2026 / 11/03/2026 */
export function fmtDateShort(iso: string | Date): string {
  return dateFormat({ day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));
}

/** Datum und Uhrzeit kurz: 03.11.26, 14:30 / 11/3/26, 2:30 PM */
export function fmtDateTime(iso: string | Date): string {
  return dateFormat({ dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

/** Tag und Monat als Zahl, optional mit Wochentag: „Mi., 18.11.“ / „Wed, 11/18“ */
export function fmtDayMonth(iso: string | Date, opts: { weekday?: boolean } = {}): string {
  return dateFormat({ weekday: opts.weekday ? "short" : undefined, day: "numeric", month: "numeric" }).format(new Date(iso));
}

/** Zeitraum: „9.–15. November 2026“ / „November 9 – 15, 2026“ */
export function fmtDateRange(from: Date, to: Date): string {
  return dateFormat({ day: "numeric", month: "long", year: "numeric" }).formatRange(from, to);
}

/** Beschriftung der Stundenleiste: „07:00“ bzw. „7 AM“ */
export function fmtHour(hour: number): string {
  const d = new Date(2026, 0, 1, hour);
  return dateFormat({ hour: "numeric" }).resolvedOptions().hour12 ? dateFormat({ hour: "numeric" }).format(d) : `${String(hour).padStart(2, "0")}:00`;
}

export function fmtMonth(date: Date): string {
  return dateFormat({ month: "long", year: "numeric" }).format(date);
}

export function monthName(date: Date, width: "long" | "short" = "long"): string {
  return dateFormat({ month: width }).format(date);
}

export function weekdayShort(date: Date): string {
  return dateFormat({ weekday: "short" }).format(date).replace(/\.$/, "");
}

/** Wochentage ab Montag: „min“ zweistellig (Mo, Tu …), „short“ (Mo/Mon), „long“ (Montag/Monday) */
export function weekdayLabels(form: "min" | "short" | "long" = "min"): string[] {
  const monday = new Date(2024, 0, 1);
  return Array.from({ length: 7 }, (_, i) => {
    const d = addDays(monday, i);
    if (form === "long") return weekdayLong(d);
    const short = weekdayShort(d);
    return form === "min" ? short.slice(0, 2) : short;
  });
}

export function weekdayLong(date: Date): string {
  return dateFormat({ weekday: "long" }).format(date);
}

/** Kompakte Listenzeit wie in Outlook: heute Uhrzeit, gestern, Wochentag, sonst Datum */
export function fmtRelative(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return fmtTime(d);
  if (sameDay(d, addDays(now, -1))) return capitalize(fmtRelativeUnit(-1, "day"));
  const diff = (startOfDay(now).getTime() - startOfDay(d).getTime()) / DAY;
  if (diff > 0 && diff < 7) return `${weekdayShort(d)} ${dateFormat({ day: "numeric", month: "numeric" }).format(d)}`;
  return dateFormat({ day: "numeric", month: "numeric", year: d.getFullYear() !== now.getFullYear() ? "2-digit" : undefined }).format(d);
}

/** 01:05:09 */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * 5:12 h bzw. 42 min – eine Schreibweise für Dauern überall (Kalender, Auswertung, Aufgaben; #289). Erfasste Zeit
 * unter einer halben Minute heißt „< 1 min“, nie „0 min“; Stunden ab 1.000 mit Tausenderpunkt.
 */
export function fmtDuration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min === 0 && ms > 0) return "< 1 min";
  if (min < 60) return `${min} min`;
  const h = fmtNumber(Math.floor(min / 60));
  return min % 60 ? `${h}:${String(min % 60).padStart(2, "0")} h` : `${h} h`;
}

/** Saldo: +1:30 h, −45 min, 0 min */
export function fmtSignedDuration(ms: number): string {
  if (Math.abs(ms) < 30_000) return "0 min";
  return `${ms > 0 ? "+" : "−"}${fmtDuration(Math.abs(ms))}`;
}

export function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / DAY + 1) / 7);
}

export type RangeEdit = { start: Date; end: Date; corrected: boolean };

/**
 * Zeitraum bearbeiten wie in Outlook: Beginn oder Tag ändern verschiebt das Ende mit (Dauer bleibt);
 * nur das Ende ändern ändert die Dauer. Landet das Ende dabei auf oder vor dem Beginn, wird es auf
 * Beginn + bisherige Dauer gesetzt (`corrected`) statt die Eingabe abzulehnen.
 */
export function editRange(old: { start: Date; end: Date }, next: { start: Date; end: Date }, changed: "start" | "end"): RangeEdit {
  const oldDur = old.end.getTime() - old.start.getTime();
  const dur = oldDur > 0 ? oldDur : 30 * 60_000;
  const start = new Date(next.start);
  if (changed === "start") return { start, end: new Date(start.getTime() + dur), corrected: false };
  if (next.end.getTime() > start.getTime()) return { start, end: new Date(next.end), corrected: false };
  return { start, end: new Date(start.getTime() + dur), corrected: true };
}

/**
 * Dasselbe für Von/Bis-Felder an einem Tag (`HH:MM`): neues „Von“ verschiebt „Bis“ mit, höchstens bis 23:59.
 */
export function shiftClock(from: string, to: string, nextFrom: string): string {
  const min = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const dur = min(to) - min(from) > 0 ? min(to) - min(from) : 30;
  const end = Math.min(min(nextFrom) + dur, 23 * 60 + 59);
  return `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- mehrtägige Termine

/** Letzter Tag, den ein Zeitraum berührt (Ende exklusiv: 0:00 des Folgetags zählt nicht mehr) */
export function lastDayOf(start: Date | string | number, end: Date | string | number): Date {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return startOfDay(new Date(Math.max(s, e - 1)));
}

/** Kalendertage zwischen zwei Tagen (sommerzeitfest, ganze Tage) */
export function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY);
}

/**
 * Ganztägig wie Outlook: Beginn 0:00 des ersten Tags, Ende 0:00 nach dem letzten Tag (exklusiv), mindestens ein Tag.
 * Nimmt auch das alte Ende 23:59 des letzten Tags.
 */
export function allDayRange(start: Date | string | number, end: Date | string | number): { start: Date; end: Date } {
  const from = startOfDay(new Date(start));
  const last = lastDayOf(start, end);
  return { start: from, end: addDays(last < from ? from : last, 1) };
}

/** Tage, die ein Zeitraum berührt (für Markierungen; höchstens `max`) */
export function touchedDays(start: Date | string | number, end: Date | string | number, max = 400): Date[] {
  const out: Date[] = [];
  const last = lastDayOf(start, end);
  for (let d = startOfDay(new Date(start)); d <= last && out.length < max; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Uhrzeit als Minuten seit 0:00 (Wanduhr – am Tag der Zeitumstellung zählt 3:00 als 180) */
export function wallMinutes(d: Date): number {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

/**
 * Zeitraum eines Termins in Nutzersprache: „Mo., 24. Nov., 22:00 – Di., 25. Nov., 02:00“, am selben Tag
 * „Mo., 24. Nov., 09:00–10:00“; ganztägig „Mo., 24. – Mi., 26. Nov.“.
 */
export function fmtEventRange(start: Date | string, end: Date | string, allDay = false): string {
  const a = new Date(start);
  const b = new Date(end);
  const year = a.getFullYear() !== new Date().getFullYear() || b.getFullYear() !== a.getFullYear() ? "numeric" : undefined;
  if (allDay) {
    const last = lastDayOf(a, b);
    const f = dateFormat({ weekday: "short", day: "numeric", month: "short", year });
    return sameDay(a, last) ? f.format(a) : f.formatRange(a, last);
  }
  const h12 = dateFormat({ hour: "numeric" }).resolvedOptions().hour12;
  return dateFormat({ weekday: "short", day: "numeric", month: "short", year, hour: h12 ? "numeric" : "2-digit", minute: "2-digit" }).formatRange(a, b);
}

/** Tag (`YYYY-MM-DD`) und Uhrzeit (`HH:MM`) in Ortszeit */
export function atDayTime(day: string, time: string): Date {
  const d = fromDayKey(day);
  const [h, m] = time.split(":").map(Number);
  d.setHours(h ?? 0, m ?? 0, 0, 0);
  return d;
}

export type RangeFields = { day: string; eday: string; from: string; to: string };

/**
 * Felder Beginn-/Endtag und Von/Bis → Zeitraum (wie Outlook, siehe `editRange`). Eine Endzeit vor der Beginnzeit am
 * selben Tag gilt als nächster Tag (über Mitternacht): bei Terminen (`endDay`) immer, bei Zeiteinträgen ohne Endtag-Feld,
 * wenn sie schon über Mitternacht gingen (Nachtschicht).
 */
export function rangeFromFields(old: { start: Date; end: Date }, f: RangeFields, key: keyof RangeFields, endDay: boolean): RangeEdit {
  const start = atDayTime(f.day, f.from);
  const end = atDayTime(endDay ? f.eday : f.day, f.to);
  const overnight = endDay ? f.eday === f.day : old.end.getDate() !== old.start.getDate();
  if (key === "to" && overnight && end <= start) end.setDate(end.getDate() + 1);
  return editRange(old, { start, end }, key === "day" || key === "from" ? "start" : "end");
}
