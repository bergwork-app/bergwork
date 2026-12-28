// Arbeitszeit (übergeordnet) und Tätigkeit (Projekt/Aufgabe) als reine Zustandsfunktionen.
// Regeln: Tätigkeit nur innerhalb Arbeitszeit; Play ohne Arbeitszeit stempelt ein; Pause/Ausstempeln
// beendet auch die Tätigkeit; Projekte und Aufgaben teilen einen Tätigkeitstimer.
// Jedes abgeschlossene Segment erscheint im Kalender; Korrekturen dort ändern die Segmente selbst.

import type { ActivityInterval, ID, State, WorkInterval } from "./types";
import { uid } from "./id";
import { activityIndex, isCommitted } from "./indexes";
import { t } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { digestKey, fromDigest } from "./digest";
import { meetingTime, meetingTimeByProject, outside } from "./termin-zeit";

export function openWork(s: State, userId = s.me): WorkInterval | undefined {
  return findIn(s.work, (w) => w.userId === userId && !w.end);
}

export function openActivity(s: State, userId = s.me): ActivityInterval | undefined {
  // Start: Tätigkeiten noch nicht geparst – gespeicherter Auszug (domain/digest.ts)
  const early = userId === s.me ? fromDigest<{ a: ActivityInterval | null }>(s, digestKey.openActivity(userId), "activities") : undefined;
  if (early) return early.a ?? undefined;
  const ix = activityIndex(s);
  if (ix) return ix.open.get(userId);
  return findIn(s.activities, (a) => a.userId === userId && !a.end);
}

/**
 * Arbeitsintervalle einer Person, je übernommener Liste gemerkt: die Zeitleiste fragt Status, Summe und Beginn jede
 * Sekunde – nicht jedes Mal über die Intervalle aller Personen aller Jahre. Entwürfe/Tests lesen direkt.
 */
const workByUser = new WeakMap<readonly WorkInterval[], Map<ID, WorkInterval[]>>();
function workOf(s: State, userId: ID): readonly WorkInterval[] {
  if (!isCommitted(s.work)) return where(s.work, (w) => w.userId === userId);
  let byUser = workByUser.get(s.work);
  if (!byUser) workByUser.set(s.work, (byUser = new Map()));
  let list = byUser.get(userId);
  if (!list) byUser.set(userId, (list = s.work.filter((w) => w.userId === userId)));
  return list;
}

export type WorkStatus = "out" | "paused" | "working";

/** Ausgestempelt = heute noch nicht oder bewusst beendet; pausiert = heute schon gearbeitet, Pause */
export function workStatus(s: State, now = new Date(), userId = s.me): WorkStatus {
  if (openWork(s, userId)) return "working";
  const today = workOf(s, userId)
    .filter((w) => sameLocalDay(w.start, now))
    .sort((a, b) => a.start.localeCompare(b.start));
  return today.at(-1)?.closedBy === "pause" ? "paused" : "out";
}

function sameLocalDay(iso: string, now: Date) {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

function closeActivity(s: State, nowIso: string, userId: ID) {
  const a = findIn(s.activities, (x) => x.userId === userId && !x.end);
  if (!a) return;
  if (new Date(nowIso) <= new Date(a.start)) {
    s.activities = rawItems(s.activities).filter((x) => x !== a);
  } else a.end = nowIso;
}

function closeWork(s: State, nowIso: string, userId: ID, how: "pause" | "out") {
  closeActivity(s, nowIso, userId);
  const w = findIn(s.work, (x) => x.userId === userId && !x.end);
  if (!w) return;
  if (new Date(nowIso) <= new Date(w.start)) {
    s.work = rawItems(s.work).filter((x) => x !== w);
  } else {
    w.end = nowIso;
    w.closedBy = how;
  }
}

/** Einstempeln bzw. nach Pause fortsetzen */
export function clockIn(s: State, now = new Date(), userId = s.me) {
  if (openWork(s, userId)) return;
  s.work.push({ id: uid("work"), userId, start: now.toISOString() });
}

/** Arbeitszeit pausieren: beendet auch die Tätigkeit, merkt sie zum Fortsetzen */
export function pauseWork(s: State, now = new Date(), userId = s.me) {
  const a = openActivity(s, userId);
  if (a) s.timerMemory = { projectId: a.projectId, taskId: a.taskId };
  closeWork(s, now.toISOString(), userId, "pause");
}

/** Ausstempeln: Arbeitszeit und Tätigkeit enden */
export function clockOut(s: State, now = new Date(), userId = s.me) {
  closeWork(s, now.toISOString(), userId, "out");
  s.timerMemory = null;
}

/**
 * Tätigkeit an Projekt/Aufgabe starten – stempelt nötigenfalls ein, wechselt nahtlos. Berührt nur die eigenen Zeiten
 * (zeiten.json, Zeitkalender), nicht das Projekt: „Letzte Aktivität“ steht in projekt.json, ein Stempeln schrieb sonst
 * die gemeinsame Datei (und weckte ein unberührtes Ordner-Projekt). Zeiten anderer sieht das Team nicht
 * (docs/ZEITEN-ANALYTICS.md §4; interne Notiz wahrheitsquellen).
 */
export function startActivity(s: State, projectId: ID, taskId?: ID, now = new Date(), userId = s.me) {
  const running = openActivity(s, userId);
  if (running && running.projectId === projectId && running.taskId === taskId) return;
  const nowIso = now.toISOString();
  if (!openWork(s, userId)) clockIn(s, now, userId);
  closeActivity(s, nowIso, userId);
  const work = openWork(s, userId)!;
  s.activities.push({ id: uid("act"), userId, workIntervalId: work.id, projectId, taskId, start: nowIso });
  s.timerMemory = { projectId, taskId };
}

/** Tätigkeit pausieren (Arbeitszeit läuft weiter) */
export function pauseActivity(s: State, now = new Date(), userId = s.me) {
  const a = openActivity(s, userId);
  if (a) s.timerMemory = { projectId: a.projectId, taskId: a.taskId };
  closeActivity(s, now.toISOString(), userId);
}

/** Tätigkeit beenden (Arbeitszeit läuft weiter) */
export function stopActivity(s: State, now = new Date(), userId = s.me) {
  closeActivity(s, now.toISOString(), userId);
  s.timerMemory = null;
}

const dur = (i: { start: string; end?: string }, now: Date) => Math.max(0, (i.end ? new Date(i.end) : now).getTime() - new Date(i.start).getTime());

function overlap(i: { start: string; end?: string }, from: Date, to: Date, now: Date) {
  const a = Math.max(new Date(i.start).getTime(), from.getTime());
  const b = Math.min((i.end ? new Date(i.end) : now).getTime(), to.getTime());
  return Math.max(0, b - a);
}

/**
 * Netto-Arbeitszeit in einem Zeitraum. Überschneiden sich Arbeitszeiten (#208: Überschneidung ist kein Fehler mehr),
 * zählt die gemeinsame Zeit einmal – Anwesenheit lässt sich nicht verdoppeln.
 */
export function workTotal(s: State, from: Date, to: Date, now = new Date(), userId = s.me): number {
  const list = workOf(s, userId);
  // vergangene Projekttermine außerhalb der gestempelten Zeit zählen mit (#289, domain/termin-zeit.ts)
  const meetings = meetingTime(s, from, to, now, [userId]);
  const extra = meetings.length ? outside(meetings, list, now) : 0;
  if (list.length < 2) return extra + list.reduce((sum, w) => sum + overlap(w, from, to, now), 0);
  let sum = extra;
  let reach = from.getTime();
  for (const w of [...list].sort((a, b) => a.start.localeCompare(b.start))) {
    const a = Math.max(new Date(w.start).getTime(), reach);
    const b = Math.min((w.end ? new Date(w.end) : now).getTime(), to.getTime());
    if (b > a) (sum += b - a), (reach = b);
  }
  return sum;
}

/** Erster Arbeitsbeginn eines Tages */
export function firstStart(s: State, day: Date, userId = s.me): Date | undefined {
  const from = new Date(day);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from.getTime() + 86_400_000);
  const starts = workOf(s, userId)
    .filter((w) => new Date(w.start) >= from && new Date(w.start) < to)
    .map((w) => new Date(w.start).getTime());
  return starts.length ? new Date(Math.min(...starts)) : undefined;
}

/**
 * Erfasste Zeit eines Projekts (inkl. Aufgabenzeiten), optional einer Aufgabe; alle Personen dieses Zustands. Stunden
 * der Kollegen aus dem Projektordner (`sharedFile`, graph/hours-share.ts) zählen hier nicht – sie zeigt nur die
 * Auswertung, nach der Regel dort (domain/insights.ts `canShowProjectHours`)
 */
export function trackedTime(s: State, filter: { projectId?: ID; taskId?: ID; userId?: ID }, now = new Date()): number {
  if (filter.taskId && !filter.projectId && !filter.userId && fromDigest(s, digestKey.taskTimes, "activities")) {
    const [closed, open] = fromDigest<[number, string[]]>(s, digestKey.taskTime(filter.taskId), "activities") ?? [0, []];
    return open.reduce((sum, start) => sum + dur({ start }, now), closed);
  }
  const ix = activityIndex(s);
  const list = (ix && filter.taskId ? ix.byTask.get(filter.taskId) : ix && filter.projectId ? ix.byProject.get(filter.projectId) : s.activities) ?? [];
  // Projekt ohne Aufgabe: eigene vergangene Projekttermine zählen mit (#289, domain/termin-zeit.ts)
  const meetings = filter.projectId && !filter.taskId && (!filter.userId || filter.userId === s.me) ? (meetingTimeByProject(s, now).get(filter.projectId) ?? 0) : 0;
  return meetings + list
    .filter(
      (a) =>
        !a.sharedFile &&
        (!filter.projectId || a.projectId === filter.projectId) &&
        (!filter.taskId || a.taskId === filter.taskId) &&
        (!filter.userId || a.userId === filter.userId),
    )
    .reduce((sum, a) => sum + dur(a, now), 0);
}

let lastSums: { acts: unknown; closed: Map<ID, number>; open: ActivityInterval[] } | null = null;
/**
 * Erfasste Zeit aller Projekte in einem Durchgang, je Projekt wie `trackedTime(s, { projectId })`: abgeschlossene
 * Segmente je Datenstand einmal summiert (Projektübersicht: vorher bei jedem Zeichnen alle Segmente aller Projekte, im
 * großen Mandanten rund 45 ms), laufende und Termine bis `now`
 */
export function trackedTimeByProject(s: State, now = new Date()): (projectId: ID) => number {
  if (lastSums?.acts !== s.activities) {
    const closed = new Map<ID, number>();
    const open: ActivityInterval[] = [];
    for (const a of s.activities) {
      if (a.sharedFile) continue;
      if (a.end) closed.set(a.projectId, (closed.get(a.projectId) ?? 0) + dur(a, now));
      else open.push(a);
    }
    lastSums = { acts: s.activities, closed, open };
  }
  const { closed, open } = lastSums!;
  const meetings = meetingTimeByProject(s, now);
  return (projectId) => (meetings.get(projectId) ?? 0) + (closed.get(projectId) ?? 0) + open.reduce((sum, a) => (a.projectId === projectId ? sum + dur(a, now) : sum), 0);
}

export function intervalDuration(i: { start: string; end?: string }, now = new Date()) {
  return dur(i, now);
}

/** `overlap`: der Block überschneidet sich jetzt mit einem anderen derselben Person – erlaubt, nur Warnung (#208) */
export type TimeEditResult = { ok: true; overlap?: boolean } | { ok: false; reason: string };

const endTime = (x: { end?: string }, now: number) => (x.end ? new Date(x.end).getTime() : now);

/**
 * Tätigkeiten derselben Person, die sich zeitlich überschneiden (Rückmeldung 26.11.: höchstens eine Warnung und in der
 * Auswertung markieren). Je ID die überschneidende Dauer in ms (mit allen anderen zusammen, einmal gezählt).
 * Berücksichtigt nur die übergebenen Tätigkeiten.
 */
export function activityOverlaps(list: readonly ActivityInterval[], now = new Date()): Map<ID, number> {
  const out = new Map<ID, number>();
  const n = now.getTime();
  const byUser = new Map<ID, ActivityInterval[]>();
  for (const a of list) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), a]);
  for (const items of byUser.values()) {
    if (items.length < 2) continue;
    const sorted = [...items].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 0; i < sorted.length; i += 1) {
      const a = sorted[i]!;
      const a0 = new Date(a.start).getTime();
      const a1 = endTime(a, n);
      // Teile von a, die irgendein anderer Block deckt (Vereinigung, damit drei gleichzeitige nicht doppelt zählen)
      const covered: [number, number][] = [];
      for (let j = 0; j < sorted.length; j += 1) {
        if (j === i) continue;
        const b = sorted[j]!;
        const b0 = new Date(b.start).getTime();
        if (b0 >= a1) break;
        const lo = Math.max(a0, b0);
        const hi = Math.min(a1, endTime(b, n));
        if (hi > lo) covered.push([lo, hi]);
      }
      if (!covered.length) continue;
      covered.sort((x, y) => x[0] - y[0]);
      let ms = 0;
      let reach = -Infinity;
      for (const [lo, hi] of covered) {
        const from = Math.max(lo, reach);
        if (hi > from) (ms += hi - from), (reach = hi);
      }
      if (ms > 0) out.set(a.id, ms);
    }
  }
  return out;
}

/**
 * Doppelt gezählte Zeit einer Liste: Summe der Dauern minus die je Person tatsächlich belegte Zeit. Summen zählen jede
 * Tätigkeit voll (wie Clockify/Toggl: ein Eintrag = seine Dauer, je Projekt abrechenbar); dieser Wert macht sichtbar,
 * wie viel davon gleichzeitig lief.
 */
export function doubleCounted(list: readonly ActivityInterval[], now = new Date()): number {
  const n = now.getTime();
  const byUser = new Map<ID, [number, number][]>();
  for (const a of list) {
    const lo = new Date(a.start).getTime();
    const hi = endTime(a, n);
    if (hi > lo) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), [lo, hi]]);
  }
  let extra = 0;
  for (const spans of byUser.values()) {
    if (spans.length < 2) continue;
    spans.sort((x, y) => x[0] - y[0]);
    let reach = -Infinity;
    for (const [lo, hi] of spans) {
      // schon belegter Teil dieses Blocks
      extra += Math.max(0, Math.min(hi, reach) - lo);
      reach = Math.max(reach, hi);
    }
  }
  return extra;
}

/** Überschneidet sich der Block `id` mit einer anderen Tätigkeit derselben Person? */
function activityClashes(s: State, a: ActivityInterval, start: Date, end: Date): boolean {
  const now = Date.now();
  return rawItems(s.activities).some((x) => x.id !== a.id && x.userId === a.userId && new Date(x.start) < end && endTime(x, now) > start.getTime());
}

/**
 * Kalenderkorrektur eines Tätigkeitsblocks. Liegt er außerhalb der Arbeitszeit, wird die Arbeitszeit
 * nur mit `extendWork` passend erweitert, sonst abgelehnt.
 */
export function moveActivity(s: State, id: ID, start: Date, end: Date, options: { extendWork?: boolean } = {}): TimeEditResult {
  const a = findIn(s.activities, (x) => x.id === id);
  if (!a) return { ok: false, reason: t("common.activityNotFound") };
  if (end <= start) return { ok: false, reason: t("common.endIsBeforeStart") };
  // Überschneidung mit einer anderen Tätigkeit ist kein Fehler mehr (#208): Rückmeldung als Warnung, Auswertung markiert
  const overlap = activityClashes(s, a, start, end);
  let work = findIn(s.work, (w) => w.userId === a.userId && new Date(w.start) <= start && (w.end ? new Date(w.end) : new Date()) >= end);
  if (!work) {
    if (!options.extendWork) return { ok: false, reason: t("common.outsideWorkingHours") };
    const touching = findIn(s.work, (w) => w.userId === a.userId && new Date(w.start) <= end && (w.end ? new Date(w.end) : new Date()) >= start);
    if (touching) {
      if (new Date(touching.start) > start) touching.start = start.toISOString();
      if (touching.end && new Date(touching.end) < end) touching.end = end.toISOString();
      work = touching;
    } else {
      work = { id: uid("work"), userId: a.userId, start: start.toISOString(), end: end.toISOString() };
      s.work.push(work);
    }
  }
  a.start = start.toISOString();
  if (a.end) a.end = end.toISOString();
  a.workIntervalId = work.id;
  return overlap ? { ok: true, overlap } : { ok: true };
}

/**
 * Kalenderkorrektur eines Arbeitsblocks; Tätigkeiten dürfen nicht herausfallen. Überschneidung mit anderer Arbeitszeit
 * ist erlaubt (Warnung); die gemeinsame Zeit zählt einmal (`workTotal`, domain/insights.ts `workDays`).
 */
export function moveWork(s: State, id: ID, start: Date, end: Date): TimeEditResult {
  const w = findIn(s.work, (x) => x.id === id);
  if (!w) return { ok: false, reason: t("insights.workingTimeNotFound") };
  if (end <= start) return { ok: false, reason: t("common.endIsBeforeStart") };
  const now = Date.now();
  const overlap = rawItems(s.work).some((x) => x.id !== w.id && x.userId === w.userId && new Date(x.start) < end && endTime(x, now) > start.getTime());
  const inside = where(s.activities, (a) => a.workIntervalId === w.id);
  const outside = inside.find((a) => new Date(a.start) < start || (a.end ? new Date(a.end) : new Date()) > end);
  if (outside) return { ok: false, reason: t("insights.activitiesWouldBeOutsideWorking") };
  w.start = start.toISOString();
  if (w.end) w.end = end.toISOString();
  return overlap ? { ok: true, overlap } : { ok: true };
}

/** Zeitblock nachtragen (Tätigkeit samt nötiger Arbeitszeit) */
export function addActivity(s: State, projectId: ID, taskId: ID | undefined, start: Date, end: Date, userId = s.me): TimeEditResult {
  const id = uid("act");
  s.activities.push({ id, userId, workIntervalId: "", projectId, taskId, start: start.toISOString(), end: end.toISOString() });
  const result = moveActivity(s, id, start, end, { extendWork: true });
  if (!result.ok) s.activities = rawItems(s.activities).filter((a) => a.id !== id);
  return result;
}

export function deleteActivity(s: State, id: ID) {
  s.activities = rawItems(s.activities).filter((a) => a.id !== id || !a.end);
}

export function deleteWork(s: State, id: ID) {
  const w = findIn(s.work, (x) => x.id === id);
  if (!w?.end) return;
  s.activities = rawItems(s.activities).filter((a) => a.workIntervalId !== id);
  s.work = rawItems(s.work).filter((x) => x.id !== id);
}

/**
 * Ausstempeln vergessen (Audit Kalender #9): läuft die Arbeitszeit seit einem früheren Tag, Vorschlag für das Ende –
 * Arbeitsende (`workEnd` „HH:MM“, Outlook bzw. Einrichtung) am Tag des Beginns; liegt das vor dem Beginn, Beginn
 * plus `fallbackHours`, höchstens bis Mitternacht dieses Tages. Null = nichts vergessen.
 */
export function forgottenClockOut(s: State, now = new Date(), workEnd = "17:00", userId = s.me, fallbackHours = 8): { work: WorkInterval; suggestion: Date } | null {
  const w = openWork(s, userId);
  if (!w || sameLocalDay(w.start, now)) return null;
  const start = new Date(w.start);
  const midnight = new Date(start);
  midnight.setHours(23, 59, 0, 0);
  const atEnd = new Date(start);
  atEnd.setHours(Number(workEnd.slice(0, 2)), Number(workEnd.slice(3, 5)), 0, 0);
  // letzte zugeordnete Tätigkeit des Segments nicht abschneiden
  const lastAct = Math.max(0, ...where(s.activities, (a) => a.workIntervalId === w.id).map((a) => new Date(a.end ?? a.start).getTime() + (a.end ? 0 : 60_000)));
  let end = atEnd > start ? atEnd : new Date(Math.min(start.getTime() + fallbackHours * 3_600_000, midnight.getTime()));
  if (lastAct > end.getTime()) end = new Date(lastAct);
  return { work: w, suggestion: new Date(Math.min(end.getTime(), now.getTime())) };
}
