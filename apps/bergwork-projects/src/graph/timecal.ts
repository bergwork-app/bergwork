// Zwei-Wege-Abgleich der Zeitsegmente mit dem Outlook-Zeitkalender („Bergwork Zeiten“ / „Bergwork Time“) (eigener Kalender, privat).
// Zuordnung nur über stabile IDs: Graph-ID des Termins (unveränderlich, Prefer: IdType=ImmutableId) am Segment und
// Bergwork-ID/Projekt/Aufgabe/Art als erweiterte Eigenschaften am Termin – nie über den Titel. Regeln und
// Konfliktfälle: docs/ZEITEN-ANALYTICS.md.
//
// - Verschieben/Verlängern in Outlook → Segment übernimmt die Zeiten (Arbeitszeit wird nötigenfalls erweitert).
// - Umbenennen in Outlook → eigener Titel am Segment, Projekt/Aufgabe bleiben.
// - Löschen in Outlook → Segment gelöscht, Hinweis mit „Wiederherstellen“ (`state.timeNotices`).
// - Neuer Termin im Zeitkalender → nicht zugeordnetes Segment (Zuordnen-Eingang in der Auswertung).
// - Beide Seiten geändert → beim Übertragen If-Match; dasselbe Feld → Outlook gewinnt (Marke + Hinweis),
//   verschiedene Felder → zusammengeführt.

import type { ActivityInterval, ID, State, TimeNotice, WorkInterval } from "../domain/types";
import { moveActivity } from "../domain/time";
import { projectTitle } from "../domain/selectors";
import { personalSetupOf, timeTrackingEnabled, updatePersonalSetup } from "../domain/onboarding";
import { serviceType } from "../domain/billing";
import type { Capabilities } from "./capabilities";
import { fromGraphTime, toGraphTime } from "./convert";
import type { GEvent } from "./pull";
import type { GraphTransport, KeyValueStore } from "./types";
import { EXPAND_TIME_PROPS, GraphError, PROP_KIND, PROP_LOCAL_ID, PROP_PROJECT, PROP_TASK, batchGet, delta, getAll, localId, propOf, trackDeltaKey } from "./util";
import { t as tr } from "../i18n";
import { appLog, kurz } from "../platform/applog";

/** Name beim Anlegen in Nutzersprache. Wiedererkannt wird der Kalender an der Eigenschaft BergworkKind = „time-calendar“,
 * ältere Kalender ohne Eigenschaft an ihrem damaligen Namen (Deutsch oder Englisch). */
export const timeCalendarName = () => tr("sync.bergworkTime");
export const timeCategory = () => tr("sync.bergworkTime2");
export const TIME_CALENDAR_MARK = "time-calendar";
const LEGACY_NAMES = ["Bergwork Zeiten", "Bergwork Time"]; // i18n-ignore
export const CALENDAR_LIST = `/me/calendars?$select=id,name&$top=100&$expand=singleValueExtendedProperties($filter=id eq '${PROP_KIND}')`;

type GCalendar = { id: string; name: string; singleValueExtendedProperties?: { id: string; value: string }[] };
export function findTimeCalendar(list: GCalendar[]): string | undefined {
  return (list.find((c) => propOf(c, PROP_KIND) === TIME_CALENDAR_MARK) ?? list.find((c) => LEGACY_NAMES.includes(c.name)))?.id;
}

export type SegKind = "activity" | "work";
type Seg = ActivityInterval | WorkInterval;

// ---------------------------------------------------------------- Einstellungen

export interface TimeSyncContext {
  /** Segmente ab diesem Zeitpunkt (ISO) werden übertragen – ältere bleiben nur in zeiten.json */
  from: string;
  /** Arbeitszeit ebenfalls als Termine */
  work: boolean;
}

/** Zeitkalender aktiv? Stempeluhr an, Kalender erlaubt, nicht abgeschaltet */
export function timeSyncOf(s: State, caps: Pick<Capabilities, "calendar"> | null, from: string): TimeSyncContext | undefined {
  if (!caps?.calendar || !s.me || !timeTrackingEnabled(s)) return undefined;
  const ps = personalSetupOf(s);
  if (ps.timeCalendar === false) return undefined;
  return { from, work: !!ps.timeCalendarWork };
}

// ---------------------------------------------------------------- Bergwork → Outlook

const taskRef = (s: State, id: ID | undefined) => {
  if (!id) return "";
  const g = s.tasks.find((t) => t.id === id)?.graph?.id;
  return g ? `g:${g}` : id;
};
const taskLocal = (s: State, ref: string | undefined) => (ref?.startsWith("g:") ? s.tasks.find((t) => t.graph?.id === ref.slice(2))?.id : ref || undefined);

/** Betreff, den Bergwork ohne eigenen Titel schreibt */
export function defaultSubject(s: State, a: Pick<ActivityInterval, "projectId" | "taskId">): string {
  if (!a.projectId) return tr("common.unassigned");
  const p = s.projects.find((x) => x.id === a.projectId);
  const task = a.taskId ? s.tasks.find((x) => x.id === a.taskId) : undefined;
  const head = p ? projectTitle(p, s) : tr("common.project");
  return task ? `${head} · ${task.title}` : head;
}

export function segmentSubject(s: State, x: Seg, kind: SegKind): string {
  if (kind === "work") return tr("common.workingTime");
  const a = x as ActivityInterval;
  return a.title ?? defaultSubject(s, a);
}

/** Felder, deren Änderung übertragen wird (`subject` ist abgeleitet: Titel bzw. Projekt · Aufgabe) */
export function segmentFields(s: State, x: Seg, kind: SegKind): Record<string, unknown> {
  if (kind === "work") return { start: x.start, end: x.end };
  const a = x as ActivityInterval;
  return { start: a.start, end: a.end, subject: segmentSubject(s, a, kind), projectId: a.projectId, taskId: a.taskId ?? null, serviceTypeId: a.serviceTypeId ?? null };
}

/** Termin-Körper (nur geänderte Teile, wenn `fields` angegeben) */
export function segmentBody(s: State, x: Seg, kind: SegKind, fields?: Record<string, unknown>): Record<string, unknown> {
  const want = (...k: string[]) => !fields || k.some((y) => y in fields);
  const body: Record<string, unknown> = {};
  if (want("subject")) body.subject = segmentSubject(s, x, kind);
  if (want("start", "end")) {
    body.start = toGraphTime(x.start);
    body.end = toGraphTime(x.end ?? x.start);
  }
  const a = kind === "activity" ? (x as ActivityInterval) : undefined;
  if (want("projectId", "taskId", "serviceTypeId")) {
    const p = a?.projectId ? s.projects.find((y) => y.id === a.projectId) : undefined;
    const task = a?.taskId ? s.tasks.find((y) => y.id === a.taskId) : undefined;
    const svc = serviceType(s, a?.serviceTypeId);
    const lines = kind === "work" ? [tr("common.workingTime")] : [tr("sync.project2", { value: p ? projectTitle(p, s) : tr("sync.unassigned") }), ...(task ? [tr("dnd.task2", { title: task.title })] : []), ...(svc ? [tr("sync.service", { name: svc.name })] : [])];
    body.body = { contentType: "text", content: lines.join("\n") };
    body.singleValueExtendedProperties = [
      { id: PROP_LOCAL_ID, value: x.id },
      { id: PROP_KIND, value: kind },
      { id: PROP_PROJECT, value: a?.projectId ?? "" },
      { id: PROP_TASK, value: taskRef(s, a?.taskId) },
    ];
  }
  if (!fields) {
    body.categories = [timeCategory()];
    body.sensitivity = "private";
    body.isReminderOn = false;
    body.showAs = "free";
  }
  return body;
}

// ---------------------------------------------------------------- Outlook → Bergwork: Abruf (Delta)

export interface TimeCalendarPull {
  calendarId?: string;
  /** Kalender existiert nicht mehr (in Outlook gelöscht) */
  missing?: boolean;
  items: GEvent[];
  removed: string[];
  full: boolean;
  from: string;
  to: string;
  /** erweiterte Eigenschaften unbekannter Termine (Delta liefert sie nicht) */
  props: Record<string, { id: string; value: string }[]>;
}

export interface TimeCalendarContext {
  calendarId?: string;
  /** Graph-ID ist schon einem Segment zugeordnet */
  known(graphId: string): boolean;
}

const UTC_PAGE = { prefer: 'outlook.timezone="UTC", odata.maxpagesize=100' };

/** Zeitkalender finden (Name), Änderungen per Delta lesen; Eigenschaften nur für unbekannte Termine nachladen */
export async function pullTimeCalendar(t: GraphTransport, kv: KeyValueStore, address: string, from: string, to: string, ctx: TimeCalendarContext): Promise<TimeCalendarPull> {
  const empty: TimeCalendarPull = { items: [], removed: [], full: false, from, to, props: {} };
  let calendarId = ctx.calendarId;
  if (!calendarId) {
    calendarId = findTimeCalendar(await getAll<GCalendar>(t, CALENDAR_LIST));
    if (!calendarId) return empty;
  }
  const key = `delta:time:${address.toLowerCase()}`;
  const saved = await kv.get<{ link: string; from: string; calendarId: string }>(key);
  // Zeitfenster weit gewandert oder anderer Kalender → neu von vorn
  const fresh = !saved || saved.calendarId !== calendarId || new Date(from).getTime() - new Date(saved.from).getTime() > 7 * 86_400_000;
  const q = new URLSearchParams({ startDateTime: fresh ? from : saved!.from, endDateTime: to });
  try {
    const result = await delta<GEvent>(t, `/me/calendars/${calendarId}/calendarView/delta?${q.toString()}`, fresh ? null : saved!.link, UTC_PAGE);
    await kv.set(key, { link: result.deltaLink, from: fresh ? from : saved!.from, calendarId });
    await trackDeltaKey(kv, key);
    const unknown = result.items.filter((e) => !ctx.known(e.id)).map((e) => e.id);
    const props: TimeCalendarPull["props"] = {};
    const got = await batchGet<{ id: string; singleValueExtendedProperties?: { id: string; value: string }[] }>(t, unknown.map((id) => `/me/events/${id}?$select=id&$expand=${EXPAND_TIME_PROPS}`));
    unknown.forEach((id, i) => (props[id] = got[i]?.singleValueExtendedProperties ?? []));
    return { calendarId, items: result.items, removed: result.removed, full: result.full, from, to, props };
  } catch (error) {
    if (error instanceof GraphError && error.status === 404) {
      await kv.set(key, null);
      return { ...empty, missing: true };
    }
    throw error;
  }
}

// ---------------------------------------------------------------- Outlook → Bergwork: Abbilden

const ms = (iso: string) => new Date(iso).getTime();

function notice(s: State, n: Omit<TimeNotice, "id" | "at">, now: Date) {
  s.timeNotices = [...(s.timeNotices ?? []).slice(-49), { id: `tn-${now.getTime().toString(36)}-${(s.timeNotices?.length ?? 0) + 1}`, at: now.toISOString(), ...n }];
}

/** Arbeitszeit so erweitern/anlegen, dass das Segment darin liegt (ohne andere Tätigkeiten anzufassen) */
export function coverWithWork(s: State, a: ActivityInterval) {
  const start = ms(a.start);
  const end = ms(a.end ?? a.start);
  const inside = s.work.find((w) => w.userId === a.userId && ms(w.start) <= start && (w.end ? ms(w.end) : Date.now()) >= end);
  if (inside) {
    a.workIntervalId = inside.id;
    return;
  }
  const touching = s.work.find((w) => w.userId === a.userId && w.end && ms(w.start) <= end && ms(w.end) >= start);
  if (touching) {
    if (ms(touching.start) > start) touching.start = a.start;
    if (touching.end && ms(touching.end) < end) touching.end = a.end;
    a.workIntervalId = touching.id;
    return;
  }
  const id = `work-${a.id}`;
  s.work.push({ id, userId: a.userId, start: a.start, end: a.end, closedBy: "out" });
  a.workIntervalId = id;
}

function applyActivityTimes(s: State, a: ActivityInterval, start: string, end: string, now: Date) {
  if (a.start === start && a.end === end) return false;
  const r = moveActivity(s, a.id, new Date(start), new Date(end), { extendWork: true });
  if (!r.ok) {
    // Outlook gewinnt bei den Zeiten; Überschneidung bleibt sichtbar
    a.start = start;
    a.end = end;
    coverWithWork(s, a);
    notice(s, { kind: "conflict", text: tr("sync.movedInOutlook", { defaultSubject: defaultSubject(s, a), toLowerCase: r.reason.toLowerCase() }), ref: a.id }, now);
  }
  return true;
}

function applyWorkTimes(s: State, w: WorkInterval, start: string, end: string, now: Date) {
  if (w.start === start && w.end === end) return false;
  w.start = start;
  if (w.end) w.end = end;
  // Tätigkeiten auf die neue Arbeitszeit kürzen; ganz herausgefallene werden gelöscht (wiederherstellbar)
  for (const a of s.activities.filter((x) => x.workIntervalId === w.id)) {
    if (ms(a.start) < ms(start)) a.start = start;
    if (a.end && ms(a.end) > ms(end)) a.end = end;
    if (a.end && ms(a.end) <= ms(a.start)) {
      s.activities = s.activities.filter((x) => x !== a);
      notice(s, { kind: "deleted", text: tr("sync.wasOutsideTheWorkingTime", { defaultSubject: defaultSubject(s, a) }), activity: structuredClone(a) }, now);
    }
  }
  return true;
}

function applySubject(s: State, a: ActivityInterval, subject: string) {
  const current = a.title ?? defaultSubject(s, a);
  if (subject === current) return false;
  if (subject === defaultSubject(s, a)) delete a.title;
  else a.title = subject;
  return true;
}

function removeSegment(s: State, kind: SegKind, x: Seg, now: Date) {
  if (kind === "activity") {
    const a = x as ActivityInterval;
    s.activities = s.activities.filter((y) => y.id !== a.id);
    notice(s, { kind: "deleted", text: tr("sync.deletedInOutlook", { segmentSubject: segmentSubject(s, a, kind) }), activity: structuredClone({ ...a, graph: undefined }) }, now);
  } else {
    const w = x as WorkInterval;
    const acts = s.activities.filter((a) => a.workIntervalId === w.id);
    s.work = s.work.filter((y) => y.id !== w.id);
    // Tätigkeiten bleiben (eigene Termine); ohne Arbeitszeit bekommen sie eine passende neue
    for (const a of acts) coverWithWork(s, a);
    notice(s, { kind: "deleted", text: tr("sync.deletedInOutlookWorkingTime"), work: structuredClone({ ...w, graph: undefined }) }, now);
  }
}

/**
 * Ergebnis des Abrufs in den Zustand (über `applyExternal`, also nie im Undo-Verlauf).
 * `pending` = Segmente mit noch nicht übertragener eigener Änderung: deren Konflikt löst die Übertragung (If-Match).
 * Liefert die Zahl der geänderten Segmente.
 */
export function applyTimeCalendar(s: State, pull: TimeCalendarPull, pending: Set<ID>, now = new Date()): number {
  const docs = (s.graph ??= { pending: 0 }).docs ?? {};
  let changes = 0;
  if (pull.missing) {
    // Kalender in Outlook gelöscht: Abgleich für diese Person aus, Segmente bleiben
    delete docs.timeCalendar;
    s.graph.docs = docs;
    for (const x of [...s.activities, ...s.work]) {
      if (x.userId !== s.me || !x.graph) continue;
      delete x.graph;
      changes += 1;
    }
    updatePersonalSetup(s, { timeCalendar: false });
    notice(s, { kind: "conflict", text: tr("sync.calendarWasDeletedInOutlook", { name: timeCalendarName() }) }, now);
    return changes;
  }
  if (!pull.calendarId) return 0;
  s.graph.docs = { ...docs, timeCalendar: { id: pull.calendarId } };

  const mine = <T extends Seg>(list: T[]) => list.filter((x) => x.userId === s.me);
  const byGid = new Map<string, { kind: SegKind; x: Seg }>();
  const byLocal = new Map<string, { kind: SegKind; x: Seg }>();
  for (const a of mine(s.activities)) {
    if (a.graph?.id) byGid.set(a.graph.id, { kind: "activity", x: a });
    byLocal.set(a.id, { kind: "activity", x: a });
  }
  for (const w of mine(s.work)) {
    if (w.graph?.id) byGid.set(w.graph.id, { kind: "work", x: w });
    byLocal.set(w.id, { kind: "work", x: w });
  }

  const seen = new Set<string>();
  for (const g of pull.items) {
    seen.add(g.id);
    if (g.isAllDay || g.isCancelled) continue;
    const props = pull.props[g.id] ?? g.singleValueExtendedProperties ?? [];
    const item = { singleValueExtendedProperties: props };
    const kind: SegKind = propOf(item, PROP_KIND) === "work" ? "work" : "activity";
    const hit = byGid.get(g.id) ?? byLocal.get(propOf(item, PROP_LOCAL_ID) ?? "");
    const start = fromGraphTime(g.start);
    const end = fromGraphTime(g.end);
    if (hit) {
      if (pending.has(hit.x.id)) continue;
      const x = hit.x;
      let changed = !x.graph || x.graph.id !== g.id || x.graph.etag !== g.changeKey;
      x.graph = { ...(x.graph ?? {}), id: g.id, etag: g.changeKey, webUrl: g.webLink ?? x.graph?.webUrl };
      if (hit.kind === "activity") {
        const a = x as ActivityInterval;
        if (!a.end) continue;
        changed = applyActivityTimes(s, a, start, end, now) || changed;
        changed = applySubject(s, a, g.subject ?? "") || changed;
      } else changed = applyWorkTimes(s, x as WorkInterval, start, end, now) || changed;
      if (changed) changes += 1;
      continue;
    }
    // Neu in Outlook (oder auf einem anderen Gerät angelegt): übernehmen – außer hier eben gelöscht, Löschen wartet noch
    // (sonst käme der Block zurück und läge im Weg, #208)
    const local = propOf(item, PROP_LOCAL_ID);
    if (local && pending.has(local)) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "zeit", `Zeitkalender: Segment ${kurz(local)} hier gelöscht, Löschen wartet – nicht zurückgeholt`);
      continue;
    }
    if (kind === "work") {
      s.work.push({ id: local ?? localId("work", g.id), userId: s.me, start, end, closedBy: "out", graph: { id: g.id, etag: g.changeKey, webUrl: g.webLink } });
      changes += 1;
      continue;
    }
    const projectId = propOf(item, PROP_PROJECT) ?? "";
    const known = s.projects.some((p) => p.id === projectId);
    const taskId = known ? taskLocal(s, propOf(item, PROP_TASK)) : undefined;
    const a: ActivityInterval = { id: local ?? localId("act", g.id), userId: s.me, workIntervalId: "", projectId: known ? projectId : "", start, end, source: local ? undefined : "outlook", graph: { id: g.id, etag: g.changeKey, webUrl: g.webLink } };
    if (taskId) a.taskId = taskId;
    if (!a.projectId || (g.subject ?? "") !== defaultSubject(s, a)) a.title = g.subject ?? "";
    s.activities.push(a);
    coverWithWork(s, a);
    if (!a.projectId) notice(s, { kind: "created", text: tr("sync.takenFromOutlook", { value: a.title || tr("common.event") }), ref: a.id }, now);
    changes += 1;
  }

  // In Outlook gelöscht (Delta: @removed; vollständiger Abruf: fehlt im Zeitfenster). Löschen gewinnt immer.
  const gone = new Set(pull.removed);
  if (pull.full)
    for (const [gid, hit] of byGid) {
      const x = hit.x;
      if (!seen.has(gid) && x.end && ms(x.start) >= ms(pull.from) && ms(x.start) < ms(pull.to)) gone.add(gid);
    }
  for (const gid of gone) {
    const hit = byGid.get(gid);
    if (!hit || (hit.kind === "activity" && !s.activities.includes(hit.x as ActivityInterval)) || (hit.kind === "work" && !s.work.includes(hit.x as WorkInterval))) continue;
    removeSegment(s, hit.kind, hit.x, now);
    changes += 1;
  }
  return changes;
}

// ---------------------------------------------------------------- Hinweise (Oberfläche)

/** Gelöschtes Segment wiederherstellen (eigene Aktion → eigener Undo-Schritt, wird neu nach Outlook übertragen) */
export function restoreNotice(s: State, noticeId: ID): boolean {
  const n = s.timeNotices?.find((x) => x.id === noticeId);
  if (!n) return false;
  if (n.activity && !s.activities.some((a) => a.id === n.activity!.id)) {
    const a: ActivityInterval = { ...structuredClone(n.activity), graph: undefined };
    s.activities.push(a);
    coverWithWork(s, a);
  }
  if (n.work && !s.work.some((w) => w.id === n.work!.id)) s.work.push({ ...structuredClone(n.work), graph: undefined });
  s.timeNotices = (s.timeNotices ?? []).filter((x) => x.id !== noticeId);
  return true;
}

export function dismissNotice(s: State, noticeId: ID) {
  s.timeNotices = (s.timeNotices ?? []).filter((x) => x.id !== noticeId);
}
