// Kalender (Outlook-Ersatz) als reine Zustandsfunktionen: Termine bearbeiten, Zeitblöcke umhängen,
// Summen und Layout. Arbeitszeit- und Tätigkeitsblöcke sind keine Kopien – Korrekturen laufen über
// domain/time.ts und ändern die Intervalle selbst.

import type { ActivityInterval, CalendarEvent, ID, State } from "./types";
import type { TimeEditResult } from "./time";
import { intervalDuration } from "./time";
import { uid } from "./id";
import { deleteOccurrence, detachOccurrence, eventAccess, eventById, expandEvent, parseOccurrence, seriesMaster } from "./calendar-series";
import { t as tr } from "../i18n";
import { activitiesOfWork, eventsNear, intervalsBetween } from "./indexes";
import { findIn, rawItems, where } from "./draft";
import { currentOccurrence } from "./recurrence";
import { addDays, allDayRange, dayKey, daysBetween, lastDayOf, startOfDay } from "./dates";
import { scheduleOf } from "./regional";
import { unlinkCopy } from "./event-copy";
import { meetingTime, outside } from "./termin-zeit";

export type EventInput = Omit<Partial<CalendarEvent>, "id"> & { title: string; start: string; end: string };

export function addEvent(s: State, input: EventInput, ownerId = s.me): ID {
  const id = uid("ev");
  const ev: CalendarEvent = { attendeeIds: [], response: "accepted", ...input, id, ownerId: input.ownerId ?? ownerId, title: input.title.trim() || tr("calendar.newEvent") };
  if (ev.projectId === undefined) delete ev.projectId;
  wholeDays(ev);
  s.events.push(ev);
  return id;
}

/** Vorkommen einer Serie: Änderungen gelten für die ganze Serie (Zeiten über `moveEvent`) */
export function updateEvent(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">>) {
  const ev = parseOccurrence(id) ? seriesMaster(s, id) : findIn(s.events, (e) => e.id === id);
  if (!ev) return;
  // Erinnerung „Keine“ heißt leer wie im Abgleich (map.ts), nie eine negative Minutenzahl (#424 Fund 6)
  if ("reminderMin" in patch && (patch.reminderMin ?? 0) < 0) patch = { ...patch, reminderMin: undefined };
  Object.assign(ev, patch);
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (ev as unknown as Record<string, unknown>)[k];
  wholeDays(ev);
}

/** Ganztägig heißt ganze Tage wie in Outlook: 0:00 des ersten bis 0:00 nach dem letzten Tag (alt: Ende 23:59) */
function wholeDays(ev: Pick<CalendarEvent, "allDay" | "start" | "end">) {
  if (!ev.allDay) return;
  const r = allDayRange(ev.start, ev.end);
  ev.start = r.start.toISOString();
  ev.end = r.end.toISOString();
}

/**
 * Zeit eines Vorkommens als Zeit der ganzen Serie (#424): Uhrzeit, Dauer bzw. Zahl der Tage und Ganztägig gelten für jedes
 * Vorkommen; der Tag des Serienbeginns bleibt. Sonst sprang der Beginn auf das geöffnete Vorkommen, und alle Vorkommen
 * davor verschwanden (auch in Outlook, `range.startDate`).
 */
function zeitDerSerie(master: CalendarEvent, patch: Partial<Omit<CalendarEvent, "id">>, occ: CalendarEvent): Partial<Omit<CalendarEvent, "id">> | null {
  if (!("start" in patch) && !("end" in patch)) return patch;
  const neuStart = new Date(patch.start ?? occ.start);
  const neuEnde = new Date(patch.end ?? occ.end);
  const ganztags = "allDay" in patch ? !!patch.allDay : !!master.allDay;
  const tag = startOfDay(new Date(master.start));
  if (ganztags) {
    const r = allDayRange(neuStart, neuEnde);
    const tage = Math.max(1, daysBetween(r.start, r.end));
    return { ...patch, start: tag.toISOString(), end: addDays(tag, tage).toISOString() };
  }
  const start = new Date(tag);
  start.setHours(neuStart.getHours(), neuStart.getMinutes(), 0, 0);
  // Am ersten Tag der Serie nicht darstellbar (Zeitumstellung, z. B. 2:30 am 29.03.): jedes Vorkommen bekäme sonst 3:30 (#427 L)
  if (start.getHours() !== neuStart.getHours() || start.getMinutes() !== neuStart.getMinutes()) return null;
  return { ...patch, start: start.toISOString(), end: new Date(start.getTime() + (neuEnde.getTime() - neuStart.getTime())).toISOString() };
}

/**
 * Lässt sich die Zeit eines Vorkommens als Zeit der ganzen Serie schreiben? Nein, wenn das Vorkommen inzwischen fehlt (z. B.
 * während der Rückfrage gelöscht, #427 K) oder die Uhrzeit am ersten Tag der Serie nicht vorkommt (Zeitumstellung, #427 L).
 * Dann ändert „Ganze Serie“ nichts; sonst sprang der Serienbeginn bzw. alle Vorkommen bekämen eine andere Uhrzeit.
 */
export function serienZeitMoeglich(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">>): boolean {
  if (!parseOccurrence(id) || (!("start" in patch) && !("end" in patch))) return true;
  const master = seriesMaster(s, id);
  const occ = master && eventById(s, id);
  return !!master && !!occ && zeitDerSerie(master, patch, occ) !== null;
}

/**
 * Ändern mit Wahl wie in Outlook: bei einem Vorkommen einer Serie „nur dieses“ (wird als Einzeltermin gelöst,
 * Rückgabe = neue ID) oder „ganze Serie“. Ein Einzeltermin oder Serienkopf wird direkt geändert.
 */
export function updateEventScoped(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">>, scope: "occurrence" | "series"): ID {
  if (scope === "occurrence" && parseOccurrence(id)) {
    // Felder, die auf `undefined` gehen, im gelösten Termin wirklich entfernen
    const single = detachOccurrence(s, id, patch);
    if (!single) return id;
    const ev = findIn(s.events, (e) => e.id === single);
    if (ev) for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (ev as unknown as Record<string, unknown>)[k];
    return single;
  }
  const master = parseOccurrence(id) ? seriesMaster(s, id) : undefined;
  if (master && !serienZeitMoeglich(s, id, patch)) return id;
  const occ = master && eventById(s, id);
  updateEvent(s, id, master && occ ? zeitDerSerie(master, patch, occ)! : patch);
  return id;
}

/** Verschieben; ein Vorkommen einer Serie wird dabei als Einzeltermin gelöst (`id` = neuer Termin) */
export function moveEvent(s: State, id: ID, start: Date, end: Date): TimeEditResult & { id?: ID } {
  if (end <= start) return { ok: false, reason: tr("common.endIsBeforeStart") };
  const source = eventById(s, id);
  if (source && eventAccess(s, source).readOnly) return { ok: false, reason: tr("termine.readOnly", { name: s.people.find((p) => p.id === source.ownerId)?.name ?? "" }) };
  if (source?.allDay) ({ start, end } = allDayRange(start, end));
  if (parseOccurrence(id)) {
    const single = detachOccurrence(s, id, { start: start.toISOString(), end: end.toISOString() });
    return single ? { ok: true, id: single } : { ok: false, reason: tr("calendar.eventNotFound") };
  }
  const ev = findIn(s.events, (e) => e.id === id);
  if (!ev) return { ok: false, reason: tr("calendar.eventNotFound") };
  ev.start = start.toISOString();
  ev.end = end.toISOString();
  return { ok: true };
}

/** Ganztägig an/aus wie Outlook: die Tage bleiben; zurück auf Uhrzeit 9–10 Uhr bzw. mehrtägig Arbeitsbeginn bis -ende */
export function toggleAllDay(s: State, start: Date, end: Date, on: boolean): { start: Date; end: Date } {
  if (on) return allDayRange(start, end);
  const first = startOfDay(start);
  const last = lastDayOf(start, end);
  const clock = (day: Date, time: string) => {
    const d = new Date(day);
    d.setHours(Number(time.slice(0, 2)), Number(time.slice(3, 5)), 0, 0);
    return d;
  };
  if (first.getTime() === last.getTime()) return { start: clock(first, "09:00"), end: clock(first, "10:00") };
  const work = scheduleOf(s);
  return { start: clock(first, work.start), end: clock(last, work.end) };
}

/** Löschen; bei einem Vorkommen nur dieses (Serie bleibt) */
export function deleteEvent(s: State, id: ID) {
  if (deleteOccurrence(s, id)) return;
  s.events = rawItems(s.events).filter((e) => e.id !== id);
}

/** Ganze Serie löschen (inkl. gelöster Einzeltermine) */
export function deleteSeries(s: State, id: ID) {
  const master = seriesMaster(s, id);
  if (!master) return deleteEvent(s, id);
  s.events = rawItems(s.events).filter((e) => e.id !== master.id && e.seriesId !== master.id);
}

export function duplicateEvent(s: State, id: ID): ID | undefined {
  const ev = eventById(s, id);
  if (!ev) return undefined;
  const copy: CalendarEvent = unlinkCopy({ ...structuredClone(ev), id: uid("ev") });
  // Kopie eines Termins aus den Projektdaten bzw. einem fremden Kalender: eigener, bearbeitbarer Termin
  if (copy.readOnly) {
    delete copy.readOnly;
    copy.ownerId = s.me;
  }
  delete copy.recurrence;
  delete copy.doneDays;
  delete copy.seriesId;
  s.events.push(copy);
  return copy.id;
}

/** Abgehakte Vorkommen so lange merken (danach zählen sie ohnehin nicht mehr) */
const DONE_DAYS_KEPT = 62;

/**
 * Termin abhaken bzw. wieder öffnen (Offen-Zahl). Bei einer Serie gilt es nur für dieses Vorkommen (wie Outlook);
 * die ID der Serie selbst meint ihr aktuelles Vorkommen (das erste, das noch nicht vorbei ist).
 */
export function setEventDone(s: State, id: ID, done: boolean, now = new Date()) {
  const occ = parseOccurrence(id);
  const ev = occ ? seriesMaster(s, id) : findIn(s.events, (e) => e.id === id);
  if (!ev) return;
  if (!ev.recurrence || ev.recurrence.foreign) {
    if (done) ev.doneAt = now.toISOString();
    else delete ev.doneAt;
    return;
  }
  const cur = occ ? null : currentOccurrence(ev, now);
  const day = occ?.day ?? (cur ? parseOccurrence(cur.id)?.day : undefined);
  if (!day) return;
  const oldest = dayKey(addDays(now, -DONE_DAYS_KEPT));
  const days: Record<string, string> = {};
  for (const [d, at] of Object.entries(ev.doneDays ?? {})) if (d >= oldest && d !== day) days[d] = at;
  if (done) days[day] = now.toISOString();
  if (Object.keys(days).length) ev.doneDays = days;
  else delete ev.doneDays;
  // bis 0.1.16 hakte `doneAt` am Stammtermin die ganze Serie ab – gilt nicht mehr, beim nächsten Abhaken weg
  delete ev.doneAt;
}

export function respondEvent(s: State, id: ID, response: NonNullable<CalendarEvent["response"]>) {
  const ev = parseOccurrence(id) ? seriesMaster(s, id) : findIn(s.events, (e) => e.id === id);
  if (ev) ev.response = response;
}

/** Projekt/Aufgabe eines Tätigkeitsblocks nachträglich ändern */
export function setActivityTarget(s: State, id: ID, projectId: ID, taskId?: ID): TimeEditResult {
  const a = findIn(s.activities, (x) => x.id === id);
  if (!a) return { ok: false, reason: tr("common.activityNotFound") };
  if (!s.projects.some((p) => p.id === projectId)) return { ok: false, reason: tr("common.projectNotFound") };
  if (taskId && findIn(s.tasks, (t) => t.id === taskId)?.projectId !== projectId) return { ok: false, reason: tr("calendar.taskBelongsToADifferent") };
  a.projectId = projectId;
  if (taskId) a.taskId = taskId;
  else delete a.taskId;
  if (!a.end && s.timerMemory && a.userId === s.me) s.timerMemory = { projectId, taskId };
  return { ok: true };
}

// ---------------------------------------------------------------- Summen

const ms = (iso: string) => new Date(iso).getTime();

function overlap(i: { start: string; end?: string }, from: number, to: number, now: number) {
  return Math.max(0, Math.min(i.end ? ms(i.end) : now, to) - Math.max(ms(i.start), from));
}

export interface TimeSummary {
  work: number;
  assigned: number;
  unassigned: number;
  byProject: { projectId: ID; ms: number }[];
  byUser: { userId: ID; work: number; assigned: number }[];
}

/** Arbeitszeit, zugeordnete Tätigkeitszeit und je Projekt in [from, to) – nie addiert, Tätigkeit ist Teilmenge */
export function timeSummary(s: State, from: Date, to: Date, userIds: ID[], now = new Date(), projectId?: ID): TimeSummary {
  const f = from.getTime();
  const t = to.getTime();
  const n = now.getTime();
  const users = new Set(userIds);
  // mit Index nur die Intervalle im Zeitraum (Kalender fragt je Tag)
  const work = (intervalsBetween<State["work"][number]>(s, "work", f, t, n) ?? s.work).filter((w) => users.has(w.userId));
  const acts = (intervalsBetween<ActivityInterval>(s, "activities", f, t, n) ?? s.activities).filter((a) => users.has(a.userId) && (!projectId || a.projectId === projectId));
  const byProject = new Map<ID, number>();
  const byUser = new Map<ID, { work: number; assigned: number }>(userIds.map((u) => [u, { work: 0, assigned: 0 }]));
  let workSum = 0;
  let assigned = 0;
  for (const w of work) {
    const d = overlap(w, f, t, n);
    workSum += d;
    byUser.get(w.userId)!.work += d;
  }
  for (const a of acts) {
    const d = overlap(a, f, t, n);
    if (!d) continue;
    assigned += d;
    byProject.set(a.projectId, (byProject.get(a.projectId) ?? 0) + d);
    byUser.get(a.userId)!.assigned += d;
  }
  // vergangene Projekttermine zählen wie gebuchte Zeit, ohne gleichzeitige Uhr (#289, domain/termin-zeit.ts); außerhalb
  // der gestempelten Arbeitszeit erhöhen sie auch die Arbeitszeit
  const meetings = meetingTime(s, from, to, now, userIds).filter((a) => !projectId || a.projectId === projectId);
  for (const a of meetings) {
    const d = overlap(a, f, t, n);
    assigned += d;
    byProject.set(a.projectId, (byProject.get(a.projectId) ?? 0) + d);
    byUser.get(a.userId)!.assigned += d;
  }
  for (const u of users) {
    const mine = meetings.filter((a) => a.userId === u);
    if (!mine.length) continue;
    const extra = outside(mine, work.filter((w) => w.userId === u), now);
    workSum += extra;
    byUser.get(u)!.work += extra;
  }
  return {
    work: workSum,
    assigned,
    unassigned: Math.max(0, workSum - assigned),
    byProject: [...byProject].map(([projectId, v]) => ({ projectId, ms: v })).sort((a, b) => b.ms - a.ms),
    byUser: [...byUser].map(([userId, v]) => ({ userId, ...v })),
  };
}

/** Tätigkeiten eines Arbeitsblocks und die nicht zugeordnete Restzeit */
export function workBreakdown(s: State, workId: ID, now = new Date()) {
  const w = findIn(s.work, (x) => x.id === workId);
  if (!w) return undefined;
  const activities = [...activitiesOfWork(s, workId)].sort((a, b) => a.start.localeCompare(b.start));
  const total = intervalDuration(w, now);
  const assigned = activities.reduce((sum, a) => sum + intervalDuration(a, now), 0);
  return { work: w, activities, total, assigned, unassigned: Math.max(0, total - assigned) };
}

/** Lücken eines Arbeitsblocks ohne Tätigkeit (zum Nachtragen) */
export function workGaps(s: State, workId: ID, now = new Date()): { start: Date; end: Date }[] {
  const b = workBreakdown(s, workId, now);
  if (!b) return [];
  const gaps: { start: Date; end: Date }[] = [];
  let cursor = ms(b.work.start);
  const end = b.work.end ? ms(b.work.end) : now.getTime();
  for (const a of b.activities) {
    if (ms(a.start) - cursor >= 60_000) gaps.push({ start: new Date(cursor), end: new Date(ms(a.start)) });
    cursor = Math.max(cursor, a.end ? ms(a.end) : now.getTime());
  }
  if (end - cursor >= 60_000) gaps.push({ start: new Date(cursor), end: new Date(end) });
  return gaps;
}

// ---------------------------------------------------------------- Raster

/** Auf `step` Minuten runden */
export function snap(date: Date, step = 15): Date {
  const d = new Date(date);
  const m = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  const r = Math.round(m / step) * step;
  d.setHours(0, 0, 0, 0);
  d.setMinutes(r);
  return d;
}

export interface Placed<T> {
  item: T;
  start: number;
  end: number;
  col: number;
  cols: number;
}

/**
 * Überlappende Blöcke nebeneinander legen (wie Outlook): Cluster sich überschneidender Blöcke teilen
 * die Breite; jeder Block bekommt die erste freie Spalte.
 */
export function layoutColumns<T>(items: { item: T; start: number; end: number }[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((p) => p.col + 1));
    for (const p of cluster) p.cols = cols;
    out.push(...cluster);
    cluster = [];
  };
  for (const it of sorted) {
    if (it.start >= clusterEnd && cluster.length) flush();
    const used = new Set(cluster.filter((p) => p.end > it.start).map((p) => p.col));
    let col = 0;
    while (used.has(col)) col += 1;
    cluster.push({ ...it, col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return out;
}

/** Termine, die einen Zeitraum berühren (Serien als einzelne Vorkommen) */
export function eventsBetween(s: State, from: Date, to: Date, filter: (e: CalendarEvent) => boolean = () => true) {
  // Kandidaten über den Zeitindex (Unternehmen: 15 000 Termine), geprüft wird wie bisher beim Aufklappen
  return (eventsNear(s, from.getTime(), to.getTime()) ?? s.events).flatMap((e) => expandEvent(e, from, to)).filter(filter);
}

export function activitiesBetween(s: State, from: Date, to: Date, now: Date, filter: (a: ActivityInterval) => boolean = () => true) {
  const ix = intervalsBetween<ActivityInterval>(s, "activities", from.getTime(), to.getTime(), now.getTime());
  if (ix) return ix.filter(filter);
  return where(s.activities, (a) => ms(a.start) < to.getTime() && (a.end ? ms(a.end) : now.getTime()) > from.getTime() && filter(a));
}

export function workBetween(s: State, from: Date, to: Date, now: Date, userIds: ID[]) {
  const ix = intervalsBetween<State["work"][number]>(s, "work", from.getTime(), to.getTime(), now.getTime());
  if (ix) return ix.filter((w) => userIds.includes(w.userId));
  return where(s.work, (w) => userIds.includes(w.userId) && ms(w.start) < to.getTime() && (w.end ? ms(w.end) : now.getTime()) > from.getTime());
}

/** Was hinter einer Kalender-ID steckt */
export function calendarItemKind(s: State, id: ID | null): "event" | "activity" | "work" | null {
  if (!id) return null;
  if (eventById(s, id)) return "event";
  if (rawItems(s.activities).some((a) => a.id === id)) return "activity";
  if (rawItems(s.work).some((w) => w.id === id)) return "work";
  return null;
}
