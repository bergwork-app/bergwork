// Auswertung der Zeiten: wer sieht was (Freigabe in der Einrichtung, BetrVG/DSGVO), Filter, Gruppieren,
// Verlauf, Soll/Ist mit Pausen, Budgetverbrauch je Projekt, Auslastung je Person. Reine Funktionen.

import type { ActivityInterval, ID, InsightsPolicy, Person, RightPolicy, State, TaskColor, WorkInterval } from "./types";
import { addDays, dayKey, fmtDate, fmtMonth, isoWeek, startOfDay, startOfMonth, startOfWeek, weekdayShort } from "./dates";
import { billingSetup, budgetOf, budgetTotals, isBillable, isBilled, rateFor, serviceType } from "./billing";
import { bucketOf, isOpenTask, tasksOf } from "./selectors";
import { canManageCompany, ensureSetup } from "./onboarding";
import { breakRules, currencyOf, isAbsence, requiredBreak, scheduleOf } from "./regional";
import { dayShare, holidaySetting, type HolidayId } from "./holidays";
import { t as tr } from "../i18n";
import { fmtCurrency } from "../i18n/format";
import { activitiesOfWork, memoOn, projectIndex, projectPosition, taskById, taskPositionInProject } from "./indexes";
import { meetingTime } from "./termin-zeit";

// ---------------------------------------------------------------- Wer sieht was

export const DEFAULT_POLICY: InsightsPolicy = { others: "off", viewers: "owners", viewerIds: [] };

export function insightsPolicy(s: State): InsightsPolicy {
  return s.setup?.insights ?? DEFAULT_POLICY;
}

/**
 * Sichtweite eines Betrachters: `own` = nur eigene Zeiten, `projects` = Summen aller (ohne Personen),
 * `people` = alles. Projektleitung sieht in ihren Projekten, was die Freigabe hergibt.
 */
export type Reach = "own" | "projects" | "people";

export function canViewOthers(s: State, viewer: ID = s.me, projectId?: ID | null): boolean {
  const policy = insightsPolicy(s);
  if (policy.others === "off") return false;
  const p = s.people.find((x) => x.id === viewer);
  const roles = p?.msRoles ?? [];
  if (roles.includes("global-admin")) return true;
  if (projectId && s.projects.find((x) => x.id === projectId)?.ownerId === viewer) return true;
  const owner = roles.includes("team-owner");
  const member = !p?.msRoles || owner || roles.includes("team-member");
  const by: Record<RightPolicy, boolean> = { members: member, owners: owner, selected: owner || policy.viewerIds.includes(viewer) };
  return by[policy.viewers];
}

export function reachOf(s: State, viewer: ID = s.me, projectId?: ID | null): Reach {
  return canViewOthers(s, viewer, projectId) ? (insightsPolicy(s).others === "people" ? "people" : "projects") : "own";
}

/**
 * Darf der Betrachter in der Auswertung eines Projekts die Stunden aller einblenden (Rückmeldung 26.11.2026: Stunden
 * eines Projekts sollen für das Team sichtbar sein, wenn man sie sehen will)? Standard:
 * Unternehmensverwaltung und Projektleitung; mit `projectHours: "all"` jedes Mitglied in seinen Projekten. Die Regel
 * steuert die Anzeige – wer Zugriff auf den Projektordner hat, kann die Stundendateien dort trotzdem lesen.
 */
export function canShowProjectHours(s: State, viewer: ID = s.me, projectId?: ID | null): boolean {
  const project = projectId ? s.projects.find((x) => x.id === projectId) : undefined;
  if (!project || !projectHoursShared(s)) return false;
  if (project.ownerId === viewer || canManageCompany(s.people.find((x) => x.id === viewer), s)) return true;
  return insightsPolicy(s).projectHours === "all" && project.memberIds.includes(viewer);
}

/**
 * Werden Stunden je Projekt überhaupt in den Projektordner geschrieben? Erst, wenn die Verwaltung es ausdrücklich
 * einschaltet (Einstellung „Stunden im Projekt“): Projektordner können mit Externen geteilt sein, und wer Zugriff auf den
 * Ordner hat, kann die Stundendateien lesen (Wache 26.11.2026 vor 0.1.39)
 */
export const projectHoursShared = (s: State): boolean => {
  const mode = insightsPolicy(s).projectHours;
  return mode === "leads" || mode === "all";
};

/** Sichtweite in der Projekt-Auswertung: wie `reachOf`, mit eingeschaltetem „Alle Stunden“ je Person, wenn erlaubt */
export function projectReach(s: State, projectId: ID, all: boolean, viewer: ID = s.me): Reach {
  const base = reachOf(s, viewer, projectId);
  return all && base !== "people" && canShowProjectHours(s, viewer, projectId) ? "people" : base;
}

/** Freigabe ändern (nur wer die Einrichtung ändern darf – prüft die Oberfläche) */
export function setInsightsPolicy(s: State, patch: Partial<InsightsPolicy>, by: ID = s.me, now = new Date()) {
  const setup = ensureSetup(s);
  const next = { ...(setup.insights ?? DEFAULT_POLICY), ...patch };
  if (patch.others && patch.others !== "off" && (setup.insights?.others ?? "off") === "off") {
    next.allowedAt = now.toISOString();
    next.allowedBy = by;
  }
  if (next.others === "off") {
    delete next.allowedAt;
    delete next.allowedBy;
  }
  // „Stunden im Projekt“ (#218): ausdrücklich von geteilt auf „Nicht teilen“ → Zeitstempel, die Geräte räumen ihre
  // eigenen Stundendateien einmal ab (graph/hours-share.ts); wieder eingeschaltet → nichts löschen
  if ("projectHours" in patch) {
    const on = (m: InsightsPolicy["projectHours"]) => m === "leads" || m === "all";
    if (on(next.projectHours)) delete next.projectHoursOffAt;
    else if (on(setup.insights?.projectHours)) next.projectHoursOffAt = now.toISOString();
  }
  setup.insights = next;
}

/**
 * „Nicht teilen“ erneut anstoßen (#225, nur die Verwaltung): neuer Zeitstempel, jedes Gerät versucht seine liegen
 * gebliebenen Stundendateien noch einmal (graph/hours-share.ts `hoursOffAt`). Eingeschaltet bzw. nie umgeschaltet: nichts
 */
export function retryProjectHoursOff(s: State, now = new Date()) {
  const setup = ensureSetup(s);
  if (!setup.insights?.projectHoursOffAt || projectHoursShared(s)) return;
  setup.insights = { ...setup.insights, projectHoursOffAt: now.toISOString() };
}

// ---------------------------------------------------------------- Filter

export interface InsightsFilter {
  from: Date;
  to: Date;
  projectIds?: ID[];
  userIds?: ID[];
  /** "none" = ohne Leistung */
  serviceIds?: ID[];
  billable?: "yes" | "no";
  status?: "open" | "billed";
  /** nur nicht zugeordnete */
  unassigned?: boolean;
}

export interface Seg {
  a: ActivityInterval;
  ms: number;
  /** Segment einer anderen Person, deren Einzelzeiten der Betrachter nicht sehen darf */
  hidden: boolean;
}

const t = (iso: string) => new Date(iso).getTime();
/** Ende in ms (laufend: jetzt) – abgeschlossene je Segment gemerkt */
const endMs = new WeakMap<object, number>();
const endOf = (i: { end?: string }, now: Date) => {
  if (!i.end) return now.getTime();
  let v = endMs.get(i);
  if (v === undefined) endMs.set(i, (v = t(i.end)));
  return v;
};

/** Tätigkeitssegmente im Zeitraum (Beginn zählt), sichtbar für den Betrachter */
/** Beginn eines Segments in ms – je Segment gemerkt (Auswertungen laufen oft über alle Zehntausende) */
const startMs = new WeakMap<ActivityInterval, number>();
const startOf = (a: ActivityInterval) => {
  let v = startMs.get(a);
  if (v === undefined) startMs.set(a, (v = t(a.start)));
  return v;
};

export function segments(s: State, f: InsightsFilter, opts: { viewer?: ID; reach: Reach; now?: Date }): Seg[] {
  const now = opts.now ?? new Date();
  const viewer = opts.viewer ?? s.me;
  const from = f.from.getTime();
  const to = f.to.getTime();
  const out: Seg[] = [];
  // vergangene Projekttermine wie gebuchte Zeit (#289, domain/termin-zeit.ts): ohne Freigabe nur der eigene Kalender
  const who = opts.reach === "own" ? [viewer] : f.userIds?.length ? f.userIds : undefined;
  const meetings = f.unassigned ? [] : meetingTime(s, f.from, f.to, now, who);
  for (const list of [s.activities, meetings])
  for (const a of list) {
    const start = startOf(a);
    if (start < from || start >= to) continue;
    const own = a.userId === viewer;
    if (!own && opts.reach === "own") continue;
    if (f.userIds?.length && !f.userIds.includes(a.userId)) continue;
    if (f.projectIds?.length && !f.projectIds.includes(a.projectId)) continue;
    if (f.unassigned && a.projectId) continue;
    if (f.serviceIds?.length && !f.serviceIds.includes(a.serviceTypeId ?? "none")) continue;
    if (f.billable && (f.billable === "yes") !== isBillable(s, a)) continue;
    if (f.status && (f.status === "billed") !== isBilled(a)) continue;
    out.push({ a, ms: Math.max(0, endOf(a, now) - start), hidden: !own && opts.reach !== "people" });
  }
  return out;
}

// ---------------------------------------------------------------- Gruppieren

export type GroupBy = "project" | "task" | "bucket" | "person" | "service" | "billable" | "status" | "origin";

export const GROUP_LABEL: Record<GroupBy, string> = {
  get project() { return tr("common.project"); },
  get task() { return tr("common.task"); },
  get bucket() { return tr("projects.bucket"); },
  get person() { return tr("common.person"); },
  get service() { return tr("insights.service"); },
  get billable() { return tr("insights.billable"); },
  get status() { return tr("insights.billingStatus"); },
  get origin() { return tr("insights.origin"); },
};

export interface Group {
  key: string;
  label: string;
  color: TaskColor;
  /** Zeit aus Projektterminen (domain/termin-zeit.ts): Kalendersymbol statt Erklärtext */
  event?: boolean;
  ms: number;
  billableMs: number;
  /** Betrag (Verkaufssatz × abrechenbare Zeit); null = kein Satz hinterlegt */
  amount: number | null;
  cost: number | null;
  ids: ID[];
}

/**
 * Kategoriale Reihenfolge (geprüft mit dem Palettenprüfer: Normalsicht bestanden, Farbenblindheit im Grenzbereich →
 * immer mit Legende, 2-px-Lücken und Beschriftung). Rot bleibt für Fehler/Überschreitung reserviert.
 * Farbe folgt dem Eintrag (feste Position in seiner Liste), nie dem Rang.
 */
export const CATEGORICAL: TaskColor[] = ["blue", "orange", "green", "purple", "yellow", "pink"];
const byIndex = (i: number): TaskColor => (i < 0 ? "grey" : CATEGORICAL[i % CATEGORICAL.length]!);

/** Schlüssel, Beschriftung und Farbe eines Segments in einer Gruppierung */
export function groupKey(s: State, seg: Seg, by: GroupBy): { key: string; label: string; color: TaskColor; event?: boolean } {
  const a = seg.a;
  const meeting = a.source === "event";
  switch (by) {
    case "project": {
      const proj = projectIndex(s)?.get(a.projectId) ?? s.projects.find((p) => p.id === a.projectId);
      return a.projectId ? { key: a.projectId, label: proj ? proj.name : tr("insights.deletedProject"), color: byIndex(projectPosition(s, a.projectId)) } : { key: "", label: tr("common.unassigned"), color: "grey" };
    }
    case "task": {
      if (!a.projectId) return { key: "", label: tr("common.unassigned"), color: "grey" };
      // Termin: eigene Zeile je Termin bzw. Serie (Vorkommen `<Serie>@<Tag>`), Farbe fest je Termin
      if (meeting) {
        const id = (a.eventId ?? a.id).split("@")[0]!;
        return { key: `ev:${id}`, label: a.title || tr("common.event"), color: byIndex(stableIndex(id)), event: true };
      }
      const task = a.taskId ? taskById(s, a.taskId) : undefined;
      return task ? { key: task.id, label: task.title, color: byIndex(taskPositionInProject(s, task)) } : { key: `p:${a.projectId}`, label: tr("common.noTask"), color: "grey" };
    }
    case "bucket": {
      const task = a.taskId ? taskById(s, a.taskId) : undefined;
      const bucket = task ? bucketOf(s, task) : undefined;
      return bucket ? { key: bucket.id, label: bucket.name, color: byIndex(bucket.order) } : { key: "", label: tr("common.noBucket"), color: "grey" };
    }
    case "person": {
      if (seg.hidden) return { key: "others", label: tr("insights.other"), color: "grey" };
      const p = s.people.find((x) => x.id === a.userId);
      return { key: a.userId, label: p?.name ?? tr("common.unknown"), color: byIndex(s.people.findIndex((x) => x.id === a.userId)) };
    }
    case "service": {
      const svc = serviceType(s, a.serviceTypeId);
      return svc ? { key: svc.id, label: svc.name, color: byIndex(billingSetup(s).serviceTypes.indexOf(svc)) } : { key: "none", label: tr("insights.noService"), color: "grey" };
    }
    case "billable":
      return isBillable(s, a) ? { key: "yes", label: tr("insights.billable"), color: "blue" } : { key: "no", label: tr("insights.notBillable"), color: "grey" };
    case "status":
      return isBilled(a) ? { key: "billed", label: tr("insights.billed"), color: "blue" } : { key: "open", label: tr("common.open"), color: "orange" };
    case "origin":
      if (meeting) return { key: "event", label: tr("common.event"), color: "purple", event: true };
      if (a.source === "outlook") return { key: "outlook", label: "Outlook", color: "green" };
      if (a.source === "manual") return { key: "manual", label: tr("insights.originManual"), color: "orange" };
      return { key: "timer", label: tr("insights.originTimer"), color: "blue" };
  }
}

/** Feste Position aus einer ID (Farbe folgt dem Eintrag, nicht dem Rang) */
function stableIndex(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * Sätze eines Segments (Satzsuche über alle Sätze je Segment) – je Segment gemerkt, solange Einrichtung (Sätze) und
 * Personen (Rollen) gleich bleiben: Auswertungen laufen über Zehntausende Segmente.
 */
const ratesRoot = new WeakMap<object, unknown>();
let lastRates: { s: State; cache: WeakMap<ActivityInterval, { sell: number | null; cost: number | null }> | null } | null = null;
function ratesOf(s: State, a: ActivityInterval): { sell: number | null; cost: number | null } {
  const make = () => ({ sell: rateFor(s, a, "sell")?.amount ?? null, cost: rateFor(s, a, "cost")?.amount ?? null });
  // gleicher Zustand wie beim letzten Aufruf: Zwischenspeicher direkt (wird je Segment gefragt)
  if (lastRates?.s !== s) lastRates = { s, cache: memoOn(ratesRoot, [s.setup, s.people], "", () => new WeakMap<ActivityInterval, { sell: number | null; cost: number | null }>()) };
  const cache = lastRates.cache;
  if (!cache) return make();
  let v = cache.get(a);
  if (!v) cache.set(a, (v = make()));
  return v;
}

export function amountOf(s: State, a: ActivityInterval, ms: number, kind: "sell" | "cost" = "sell"): number | null {
  const rate = ratesOf(s, a)[kind];
  if (rate === null) return null;
  if (kind === "sell" && !isBillable(s, a)) return 0;
  return (rate * ms) / 3_600_000;
}

export function groupSegments(s: State, segs: Seg[], by: GroupBy): Group[] {
  const map = new Map<string, Group>();
  for (const seg of segs) {
    const g = groupKey(s, seg, by);
    let x = map.get(g.key);
    if (!x) {
      x = { ...g, ms: 0, billableMs: 0, amount: null, cost: null, ids: [] };
      map.set(g.key, x);
    }
    x.ms += seg.ms;
    if (isBillable(s, seg.a)) x.billableMs += seg.ms;
    const amount = amountOf(s, seg.a, seg.ms);
    if (amount !== null) x.amount = (x.amount ?? 0) + amount;
    const cost = amountOf(s, seg.a, seg.ms, "cost");
    if (cost !== null) x.cost = (x.cost ?? 0) + cost;
    x.ids.push(seg.a.id);
  }
  return [...map.values()].sort((a, b) => b.ms - a.ms);
}

export function totals(s: State, segs: Seg[]) {
  let ms = 0;
  let billableMs = 0;
  let unassignedMs = 0;
  let openBillableMs = 0;
  let amount: number | null = null;
  let openAmount: number | null = null;
  let cost: number | null = null;
  for (const seg of segs) {
    ms += seg.ms;
    if (!seg.a.projectId) unassignedMs += seg.ms;
    const billable = isBillable(s, seg.a);
    if (billable) billableMs += seg.ms;
    if (billable && !isBilled(seg.a)) openBillableMs += seg.ms;
    const x = amountOf(s, seg.a, seg.ms);
    if (x !== null) {
      amount = (amount ?? 0) + x;
      if (!isBilled(seg.a)) openAmount = (openAmount ?? 0) + x;
    }
    const c = amountOf(s, seg.a, seg.ms, "cost");
    if (c !== null) cost = (cost ?? 0) + c;
  }
  return { ms, billableMs, unassignedMs, openBillableMs, amount, openAmount, cost, count: segs.length };
}

// ---------------------------------------------------------------- Verlauf

export type Grain = "day" | "week" | "month";

export interface Bin {
  key: string;
  label: string;
  /** längere Beschriftung (Tooltip, Kopf der Segmentliste) */
  title: string;
  from: Date;
  to: Date;
  ms: number;
  parts: { key: string; ms: number }[];
  ids: ID[];
}

export function grainFor(from: Date, to: Date): Grain {
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
  if (days <= 31) return "day";
  if (days <= 190) return "week";
  return "month";
}

export function bins(from: Date, to: Date, grain: Grain): Bin[] {
  const out: Bin[] = [];
  let cur = grain === "day" ? startOfDay(from) : grain === "week" ? startOfWeek(from) : startOfMonth(from);
  while (cur < to) {
    const next = grain === "day" ? addDays(cur, 1) : grain === "week" ? addDays(cur, 7) : new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    const label = grain === "day" ? (to.getTime() - from.getTime() <= 8 * 86_400_000 ? weekdayShort(cur) : String(cur.getDate())) : grain === "week" ? tr("common.w", { isoWeek: isoWeek(cur) }) : fmtMonth(cur).split(" ")[0]!.slice(0, 3);
    const title = grain === "day" ? fmtDate(cur, { weekday: true }) : grain === "week" ? tr("insights.w", { isoWeek: isoWeek(cur), date: fmtDate(cur), date2: fmtDate(addDays(next, -1)) }) : fmtMonth(cur);
    out.push({ key: dayKey(cur), label, title, from: cur, to: next, ms: 0, parts: [], ids: [] });
    cur = next;
  }
  return out;
}

/** Segmente auf Zeitabschnitte verteilen, je Abschnitt nach Gruppe aufgeteilt */
export function series(s: State, segs: Seg[], from: Date, to: Date, grain: Grain, by: GroupBy): Bin[] {
  const out = bins(from, to, grain);
  for (const seg of segs) {
    const start = t(seg.a.start);
    const bin = out.find((b) => start >= b.from.getTime() && start < b.to.getTime());
    if (!bin) continue;
    const key = groupKey(s, seg, by).key;
    bin.ms += seg.ms;
    bin.ids.push(seg.a.id);
    const part = bin.parts.find((p) => p.key === key);
    if (part) part.ms += seg.ms;
    else bin.parts.push({ key, ms: seg.ms });
  }
  return out;
}

// ---------------------------------------------------------------- Arbeitszeit: Soll/Ist, Pausen

export interface DayWork {
  day: string;
  work: number;
  target: number;
  pause: number;
  first?: Date;
  last?: Date;
  /** Pause unter der Mindestpause des Landesprofils (`domain/regional.ts`, z. B. DE: > 6 h → 30 min, > 9 h → 45 min) */
  shortBreak: boolean;
  /** ganztägige Abwesenheit (Titel des Termins); an Feiertagen leer, damit der Tag nicht doppelt zählt */
  absent?: string;
  /** gesetzlicher Feiertag an einem Arbeitstag oder gearbeiteten Tag (`domain/holidays.ts`), Soll 0 */
  holiday?: HolidayId;
}

/** Sollzeit eines Tages: Wochenstunden gleichmäßig auf die Arbeitstage (persönlich, sonst Outlook, sonst 40 h Mo–Fr) */
export function targetPerDay(s: State, userId: ID, day: Date): number {
  const { days, weekHours } = scheduleOf(s, userId);
  if (!days.includes(day.getDay())) return 0;
  return (weekHours / Math.max(1, days.length)) * 3_600_000;
}

/**
 * Arbeitsintervalle (nach Beginn sortiert) und Abwesenheiten einer Person – je Datenstand einmal für alle Personen
 * (Auslastung fragt jede Person; vorher je Person über alle Intervalle und alle Termine). Ohne übernommene Listen
 * (Entwurf, Test) direkt.
 */
const compareText = new Intl.Collator().compare;
type Absence = { from: number; to: number; title: string };
const personWorkRoot = new WeakMap<object, unknown>();
/** Intervalle je Tag (lokaler Tagesbeginn in ms, Beginn zählt), Reihenfolge nach Beginn */
type WorkByDay = Map<number, WorkInterval[]>;
function workByDay(work: WorkInterval[]): WorkByDay {
  const byDay: WorkByDay = new Map();
  for (const w of work) {
    const key = startOfDay(new Date(w.start)).getTime();
    const list = byDay.get(key);
    if (list) list.push(w);
    else byDay.set(key, [w]);
  }
  return byDay;
}
function personWork(s: State, userId: ID): { work: WorkInterval[]; byDay: () => WorkByDay } {
  const make = () => {
    const by = new Map<ID, WorkInterval[]>();
    for (const w of s.work) {
      const list = by.get(w.userId);
      if (list) list.push(w);
      else by.set(w.userId, [w]);
    }
    const out = new Map<ID, { work: WorkInterval[]; byDay: () => WorkByDay }>();
    for (const [id, list] of by) {
      list.sort((a, b) => compareText(a.start, b.start));
      let days: WorkByDay | null = null;
      out.set(id, { work: list, byDay: () => (days ??= workByDay(list)) });
    }
    return out;
  };
  const by = memoOn(personWorkRoot, [s.work], "", make);
  if (by) return by.get(userId) ?? { work: [], byDay: () => new Map() };
  const work = s.work.filter((w) => w.userId === userId).sort((a, b) => compareText(a.start, b.start));
  return { work, byDay: () => workByDay(work) };
}
/** Beginn eines Arbeitsintervalls in ms (je Intervall gemerkt) */
const workStartMs = new WeakMap<WorkInterval, number>();
const workStart = (w: WorkInterval) => {
  let v = workStartMs.get(w);
  if (v === undefined) workStartMs.set(w, (v = t(w.start)));
  return v;
};
const absenceRoot = new WeakMap<object, unknown>();
function personAbsences(s: State, userId: ID): Absence[] {
  const make = () => {
    const by = new Map<ID, Absence[]>();
    for (const x of s.events) {
      if (!isAbsence(s, x)) continue;
      const list = by.get(x.ownerId);
      const a = { from: t(x.start), to: t(x.end), title: x.title };
      if (list) list.push(a);
      else by.set(x.ownerId, [a]);
    }
    return by;
  };
  const by = memoOn(absenceRoot, [s.events, s.setup], "", make);
  return by ? (by.get(userId) ?? []) : s.events.filter((x) => x.ownerId === userId && isAbsence(s, x)).map((x) => ({ from: t(x.start), to: t(x.end), title: x.title }));
}

/**
 * Im Leerlauf vorrechnen, was jede Auswertung je Segment braucht (Beginn, Ende, Sätze): sonst bezahlt das erste
 * Öffnen der Unternehmensauswertung die Satzsuche für Zehntausende Segmente. Schritte zu ~1 500 Segmenten.
 */
export function* warmInsights(s: State, now = new Date()): Generator<void> {
  const list = s.activities;
  for (let i = 0; i < list.length; i += 1500) {
    for (const a of list.slice(i, i + 1500)) {
      startOf(a);
      if (a.end) endOf(a, now);
      ratesOf(s, a);
      isBillable(s, a);
    }
    yield;
  }
  for (const p of s.people) {
    for (const w of personWork(s, p.id).byDay().values()) for (const x of w) workStart(x);
    personAbsences(s, p.id);
  }
}

export function workDays(s: State, userId: ID, from: Date, to: Date, now = new Date()): DayWork[] {
  const out: DayWork[] = [];
  const rules = breakRules(s);
  // je Tag (Beginn zählt) und Abwesenheiten der Person einmal je Datenstand statt je Tag über alles
  const byDay = personWork(s, userId).byDay();
  // Abwesenheit: ganztägiger Termin, in Outlook „Abwesend“ oder mit einer Abwesenheitskategorie des Unternehmens
  const absences = personAbsences(s, userId);
  // gesetzliche Feiertage des Unternehmens (Bundesland) und halbe Tage 24./31.12.
  const holidays = holidaySetting(s);
  // vergangene Projekttermine zählen zur Arbeitszeit (#289): als weitere Spannen des Tages, Überschneidung einmal
  const meetingsByDay = new Map<number, WorkInterval[]>();
  for (const a of meetingTime(s, startOfDay(from), to, now, [userId])) {
    const key = startOfDay(new Date(a.start)).getTime();
    const w: WorkInterval = { id: a.id, userId, start: a.start, end: a.end };
    const list = meetingsByDay.get(key);
    if (list) list.push(w);
    else meetingsByDay.set(key, [w]);
  }
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) {
    const d0 = d.getTime();
    const d1 = addDays(d, 1).getTime();
    const worked = (byDay.get(d0) ?? []).filter((w) => workStart(w) >= d0 && workStart(w) < d1);
    const extra = meetingsByDay.get(d0);
    const today = extra ? [...worked, ...extra].sort((a, b) => workStart(a) - workStart(b)) : worked;
    let sum = 0;
    let pause = 0;
    let prevEnd: number | undefined;
    // überschneidende Arbeitszeiten (#208, erlaubt): gemeinsame Zeit einmal, Pause nur in echten Lücken
    for (const w of today) {
      const from = prevEnd === undefined ? workStart(w) : Math.max(workStart(w), prevEnd);
      sum += Math.max(0, endOf(w, now) - from);
      if (prevEnd !== undefined) pause += Math.max(0, workStart(w) - prevEnd);
      prevEnd = Math.max(prevEnd ?? -Infinity, endOf(w, now));
    }
    const base = targetPerDay(s, userId, d);
    const { share, holiday: h } = dayShare(holidays, d);
    // Feiertag nur, wo er etwas ändert oder gearbeitet wurde (Teilzeit: freier Wochentag bleibt frei)
    const holiday = h && (base > 0 || sum > 0) ? h : undefined;
    // eingetragene Abwesenheit (z. B. „Feiertag“ als Abwesend) am Feiertag zählt nicht zusätzlich
    const absent = holiday ? undefined : absences.find((x) => x.from < d1 && x.to > d0)?.title;
    const future = d0 > now.getTime();
    const target = absent || future ? 0 : base * share;
    const need = requiredBreak(rules, sum);
    out.push({
      day: dayKey(d),
      work: sum,
      target,
      pause,
      first: today[0] ? new Date(today[0].start) : undefined,
      last: today.length ? new Date(Math.max(...today.map((w) => endOf(w, now)))) : undefined,
      shortBreak: need > 0 && pause < need * 60_000 && !today.some((w) => !w.end),
      absent,
      holiday,
    });
  }
  return out;
}

export function workSummary(days: DayWork[]) {
  const worked = days.filter((d) => d.work > 0);
  const work = days.reduce((n, d) => n + d.work, 0);
  const target = days.reduce((n, d) => n + d.target, 0);
  return {
    work,
    target,
    balance: work - target,
    days: worked.length,
    avgPause: worked.length ? worked.reduce((n, d) => n + d.pause, 0) / worked.length : 0,
    shortBreaks: days.filter((d) => d.shortBreak).length,
    absent: days.filter((d) => d.absent).length,
    holidays: days.filter((d) => d.holiday).length,
  };
}

// ---------------------------------------------------------------- Projekt: Budget, Verbrauch

export interface ProjectFigures {
  projectId: ID;
  ms: number;
  billableMs: number;
  amount: number | null;
  cost: number | null;
  openAmount: number | null;
  openBillableMs: number;
  budgetHours?: number;
  budgetAmount?: number;
  budgetFrom: "project" | "template" | null;
  /** Anteil verbraucht (Stunden, sonst Betrag), 0..∞ */
  used: number | null;
  openTasks: number;
  doneTasks: number;
}

export function projectFigures(s: State, projectId: ID, segs: Seg[]): ProjectFigures {
  const mine = segs.filter((x) => x.a.projectId === projectId);
  const sum = totals(s, mine);
  const { budget, from } = budgetOf(s, projectId);
  const b = budgetTotals(budget);
  const tasks = tasksOf(s, projectId);
  const open = tasks.filter((x) => isOpenTask(s, x)).length;
  const used = b.hours ? sum.ms / 3_600_000 / b.hours : b.amount && sum.amount !== null ? sum.amount / b.amount : null;
  return {
    projectId,
    ms: sum.ms,
    billableMs: sum.billableMs,
    amount: sum.amount,
    cost: sum.cost,
    openAmount: sum.openAmount,
    openBillableMs: sum.openBillableMs,
    budgetHours: b.hours,
    budgetAmount: b.amount,
    budgetFrom: from,
    used,
    openTasks: open,
    doneTasks: tasks.length - open,
  };
}

/** Ist je Budgetposition (Zuordnung über die Leistung) */
export function positionUsage(s: State, projectId: ID, segs: Seg[]): { id: ID; ms: number; amount: number | null }[] {
  const positions = budgetOf(s, projectId).budget?.positions ?? [];
  return positions.map((p) => {
    const hit = segs.filter((x) => x.a.projectId === projectId && p.serviceTypeId && x.a.serviceTypeId === p.serviceTypeId);
    const sum = totals(s, hit);
    return { id: p.id, ms: sum.ms, amount: sum.amount };
  });
}

// ---------------------------------------------------------------- Unternehmen: Auslastung

export interface Utilization {
  person: Person;
  work: number;
  target: number;
  assigned: number;
  billable: number;
}

export function utilization(s: State, from: Date, to: Date, now = new Date()): Utilization[] {
  // Segmente einmal holen und nach Person aufteilen (nicht je Person über alle Segmente)
  const byUser = new Map<ID, Seg[]>();
  for (const seg of segments(s, { from, to }, { reach: "people", now })) {
    const list = byUser.get(seg.a.userId);
    if (list) list.push(seg);
    else byUser.set(seg.a.userId, [seg]);
  }
  return s.people.map((person) => {
    const days = workDays(s, person.id, from, to, now);
    const sum = workSummary(days);
    const segs = byUser.get(person.id) ?? [];
    const tot = totals(s, segs);
    return { person, work: sum.work, target: sum.target, assigned: tot.ms - tot.unassignedMs, billable: tot.billableMs };
  });
}

// ---------------------------------------------------------------- Zeiträume

export type RangeKind = "week" | "month" | "quarter" | "year";

export const RANGE_LABEL: Record<RangeKind, string> = { get week() { return tr("common.week"); }, get month() { return tr("common.month"); }, get quarter() { return tr("insights.quarter"); }, get year() { return tr("common.year"); } };

export function rangeFor(kind: RangeKind, cursor: Date): { from: Date; to: Date; label: string } {
  if (kind === "week") {
    const from = startOfWeek(cursor);
    const to = addDays(from, 7);
    return { from, to, label: tr("insights.w", { isoWeek: isoWeek(from), date: fmtDate(from), date2: fmtDate(addDays(to, -1), { year: true }) }) };
  }
  if (kind === "month") {
    const from = startOfMonth(cursor);
    return { from, to: new Date(from.getFullYear(), from.getMonth() + 1, 1), label: fmtMonth(from) };
  }
  if (kind === "quarter") {
    const q = Math.floor(cursor.getMonth() / 3);
    const from = new Date(cursor.getFullYear(), q * 3, 1);
    return { from, to: new Date(from.getFullYear(), q * 3 + 3, 1), label: `Q${q + 1} ${from.getFullYear()}` };
  }
  const from = new Date(cursor.getFullYear(), 0, 1);
  return { from, to: new Date(from.getFullYear() + 1, 0, 1), label: String(from.getFullYear()) };
}

export function stepRange(kind: RangeKind, cursor: Date, dir: -1 | 1): Date {
  if (kind === "week") return addDays(cursor, 7 * dir);
  if (kind === "month") return new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
  if (kind === "quarter") return new Date(cursor.getFullYear(), cursor.getMonth() + 3 * dir, 1);
  return new Date(cursor.getFullYear() + dir, 0, 1);
}

// ---------------------------------------------------------------- Zuordnen

/** Nicht zugeordnete Segmente (aus Outlook übernommen) eines Benutzers, neueste zuerst */
export function unassignedOf(s: State, userId: ID = s.me): ActivityInterval[] {
  return s.activities.filter((a) => a.userId === userId && !a.projectId).sort((a, b) => b.start.localeCompare(a.start));
}

/** Arbeitszeit ohne Tätigkeit (Lücken) im Zeitraum – Summe */
export function uncoveredWork(s: State, userId: ID, from: Date, to: Date, now = new Date()): number {
  const work = s.work.filter((w: WorkInterval) => w.userId === userId && t(w.start) >= from.getTime() && t(w.start) < to.getTime());
  let gap = 0;
  for (const w of work) {
    const acts = activitiesOfWork(s, w.id).filter((a) => a.projectId);
    const covered = acts.reduce((n, a) => n + Math.max(0, Math.min(endOf(a, now), endOf(w, now)) - Math.max(t(a.start), t(w.start))), 0);
    gap += Math.max(0, endOf(w, now) - t(w.start) - covered);
  }
  return gap;
}

/** Ganzer Zeitraum eines Projekts (bzw. aller Segmente): vom ersten Segment bis morgen */
export function allRange(s: State, projectId?: ID | null, now = new Date()): { from: Date; to: Date; label: string } {
  const starts = s.activities.filter((a) => !projectId || a.projectId === projectId).map((a) => t(a.start));
  const first = starts.length ? new Date(Math.min(...starts)) : startOfMonth(now);
  return { from: startOfWeek(first), to: addDays(startOfDay(now), 1), label: tr("insights.total") };
}

// ---------------------------------------------------------------- Anzeige

/** 1.234 € bzw. €1,234 – in der Währung des Unternehmens */
export const fmtMoney = (s: Pick<State, "setup">, n: number | null | undefined) => (n === null || n === undefined ? "–" : fmtCurrency(Math.round(n), currencyOf(s), { maximumFractionDigits: 0 }));
