// Mehrtägige Einträge je Tag (Raster, Monat, Agenda, Handy): welcher Tag von wie vielen, läuft herein bzw. weiter,
// welche Uhrzeit an diesem Tag gilt.

import { daysBetween, fmtTime, lastDayOf, startOfDay } from "../../domain/dates";
import { t as tr } from "../../i18n";
import "../../i18n/planung";
import { boundsOf } from "./model";

/** Lage eines Tages in einem mehrtägigen Eintrag: Tag `index` von `count`, läuft vom Vortag herein bzw. in den Folgetag */
export function daySegment(b: { start: number; end: number }, day: Date): { index: number; count: number; fromBefore: boolean; intoNext: boolean } {
  const [d0, d1] = boundsOf(day);
  const first = startOfDay(new Date(b.start));
  return { index: daysBetween(first, day) + 1, count: daysBetween(first, lastDayOf(b.start, b.end)) + 1, fromBefore: b.start < d0, intoNext: b.end > d1 };
}

/** Uhrzeit eines Eintrags an einem seiner Tage: „22:00 – 23:30“, mehrtägig „ab 22:00“, „bis 02:00“ bzw. ganztägig */
export function segmentTime(b: { start: number; end: number; allDay?: boolean; running?: boolean }, day: Date): string {
  const seg = daySegment(b, day);
  const end = b.running ? tr("calendar.now") : fmtTime(new Date(b.end));
  if (b.allDay || (seg.fromBefore && seg.intoNext)) return tr("common.allDay");
  if (seg.intoNext) return tr("planung.fromTime", { time: fmtTime(new Date(b.start)) });
  if (seg.fromBefore) return tr("planung.untilTime", { time: end });
  return `${fmtTime(new Date(b.start))} – ${end}`;
}
