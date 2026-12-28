// Nachschlage-Indexe je übernommenem Zustand (docs/PERFORMANCE.md): Aufgaben je Projekt, Status je ID, Mails je
// Projekt, Tätigkeiten je Projekt/Aufgabe … – einmal je Version einer Liste gebaut statt bei jeder Abfrage über alle
// Daten zu laufen. Der Store meldet jeden neuen Zustand (`markStateCommitted`); Immer teilt unveränderte Listen, also
// bleibt z. B. der Aufgabenindex gültig, solange sich nur Mails ändern.
//
// Entwürfe (in `mutate`), Kopien und Testzustände sind nicht gemeldet: Dort liefern die Indexe `null`, und die
// Selektoren rechnen wie bisher direkt. Übernommene Listen werden nicht mehr verändert (Immer-Strukturteilung);
// als Sicherung gegen Altcode, der doch anhängt, wird ein Index bei geänderter Länge neu gebaut.

import type { ActivityInterval, Bucket, CalendarEvent, ChatMessage, ID, MailMessage, Project, State, Task } from "./types";

const committed = new WeakSet<object>();

/** Alle Listen/Objekte eines übernommenen Zustands als unveränderlich melden (Store, je Commit) */
export function markStateCommitted(s: State) {
  // Getter nicht auslösen: noch nicht geparste Bereiche (platform/sections.ts) melden sich beim Parsen selbst
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(s))) {
    const v = d.get ? undefined : d.value;
    if (k && v && typeof v === "object") committed.add(v);
  }
}

/**
 * Steht ein großer Bereich des geladenen Zustands noch als Text aus (platform/sections.ts, vom Store gesetzt)?
 * Rechnungen, die ihn nur als Schlüssel bräuchten, lassen ihn dann liegen, statt ihn parsen zu lassen.
 */
let pendingCheck: (s: State, key: keyof State) => boolean = () => false;
export const setPendingCheck = (fn: (s: State, key: keyof State) => boolean) => void (pendingCheck = fn);
export const sectionPending = (s: State, key: keyof State): boolean => pendingCheck(s, key);

/** Aus übernommenen Daten Abgeleitetes (unveränderlich) als Schlüssel für `memoOn` zulassen */
export function markDerived<T extends object>(v: T): T {
  committed.add(v);
  return v;
}

/** Übernommen (unveränderlich)? Nur dann dürfen Indexe zwischengespeichert werden. */
export const isCommitted = (v: object | undefined | null): boolean => !!v && committed.has(v);

const NONE_KEY = {};
/**
 * Zwischenspeicher für Abgeleitetes aus mehreren Teilen des Zustands (z. B. Aufgaben + Status + Mails): gültig,
 * solange genau diese Listen/Objekte gelten. `null`, wenn ein Teil nicht übernommen ist (Entwurf, Test).
 */
export function memoOn<T>(root: WeakMap<object, unknown>, parts: (object | undefined)[], tail: string, make: () => T): T | null {
  if (parts.some((p) => p && !committed.has(p))) return null;
  let level: WeakMap<object, unknown> = root;
  for (const p of parts.slice(0, -1)) {
    const k = p ?? NONE_KEY;
    let next = level.get(k) as WeakMap<object, unknown> | undefined;
    if (!next) level.set(k, (next = new WeakMap()));
    level = next;
  }
  const last = parts.at(-1) ?? NONE_KEY;
  let byTail = level.get(last) as Map<string, T> | undefined;
  if (!byTail) level.set(last, (byTail = new Map()));
  if (!byTail.has(tail)) byTail.set(tail, make());
  return byTail.get(tail)!;
}

/** Index je Liste: `build` läuft einmal je Listenversion (und Länge) */
function cached<K extends readonly unknown[], V>(cache: WeakMap<K, { n: number; v: V }>, list: K, build: (list: K) => V): V | null {
  if (!committed.has(list)) return null;
  const hit = cache.get(list);
  if (hit && hit.n === list.length) return hit.v;
  const v = build(list);
  cache.set(list, { n: list.length, v });
  return v;
}

/** Objekt, dessen Felder erst beim ersten Zugriff berechnet werden (Start: nur bauen, was gebraucht wird) */
function lazy<T extends object>(make: { [K in keyof T]: () => T[K] }): T {
  const out = {} as T;
  for (const key of Object.keys(make) as (keyof T)[]) {
    Object.defineProperty(out, key, {
      enumerable: true,
      configurable: true,
      get() {
        const value = make[key]();
        Object.defineProperty(out, key, { value, enumerable: true });
        return value;
      },
    });
  }
  return out;
}

function groupBy<T>(list: readonly T[], key: (x: T) => ID | undefined, keep: (x: T) => boolean = () => true): Map<ID, T[]> {
  const out = new Map<ID, T[]>();
  for (const x of list) {
    if (!keep(x)) continue;
    const k = key(x);
    if (k === undefined) continue;
    const l = out.get(k);
    if (l) l.push(x);
    else out.set(k, [x]);
  }
  return out;
}

/**
 * Strukturelles Teilen: Gruppen, die gegenüber dem letzten Aufbau dieselben Einträge haben, behalten ihre Liste. So
 * bleibt Abgeleitetes je Gruppe (Kennzahlen eines Projekts, Kopien einer Konversation) gültig, wenn sich anderswo
 * etwas ändert (Mail zuordnen: zwei Projekte statt aller 300 neu rechnen). Gruppen werden nie verändert.
 */
function shareGroups<T>(next: Map<ID, T[]>, prev: Map<ID, T[]> | undefined): Map<ID, T[]> {
  if (!prev) return next;
  for (const [k, list] of next) {
    const old = prev.get(k);
    if (old && old !== list && old.length === list.length && old.every((x, i) => x === list[i])) next.set(k, old);
  }
  return next;
}

function byId<T extends { id: ID }>(list: readonly T[]): Map<ID, T> {
  const out = new Map<ID, T>();
  for (const x of list) if (!out.has(x.id)) out.set(x.id, x);
  return out;
}

// ---------------------------------------------------------------- Projekte, Status, Aufgaben

const projectCache = new WeakMap<readonly Project[], { n: number; v: Map<ID, Project> }>();
export const projectIndex = (s: State) => cached(projectCache, s.projects, byId);

const bucketCache = new WeakMap<readonly Bucket[], { n: number; v: { byId: Map<ID, Bucket>; byProject: Map<ID, Bucket[]> } }>();
export const bucketIndex = (s: State) =>
  cached(bucketCache, s.buckets, (list) => {
    return lazy<{ byId: Map<ID, Bucket>; byProject: Map<ID, Bucket[]> }>({
      byId: () => byId(list),
      byProject: () => {
        const byProject = groupBy(list, (b) => b.projectId);
        for (const l of byProject.values()) l.sort((a, b) => a.order - b.order);
        return byProject;
      },
    });
  });

const taskCache = new WeakMap<readonly Task[], { n: number; v: { byProject: Map<ID, Task[]>; byId: Map<ID, Task> } }>();
let lastTasksByProject: Map<ID, Task[]> | undefined;
/** Nicht gelöschte Aufgaben je Projekt (nach Reihenfolge) */
export const taskIndex = (s: State) =>
  cached(taskCache, s.tasks, (list) => {
    return lazy<{ byProject: Map<ID, Task[]>; byId: Map<ID, Task> }>({
      byProject: () => {
        const byProject = groupBy(list, (t) => t.projectId, (t) => !t.deleted);
        for (const l of byProject.values()) l.sort((a, b) => a.order - b.order);
        return (lastTasksByProject = shareGroups(byProject, lastTasksByProject));
      },
      byId: () => byId(list),
    });
  });

// ---------------------------------------------------------------- Mails

interface MailIx {
  /** Mails je Projekt (über die Konversationsbindung) */
  byProject: Map<ID, MailMessage[]>;
  /** Mails je Konversation (Reihenfolge wie im Zustand) */
  byConversation: Map<ID, MailMessage[]>;
  byFolder: Map<ID, MailMessage[]>;
  byMailbox: Map<ID, MailMessage[]>;
  byId: Map<ID, MailMessage>;
}
const mailCache = new WeakMap<readonly MailMessage[], WeakMap<object, MailIx>>();
let lastMailsByProject: Map<ID, MailMessage[]> | undefined;
let lastMailsByConversation: Map<ID, MailMessage[]> | undefined;
/** Zuletzt gebauter Mail-Index: Grundlage für die schrittweise Fortschreibung des nächsten */
let lastMail: { mails: readonly MailMessage[]; conversations: State["conversations"]; ix: MailIx } | null = null;

export function mailIndex(s: State): MailIx | null {
  if (!committed.has(s.mails) || !committed.has(s.conversations)) return null;
  let inner = mailCache.get(s.mails);
  if (!inner) mailCache.set(s.mails, (inner = new WeakMap()));
  let ix = inner.get(s.conversations);
  if (!ix) {
    ix = (lastMail && updatedMailIndex(lastMail, s.mails, s.conversations)) ?? builtMailIndex(s.mails, s.conversations);
    inner.set(s.conversations, ix);
    lastMail = { mails: s.mails, conversations: s.conversations, ix };
  }
  return ix;
}

/**
 * Bauanleitungen der Teile eines Mail-Index – in eigener Funktion, damit ihre Pfeile nur `mails` und `conv` sehen (#331):
 * in `updatedMailIndex` angelegt, teilten sie sich in V8 den Kontext mit dem vorigen Index; ein nie gebauter Teil
 * (z. B. `byFolder`) hielt so jeden Vorgänger fest – eine Kette über alle Abgleiche mit allen alten Mail-Listen und
 * deren Suchtexten (Büro: ~4 MB je Abgleich bis zum Absturz bei 4,2 GB)
 */
function mailParts(mails: readonly MailMessage[], conv: State["conversations"]): { [K in keyof MailIx]: () => MailIx[K] } {
  return {
    byProject: () => (lastMailsByProject = shareGroups(groupBy(mails, (m) => conv[m.conversationId]), lastMailsByProject)),
    byConversation: () => (lastMailsByConversation = shareGroups(groupBy(mails, (m) => m.conversationId), lastMailsByConversation)),
    byFolder: () => groupBy(mails, (m) => m.folderId),
    byMailbox: () => groupBy(mails, (m) => m.mailboxId),
    byId: () => byId(mails),
  };
}

function builtMailIndex(mails: readonly MailMessage[], conv: State["conversations"]): MailIx {
  return lazy<MailIx>(mailParts(mails, conv));
}

// ---------------------------------------------------------------- Schrittweise Fortschreibung (Mails)
// Eine Mail-Änderung (gelesen, erledigt, zugeordnet, archiviert, neue Mail) ersetzt einzelne Einträge an Ort und Stelle
// oder hängt am Ende an. Statt 30 000 Mails neu zu gruppieren, werden nur die betroffenen Gruppen kopiert und
// angepasst; alle anderen Gruppen bleiben dieselbe Liste (strukturelles Teilen). Reihenfolge in jeder Gruppe wie im
// Zustand. Umsortiert oder mittendrin entfernt: ganz neu bauen.

interface Change<T> {
  /** Stelle in der Liste (vorher bzw. nachher – an Ort und Stelle gleich) */
  at: number;
  old?: T;
  next?: T;
}

/** Änderungen, wenn `next` gleich angeordnet ist wie `prev` (sonst null); höchstens `max` */
export function alignedChanges<T extends { id: ID }>(prev: readonly T[], next: readonly T[], max = 2000): Change<T>[] | null {
  const n = Math.min(prev.length, next.length);
  const out: Change<T>[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = prev[i]!;
    const b = next[i]!;
    if (a === b) continue;
    if (a.id !== b.id || out.length >= max) return null;
    out.push({ at: i, old: a, next: b });
  }
  if (out.length + Math.abs(prev.length - next.length) > max) return null;
  for (let i = n; i < prev.length; i += 1) out.push({ at: i, old: prev[i] });
  for (let i = n; i < next.length; i += 1) out.push({ at: i, next: next[i] });
  return out;
}

/** Stelle je Mail-ID in der zuletzt fortgeschriebenen Liste (gleich angeordnete Versionen teilen die Stellen) */
let mailPos: { mails: readonly MailMessage[]; pos: Map<ID, number> } | null = null;
function positions(prev: readonly MailMessage[], next: readonly MailMessage[], changes: Change<MailMessage>[]): Map<ID, number> {
  if (!mailPos || mailPos.mails !== prev) mailPos = { mails: prev, pos: new Map(prev.map((m, i) => [m.id, i] as const)) };
  for (const c of changes) {
    if (c.old && !c.next) mailPos.pos.delete(c.old.id);
    if (c.next) mailPos.pos.set(c.next.id, c.at);
  }
  mailPos.mails = next;
  return mailPos.pos;
}

/**
 * Gruppen fortschreiben: je Änderung alter Eintrag aus seiner Gruppe, neuer in seine Gruppe (an seiner Stelle).
 * `moves` = Einträge, deren Schlüssel sich ohne eigene Änderung geändert hat (Konversation einem Projekt zugeordnet).
 */
function patchGroups(
  prev: Map<ID, MailMessage[]>,
  changes: Change<MailMessage>[],
  keyOld: (m: MailMessage) => ID | undefined,
  keyNew: (m: MailMessage) => ID | undefined,
  pos: Map<ID, number>,
  moves: MailMessage[] = [],
): Map<ID, MailMessage[]> {
  const out = new Map(prev);
  const copied = new Set<ID>();
  const group = (k: ID): MailMessage[] => {
    let list = out.get(k);
    if (!copied.has(k)) {
      list = list ? list.slice() : [];
      out.set(k, list);
      copied.add(k);
    }
    return list!;
  };
  const remove = (k: ID | undefined, m: MailMessage) => {
    if (k === undefined) return;
    const list = group(k);
    const i = list.lastIndexOf(m);
    if (i >= 0) list.splice(i, 1);
  };
  const insert = (k: ID | undefined, m: MailMessage) => {
    if (k === undefined) return;
    const list = group(k);
    const at = pos.get(m.id) ?? Infinity;
    // binäre Suche nach der Stelle im Zustand
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pos.get(list[mid]!.id) ?? Infinity) < at) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, m);
  };
  for (const c of changes) {
    const ko = c.old ? keyOld(c.old) : undefined;
    const kn = c.next ? keyNew(c.next) : undefined;
    if (c.old && c.next && ko === kn) {
      if (ko === undefined) continue;
      const list = group(ko);
      const i = list.lastIndexOf(c.old);
      if (i >= 0) list[i] = c.next;
      else insert(kn, c.next);
      continue;
    }
    if (c.old) remove(ko, c.old);
    if (c.next) insert(kn, c.next);
  }
  for (const m of moves) {
    const ko = keyOld(m);
    const kn = keyNew(m);
    if (ko === kn) continue;
    remove(ko, m);
    insert(kn, m);
  }
  for (const k of copied) if (!out.get(k)!.length) out.delete(k);
  return out;
}

/** Konversationen mit geänderter Projektbindung */
function changedConversations(a: State["conversations"], b: State["conversations"]): ID[] {
  if (a === b) return [];
  const out: ID[] = [];
  for (const k in a) if (a[k] !== b[k]) out.push(k);
  for (const k in b) if (!(k in a) && b[k] !== undefined) out.push(k);
  return out;
}

/** Nächsten Mail-Index aus dem letzten fortschreiben (nur bereits gebaute Teile; Rest wie gewohnt bei Bedarf) */
function updatedMailIndex(last: NonNullable<typeof lastMail>, mails: readonly MailMessage[], conv: State["conversations"]): MailIx | null {
  const changes = alignedChanges(last.mails, mails);
  if (!changes) return null;
  const convChanged = changedConversations(last.conversations, conv);
  if (convChanged.length > 2000) return null;
  const prevIx = last.ix;
  const built = (k: keyof MailIx) => !Object.getOwnPropertyDescriptor(prevIx, k)?.get;
  const pos = positions(last.mails, mails, changes);
  const oldConv = last.conversations;
  // noch nicht gebaute Teile bei Bedarf aus der aktuellen Liste (ohne Verweis auf den vorigen Index)
  const ix = lazy<MailIx>(mailParts(mails, conv));
  const set = <K extends keyof MailIx>(k: K, v: MailIx[K]) => Object.defineProperty(ix, k, { value: v, enumerable: true });
  if (built("byConversation")) set("byConversation", (lastMailsByConversation = patchGroups(prevIx.byConversation, changes, (m) => m.conversationId, (m) => m.conversationId, pos)));
  if (built("byFolder")) set("byFolder", patchGroups(prevIx.byFolder, changes, (m) => m.folderId, (m) => m.folderId, pos));
  if (built("byMailbox")) set("byMailbox", patchGroups(prevIx.byMailbox, changes, (m) => m.mailboxId, (m) => m.mailboxId, pos));
  if (built("byProject")) {
    // Konversation neu gebunden: alle ihre (unveränderten) Mails wechseln die Gruppe
    const moves: MailMessage[] = [];
    if (convChanged.length) {
      const byConv = ix.byConversation;
      const touched = new Set(changes.map((c) => c.next ?? c.old));
      for (const id of convChanged) for (const m of byConv.get(id) ?? []) if (!touched.has(m)) moves.push(m);
    }
    set("byProject", (lastMailsByProject = patchGroups(prevIx.byProject, changes, (m) => oldConv[m.conversationId], (m) => conv[m.conversationId], pos, moves)));
  }
  if (built("byId")) {
    const map = new Map(prevIx.byId);
    // wie `byId`: bei doppelter ID gilt der erste Eintrag
    for (const c of changes) {
      if (c.old && c.next) {
        if (map.get(c.old.id) === c.old) map.set(c.next.id, c.next);
      } else if (c.old) {
        if (map.get(c.old.id) === c.old) map.delete(c.old.id);
      } else if (c.next && !map.has(c.next.id)) map.set(c.next.id, c.next);
    }
    set("byId", map);
  }
  return ix;
}

// ---------------------------------------------------------------- Zeiten

const activityCache = new WeakMap<
  readonly ActivityInterval[],
  { n: number; v: { byProject: Map<ID, ActivityInterval[]>; byTask: Map<ID, ActivityInterval[]>; byWork: Map<ID, ActivityInterval[]>; byId: Map<ID, ActivityInterval>; open: Map<ID, ActivityInterval> } }
>();
export const activityIndex = (s: State) =>
  cached(activityCache, s.activities, (list) =>
    lazy<{ byProject: Map<ID, ActivityInterval[]>; byTask: Map<ID, ActivityInterval[]>; byWork: Map<ID, ActivityInterval[]>; byId: Map<ID, ActivityInterval>; open: Map<ID, ActivityInterval> }>({
      byProject: () => groupBy(list, (a) => a.projectId),
      byTask: () => groupBy(list, (a) => a.taskId),
      byWork: () => groupBy(list, (a) => a.workIntervalId),
      byId: () => byId(list),
      open: () => {
        const open = new Map<ID, ActivityInterval>();
        for (const a of list) if (!a.end && !open.has(a.userId)) open.set(a.userId, a);
        return open;
      },
    }),
  );

/** Tätigkeit per ID (Index, sonst suchen) */
export function activityById(s: State, id: ID): ActivityInterval | undefined {
  const ix = activityIndex(s);
  return ix ? ix.byId.get(id) : s.activities.find((a) => a.id === id);
}

/** Tätigkeiten eines Arbeitsblocks (Index, sonst suchen) */
export function activitiesOfWork(s: State, workId: ID): readonly ActivityInterval[] {
  const ix = activityIndex(s);
  return ix ? (ix.byWork.get(workId) ?? []) : s.activities.filter((a) => a.workIntervalId === workId);
}

/** Aufgabe per ID (Index, sonst suchen) */
export function taskById(s: State, id: ID): Task | undefined {
  const ix = taskIndex(s);
  return ix ? ix.byId.get(id) : s.tasks.find((t) => t.id === id);
}

// ---------------------------------------------------------------- Zeiträume (Arbeitszeit, Tätigkeiten)

interface TimeIx {
  /** Beginn (ms) und Stelle in der Liste, nach Beginn sortiert */
  starts: Float64Array;
  pos: Int32Array;
  /** längstes abgeschlossenes Intervall: Kandidaten beginnen frühestens `from - maxLen` */
  maxLen: number;
  /** laufende Intervalle (ohne Ende) – Stellen */
  open: number[];
}
const isoMs = (iso: string) => new Date(iso).getTime();
function buildTimeIx(list: readonly { start: string; end?: string }[]): TimeIx {
  // ungültige Zeitpunkte liegen in keinem Zeitraum (wie beim Vergleich ohne Index)
  const order = list.map((x, i) => [isoMs(x.start), i] as const).filter((o) => Number.isFinite(o[0])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let maxLen = 0;
  const open: number[] = [];
  list.forEach((x, i) => {
    if (!x.end) open.push(i);
    else {
      const len = isoMs(x.end) - isoMs(x.start);
      if (Number.isFinite(len)) maxLen = Math.max(maxLen, len);
    }
  });
  return { starts: Float64Array.from(order, (o) => o[0]), pos: Int32Array.from(order, (o) => o[1]), maxLen, open };
}
const workTimeCache = new WeakMap<readonly unknown[], { n: number; v: TimeIx }>();
const activityTimeCache = new WeakMap<readonly unknown[], { n: number; v: TimeIx }>();

/**
 * Intervalle, die in [from, to) hineinreichen (laufende bis `now`), in der Reihenfolge der Liste – über einen nach
 * Beginn sortierten Index statt über alle Zehntausende Segmente. `null` ohne Index (Entwurf, Test).
 */
export function intervalsBetween<T extends { start: string; end?: string }>(s: State, kind: "work" | "activities", from: number, to: number, now: number): T[] | null {
  const list = (kind === "work" ? s.work : s.activities) as unknown as readonly T[];
  const ix = cached(kind === "work" ? workTimeCache : activityTimeCache, list, buildTimeIx);
  if (!ix) return null;
  // erster Beginn ≥ from - maxLen, letzter Beginn < to
  const lowFrom = from - ix.maxLen;
  let lo = 0;
  let hi = ix.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ix.starts[mid]! < lowFrom) lo = mid + 1;
    else hi = mid;
  }
  const hits: number[] = [];
  for (let k = lo; k < ix.starts.length && ix.starts[k]! < to; k += 1) {
    const x = list[ix.pos[k]!]!;
    if (x.end && isoMs(x.end) > from) hits.push(ix.pos[k]!);
  }
  for (const i of ix.open) if (isoMs(list[i]!.start) < to && now > from) hits.push(i);
  hits.sort((a, b) => a - b);
  return hits.map((i) => list[i]!);
}

/**
 * Termine, die [from, to) berühren können, in der Reihenfolge der Liste: Einzeltermine über einen nach Beginn
 * sortierten Index (Kandidaten ab `from - längster Termin`), Serien immer (sie werden erst beim Aufklappen geprüft).
 * `null` ohne Index (Entwurf, Test).
 */
const eventTimeCache = new WeakMap<readonly CalendarEvent[], { n: number; v: { starts: Float64Array; pos: Int32Array; maxLen: number; series: number[] } }>();
export function eventsNear(s: State, from: number, to: number): CalendarEvent[] | null {
  const list = s.events;
  const ix = cached(eventTimeCache, list, (events) => {
    const order: [number, number][] = [];
    const series: number[] = [];
    let maxLen = 0;
    events.forEach((e, i) => {
      if (e.recurrence) return void series.push(i);
      const start = isoMs(e.start);
      if (!Number.isFinite(start)) return;
      order.push([start, i]);
      const len = isoMs(e.end) - start;
      if (Number.isFinite(len)) maxLen = Math.max(maxLen, len);
    });
    order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return { starts: Float64Array.from(order, (o) => o[0]), pos: Int32Array.from(order, (o) => o[1]), maxLen, series };
  });
  if (!ix) return null;
  const low = from - ix.maxLen;
  let lo = 0;
  let hi = ix.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ix.starts[mid]! < low) lo = mid + 1;
    else hi = mid;
  }
  const hits = [...ix.series];
  for (let k = lo; k < ix.starts.length && ix.starts[k]! < to; k += 1) hits.push(ix.pos[k]!);
  hits.sort((a, b) => a - b);
  return hits.map((i) => list[i]!);
}

// ---------------------------------------------------------------- Chat

const chatCache = new WeakMap<readonly ChatMessage[], { n: number; v: { byChannel: Map<ID, ChatMessage[]>; byParent: Map<ID, ChatMessage[]>; last: Map<ID, string> } }>();
/** Nachrichten je Kanal und je Thread (Reihenfolge wie im Zustand), letzte Aktivität je Kanal */
export const chatIndex = (s: State) =>
  cached(chatCache, s.chat, (list) =>
    lazy<{ byChannel: Map<ID, ChatMessage[]>; byParent: Map<ID, ChatMessage[]>; last: Map<ID, string> }>({
      byChannel: () => groupBy(list, (m) => m.channelId),
      byParent: () => groupBy(list, (m) => m.parentId),
      last: () => {
        const last = new Map<ID, string>();
        for (const m of list) if (m.at > (last.get(m.channelId) ?? "")) last.set(m.channelId, m.at);
        return last;
      },
    }),
  );

// ---------------------------------------------------------------- Kalender

const eventCache = new WeakMap<readonly CalendarEvent[], { n: number; v: Map<ID, CalendarEvent> }>();
export const eventIndex = (s: State) => cached(eventCache, s.events, byId);

// ---------------------------------------------------------------- Positionen (Farben der Auswertung)

const projectPosCache = new WeakMap<readonly Project[], { n: number; v: Map<ID, number> }>();
/** Stelle eines Projekts in der Projektliste (Index, sonst suchen) */
export function projectPosition(s: State, id: ID): number {
  const ix = cached(projectPosCache, s.projects, (list) => new Map(list.map((p, i) => [p.id, i] as const)));
  return ix ? (ix.get(id) ?? -1) : s.projects.findIndex((p) => p.id === id);
}

const taskPosCache = new WeakMap<readonly Task[], { n: number; v: Map<ID, number> }>();
/** Stelle einer Aufgabe unter den Aufgaben ihres Projekts (Reihenfolge der Liste, auch gelöschte) */
export function taskPositionInProject(s: State, task: Task): number {
  const ix = cached(taskPosCache, s.tasks, (list) => {
    const count = new Map<ID, number>();
    const out = new Map<ID, number>();
    for (const t of list) {
      const n = count.get(t.projectId) ?? 0;
      out.set(t.id, n);
      count.set(t.projectId, n + 1);
    }
    return out;
  });
  return ix ? (ix.get(task.id) ?? -1) : s.tasks.filter((x) => x.projectId === task.projectId).indexOf(task);
}
