// Projektzuordnung von Terminen fürs ganze Projektteam (Rückmeldung 23.11.2026: gilt für alle im Team; am wichtigsten
// ist, dass es robust ist; interne Notiz termin-zuordnung-team).
//
// Ablage: `.bergwork/termine.json` im Projektordner (liest jedes Mitglied ohnehin, ältere App-Stände schreiben die
// Datei nie – anders als projekt.json). Schlüssel = `CalendarEvent.linkKey` (Outlook `iCalUId`, in allen Kopien
// derselben Besprechung gleich; einzelnes Vorkommen `<iCalUId der Serie>@<Tag>`). Die eigene Kopie trägt zusätzlich
// wie bisher die Markierung in Outlook (`ownProject`).
//
// Regeln (in dieser Reihenfolge):
// - Ein Eintrag im Vorkommen-Schlüssel gilt vor dem der Serie.
// - Gibt es für den Termin Einträge in den Projektdaten, gelten sie; gelöste Einträge bleiben als `removed` stehen,
//   damit eine alte Markierung in einer Outlook-Kopie die Zuordnung nicht zurückholt.
// - Die Markierung einer Kopie gilt zusätzlich, solange ihr Projekt zu diesem Termin noch keinen Eintrag hat
//   (Altbestand, Projekt ohne Ablage in Microsoft 365, Schreiben scheiterte) – sie wird nachgetragen, nie verworfen.
// - Mehrere Projekte: Widerspruch. Es gilt die früheste Zuordnung (auf allen Geräten gleich, springt nicht), die
//   anderen stehen sichtbar am Termin und der Termin erscheint auch in deren Projektkalender.

import type { CalendarEvent, EventLinkCache, EventLinkEntry, ID, Project, State } from "./types";
import { rawItems } from "./draft";
import { compareVersions } from "./doc-format";

export const LINK_FILE = "termine.json";

export interface EventLinkDoc {
  format: 1;
  events: Record<string, EventLinkEntry>;
  /** nur mails.json: „nur für mich“-Sperren (EventLinkCache.private) und zurückgenommene (EventLinkCache.unlocked) */
  private?: Record<string, { by: ID; at: string; origin?: ID }>;
  unlocked?: Record<string, { by: ID; at: string; origin?: ID }>;
}

// Kopie eines Termins: domain/event-copy.ts (klein, liegt im Startpfad; dieses Modul wird erst mit dem Abgleich geladen)
export { unlinkCopy } from "./event-copy";

/** Gelöste Einträge (Grabsteine) so lange behalten; danach haben alle Geräte sie längst angewendet */
export const TOMBSTONE_DAYS = 90;

/**
 * Ab dieser Fassung nimmt ein Gerät auch die Markierung der eigenen Outlook-Kopie zurück, wenn das Team eine Zuordnung
 * gelöst hat (`planLinkRepairs` „clear“; Mails verlassen den Projektordner schon seit 0.1.20). Vorher bleibt die
 * Markierung stehen und holte die Zuordnung zurück, sobald der Grabstein fehlt.
 */
export const LINK_SETTLED_APP = "0.1.23";
/** So lange nach dem Lösen muss jeder im Projektteam mit dieser Fassung abgeglichen haben */
const SETTLE_MS = 7 * 86_400_000;

/**
 * Brauchen die Kollegen einen Grabstein noch? Jeder, der die Zuordnung aus einer alten Kopie zurückholen könnte
 * (Projektteam, ohne Team das ganze Unternehmen), braucht ihn, bis eines seiner Geräte mit `LINK_SETTLED_APP` nach dem
 * Lösen abgeglichen hat (`.bergwork/personen.json`, „zuletzt gesehen“). Wer dort fehlt (≤ 0.1.19, nie angemeldet) oder
 * eine ältere Fassung hat, braucht ihn immer. Ohne gelesene personen.json bleibt alles.
 */
export function tombstoneSettled(s: Pick<State, "people" | "graph">, p: Project | undefined): (at: string) => boolean {
  const known = s.graph?.personen?.people;
  if (!p || !known) return () => false;
  const ids = p.memberIds.length ? [...new Set([p.ownerId, ...p.memberIds].filter(Boolean))] : s.people.map((x) => x.id);
  const entries = Object.entries(known);
  let oldest: string | undefined;
  for (const id of ids) {
    // keine bekannte Person (Beispiel-ID, ausgeschieden): hat kein Konto, kann nichts zurückholen
    const person = s.people.find((x) => x.id === id);
    if (!person) continue;
    const mail = person.email?.toLowerCase();
    const entry = (entries.find(([aad]) => aad === person.graph?.id) ?? entries.find(([, e]) => !!mail && e.email?.toLowerCase() === mail))?.[1];
    let seen: string | undefined;
    for (const d of Object.values(entry?.devices ?? {})) if (d.app && compareVersions(d.app, LINK_SETTLED_APP) >= 0 && (!seen || d.seen > seen)) seen = d.seen;
    if (!seen) return () => false;
    if (!oldest || seen < oldest) oldest = seen;
  }
  if (!oldest) return () => false;
  const last = Date.parse(oldest);
  return (at) => last - Date.parse(at) >= SETTLE_MS;
}

/**
 * Aufräumen beim Schreiben (termine.json, mails.json): Grabsteine älter als 90 Tage fallen weg, wenn kein Kollege sie
 * mehr braucht (`settled`, siehe `tombstoneSettled`). Zuordnungen bleiben immer, egal wie alt. Gibt die Zahl entfernter
 * Einträge zurück.
 */
export function compactLinks(entries: Record<string, EventLinkEntry>, now = Date.now(), settled: (at: string) => boolean = () => false): number {
  const limit = new Date(now - TOMBSTONE_DAYS * 86_400_000).toISOString();
  let n = 0;
  for (const [k, e] of Object.entries(entries))
    if (e.removed && e.at < limit && settled(e.at)) {
      delete entries[k];
      n += 1;
    }
  return n;
}

/** Schreibfehler am Termin: so lange nicht erneut automatisch nachtragen (bei fehlenden Rechten nicht im Minutentakt) */
export const LINK_RETRY_MS = 6 * 3600_000;
/**
 * So lange gilt ein bekannter Eintrag bzw. eine bekannte Sperre, die ein gerade gelesener Stand noch nicht zeigt, als
 * eben selbst geschrieben (ein vorher begonnener Abruf sah sie noch nicht) – außer die Datei nimmt sie ausdrücklich
 * zurück (`unlocked`, #295)
 */
export const JUST_WRITTEN_MS = 3600_000;

/** Darf ich die Zuordnungen dieses Projekts schreiben? Projekt ohne eigenes Team = ganzes Unternehmen (wie ein Teamkanal) */
/**
 * Bis 0.1.59 schrieb nur ein Projektmitglied die Zuordnung in die Projektdaten; seit #276 (Rückmeldung 30.11.2026: Mail eines
 * Kollegen, der nicht im Team war, fehlte im Projekt) gilt jede Zuordnung fürs Team. Damals abgelehnte Zuordnungen
 * werden sofort nachgetragen statt nach LINK_RETRY_MS.
 */
export const deniedAsNonMember = (text: string | undefined) => !!text && /^(Nicht im Team von|Not on the team of) /.test(text);

export function linkMember(s: Pick<State, "me">, p: Project | undefined): boolean {
  if (!p) return false;
  return p.ownerId === s.me || p.memberIds.includes(s.me) || !p.memberIds.length;
}

/** Projekt hat eine Ablage in Microsoft 365, in die die Zuordnungen geschrieben werden können */
export const linkStorage = (p: Project | undefined) => !!p?.graph?.extra?.folderId && !!p.graph.extra.driveId;

/** Schlüssel eines Termins: eigener (Einzeltermin, Serie oder Vorkommen), dazu bei einem Vorkommen der der Serie */
export function linkKeysOf(e: CalendarEvent, master: CalendarEvent | undefined): string[] {
  const out: string[] = [];
  if (e.linkKey) out.push(e.linkKey);
  if (master?.linkKey && master.linkKey !== e.linkKey) out.push(master.linkKey);
  return out;
}

/** Titel/Zeit für Mitglieder ohne eigene Kopie – nie bei privaten Terminen (Outlook zeigt Fremden dort nur „Privat“) */
export function snapshotOf(e: CalendarEvent): Pick<EventLinkEntry, "owner" | "organizer" | "title" | "start" | "end" | "allDay" | "recurrence"> {
  const organizer = e.isOrganizer !== false ? { organizer: true as const } : {};
  if (e.private) return { owner: e.ownerId, ...organizer };
  const r = e.recurrence && !e.recurrence.foreign ? { ...e.recurrence } : undefined;
  if (r && !r.exceptions?.length) delete r.exceptions;
  return { owner: e.ownerId, ...organizer, title: e.title, start: e.start, end: e.end, ...(e.allDay ? { allDay: true as const } : {}), ...(r ? { recurrence: r } : {}) };
}

const SNAP_KEYS = ["owner", "organizer", "title", "start", "end", "allDay", "recurrence"] as const;
const json = (v: unknown) => JSON.stringify(v ?? null);

/** Stimmen Titel/Zeit im Eintrag noch mit der Kopie überein? */
export function snapshotSame(entry: EventLinkEntry, e: CalendarEvent): boolean {
  const snap = snapshotOf(e);
  return SNAP_KEYS.every((k) => json(entry[k]) === json(snap[k]));
}

/** Gelesene Datei mit dem bekannten Stand zusammenführen: je Schlüssel gewinnt der neuere Eintrag (`at`) */
export function mergeLinkDoc(cache: EventLinkCache | undefined, doc: EventLinkDoc | null, item: { id: string; eTag?: string } | null, now = Date.now()): EventLinkCache {
  // nicht (mehr) vorhanden: Bekanntes bleibt und wird wiederhergestellt, nie still vergessen
  // auch eine Datei, in der nur noch „nur für mich“-Sperren standen, wird wiederhergestellt (FUND 93)
  if (!item) return { entries: { ...(cache?.entries ?? {}) }, known: true, ...(Object.keys(cache?.entries ?? {}).length || Object.keys(cache?.private ?? {}).length ? { lost: true } : {}), ...(cache?.private ? { private: { ...cache.private } } : {}) };
  const entries: Record<string, EventLinkEntry> = {};
  const remote = doc?.events && typeof doc.events === "object" ? doc.events : {};
  for (const [k, v] of Object.entries(remote)) if (v && typeof v.at === "string" && typeof v.by === "string") entries[k] = v;
  for (const [k, local] of Object.entries(cache?.entries ?? {})) {
    const r = entries[k];
    // eigener, gerade geschriebener Eintrag, den ein vorher begonnener Abruf noch nicht sah
    if (r ? local.at > r.at : now - Date.parse(local.at) < JUST_WRITTEN_MS) entries[k] = local;
  }
  const section = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, { by?: unknown; at?: unknown; origin?: unknown }>) : {});
  const valid = (v: { by?: unknown; at?: unknown; origin?: unknown } | undefined): v is { by: ID; at: string; origin?: ID } =>
    !!v && typeof v.by === "string" && typeof v.at === "string" && (v.origin === undefined || typeof v.origin === "string");
  const priv: Record<string, { by: ID; at: string; origin?: ID }> = {};
  for (const [k, v] of Object.entries(section(doc?.private))) if (valid(v)) priv[k] = v;
  const unlocked: Record<string, { by: ID; at: string; origin?: ID }> = {};
  for (const [k, v] of Object.entries(section(doc?.unlocked))) if (valid(v)) unlocked[k] = v;
  // eigene, gerade geschriebene Sperre, die ein vorher begonnener Abruf noch nicht sah – nicht, wenn die Datei sie
  // zurücknimmt: von dem, der sie gewählt hat, bzw. als verfallene Kopie derselben Herkunft (#295)
  const revoked = (k: string, local: { by: ID; at: string; origin?: ID }) => {
    const u = unlocked[k];
    return !!u && u.at >= local.at && (u.by === local.by || (!!u.origin && u.origin === local.origin));
  };
  for (const [k, local] of Object.entries(cache?.private ?? {})) if (!priv[k] && now - Date.parse(local.at) < JUST_WRITTEN_MS && !revoked(k, local)) priv[k] = local;
  return { etag: item.eTag, itemId: item.id, entries, known: true, ...(Object.keys(priv).length ? { private: priv } : {}), ...(Object.keys(unlocked).length ? { unlocked } : {}) };
}

interface Claim {
  projectId: ID;
  by: ID;
  byName?: string;
  at: string;
}

/** Index Schlüssel → Einträge je Projekt */
function indexLinks(links: Record<ID, EventLinkCache>): Map<string, { projectId: ID; entry: EventLinkEntry }[]> {
  const idx = new Map<string, { projectId: ID; entry: EventLinkEntry }[]>();
  for (const [projectId, cache] of Object.entries(links))
    for (const [key, entry] of Object.entries(cache.entries)) {
      const list = idx.get(key);
      if (list) list.push({ projectId, entry });
      else idx.set(key, [{ projectId, entry }]);
    }
  return idx;
}

/** Zuordnung eines Termins aus Projektdaten, eigener Markierung und gescheitertem Schreiben */
function decide(idx: ReturnType<typeof indexLinks>, keys: string[], own: ID | undefined, ownerId: ID, linkError: CalendarEvent["linkError"], exists: (id: ID) => boolean): { projectId?: ID; conflict: Claim[] } {
  const primary = keys.find((k) => idx.get(k)?.length);
  const claims: Claim[] = [];
  for (const { projectId, entry } of primary ? idx.get(primary)! : []) if (!entry.removed) claims.push({ projectId, by: entry.by, byName: entry.byName, at: entry.at });
  // Markierung der Kopie: gilt, solange ihr Projekt zu diesem Termin nichts gespeichert hat (Altbestand, nachtragen)
  if (own && !keys.some((k) => idx.get(k)?.some((x) => x.projectId === own))) claims.push({ projectId: own, by: ownerId, at: "" });
  // Schreiben scheiterte (z. B. keine Rechte): eigene Zuordnung bleibt sichtbar, bis es klappt
  if (linkError && !claims.some((c) => c.projectId === linkError.projectId)) claims.push({ projectId: linkError.projectId, by: ownerId, at: linkError.at });
  const seen = new Set<ID>();
  const list = claims
    .filter((c) => exists(c.projectId) && !seen.has(c.projectId) && seen.add(c.projectId))
    .sort((a, b) => a.at.localeCompare(b.at) || a.projectId.localeCompare(b.projectId));
  return { projectId: list[0]?.projectId, conflict: list.slice(1) };
}

const STUB = "evl";

/** Stabile ID des Eintrags aus den Projektdaten (je Projekt und Schlüssel) */
export function stubId(projectId: ID, key: string): ID {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const text = `${projectId}|${key}`;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return `${STUB}-${h1.toString(36)}${h2.toString(36)}`;
}

/**
 * Zuordnungen auf alle Kopien anwenden und Termine ohne eigene Kopie (Titel/Zeit aus den Projektdaten) einsetzen.
 * `free`: Termin ohne ausstehende eigene Änderung (sonst bleibt der lokale Stand, bis sie übertragen ist).
 * Liefert die Zahl geänderter Termine.
 */
export function resolveEventLinks(s: State, free: (e: CalendarEvent) => boolean = () => true): number {
  const links = s.eventLinks ?? {};
  const idx = indexLinks(links);
  const projects = new Map(s.projects.map((p) => [p.id, p]));
  const exists = (id: ID) => projects.has(id);
  const raw = rawItems(s.events);
  const byId = new Map<ID, CalendarEvent>();
  for (const e of raw) byId.set(e.id, e);
  const covered = new Set<string>();
  let changed = 0;
  raw.forEach((e, i) => {
    if (e.linked) return;
    const master = e.seriesId ? byId.get(e.seriesId) : undefined;
    const keys = linkKeysOf(e, master);
    for (const k of keys) covered.add(k);
    if (!keys.length && !e.ownProject && !e.linkError) return;
    if (!free(e)) return;
    const { projectId, conflict } = decide(idx, keys, e.ownProject, e.ownerId, e.linkError, exists);
    // ohne jede Information (kein Schlüssel, keine Markierung): wie bisher den lokalen Stand lassen
    if (!keys.length && !e.ownProject && !e.linkError) return;
    const next = conflict.length ? conflict : undefined;
    if (e.projectId === projectId && json(e.projectConflict) === json(next)) return;
    const d = s.events[i]!;
    if (projectId) d.projectId = projectId;
    else delete d.projectId;
    if (next) d.projectConflict = next;
    else delete d.projectConflict;
    changed += 1;
  });
  changed += placeStubs(s, links, idx, covered, projects);
  return changed;
}

/** Termine aus den Projektdaten für Mitglieder ohne eigene Kopie (Organisator allein, Kalender nicht freigegeben) */
function placeStubs(s: State, links: Record<ID, EventLinkCache>, idx: ReturnType<typeof indexLinks>, covered: Set<string>, projects: Map<ID, Project>): number {
  const want = new Map<ID, CalendarEvent>();
  for (const [projectId, cache] of Object.entries(links)) {
    if (!linkMember(s, projects.get(projectId))) continue;
    for (const [key, entry] of Object.entries(cache.entries)) {
      if (entry.removed || !entry.title || !entry.start || !entry.end || covered.has(key)) continue;
      // Vorkommen einer Serie, von der es eine eigene Kopie gibt: kommt mit der Serie
      const at = key.lastIndexOf("@");
      if (at > 0 && /^\d{4}-\d{2}-\d{2}$/.test(key.slice(at + 1)) && covered.has(key.slice(0, at))) continue;
      const others = (idx.get(key) ?? []).filter((x) => x.projectId !== projectId && !x.entry.removed && projects.has(x.projectId));
      const ev: CalendarEvent = {
        id: stubId(projectId, key),
        ownerId: entry.owner ?? entry.by,
        title: entry.title,
        start: entry.start,
        end: entry.end,
        ...(entry.allDay ? { allDay: true } : {}),
        attendeeIds: [],
        projectId,
        ...(entry.recurrence ? { recurrence: { ...entry.recurrence } } : {}),
        ...(others.length ? { projectConflict: others.map((x) => ({ projectId: x.projectId, by: x.entry.by, byName: x.entry.byName, at: x.entry.at })) } : {}),
        readOnly: true,
        linked: true,
        linkKey: key,
      };
      want.set(ev.id, ev);
    }
  }
  // einzeln gelöste/gelöste Vorkommen einer Serie ohne eigene Kopie: an diesem Tag nicht die Serie zeigen
  for (const ev of want.values()) {
    if (!ev.recurrence) continue;
    const days = new Set(ev.recurrence.exceptions ?? []);
    for (const k of idx.keys()) if (k.startsWith(`${ev.linkKey}@`)) days.add(k.slice(ev.linkKey!.length + 1));
    if (days.size) ev.recurrence.exceptions = [...days].sort();
  }
  let changed = 0;
  const raw = rawItems(s.events);
  const drop: number[] = [];
  raw.forEach((e, i) => {
    if (!e.linked) return;
    const w = want.get(e.id);
    if (!w) return void drop.push(i);
    want.delete(e.id);
    if (json(e) !== json(w)) {
      s.events[i] = w;
      changed += 1;
    }
  });
  for (const i of drop.reverse()) s.events.splice(i, 1);
  changed += drop.length;
  for (const w of want.values()) {
    s.events.push(w);
    changed += 1;
  }
  return changed;
}

export interface LinkRepair {
  /** Termin (eigene Kopie) */
  ref: ID;
  projectId: ID;
  /** Grund: Markierung nachtragen, Titel/Zeit auffrischen, in Outlook gelöscht, Datei verschwunden, Markierung zurücknehmen */
  why: "heal" | "refresh" | "gone" | "restore" | "clear";
  key: string;
}

/**
 * Was nach einem Abruf in die Projektdaten nachzutragen ist (nur aus dem eigenen Kalender, nur Projekte mit Ablage und
 * gesichert gelesener Datei): Markierungen ohne Eintrag (Altbestand, früheres Schreiben gescheitert), veraltete
 * Titel/Zeiten der eigenen Termine (umbenannt, verschoben, Serie geändert) und eigene Termine, die es in Outlook nicht
 * mehr gibt. `window`: im eigenen Kalender gelesener Zeitraum (fehlt = eigener Kalender diesmal nicht gelesen).
 */
export function planLinkRepairs(s: State, options: { pending: Set<ID>; now?: number; window?: { from: string; to: string } }): LinkRepair[] {
  const now = options.now ?? Date.now();
  const links = s.eventLinks ?? {};
  const projects = new Map(s.projects.map((p) => [p.id, p]));
  const out: LinkRepair[] = [];
  const raw = rawItems(s.events);
  const byId = new Map<ID, CalendarEvent>();
  for (const e of raw) byId.set(e.id, e);
  const ownKeys = new Set<string>();
  const writable = (projectId: ID) => {
    const p = projects.get(projectId);
    return linkStorage(p) && !!links[projectId]?.known;
  };
  for (const e of raw) {
    if (e.linked || e.ownerId !== s.me || !e.graph) continue;
    if (e.linkKey) ownKeys.add(e.linkKey);
    if (options.pending.has(e.id) || !e.linkKey) continue;
    const keys = linkKeysOf(e, e.seriesId ? byId.get(e.seriesId) : undefined);
    const recent = e.linkError && !e.linkError.local && !deniedAsNonMember(e.linkError.text) && now - Date.parse(e.linkError.at) < LINK_RETRY_MS;
    // Markierung nachtragen (einmal beim ersten Abruf mit dieser Fassung, danach nur, was neu dazukam)
    const own = e.ownProject;
    if (own && writable(own) && !recent && !keys.some((k) => links[own]!.entries[k])) {
      // Vorkommen mit der Markierung der Serie (beim Lösen mitkopiert): die Serie genügt
      const master = e.seriesId ? byId.get(e.seriesId) : undefined;
      if (!(master && master.ownProject === own)) out.push({ ref: e.id, projectId: own, why: "heal", key: e.linkKey });
      continue;
    }
    // vom Team gelöst, die eigene Kopie trägt die Markierung noch: zurücknehmen (sonst holte sie die Zuordnung zurück,
    // sobald der Grabstein aufgeräumt ist). Vorkommen tragen die der Serie.
    if (own && own !== e.projectId && !e.seriesId && links[own]?.known && keys.some((k) => links[own]!.entries[k]?.removed) && !keys.some((k) => links[own]!.entries[k] && !links[own]!.entries[k]!.removed)) {
      out.push({ ref: e.id, projectId: own, why: "clear", key: e.linkKey });
      continue;
    }
    // Titel/Zeit des eigenen Termins geändert (in Outlook oder hier): Eintrag auffrischen – aus der Kopie des
    // Organisators bzw. der, aus der zugeordnet wurde; nie aus zwei Kopien gegeneinander
    for (const [projectId, cache] of Object.entries(links)) {
      const entry = cache.entries[e.linkKey];
      if (!entry || entry.removed || !writable(projectId) || (e.isOrganizer === false && entry.owner !== s.me)) continue;
      if (!snapshotSame(entry, e)) out.push({ ref: e.id, projectId, why: "refresh", key: e.linkKey });
    }
  }
  // termine.json verschwunden (Ordner .bergwork gelöscht …): aus dem bekannten Stand neu schreiben
  for (const [projectId, cache] of Object.entries(links)) if (cache.lost && writable(projectId)) out.push({ ref: "", projectId, why: "restore", key: "" });
  // Eigener Termin in Outlook gelöscht (oder abgesagt): Eintrag lösen, sonst stünde er bei den anderen weiter da
  const w = options.window;
  if (w)
    for (const [projectId, cache] of Object.entries(links)) {
      if (!writable(projectId)) continue;
      for (const [key, entry] of Object.entries(cache.entries)) {
        // nur aus der Kopie des Organisators: eine abgesagte Teilnahme löscht in Outlook nur die eigene Kopie
        if (entry.removed || entry.owner !== s.me || !entry.organizer || entry.recurrence || !entry.start || !entry.end || ownKeys.has(key)) continue;
        if (key.includes("@") && /@\d{4}-\d{2}-\d{2}$/.test(key) && ownKeys.has(key.slice(0, key.lastIndexOf("@")))) continue;
        if (entry.start >= w.from && entry.end <= w.to && now - Date.parse(entry.at) > 120_000) out.push({ ref: "", projectId, why: "gone", key });
      }
    }
  return out;
}
