// Strukturmodell der Übersicht „Microsoft 365“ (#329): wie berg:work mit Microsoft 365 verbunden ist – Konto →
// Postfächer → Kalender → Teams → Planner → OneNote → Ablagen – je Knoten der Zugriff (synchronisiert, nur online,
// fehlt lokal, nicht lesbar, gedrosselt), Leseweg und wann zuletzt gelesen. Nur aus dem Store, den Pausen des Abgleichs
// und dem Anfrage-Rekorder (graph/anfragen.ts) abgeleitet, keine eigene Graph-Abfrage. Rein (Tests ohne Oberfläche).

import type { FileRoot, ID, Project, State } from "../../domain/types";
import { kennung, type Anfrage, type Bereich, type Zaehler } from "../../graph/anfragen";

/** Zustand eines Knotens, schlechtester zuerst */
export type Zustand = "blocked" | "throttled" | "missing" | "online" | "synced" | "ok" | "off";
const RANG: Record<Zustand, number> = { blocked: 0, throttled: 1, missing: 2, online: 3, synced: 4, ok: 5, off: 6 };
export const istProblem = (z: Zustand) => z === "blocked" || z === "throttled" || z === "missing";

export type KnotenArt =
  | "account"
  | "mailboxes"
  | "mailbox"
  | "companyMailbox"
  | "sharedMailbox"
  | "calendars"
  | "ownCalendar"
  | "colleagueCalendar"
  | "teams"
  | "team"
  | "channel"
  | "chats"
  | "planner"
  | "plan"
  | "onenote"
  | "notebook"
  | "storages"
  | "mainStorage"
  | "companyStorage"
  | "onedrive"
  | "otherStorage"
  | "group"
  | "project"
  | "bundle";

export type Leseweg = "delta" | "full" | "pulse";

export interface Filter {
  area?: Bereich | Bereich[];
  key?: string | string[];
}

export interface Knoten {
  id: string;
  art: KnotenArt;
  /** Name aus dem Store (Postfach, Team, Ordner); fehlt = Name der Art (Oberfläche) */
  name?: string;
  zustand: Zustand;
  /** seit wann (nicht lesbar, fehlt lokal) */
  seit?: number;
  /** bis wann (gedrosselt bzw. ausgelassen) */
  bis?: number;
  /** HTTP-Status bzw. Microsoft-Code der Einschränkung */
  code?: string;
  leseweg?: Leseweg;
  /** zuletzt erfolgreich gelesen */
  zuletzt?: number;
  filter: Filter;
  /** Anfragen letzte Stunde, 24 h, davon gedrosselt (24 h) */
  last?: { h: number; d: number; thr: number };
  kinder?: Knoten[];
  /** Sammelknoten: so viele Einträge; `probleme` = davon mit Problem (auch in Unterknoten) */
  anzahl?: number;
  probleme?: number;
}

export interface StrukturInput {
  state: State;
  now: number;
  /** Desktop: lokale Synchronisierung zählt (sonst ist jede Ablage „nur online“) */
  native: boolean;
  pauses: { name: string; until: number; status: number; code?: string; fails: number }[];
  limited: string[];
  lastSync?: string;
  /** Ablagen, die der OneDrive-Client dieses Geräts führt (`syncedHere`; null = noch unbekannt) */
  synced: Set<ID> | null;
  /** Ablagen, die dieses Gerät online führt (`onlineHere`) */
  online: Set<ID>;
  /** Ablagen, deren lokaler Ordner fehlt (Hinweis `ordner:<id>`): seit wann */
  missing: Map<ID, number>;
  /** Hauptablage auf diesem Gerät synchronisiert (lokaler Ordner gefunden); null = unbekannt */
  mainLocal: boolean | null;
  anfragen: Anfrage[];
  zaehler: Zaehler[];
}

/** So viele Projektordner bzw. Kanäle/Pläne einzeln, darüber zusammengefasst je Zustand (Probleme bleiben einzeln) */
export const EINZELN_MAX = 12;
const HOUR = 3_600_000;
const RECENT_THROTTLE_MS = 10 * 60_000;

/** Bereich einer Pause des Abgleichs (graph/pull.ts `areaGuard`) */
export function bereichDerPause(name: string): Bereich {
  const n = name.toLowerCase();
  if (n === "mail" || n === "sharedmailbox") return "mail";
  if (n.startsWith("calendar") || n === "timecalendar") return "calendar";
  if (n === "team" || n === "teammembers" || n === "channels" || n === "chats" || n === "channelmessages") return "teams";
  if (n === "planner") return "planner";
  if (n === "onenote") return "onenote";
  if (n === "todo") return "todo";
  if (n === "contacts" || n === "sharedcontacts") return "contacts";
  if (n === "organization" || n === "ownedgroups") return "account";
  if (n === "projectsdrive" || n.startsWith("files:") || n.startsWith("projectfolder:") || n.startsWith("setup") || n === "storages" || n === "projectdeletions") return "projectsDrive";
  if (n === "personal" || n === "time") return "files";
  return "other";
}

const asList = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Passt eine Anfrage zum Filter eines Knotens? */
export function passt(a: Pick<Anfrage, "area" | "key">, f: Filter): boolean {
  const areas = asList(f.area);
  const keys = asList(f.key);
  if (areas.length && !areas.includes(a.area)) return false;
  if (keys.length && (!a.key || !keys.includes(a.key))) return false;
  return true;
}

function statsFor(f: Filter, zaehler: Zaehler[], now: number) {
  const areas = asList(f.area);
  const keys = asList(f.key).map((k) => `k:${k}`);
  // mit Kennung: deren Zähler (je Ziel), sonst die des Bereichs
  const rows = zaehler.filter((z) => (keys.length ? keys.includes(z.what) : areas.includes(z.what as Bereich)));
  const hour = Math.floor(now / HOUR) * HOUR;
  let h = 0;
  let d = 0;
  let thr = 0;
  for (const z of rows) {
    if (z.klasse === "skip") continue;
    d += z.n;
    if (z.hour >= hour) h += z.n;
    if (z.klasse === "429") thr += z.n;
  }
  return { h, d, thr };
}

/** Letzte Lesung und Leseweg aus den letzten Anfragen (neueste zuerst) */
function gelesen(f: Filter, anfragen: Anfrage[]): { zuletzt?: number; leseweg?: Leseweg; thrBis?: number; thrAt?: number } {
  let zuletzt: number | undefined;
  let leseweg: Leseweg | undefined;
  let thrBis: number | undefined;
  let thrAt: number | undefined;
  for (const a of anfragen) {
    if (!passt(a, f)) continue;
    if (a.thr && thrAt === undefined) {
      thrAt = a.at;
      thrBis = a.at + (a.ra ?? 0) * 1000;
    }
    if (a.w || a.skip || a.s < 200 || a.s >= 300) continue;
    if (zuletzt === undefined) zuletzt = a.at;
    if (!leseweg) leseweg = /\/delta$/.test(a.tpl) ? (a.via === "p" ? "pulse" : "delta") : "full";
    if (zuletzt !== undefined && leseweg && thrAt !== undefined) break;
  }
  return { zuletzt, leseweg, thrBis, thrAt };
}

export const driveKey = (driveId: string | undefined) => (driveId ? `d:${kennung(driveId)}` : undefined);
const userKey = (idOrAddress: string | undefined) => (idOrAddress ? `u:${kennung(idOrAddress)}` : undefined);

/** Probleme im Teilbaum (der Knoten selbst mitgezählt) – setzt `probleme` an jedem Knoten mit Unterknoten */
function zaehle(k: Knoten): number {
  const own = istProblem(k.zustand) && k.art !== "bundle" ? 1 : 0;
  const sub = (k.kinder ?? []).reduce((n, c) => n + zaehle(c), 0);
  if (k.kinder?.length) k.probleme = own + sub;
  return own + sub;
}

/** Viele gleichartige Einträge: Probleme einzeln (zuerst), der Rest je Zustand in einem Sammelknoten mit Zahl */
export function buendeln(parentId: string, list: Knoten[], max = EINZELN_MAX): Knoten[] {
  const sorted = [...list].sort((a, b) => RANG[a.zustand] - RANG[b.zustand] || (a.name ?? "").localeCompare(b.name ?? "", "de", { numeric: true }));
  if (sorted.length <= max) return sorted;
  const probleme = sorted.filter((k) => istProblem(k.zustand));
  const rest = sorted.filter((k) => !istProblem(k.zustand));
  const byState = new Map<Zustand, Knoten[]>();
  for (const k of rest) byState.set(k.zustand, [...(byState.get(k.zustand) ?? []), k]);
  const sammel = [...byState].map(([z, kinder]): Knoten => ({ id: `${parentId}:all:${z}`, art: "bundle", zustand: z, anzahl: kinder.length, filter: kinder[0]?.filter ?? {}, kinder }));
  return [...probleme, ...sammel];
}

/** Zustand aus Pausen und Einschränkungen eines Bereichs (und eigener Pausen-Namen) */
function areaZustand(input: StrukturInput, matches: (name: string) => boolean): { zustand?: Zustand; bis?: number; code?: string } {
  let out: { zustand?: Zustand; bis?: number; code?: string } = {};
  for (const p of input.pauses) {
    if (!matches(p.name) || p.until <= input.now) continue;
    const thr = p.status === 429 || p.status === 503 || p.status === 0;
    const z: Zustand = thr ? "throttled" : "blocked";
    if (!out.zustand || RANG[z] < RANG[out.zustand]) out = { zustand: z, bis: p.until, code: p.code ? `${p.status} ${p.code}` : String(p.status) };
  }
  if (!out.zustand) {
    // eingeschränkt ohne Pause (403/404 im letzten Abgleich; „(vorübergehend)“ = gestört, nicht gesperrt)
    const hit = input.limited.find((x) => matches(x.split(" ")[0]!));
    if (hit) out = { zustand: hit.includes(" ") ? "throttled" : "blocked" };
  }
  return out;
}

function mitLesen(k: Knoten, input: StrukturInput, opts: { stats?: boolean } = {}): Knoten {
  const r = gelesen(k.filter, input.anfragen);
  if (r.zuletzt) k.zuletzt = r.zuletzt;
  if (r.leseweg && !k.leseweg) k.leseweg = r.leseweg;
  // eben gedrosselt (Antwort 429/503 der letzten Minuten), auch ohne Pause des Abgleichs
  if (r.thrAt !== undefined && input.now - r.thrAt < RECENT_THROTTLE_MS && RANG[k.zustand] > RANG.throttled) {
    k.zustand = "throttled";
    if (r.thrBis && r.thrBis > input.now) k.bis = r.thrBis;
  }
  if (opts.stats !== false) k.last = statsFor(k.filter, input.zaehler, input.now);
  return k;
}

const sinceMs = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

/** Zugriff einer Ablage (Wurzel) auf diesem Gerät */
function ablageZustand(input: StrukturInput, root: Pick<FileRoot, "id" | "graph" | "storage">): Pick<Knoten, "zustand" | "seit"> {
  const unlesbar = sinceMs(root.graph?.extra?.unlesbarSeit);
  if (unlesbar !== undefined) return { zustand: "blocked", seit: unlesbar };
  const missing = input.missing.get(root.id);
  if (missing !== undefined) return { zustand: "missing", seit: missing };
  if (!root.storage) return { zustand: "off" };
  if (!input.native) return { zustand: "online" };
  if (input.synced?.has(root.id)) return { zustand: "synced" };
  if (input.online.has(root.id)) return { zustand: "online" };
  return { zustand: input.synced ? "online" : "ok" };
}

// ---------------------------------------------------------------- Bau

export function struktur(input: StrukturInput): Knoten {
  const s = input.state;
  const g = s.graph;
  const me = s.people.find((p) => p.id === s.me);
  const ownAddress = g?.account?.email ?? me?.email;

  const konto: Knoten = {
    id: "account",
    art: "account",
    name: g?.account?.email ?? me?.email ?? s.company.name,
    zustand: g?.paused === "auth" || g?.error ? "blocked" : g?.paused === "offline" ? "off" : g?.account ? "ok" : "off",
    filter: {},
    ...(sinceMs(input.lastSync ?? g?.lastSync) ? { zuletzt: sinceMs(input.lastSync ?? g?.lastSync) } : {}),
    kinder: [postfaecher(input, ownAddress), kalender(input, ownAddress), teams(input), planner(input), onenote(input), ablagen(input)],
  };
  konto.last = statsFor({ area: ["mail", "calendar", "planner", "teams", "files", "projectsDrive", "onenote", "todo", "contacts", "account", "other"] }, input.zaehler, input.now);
  zaehle(konto);
  return konto;
}

function abschnitt(input: StrukturInput, k: Knoten, pauseMatch: (name: string) => boolean): Knoten {
  const a = areaZustand(input, pauseMatch);
  if (a.zustand && RANG[a.zustand] < RANG[k.zustand]) Object.assign(k, { zustand: a.zustand, ...(a.bis ? { bis: a.bis } : {}), ...(a.code ? { code: a.code } : {}) });
  return mitLesen(k, input);
}

function pruefung(s: State, key: string) {
  const checks = s.graph?.msChecks ?? {};
  const hit = Object.entries(checks).find(([k]) => k.toLowerCase() === key.toLowerCase());
  return hit?.[1];
}

function postfaecher(input: StrukturInput, ownAddress: string | undefined): Knoten {
  const s = input.state;
  const kinder: Knoten[] = [];
  for (const m of s.mailboxes) {
    // Postfächer der Kollegen (Beispieldaten) nur, wenn dieses Konto sie in Microsoft 365 liest
    if (m.kind === "personal" && m.ownerId && m.ownerId !== s.me && !m.graph) continue;
    const own = m.kind === "personal" && (m.ownerId === s.me || m.address.toLowerCase() === ownAddress?.toLowerCase());
    const company = m.id === s.company.sharedMailboxId;
    const keys = own ? ["me", userKey(m.address)!] : [userKey(m.address), userKey(m.graph?.extra?.userId)].filter((x): x is string => !!x);
    // i18n-ignore (Prüfkennung der Microsoft-Prüfungen, domain/ms-pruefung.ts)
    const check = pruefung(s, `postfach:${m.address}`);
    const k: Knoten = { id: `mailbox:${m.id}`, art: own ? "mailbox" : company ? "companyMailbox" : "sharedMailbox", name: m.address || m.name, zustand: "ok", filter: { area: "mail", key: keys } };
    if (check && !check.ok && !check.temp) Object.assign(k, { zustand: "blocked", code: [check.status, check.code].filter(Boolean).join(" "), seit: sinceMs(check.at) });
    else if (!own) {
      const a = areaZustand(input, (n) => n === "sharedMailbox");
      if (a.zustand) Object.assign(k, a);
    }
    kinder.push(mitLesen(k, input));
  }
  kinder.sort((a, b) => ["mailbox", "companyMailbox", "sharedMailbox"].indexOf(a.art) - ["mailbox", "companyMailbox", "sharedMailbox"].indexOf(b.art));
  return abschnitt(input, { id: "mailboxes", art: "mailboxes", zustand: "ok", filter: { area: "mail" }, kinder }, (n) => n === "mail");
}

function kalender(input: StrukturInput, ownAddress: string | undefined): Knoten {
  const s = input.state;
  const own: Knoten = mitLesen({ id: "calendars:eigen", art: "ownCalendar", name: ownAddress, zustand: "ok", filter: { area: "calendar", key: ["me", userKey(ownAddress)].filter((x): x is string => !!x) } }, input);
  const access = s.graph?.calendarAccess ?? {};
  const kollegen: Knoten[] = [];
  for (const [pid, acc] of Object.entries(access)) {
    const p = s.people.find((x) => x.id === pid);
    if (!p || pid === s.me) continue;
    const addr = p.email;
    const k: Knoten = { id: `calendars:${pid}`, art: "colleagueCalendar", name: p.name, zustand: acc === "denied" ? "blocked" : "ok", filter: { area: "calendar", key: [userKey(addr)].filter((x): x is string => !!x) } };
    if (acc === "read") k.code = "read";
    const pause = areaZustand(input, (n) => n.toLowerCase() === `calendar:${(addr ?? "").toLowerCase()}`);
    if (pause.zustand) Object.assign(k, pause);
    else if (acc === "denied") {
      // i18n-ignore (Prüfkennung der Microsoft-Prüfungen, domain/ms-pruefung.ts)
      const check = pruefung(s, `kalender:${addr}`);
      if (check?.status) k.code = [check.status, check.code].filter(Boolean).join(" ");
    }
    kollegen.push(mitLesen(k, input));
  }
  return abschnitt(input, { id: "calendars", art: "calendars", zustand: "ok", filter: { area: "calendar" }, kinder: [own, ...buendeln("calendars", kollegen)] }, (n) => n === "calendar" || n === "calendarFreeBusy");
}

function teams(input: StrukturInput): Knoten {
  const s = input.state;
  const teamId = s.setup?.teamId;
  const joined = s.graph?.joinedTeams ?? [];
  const limited = (n: string) => input.limited.some((x) => x === n);
  const kanaele: Knoten[] = s.channels
    .filter((c) => c.kind === "channel")
    .map((c) => ({ id: `channel:${c.id}`, art: "channel" as const, name: c.name, zustand: (limited("channels") || limited("channelMessages") ? "blocked" : "ok") as Zustand, filter: { area: "teams" as const, key: teamId ? `g:${kennung(teamId)}` : undefined } }));
  const team: Knoten | null = teamId || s.company.teamName
    ? mitLesen({ id: "team", art: "team", name: joined.find((x) => x.id === teamId)?.name ?? s.company.teamName, zustand: limited("team") ? "blocked" : "ok", filter: { area: "teams", key: teamId ? `g:${kennung(teamId)}` : undefined }, kinder: buendeln("team", kanaele), anzahl: kanaele.length }, input)
    : null;
  const chats: Knoten = mitLesen({ id: "chats", art: "chats", zustand: limited("chats") ? "blocked" : "ok", filter: { area: "teams", key: "me" }, anzahl: s.channels.filter((c) => c.kind === "chat").length }, input, { stats: false });
  return abschnitt(input, { id: "teams", art: "teams", zustand: "ok", filter: { area: "teams" }, kinder: [...(team ? [team] : []), chats] }, (n) => bereichDerPause(n) === "teams");
}

function planner(input: StrukturInput): Knoten {
  const s = input.state;
  const access = s.graph?.tasksAccess;
  const missing = new Set(access?.missingPlans ?? []);
  const plans: Knoten[] = s.projects
    .filter((p) => !p.archived && p.graph?.extra?.planId)
    .map((p) => ({ id: `plan:${p.id}`, art: "plan" as const, name: projektName(p), zustand: (missing.has(p.id) ? "blocked" : "ok") as Zustand, filter: { area: "planner" as const, key: `p:${kennung(p.graph!.extra!.planId!)}` } }));
  const k: Knoten = { id: "planner", art: "planner", zustand: access?.read === "denied" || access?.read === "notMember" ? "blocked" : access?.read === "temporary" ? "throttled" : "ok", filter: { area: "planner" }, kinder: buendeln("planner", plans), anzahl: plans.length };
  if (access?.read === "denied" || access?.read === "notMember") k.code = access.read;
  return abschnitt(input, k, (n) => n === "planner");
}

function onenote(input: StrukturInput): Knoten {
  const s = input.state;
  const books: Knoten[] = s.notebooks.map((n) => ({ id: `notebook:${n.id}`, art: "notebook" as const, name: n.name, zustand: "ok" as Zustand, filter: { area: "onenote" as const } }));
  return abschnitt(input, { id: "onenote", art: "onenote", zustand: "ok", filter: { area: "onenote" }, kinder: buendeln("onenote", books), anzahl: books.length }, (n) => n === "onenote");
}

const projektName = (p: Pick<Project, "number" | "name">) => (p.number ? `${p.number} ${p.name}` : p.name);

function ablagen(input: StrukturInput): Knoten {
  const s = input.state;
  const main = s.setup?.projectsStorage;
  const mainKey = driveKey(main?.driveId);
  const kinder: Knoten[] = [];
  const projectRoots = s.fileRoots.filter((r) => r.kind === "project" && !r.linked);
  // Pausen und Einschränkungen, die eine eigene Zeile haben (#359): gelten nur dort, nicht zusätzlich für den ganzen
  // Abschnitt (sonst zählt der Überblick dieselbe Ursache zweimal: Ablage und Dienst „Dateien“)
  const eigene = new Set<string>();
  const eigeneNamen: ((name: string) => boolean)[] = [(n) => eigene.has(n)];
  // Pause bzw. Einschränkung des Abgleichs genau dieser Ablage (`files:<Ablage>`, graph/pull.ts `pullOnlineRoots`)
  const eigenerAbgleich = (k: Knoten, id: ID): Knoten => {
    const name = `files:${id}`;
    eigene.add(name);
    const pause = input.pauses.find((p) => p.until > input.now && p.name === name);
    if (pause) {
      if (RANG[k.zustand] > RANG.throttled) Object.assign(k, { zustand: pause.status === 429 || pause.status === 503 ? "throttled" : "blocked", bis: pause.until, code: String(pause.status) });
      return k;
    }
    const hit = input.limited.find((x) => x.split(" ")[0] === name);
    const z: Zustand | undefined = hit ? (hit.includes(" ") ? "throttled" : "blocked") : undefined;
    if (z && RANG[z] < RANG[k.zustand]) k.zustand = z;
    return k;
  };

  const ordner = (r: FileRoot): Knoten => {
    const p = s.projects.find((x) => x.id === r.projectId);
    const z = ablageZustand(input, r);
    return eigenerAbgleich({ id: `project:${r.id}`, art: "project", name: p ? projektName(p) : r.label, ...z, filter: { area: ["projectsDrive", "files"], key: driveKey(r.graph?.extra?.driveId ?? r.storage?.driveId) ?? mainKey } }, r.id);
  };

  if (main && (main.driveId || main.url || main.library)) {
    const groups = s.projectGroups ?? [];
    const projectsOf = (groupId: ID | null) => projectRoots.filter((r) => (s.projects.find((p) => p.id === r.projectId)?.groupId ?? null) === groupId && !s.projects.find((p) => p.id === r.projectId)?.archived);
    const gruppe = (grp: (typeof groups)[number]): Knoten => {
      const sub = groups.filter((x) => x.parentId === grp.id && !x.baseId).map(gruppe);
      const proj = projectsOf(grp.id).map(ordner);
      const all = [...sub, ...buendeln(`group:${grp.id}`, proj)];
      const k: Knoten = { id: `group:${grp.id}`, art: "group", name: grp.name, zustand: input.native ? (input.mainLocal ? "synced" : "online") : "online", filter: { area: ["projectsDrive", "files"], key: mainKey }, kinder: all, anzahl: proj.length + sub.reduce((n, x) => n + (x.anzahl ?? 0), 0) };
      zaehle(k);
      return k;
    };
    const topGroups = groups.filter((x) => x.parentId === null && !x.baseId).map(gruppe);
    const direct = buendeln("mainStorage", projectsOf(null).map(ordner));
    const hz: Knoten = {
      id: "mainStorage",
      art: "mainStorage",
      name: main.crumbs?.length ? main.crumbs.join(" › ") : [main.site, main.library, main.path].filter(Boolean).join(" › "),
      zustand: !input.native ? "online" : input.mainLocal === true ? "synced" : input.mainLocal === false ? "online" : "ok",
      filter: { area: "projectsDrive", ...(mainKey ? { key: mainKey } : {}) },
      kinder: [...topGroups.sort((a, b) => (b.probleme ?? 0) - (a.probleme ?? 0)), ...direct],
      anzahl: projectRoots.filter((r) => !s.projects.find((p) => p.id === r.projectId)?.archived).length,
    };
    const hauptablage = (n: string) => n === "projectsDrive" || n.startsWith("setup") || n === "storages";
    const pause = areaZustand(input, hauptablage);
    if (pause.zustand) Object.assign(hz, pause);
    eigeneNamen.push(hauptablage);
    mitLesen(hz, input);
    kinder.push(hz);
  }

  for (const r of s.fileRoots.filter((x) => x.kind === "company" && !x.extra && !x.drive)) {
    const k: Knoten = { id: `ablage:${r.id}`, art: "companyStorage", name: r.label, ...ablageZustand(input, r), filter: { area: ["files", "projectsDrive"], key: driveKey(r.graph?.extra?.driveId ?? r.storage?.driveId) ?? (r.storageFrom === "main" ? mainKey : undefined) } };
    kinder.push(mitLesen(eigenerAbgleich(k, r.id), input));
  }
  const personal = s.fileRoots.find((x) => x.kind === "personal" && !x.extra && !x.drive && (x.ownerId === s.me || !x.ownerId));
  if (personal) {
    const k: Knoten = { id: `ablage:${personal.id}`, art: "onedrive", name: personal.label, ...ablageZustand(input, personal), filter: { area: "files", key: ["d:me", driveKey(personal.graph?.extra?.driveId)].filter((x): x is string => !!x) } };
    const pause = areaZustand(input, (n) => n === "personal");
    if (pause.zustand && RANG[pause.zustand] < RANG[k.zustand]) Object.assign(k, pause);
    eigeneNamen.push((n) => n === "personal");
    kinder.push(mitLesen(eigenerAbgleich(k, personal.id), input));
  }
  const linked = s.fileRoots.filter((r) => r.linked && r.storage && r.storage.kind !== "network");
  if (linked.length) {
    const list = linked.map((r) => mitLesen(eigenerAbgleich({ id: `ablage:${r.id}`, art: "otherStorage" as const, name: r.label, ...ablageZustand(input, r), filter: { area: ["files", "projectsDrive"] as Bereich[], key: driveKey(r.graph?.extra?.driveId ?? r.storage?.driveId) } }, r.id), input, { stats: false }));
    kinder.push(...buendeln("otherStorage", list, 6));
  }
  // Abschnitt (Dienst „Dateien“ im Überblick): nur, was keine Ablage dieses Abschnitts schon zeigt
  return abschnitt(input, { id: "storages", art: "storages", zustand: "ok", filter: { area: ["projectsDrive", "files"] }, kinder }, (n) => (bereichDerPause(n) === "projectsDrive" || bereichDerPause(n) === "files") && !eigeneNamen.some((f) => f(n)));
}

/** Alle Knoten (Tiefensuche) */
export function alleKnoten(k: Knoten): Knoten[] {
  return [k, ...(k.kinder ?? []).flatMap(alleKnoten)];
}
