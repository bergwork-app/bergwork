// Projektstunden fürs Team (Rückmeldung 26.11.2026: Stunden eines Projekts sollen für das Team sichtbar sein, wenn man
// sie sehen will; interne Notiz project-hours-visible).
//
// Jede Person schreibt ihre abgeschlossenen Tätigkeitssegmente je Projekt zusätzlich in den Projektordner:
// `.bergwork/zeiten/<Entra-ID>.json`. Je Person eine eigene Datei – niemand schreibt die Datei eines anderen, also keine
// Schreibkonflikte zwischen Kollegen. Nur Segmente dieses Projekts, nur Beginn, Ende, Aufgabe, Leistung, Titel und
// „abrechenbar“. Die Quelle bleibt `zeiten.json` im eigenen App-Ordner; die Projektdatei ist ein Spiegel zum Lesen.
// Geschrieben wird nur bei einer Änderung (graph/ops.ts), dazu einmal, wenn die eigene Datei fehlt (Segmente von vor
// dieser Fassung, `hoursBackfill`).
//
// Andere lesen die Dateien im Projektordner-Durchgang (graph/pull.ts, Inhalt nur bei geändertem ETag) und führen die
// Segmente schreibgeschützt (`ActivityInterval.sharedFile`): nie bearbeitbar, nie zurückgeschrieben, nie in der eigenen
// zeiten.json. Wer sie sieht, regelt die Auswertung (domain/insights.ts `canShowProjectHours`). Wer Zugriff auf den
// Projektordner hat, kann die Dateien trotzdem lesen – die Regel steuert die Anzeige, nicht den Zugriff.

import { insightsPolicy, projectHoursShared } from "../domain/insights";
import type { ActivityInterval, ID, ISO, State } from "../domain/types";
import { rawItems } from "../domain/draft";
import { taskById } from "../domain/indexes";
import type { GraphOp } from "./ops";

/** Ordner im Projektordner, je Person eine Datei `<Entra-ID>.json` */
export const HOURS_DIR = ".bergwork/zeiten";
/** Bauart der Stundendatei (höher: von einer neueren App-Fassung – nicht lesen, nicht schreiben) */
export const HOURS_FORMAT = 1;

/** Ein Segment in der Stundendatei; Aufgabe als `g:<Planner-ID>` (lokale IDs kennen andere Geräte nicht) */
export interface HoursEntry {
  start: ISO;
  end: ISO;
  taskId?: string;
  title?: string;
  serviceTypeId?: ID;
  billable?: boolean;
}

export interface HoursDoc {
  format: 1;
  /** Entra-ID der Person (gleich dem Dateinamen) */
  person: string;
  segments: Record<ID, HoursEntry>;
}

export const hoursFile = (aad: string) => `${aad}.json`;
export const hoursRef = (projectId: ID) => `hours:${projectId}`;
export const projectOfHoursRef = (ref: string) => (ref.startsWith("hours:") ? ref.slice(6) : ref);

/** Eintrag je Segment gemerkt (gleiches Segment, gleiche Planner-ID: dasselbe Objekt – Vergleich ohne Serialisieren) */
const entryMemo = new WeakMap<ActivityInterval, { gid: string | undefined; e: HoursEntry }>();
function entryOf(s: State, a: ActivityInterval): HoursEntry {
  const gid = a.taskId ? taskById(s, a.taskId)?.graph?.id : undefined;
  const hit = entryMemo.get(a);
  if (hit && hit.gid === gid) return hit.e;
  const e: HoursEntry = { start: a.start, end: a.end! };
  if (gid) e.taskId = `g:${gid}`;
  if (a.title) e.title = a.title;
  if (a.serviceTypeId) e.serviceTypeId = a.serviceTypeId;
  if (a.billable !== undefined) e.billable = a.billable;
  entryMemo.set(a, { gid, e });
  return e;
}

/** Eigene abgeschlossene Segmente je Projekt (je Fassung der Liste, Person und Aufgaben einmal) */
const ownMemo = new WeakMap<object, { me: ID; tasks: object; byProject: Map<ID, Record<ID, HoursEntry>> }>();
export function ownHours(s: State): Map<ID, Record<ID, HoursEntry>> {
  const list = rawItems(s.activities);
  const hit = ownMemo.get(list);
  if (hit && hit.me === s.me && hit.tasks === s.tasks) return hit.byProject;
  const byProject = new Map<ID, Record<ID, HoursEntry>>();
  for (const a of list) {
    if (a.userId !== s.me || a.sharedFile || !a.end || !a.projectId) continue;
    let m = byProject.get(a.projectId);
    if (!m) byProject.set(a.projectId, (m = {}));
    m[a.id] = entryOf(s, a);
  }
  ownMemo.set(list, { me: s.me, tasks: s.tasks, byProject });
  return byProject;
}

export const hoursEntries = (s: State, projectId: ID): Record<ID, HoursEntry> => ownHours(s).get(projectId) ?? {};

/**
 * Projekt mit Ordner in Microsoft 365 und projekt.json (nur dort lesen Kollegen die Stundendateien). Ein unberührtes
 * Ordner-Projekt weckt das Stempeln nicht (interne Notiz wahrheitsquellen) – seine Stunden trägt
 * `hoursBackfill` nach, sobald es projekt.json hat
 */
const shareable = (s: State, projectId: ID) => {
  const p = s.projects.find((x) => x.id === projectId);
  return !!p?.graph?.id && !!p.graph.extra?.folderId && !!p.graph.extra.driveId;
};

/**
 * Stundendateien, die `prev` → `next` ändert: je Projekt ein Schritt mit den geänderten Segmenten (`fields`: Eintrag
 * bzw. null = entfernt, `base`: vorher). Laufende Segmente stehen erst nach dem Ende darin.
 */
export function hoursOps(prev: State, next: State): GraphOp[] {
  // außenwirkung: schreibt eigene Stunden in den (evtl. geteilten) Projektordner – nur, wenn die Verwaltung es eingeschaltet hat
  if (!projectHoursShared(next)) return [];
  // eben eingeschaltet: alles nachtragen übernimmt hoursBackfill
  if (prev.me !== next.me || (prev.activities === next.activities && prev.tasks === next.tasks)) return [];
  const a = ownHours(prev);
  const b = ownHours(next);
  if (a === b) return [];
  const ops: GraphOp[] = [];
  for (const pid of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(pid) ?? {};
    const y = b.get(pid) ?? {};
    if (x === y) continue;
    const fields: Record<string, unknown> = {};
    const base: Record<string, unknown> = {};
    for (const id of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (x[id] === y[id]) continue;
      const before = x[id] ? JSON.stringify(x[id]) : null;
      const after = y[id] ? JSON.stringify(y[id]) : null;
      if (before === after) continue;
      fields[id] = y[id] ?? null;
      base[id] = x[id] ?? null;
    }
    if (!Object.keys(fields).length || !shareable(next, pid)) continue;
    const ref = hoursRef(pid);
    ops.push({ key: `project.hours:${ref}`, kind: "project.hours", ref, fields, base });
  }
  return ops;
}

/**
 * Eigene Stundendatei fehlt in einem eben gelesenen Projektordner, obwohl es eigene Segmente gibt (Segmente von vor
 * dieser Fassung, Datei von Hand gelöscht): einmal je Sitzung ganz schreiben (ohne `fields` = alle eigenen Segmente)
 */
export function hoursBackfill(s: State, readFolders: Set<string>, aad: string | undefined, done: Set<ID>): GraphOp[] {
  // außenwirkung: wie hoursOps – nur mit eingeschalteter Einstellung „Stunden im Projekt“
  if (!aad || !projectHoursShared(s)) return [];
  const ops: GraphOp[] = [];
  for (const [pid, entries] of ownHours(s)) {
    if (done.has(pid) || !Object.keys(entries).length) continue;
    const p = s.projects.find((x) => x.id === pid);
    const folderId = p?.graph?.extra?.folderId;
    if (!p?.graph?.id || !folderId || !p.graph.extra?.driveId || !readFolders.has(folderId)) continue;
    if (Object.values(s.projectHours?.[pid] ?? {}).some((f) => f.aad === aad)) continue;
    done.add(pid);
    const ref = hoursRef(pid);
    ops.push({ key: `project.hours:${ref}`, kind: "project.hours", ref });
  }
  return ops;
}

/**
 * „Stunden im Projekt“ wieder ausgeschaltet (#218): einmal je ausdrücklichem Wechsel (`projectHoursOffAt`) die eigene
 * Stundendatei aus den Projektordnern entfernen. Nie, wenn die Einstellung fehlt, die Einrichtung noch nicht aus
 * Microsoft 365 gelesen ist, sie wieder eingeschaltet ist oder dieses Gerät den Wechsel schon abgearbeitet hat.
 */
export function hoursOffAt(s: State): ISO | null {
  if (!s.setup?.insights || !s.graph?.docs?.setup) return null;
  const at = insightsPolicy(s).projectHoursOffAt;
  if (!at || projectHoursShared(s) || s.graph.hoursOffDone === at) return null;
  return at;
}

/** Eigene Stundendateien, die der Zustand kennt (Pull liest ihren ETag): Projekt → Graph-ID → ETag */
export function ownHourFiles(s: State, aad: string): { pid: ID; itemId: string; etag: string }[] {
  return Object.entries(s.projectHours ?? {}).flatMap(([pid, files]) => Object.entries(files).filter(([, f]) => f.aad === aad).map(([itemId, f]) => ({ pid, itemId, etag: f.etag })));
}

/**
 * Grenzen fürs Entfernen je eigener Datei und Wechsel (#224, #226). Endgültig abgelehnt (412/409 geändert, kein eTag,
 * 400/403): der nächste Abgleich liest einen frischen ETag, nach 3 Läufen ändert sich daran nichts mehr. Vorübergehend
 * (423 gesperrt, 429 gedrosselt, 5xx): 6 Läufe mit Pause 5, 10, 20, 40, 80 min, zusammen gut 2,5 h – das übersteht
 * Drosselung (Retry-After Sekunden bis Minuten), kurze Störungen und eine Bearbeitungssperre (SharePoint gibt sie nach
 * etwa 10 min ohne Bearbeitung frei); eine dauerhafte Sperre (Auschecken, Aufbewahrung) hört so trotzdem auf.
 */
export const HOURS_OFF_TRIES = 3;
export const HOURS_OFF_TRANSIENT = 6;
export const HOURS_OFF_PAUSE_MS = 5 * 60_000;
/** Antworten aufs DELETE, die der Auftrag selbst zählt statt der Warteschlange (Backoff ohne Ende) */
export const HOURS_OFF_STATUSES = [400, 403, 404, 409, 412, 423, 429, 500, 502, 503, 504];
export const hoursOffGivenUp = (c: { n: number; t: number } | undefined) => !!c && (c.n >= HOURS_OFF_TRIES || c.t >= HOURS_OFF_TRANSIENT);

export function hoursOffOps(s: State, aad: string | undefined, now = Date.now()): GraphOp[] {
  const at = hoursOffAt(s);
  if (!at || !aad) return [];
  // vorübergehend abgelehnt: erst nach der Pause wieder
  const tries = s.graph?.hoursOffTries;
  if (tries?.at === at && tries.next && tries.next > now) return [];
  return [{ key: `project.hoursOff:${at}`, kind: "project.hoursOff", ref: `hours-off:${at}`, data: { at } }];
}

/**
 * Nach „Nicht teilen“ liegen gebliebene Stundendateien (#225), soweit dieses Gerät die Projektordner kennt: `own` die
 * eigenen, `team` alle (die Verwaltung sieht so auch, was auf Kollegengeräten liegen blieb). `stopped`: dieses Gerät
 * versucht es für den Wechsel nicht mehr. Null, solange nicht ausdrücklich ausgeschaltet wurde.
 */
export function hoursLeft(s: State): { own: number; team: number; stopped: boolean } | null {
  const at = insightsPolicy(s).projectHoursOffAt;
  if (!at || projectHoursShared(s) || !s.graph?.docs?.setup) return null;
  const aad = s.graph.account?.userId;
  const files = Object.values(s.projectHours ?? {}).flatMap((x) => Object.values(x));
  const team = files.length;
  if (!team) return null;
  return { own: aad ? files.filter((f) => f.aad === aad).length : 0, team, stopped: s.graph.hoursOffDone === at };
}

/** Eintrag aus einer fremden Datei prüfen (von Hand geändert, andere Fassung): ungültige fallen weg */
function validEntry(v: unknown): HoursEntry | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.start !== "string" || typeof e.end !== "string") return null;
  const a = Date.parse(e.start);
  const b = Date.parse(e.end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  const out: HoursEntry = { start: e.start, end: e.end };
  if (typeof e.taskId === "string") out.taskId = e.taskId;
  if (typeof e.title === "string") out.title = e.title;
  if (typeof e.serviceTypeId === "string") out.serviceTypeId = e.serviceTypeId;
  if (typeof e.billable === "boolean") out.billable = e.billable;
  return out;
}

/** Gelesene Stundendateien eines Projektordners (`json` null = unverändert bzw. eigene, nicht gelesen) */
export interface HoursPull {
  item: { id: string; name: string; eTag?: string };
  json: Record<string, unknown> | null;
}

export interface HoursApplied {
  files: number;
  read: number;
  segments: number;
  removed: number;
}

/**
 * Gelesene Stundendateien übernehmen: je fremder Datei deren Segmente (schreibgeschützt) statt der bisherigen,
 * verschwundene Dateien und gelöschte Projekte nehmen ihre Segmente mit. Nicht gelesene Ordner bleiben, wie sie sind.
 */
export function applyProjectHours(s: State, byFolder: Record<string, HoursPull[]>, projectOfFolder: (folderId: string) => ID | undefined, aad: string | undefined, personOf: (aad: string) => ID): HoursApplied {
  const out: HoursApplied = { files: 0, read: 0, segments: 0, removed: 0 };
  const known = s.projectHours ?? {};
  const next: NonNullable<State["projectHours"]> = { ...known };
  const drop = new Set<string>();
  const add: ActivityInterval[] = [];
  let taskByGraph: Map<string, ID> | undefined;
  const taskLocal = (ref: string | undefined) => {
    if (!ref?.startsWith("g:")) return undefined;
    taskByGraph ??= new Map(rawItems(s.tasks).flatMap((t) => (t.graph?.id ? [[t.graph.id, t.id] as const] : [])));
    return taskByGraph.get(ref.slice(2));
  };
  for (const [folderId, files] of Object.entries(byFolder)) {
    const pid = projectOfFolder(folderId);
    if (!pid) continue;
    const before = known[pid] ?? {};
    const now: Record<string, { aad: string; etag: string }> = {};
    for (const f of files) {
      out.files += 1;
      const who = f.item.name.replace(/\.json$/i, "");
      const etag = f.item.eTag ?? "";
      if (who === aad) {
        now[f.item.id] = { aad: who, etag };
        continue;
      }
      if (f.json === null) {
        // unverändert: bekannter Stand bleibt (unbekannt, etwa nach Neubeginn, liest der Durchgang den Inhalt)
        if (before[f.item.id]) now[f.item.id] = { ...before[f.item.id]!, etag };
        continue;
      }
      // von einer neueren App-Fassung: nicht übernehmen, bekannter Stand bleibt, ETag nicht merken
      if (typeof f.json.format === "number" && f.json.format > HOURS_FORMAT) {
        if (before[f.item.id]) now[f.item.id] = { ...before[f.item.id]!, etag: "" };
        continue;
      }
      out.read += 1;
      drop.add(f.item.id);
      const userId = personOf(who);
      const segs = f.json.segments && typeof f.json.segments === "object" ? (f.json.segments as Record<string, unknown>) : {};
      for (const [id, raw] of Object.entries(segs)) {
        const e = validEntry(raw);
        if (!e || userId === s.me) continue;
        const a: ActivityInterval = { id, userId, workIntervalId: "", projectId: pid, start: e.start, end: e.end, sharedFile: f.item.id };
        const task = taskLocal(e.taskId);
        if (task) a.taskId = task;
        if (e.title) a.title = e.title;
        if (e.serviceTypeId) a.serviceTypeId = e.serviceTypeId;
        if (e.billable !== undefined) a.billable = e.billable;
        add.push(a);
      }
      now[f.item.id] = { aad: who, etag };
    }
    for (const id of Object.keys(before)) if (!now[id]) drop.add(id);
    if (Object.keys(now).length) next[pid] = now;
    else delete next[pid];
  }
  // gelöschte bzw. nicht mehr geführte Projekte
  const ids = new Set(rawItems(s.projects).map((p) => p.id));
  for (const [pid, files] of Object.entries(next))
    if (!ids.has(pid)) {
      for (const id of Object.keys(files)) drop.add(id);
      delete next[pid];
    }
  const list = rawItems(s.activities);
  const kept = drop.size ? list.filter((a) => !a.sharedFile || !drop.has(a.sharedFile)) : list;
  out.removed = list.length - kept.length;
  out.segments = add.length;
  if (add.length || kept.length !== list.length) {
    // Segmente gleich geblieben (Datei neu gelesen, Inhalt gleich): Liste nicht neu setzen (Auswertungen rechnen sonst neu)
    const same = add.length === out.removed && sameShared(list.filter((a) => a.sharedFile && drop.has(a.sharedFile)), add);
    if (!same) s.activities = [...kept, ...add].sort((x, y) => x.start.localeCompare(y.start));
  }
  if (JSON.stringify(next) !== JSON.stringify(known)) {
    if (Object.keys(next).length) s.projectHours = next;
    else delete s.projectHours;
  }
  return out;
}

function sameShared(a: readonly ActivityInterval[], b: readonly ActivityInterval[]): boolean {
  const key = (x: ActivityInterval) => JSON.stringify([x.id, x.userId, x.projectId, x.start, x.end, x.taskId, x.title, x.serviceTypeId, x.billable, x.sharedFile]);
  const set = new Set(a.map(key));
  return b.every((x) => set.has(key(x)));
}
