// Konflikt-Hinweis beim Planen und Verschieben eines Termins (Outlook „Konflikt mit …“, Nice-to-have T4): andere Termine
// im selben Kalender zur gleichen Zeit und Zeiten außerhalb der Arbeitszeit der Kalenderperson (Arbeitstage, Feiertag,
// Beginn/Ende). Geprüft wird der Kalender, in dem der Termin liegt – auch der eines Kollegen.

import type { CalendarEvent, ID, State } from "./types";
import { busyOf } from "./calendar-series";
import { outlookHours, scheduleOf } from "./regional";
import { holidayOn, holidaySetting } from "./holidays";

export interface EventConflict {
  /** Termine im Kalender, die sich mit der Zeit überschneiden (Titel, nach Beginn) */
  overlaps: string[];
  /** außerhalb der Arbeitszeit: freier Wochentag, Feiertag, vor Beginn oder nach Ende */
  outside: null | "day" | "holiday" | "time";
}

const NONE: EventConflict = { overlaps: [], outside: null };
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Konflikte eines Termins von `start` bis `end` im Kalender von `personId`; `ignore` = der Termin selbst (beim Verschieben).
 * Ganztägige Termine prüfen nichts (Abwesenheiten, Fristen). Die Uhrzeit zählt nur, wenn die Arbeitszeit der Person
 * bekannt ist (Outlook); Wochentage gelten auch mit dem Rückfall Mo–Fr.
 */
export function eventConflicts(s: State, personId: ID, start: Date, end: Date, opts: { allDay?: boolean; ignore?: CalendarEvent } = {}): EventConflict {
  if (opts.allDay || end <= start) return NONE;
  const titles = new Map<ID, { title: string; start: number }>();
  for (const b of busyOf(s, personId, start, end, opts.ignore)) {
    if (b.start >= end.getTime() || b.end <= start.getTime()) continue;
    const ev = s.events.find((e) => e.id === b.eventId) ?? s.events.find((e) => e.id === b.eventId.split("@")[0]);
    // ganztägige Einträge (Abgabe, Urlaub) sind keine Überschneidung im Sinne von „gleichzeitig ein anderer Termin“
    if (ev?.allDay) continue;
    titles.set(b.eventId, { title: b.title ?? ev?.title ?? "", start: b.start });
  }
  const overlaps = [...titles.values()].sort((a, b) => a.start - b.start).map((x) => x.title);
  return { overlaps, outside: outsideHours(s, personId, start, end) };
}

function outsideHours(s: State, personId: ID, start: Date, end: Date): EventConflict["outside"] {
  const plan = scheduleOf(s, personId);
  const region = holidaySetting(s).region;
  // jeder berührte Tag (über Mitternacht: auch der zweite)
  const last = new Date(end.getTime() - 1);
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d <= last; d.setDate(d.getDate() + 1)) {
    if (!plan.days.includes(d.getDay())) return "day";
    if (region && holidayOn(region, d)) return "holiday";
  }
  const wh = outlookHours(s, personId);
  if (!wh) return null;
  const from = start.getHours() * 60 + start.getMinutes();
  // mehrtägig (Klausur Mo 9 Uhr bis Di 17 Uhr): Beginn und Ende je innerhalb der Arbeitszeit ihres Tags; über
  // Mitternacht (22–2 Uhr) liegt der Beginn danach
  if (start.toDateString() !== last.toDateString()) {
    const to = end.getHours() * 60 + end.getMinutes() || 24 * 60;
    return from < minutes(wh.start) || from >= minutes(wh.end) || to <= minutes(wh.start) || to > minutes(wh.end) ? "time" : null;
  }
  const to = from + Math.round((end.getTime() - start.getTime()) / 60_000);
  return from < minutes(wh.start) || to > minutes(wh.end) ? "time" : null;
}
