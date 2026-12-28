// Termin-Zeiten für Outlook schreiben (ganztägig und Serien in der Zeitzone des Nutzers). Eigenes Modul, damit die
// Zeitzonen-Tabellen (domain/zones.ts) nicht im Startpfad liegen: geschrieben wird nur aus graph/exec.ts.
import type { CalendarEvent } from "../domain/types";
import { allDayRange, dayKey } from "../domain/dates";
import { localWall, outlookZone } from "../domain/zones";
import { toGraphTime, type GTime } from "./convert";

/**
 * Beginn und Ende eines Termins für Outlook. Ganztägig: 0:00 des ersten bis 0:00 nach dem letzten Tag (Ende exklusiv)
 * in der Zeitzone des Nutzers – in UTC zeigte Outlook in Berlin einen Termin von 1:00 bis 1:00 über zwei Tage. Serien
 * ebenfalls in Ortszeit, damit sie über die Zeitumstellung zur selben Uhrzeit bleiben; einzelne Termine als UTC-Zeitpunkt.
 */
export function eventTimesToGraph(e: Pick<CalendarEvent, "start" | "end" | "allDay" | "recurrence">, zone = outlookZone()): { start: GTime; end: GTime } {
  if (e.allDay) {
    const r = allDayRange(e.start, e.end);
    return { start: { dateTime: `${dayKey(r.start)}T00:00:00`, timeZone: zone }, end: { dateTime: `${dayKey(r.end)}T00:00:00`, timeZone: zone } };
  }
  if (e.recurrence && zone !== "UTC") return { start: { dateTime: localWall(new Date(e.start)), timeZone: zone }, end: { dateTime: localWall(new Date(e.end)), timeZone: zone } };
  return { start: toGraphTime(e.start), end: toGraphTime(e.end) };
}
