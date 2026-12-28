// Projekttermine als erfasste Zeit (#289, Rückmeldung 30.11.2026: ein Termin zählt nicht zur Arbeitszeit). Ein vergangener Termin eines Projekts im eigenen
// Kalender zählt wie gebuchte Zeit im Projekt – in Auswertung, Kalender-Summe und Statusleiste, wie in
// Zeiterfassungen, die den Kalender übernehmen. Abgeleitet, nie gespeichert: Ändert sich der Termin, ändert sich die Zeit.
//
// Was zählt: eigene Kopie (Kalender der Person), Projekt gesetzt, mit Uhrzeit (nicht ganztägig), nicht abgelehnt, nicht
// „Frei“/„Abwesend“, nicht privat, kein Entwurf, keine nur aus den Projektdaten gelesene Kopie. Abgesagte Termine
// entfernt der Abgleich (graph/map.ts). Nur der vergangene Teil (bis jetzt).
// Doppelt zählt nichts: Wo die Uhr derselben Person lief (egal welches Projekt), gilt die Uhr; überschneiden sich zwei
// Termine, zählt die gemeinsame Zeit beim früher begonnenen.

import type { ActivityInterval, CalendarEvent, ID, State } from "./types";
import { eventsNear, intervalsBetween } from "./indexes";
import { expandEvent } from "./recurrence";

/** Zählt dieser Termin (bzw. dieses Vorkommen) als Zeit im Projekt? */
export function countsAsTime(e: CalendarEvent): boolean {
  return !!e.projectId && !e.allDay && !e.private && !e.draft && !e.linked && e.response !== "declined" && e.showAs !== "free" && e.showAs !== "oof";
}

/** Abgeleitete Zeit aus einem Termin: Quelle `event`, `eventId` = Termin bzw. Vorkommen (nie in `State.activities`) */
export const isMeetingTime = (a: Pick<ActivityInterval, "source">): boolean => a.source === "event";

const ms = (iso: string) => new Date(iso).getTime();

type Span = [number, number];

/** Spannen sortieren und zusammenfassen */
function merge(spans: Span[]): Span[] {
  spans.sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [lo, hi] of spans) {
    const last = out.at(-1);
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/** [lo, hi] ohne die (zusammengefassten, sortierten) belegten Spannen */
function minus(lo: number, hi: number, taken: Span[]): Span[] {
  const out: Span[] = [];
  let cur = lo;
  for (const [a, b] of taken) {
    if (b <= cur) continue;
    if (a >= hi) break;
    if (a > cur) out.push([cur, Math.min(a, hi)]);
    cur = Math.max(cur, b);
    if (cur >= hi) break;
  }
  if (cur < hi) out.push([cur, hi]);
  return out;
}

/** Belegte Spannen einfügen (sortiert, zusammengefasst) */
function add(taken: Span[], more: Span[]): Span[] {
  return more.length ? merge([...taken.map((x) => [x[0], x[1]] as Span), ...more]) : taken;
}

/**
 * Zeit aus Projektterminen im Zeitraum als Tätigkeiten (Quelle `event`), ohne die Zeit, in der die Uhr der Person lief.
 * `userIds` = nur diese Kalender (fehlt: alle geladenen). Zugeschnitten auf [from, min(to, now)).
 */
export function meetingTime(s: State, from: Date, to: Date, now = new Date(), userIds?: Iterable<ID>): ActivityInterval[] {
  const f = from.getTime();
  const n = now.getTime();
  const hi = Math.min(to.getTime(), n);
  if (hi <= f || !s.events.length) return [];
  const users = userIds ? new Set(userIds) : null;
  if (users && !users.size) return [];
  // Kandidaten über den Zeitindex, Serien als einzelne Vorkommen
  const byUser = new Map<ID, CalendarEvent[]>();
  for (const e of eventsNear(s, f, hi) ?? s.events) {
    if (users && !users.has(e.ownerId)) continue;
    if (!countsAsTime(e)) continue;
    for (const occ of expandEvent(e, from, new Date(hi))) {
      if (!countsAsTime(occ)) continue;
      const list = byUser.get(occ.ownerId);
      if (list) list.push(occ);
      else byUser.set(occ.ownerId, [occ]);
    }
  }
  if (!byUser.size) return [];
  const acts = intervalsBetween<ActivityInterval>(s, "activities", f, hi, n) ?? s.activities;
  const out: ActivityInterval[] = [];
  for (const [userId, events] of byUser) {
    let taken = merge(
      acts
        .filter((a) => a.userId === userId)
        .map((a): Span => [ms(a.start), a.end ? ms(a.end) : n])
        .filter(([lo, h]) => h > f && lo < hi && h > lo),
    );
    events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
    for (const e of events) {
      const lo = Math.max(ms(e.start), f);
      const h = Math.min(ms(e.end), hi);
      if (h <= lo) continue;
      const pieces = minus(lo, h, taken);
      for (const [a, b] of pieces) {
        out.push({
          id: `${e.id}~${a}`,
          userId,
          workIntervalId: "",
          projectId: e.projectId!,
          start: new Date(a).toISOString(),
          end: new Date(b).toISOString(),
          title: e.title,
          source: "event",
          eventId: e.id,
        });
      }
      taken = add(taken, pieces);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Gesamtdauer der Spannen, die nicht in `cover` liegen (z. B. Termine außerhalb der gestempelten Arbeitszeit) */
export function outside(items: readonly { start: string; end?: string }[], cover: readonly { start: string; end?: string }[], now = new Date()): number {
  const n = now.getTime();
  const taken = merge(cover.map((x): Span => [ms(x.start), x.end ? ms(x.end) : n]).filter(([a, b]) => b > a));
  let sum = 0;
  for (const x of items) for (const [a, b] of minus(ms(x.start), x.end ? ms(x.end) : n, taken)) sum += b - a;
  return sum;
}

/**
 * Eigene Termin-Zeit je Projekt über alles (Projektliste): einmal je Datenstand und Minute gerechnet, nicht je Projekt.
 * Nur der eigene Kalender – Zeiten anderer zeigt allein die Auswertung nach ihrer Freigabe.
 */
let lastByProject: { events: unknown; acts: unknown; minute: number; me: ID; out: Map<ID, number> } | null = null;
export function meetingTimeByProject(s: State, now = new Date()): Map<ID, number> {
  const minute = Math.floor(now.getTime() / 60_000);
  if (lastByProject && lastByProject.events === s.events && lastByProject.acts === s.activities && lastByProject.minute === minute && lastByProject.me === s.me) return lastByProject.out;
  const out = new Map<ID, number>();
  for (const a of meetingTime(s, new Date(0), now, now, [s.me])) out.set(a.projectId, (out.get(a.projectId) ?? 0) + (ms(a.end!) - ms(a.start)));
  lastByProject = { events: s.events, acts: s.activities, minute, me: s.me, out };
  return out;
}
