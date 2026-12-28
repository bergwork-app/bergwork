// Datum des nächsten Termins in der Projektzeile (Variante B): heute nur die Uhrzeit, in der nächsten Woche
// Wochentag und Uhrzeit („Do 08:00“), später das Datum („5. Dez.“); ganztägig ohne Uhrzeit.

import type { CalendarEvent } from "../domain/types";
import { addDays, fmtDate, fmtTime, startOfDay, weekdayShort } from "../domain/dates";

export function nextEventLabel(e: CalendarEvent, now = new Date()): string {
  const start = new Date(e.start);
  const days = Math.round((startOfDay(start).getTime() - startOfDay(now).getTime()) / 86_400_000);
  if (days <= 0) return e.allDay ? weekdayShort(start) : fmtTime(start);
  if (startOfDay(start) < addDays(startOfDay(now), 7)) return e.allDay ? weekdayShort(start) : `${weekdayShort(start)} ${fmtTime(start)}`;
  return fmtDate(start);
}
