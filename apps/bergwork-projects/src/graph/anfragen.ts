import { noteAnfrage, noteBatch, setAnfragenZiel } from "./anfragen-puffer";
// Anfrage-Rekorder (#329, Rückmeldung 17.12.2026: sehen, wo die App liest und welche Anfragen sie gestellt hat): jede Graph-Anfrage, die tatsächlich rausgeht, einmal hier – eingehängt im Transport (graph/http.ts),
// nicht in den Aufrufern. Teile eines `$batch` zählen einzeln (Microsoft drosselt je Teil). Ohne IDs, Namen und Pfade:
// die Adresse wird zur Schablone (`/drives/{drive}/items/{item}/children`), das Ziel (Laufwerk, Postfach, Gruppe) zu
// einer kurzen Kennung (`d:3kq9zx`), die die Übersicht (features/m365) aus dem Store genauso bildet.
//
// Liegt im Startpfad (http.ts): klein, ohne Abhängigkeiten, nie `await`, keine Kopien von Körpern. Ringpuffer der
// letzten Anfragen im Speicher, dazu Zähler je Stunde, Bereich und Status für 24 h; die Zähler überstehen auf dem
// Desktop einen Neustart (gedrosselt gespeichert).

export type Bereich = "mail" | "calendar" | "planner" | "teams" | "files" | "projectsDrive" | "dataLibrary" | "onenote" | "todo" | "contacts" | "account" | "other";
export const BEREICHE: readonly Bereich[] = ["mail", "calendar", "planner", "teams", "files", "projectsDrive", "dataLibrary", "onenote", "todo", "contacts", "account", "other"];

/** Statusklasse für Zähler und Filter: ok (2xx/3xx), 429 (gedrosselt, auch 503), 4xx, 5xx, 0 (keine Antwort), skip (gar nicht gesendet, Dienst pausiert) */
/** `fehlt`: 404/410 – „gibt es nicht“ ist für viele Nachschlage-Anfragen die erwartete Antwort, kein Fehler */
export type StatusKlasse = "ok" | "fehlt" | "429" | "4xx" | "5xx" | "0" | "skip";
export const KLASSEN: readonly StatusKlasse[] = ["ok", "fehlt", "429", "4xx", "5xx", "0", "skip"]; // i18n-ignore (Statusklasse, kein Anzeigetext)

export interface Anfrage {
  /** Zeitpunkt (ms) der Antwort */
  at: number;
  m: string;
  /** Schablone ohne IDs, Namen und Abfrage */
  tpl: string;
  area: Bereich;
  /** Ziel als kurze Kennung (`d:…` Laufwerk, `u:…` Postfach/Person, `g:…` Gruppe/Team, `p:…` Plan, `s:…` Site, `me`) */
  key?: string;
  s: number;
  /** Dauer bis zur Antwort (ms) */
  ms: number;
  /** gedrosselt (429/503) */
  thr: boolean;
  /** Retry-After in Sekunden */
  ra?: number;
  /** schreibend */
  w: boolean;
  /** Teil eines `$batch` */
  b?: true;
  /** gar nicht gesendet: Dienst pausiert */
  skip?: true;
  /** im vollen Abgleich (`a`) bzw. außerhalb (`p` = Puls, Warteschlange, Ansicht) */
  via?: "a" | "p";
  /** Auslöser: Automation-ID (#348) */
  q?: string;
}

export const RING = 2000;
const HOUR = 3_600_000;
const DAY_HOURS = 24;
const STORE_KEY = "bw.anfragen.v1";
const SAVE_MS = 60_000;

let ring: Anfrage[] = [];
let ringAt = 0;
let seq = 0;
/** Zähler: `<Stunde>|<Bereich>|<Klasse>` bzw. `<Stunde>|k:<Kennung>|<Klasse>` → Anzahl */
let counts = new Map<string, number>();
/** Fehler (4xx, 5xx, keine Antwort) mit Auslöser (#348): `<Stunde>|<Bereich>|<Automation-ID>` → Anzahl */
let quellen = new Map<string, number>();
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let clock: () => number = () => Date.now();
const listeners = new Set<() => void>();
let notifyQueued = false;
let projectsKeyOf: () => string | undefined = () => undefined;
let dataKeyOf: () => string | undefined = () => undefined;
let phaseOf: () => "a" | "p" | undefined = () => undefined;

/** Uhr (Tests) */
export function setAnfragenClock(now: () => number) {
  clock = now;
}

/** Laufwerk eines Bereichs → Kennung, nur bei Wechsel neu gerechnet */
function driveKeyOf(driveId: () => string | undefined): () => string | undefined {
  let last: string | undefined;
  let key: string | undefined;
  return () => {
    const id = driveId();
    if (id !== last) {
      last = id;
      key = id ? `d:${kennung(id)}` : undefined;
    }
    return key;
  };
}

/** Datenbibliothek „berg:work-Daten“ (#344): ihre Anfragen zählen als eigener Bereich `dataLibrary` (graph/sync.ts) */
export function setDataDrive(driveId: () => string | undefined) {
  dataKeyOf = driveKeyOf(driveId);
}

/** Laufwerk der Hauptablage (Projektablage): dessen Dateianfragen zählen als `projectsDrive` (graph/sync.ts) */
export function setProjectsDrive(driveId: () => string | undefined) {
  let last: string | undefined;
  let key: string | undefined;
  projectsKeyOf = () => {
    const id = driveId();
    if (id !== last) {
      last = id;
      key = id ? `d:${kennung(id)}` : undefined;
    }
    return key;
  };
}

/** Läuft gerade ein voller Abgleich? (graph/sync.ts) – für den Leseweg in der Übersicht */
export function setAnfragenPhase(phase: () => "a" | "p" | undefined) {
  phaseOf = phase;
}

/** Kurze, gleichbleibende Kennung eines Werts (FNV-1a, Basis 36) – keine ID, nicht umkehrbar */
export function kennung(value: string): string {
  let h = 0x811c9dc5;
  const v = value.toLowerCase();
  for (let i = 0; i < v.length; i += 1) {
    h ^= v.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(6, "0").slice(-6);
}

/** Sammlungen, nach denen eine ID folgt → Platzhalter */
const ID_AFTER: Record<string, string> = {
  users: "user",
  drives: "drive",
  items: "item",
  groups: "group",
  teams: "team",
  channels: "channel",
  chats: "chat",
  messages: "message",
  mailfolders: "folder",
  childfolders: "folder",
  contactfolders: "folder",
  events: "event",
  calendars: "calendar",
  calendargroups: "group",
  plans: "plan",
  tasks: "task",
  buckets: "bucket",
  sites: "site",
  lists: "list",
  notebooks: "notebook",
  sections: "section",
  sectiongroups: "group",
  pages: "page",
  contacts: "contact",
  attachments: "attachment",
  replies: "reply",
  members: "member",
  permissions: "permission",
  versions: "version",
  subscriptions: "subscription",
  resources: "resource",
  thumbnails: "thumb",
  tabs: "tab",
  installedapps: "app",
  hostedcontents: "content",
  columns: "column",
  extensions: "extension",
  instances: "event",
  categories: "category",
  mastercategories: "category",
  checklistitems: "item",
  linkedresources: "resource",
  shares: "share",
  operations: "operation",
};
/** Wörter, die nach einer Sammlung keine ID sind */
const NOT_ID = new Set(["delta", "$count", "$value", "content", "children", "microsoft.graph.delta()", "getallmessages", "allmessages", "root", "me", "drive", "inbox", "sentitems", "drafts", "deleteditems", "archive", "junkemail", "outbox", "msgfolderroot", "getbypath", "search", "add", "remove"]);
const WORD = /^[A-Za-z$][A-Za-z$.()]{0,39}$/;

/**
 * Schablone einer Graph-Adresse ohne IDs, Namen und Abfrage: `/users/a@b/mailFolders/AAMk…/messages/delta?$select=…` →
 * `/users/{user}/mailFolders/{folder}/messages/delta`; Pfadadressierung `root:/Projekte/Kunde:/children` →
 * `/root:{path}:/children`; Adressen (nextLink/deltaLink) ohne Host und Version
 */
export function schablone(path: string): string {
  const rel = path
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/^\/(v1\.0|beta)(?=\/|$)/, "")
    .split("?")[0]!
    .replace(/:\/[^:]*(:|$)/g, ":{path}$1");
  const out: string[] = [];
  let after: string | undefined;
  for (const raw of rel.split("/").filter(Boolean).slice(0, 10)) {
    const colon = raw.indexOf(":");
    // `root:{path}:` bzw. `sites/host:{path}:` – der Teil vor dem Doppelpunkt entscheidet
    const head = colon > 0 ? raw.slice(0, colon) : raw;
    const tail = colon > 0 ? raw.slice(colon) : "";
    const lower = head.toLowerCase();
    if (after && !NOT_ID.has(lower)) {
      out.push(`{${after}}${tail.includes("{path}") ? ":{path}:" : ""}`);
      after = undefined;
      continue;
    }
    if (!WORD.test(head) || /\d{3,}/.test(head) || (head.length > 24 && !head.includes("."))) {
      out.push(`{id}${tail.includes("{path}") ? ":{path}:" : ""}`);
      after = undefined;
      continue;
    }
    out.push(head + (tail.includes("{path}") ? ":{path}:" : ""));
    after = ID_AFTER[lower];
  }
  return `/${out.join("/")}`;
}

/** Bereich einer Adresse (Microsoft drosselt je Dienst; Dateien der Hauptablage eigens) */
export function bereichOf(path: string): Bereich {
  const rel = path.replace(/^https?:\/\/[^/]+/, "").replace(/^\/(v1\.0|beta)(?=\/|$)/, "").split("?")[0]!.toLowerCase();
  if (rel.includes("/planner/")) return "planner";
  if (rel.includes("/onenote/")) return "onenote";
  if (rel.includes("/todo/")) return "todo";
  if (/\/(drive|drives|items|sites|shares)(\/|$|:)/.test(rel) || rel.includes("/root:") || rel.includes("/root/") || rel.startsWith("/drive")) return "files";
  if (/\/(teams|chats|joinedteams|channels)(\/|$)/.test(rel)) return "teams";
  if (/\/(messages|mailfolders|mailboxsettings|outlook)(\/|$)/.test(rel)) return "mail";
  if (/\/(events|calendar|calendars|calendarview|calendargroups|getschedule)(\/|$)/.test(rel)) return "calendar";
  if (/\/(contacts|contactfolders|people)(\/|$)/.test(rel)) return "contacts";
  if (/^\/(me|users|groups|organization)(\/|$)/.test(rel)) return "account";
  return "other";
}

/** Ziel einer Adresse als kurze Kennung */
export function zielOf(path: string): string | undefined {
  const rel = path.replace(/^https?:\/\/[^/]+/, "").replace(/^\/(v1\.0|beta)(?=\/|$)/, "").split("?")[0]!;
  const seg = rel.split("/").filter(Boolean);
  const first = seg[0]?.toLowerCase();
  const id = seg[1] ? decodeURIComponent(seg[1]).split(":")[0]! : "";
  if (first === "me") return seg[1]?.toLowerCase().startsWith("drive") ? "d:me" : "me";
  if (first === "drives" && id) return `d:${kennung(id)}`;
  if (first === "users" && id) {
    if (seg[2]?.toLowerCase().startsWith("drive")) return `d:u${kennung(id)}`;
    return `u:${kennung(id)}`;
  }
  if ((first === "groups" || first === "teams") && id) return `g:${kennung(id)}`;
  if (first === "sites" && id) return `s:${kennung(id)}`;
  if (first === "planner" && seg[1]?.toLowerCase() === "plans" && seg[2]) return `p:${kennung(seg[2])}`;
  return undefined;
}

const READ_POST = /\/(getSchedule|search\/query|\$batch|findMeetingTimes|getByIds|query)(\?|$)/i;

export function klasseOf(a: Pick<Anfrage, "s" | "skip" | "thr">): StatusKlasse {
  if (a.skip) return "skip";
  if (a.thr || a.s === 429 || a.s === 503) return "429";
  if (a.s === 0) return "0";
  if (a.s >= 500) return "5xx";
  if (a.s === 404 || a.s === 410) return "fehlt"; // i18n-ignore (Statusklasse)
  if (a.s >= 400) return "4xx";
  return "ok";
}

const hourKey = (at: number) => Math.floor(at / HOUR);
/** Klassen, die als Fehler zählen (Überblick: „Microsoft 365 meldet Fehler“) */
const FEHLER = new Set<StatusKlasse>(["4xx", "5xx", "0"]);

function bump(key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** Eine Anfrage aufnehmen (synchron, ohne Körper); Eingang über graph/anfragen-puffer.ts */
function aufnehmen(method: string, path: string, status: number, startedAt: number, extra: { retryAfterS?: number; batch?: boolean; skip?: boolean; now?: number; quelle?: string } = {}): void {
  try {
    const now = extra.now ?? clock();
    ensureLoaded(now);
    let area = bereichOf(path);
    const key = zielOf(path);
    if (area === "files" && key && key === projectsKeyOf()) area = "projectsDrive";
    else if (area === "files" && key && key === dataKeyOf()) area = "dataLibrary";
    const thr = !extra.skip && (status === 429 || status === 503);
    const a: Anfrage = {
      at: now,
      m: method,
      tpl: schablone(path),
      area,
      ...(key ? { key } : {}),
      s: status,
      ms: Math.max(0, now - startedAt),
      thr,
      w: method !== "GET" && !READ_POST.test(path.split("?")[0]!),
      ...(extra.retryAfterS !== undefined ? { ra: extra.retryAfterS } : {}),
      ...(extra.batch ? { b: true as const } : {}),
      ...(extra.skip ? { skip: true as const } : {}),
    };
    const via = phaseOf();
    if (via) a.via = via;
    if (extra.quelle) a.q = extra.quelle;
    if (ring.length < RING) ring.push(a);
    else {
      ring[ringAt] = a;
      ringAt = (ringAt + 1) % RING;
    }
    seq += 1;
    const h = hourKey(now);
    const k = klasseOf(a);
    bump(`${h}|${area}|${k}`);
    if (key && !key.startsWith("p:")) bump(`${h}|k:${key}|${k}`);
    if (a.q && FEHLER.has(k) && !a.q.includes("|")) quellen.set(`${h}|${area}|${a.q}`, (quellen.get(`${h}|${area}|${a.q}`) ?? 0) + 1);
    scheduleSave();
    queueNotify();
  } catch {
    // Rekorder darf nie stören
  }
}

// Eingang für die Transportschicht: vor dem ersten Bild ohne diesen Rekorder (Startpfad), danach hierher
setAnfragenZiel(aufnehmen);
export { noteAnfrage, noteBatch };

/** Letzte Anfragen, neueste zuerst */
export function letzteAnfragen(limit = RING): Anfrage[] {
  const ordered = ring.length < RING ? ring : [...ring.slice(ringAt), ...ring.slice(0, ringAt)];
  return ordered.slice(-limit).reverse();
}

/** Laufende Nummer (ändert sich mit jeder Anfrage; Ansicht abonniert sie) */
export const anfragenStand = () => seq;

export interface Zaehler {
  /** Beginn der Stunde (ms) */
  hour: number;
  /** Bereich bzw. `k:<Kennung>` */
  what: string;
  klasse: StatusKlasse;
  n: number;
}

/** Zähler der letzten 24 h (älteres fällt weg) */
export function zaehler(now = clock()): Zaehler[] {
  ensureLoaded(now);
  prune(now);
  const out: Zaehler[] = [];
  for (const [k, n] of counts) {
    const [h, what, klasse] = k.split("|") as [string, string, StatusKlasse];
    out.push({ hour: Number(h) * HOUR, what, klasse, n });
  }
  return out;
}

export interface FehlerQuelle {
  /** Beginn der Stunde (ms) */
  hour: number;
  area: Bereich;
  /** Automation-ID */
  quelle: string;
  n: number;
}

/** Fehler mit Auslöser der letzten 24 h (#348): welche Automation stellt die Anfragen, die fehlschlagen? */
export function fehlerQuellen(now = clock()): FehlerQuelle[] {
  ensureLoaded(now);
  prune(now);
  return [...quellen].map(([k, n]) => {
    const [h, area, quelle] = k.split("|") as [string, Bereich, string];
    return { hour: Number(h) * HOUR, area, quelle, n };
  });
}

function prune(now: number) {
  const min = hourKey(now) - DAY_HOURS + 1;
  for (const m of [counts, quellen]) for (const k of [...m.keys()]) if (Number(k.slice(0, k.indexOf("|"))) < min) m.delete(k);
}

/** Änderungen abonnieren (höchstens einmal je Mikroaufgabe gemeldet) */
export function onAnfragen(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function queueNotify() {
  if (notifyQueued || !listeners.size) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const l of [...listeners]) l();
  });
}

// ---------------------------------------------------------------- Speichern (nur Desktop)

const native = () => typeof globalThis !== "undefined" && !!(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
const storage = (): Storage | undefined => {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
};

function ensureLoaded(now: number) {
  if (loaded) return;
  loaded = true;
  if (!native()) return;
  try {
    const raw = storage()?.getItem(STORE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { c?: [string, number][]; q?: [string, number][] };
    for (const [k, n] of saved.c ?? []) if (typeof k === "string" && typeof n === "number") counts.set(k, (counts.get(k) ?? 0) + n);
    for (const [k, n] of saved.q ?? []) if (typeof k === "string" && typeof n === "number") quellen.set(k, (quellen.get(k) ?? 0) + n);
    prune(now);
  } catch {
    // kaputter Stand: neu zählen
  }
}

function scheduleSave() {
  if (saveTimer || !native()) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    try {
      prune(clock());
      storage()?.setItem(STORE_KEY, JSON.stringify({ c: [...counts], q: [...quellen] }));
    } catch {
      // voll bzw. gesperrt: nur im Speicher
    }
  }, SAVE_MS);
}

// ---------------------------------------------------------------- Diagnose-ZIP

/**
 * `anfragen.json` fürs Protokoll-ZIP (platform/diagnostics.ts → src-tauri/src/diagzip.rs): Zähler je Stunde, Bereich und
 * Status, dazu die letzten Anfragen – nur Schablonen und kurze Kennungen, keine Pfade, IDs oder Namen
 */
export function anfragenExport(limit = 500, now = clock()) {
  const z = zaehler(now).filter((x) => !x.what.startsWith("k:"));
  const jeBereich: Record<string, Record<string, number>> = {};
  const jeStunde: Record<string, Record<string, Record<string, number>>> = {};
  for (const x of z) {
    const b = (jeBereich[x.what] ??= {});
    b[x.klasse] = (b[x.klasse] ?? 0) + x.n;
    const hour = new Date(x.hour).toISOString().slice(0, 13) + "Z";
    const hh = ((jeStunde[hour] ??= {})[x.what] ??= {});
    hh[x.klasse] = (hh[x.klasse] ?? 0) + x.n;
  }
  return {
    erstellt: new Date(now).toISOString(),
    jeBereich24h: jeBereich,
    jeStunde,
    letzte: letzteAnfragen(limit).map((a) => ({
      at: new Date(a.at).toISOString(),
      m: a.m,
      tpl: a.tpl,
      area: a.area,
      ...(a.key ? { key: a.key } : {}),
      s: a.s,
      ms: a.ms,
      ...(a.thr ? { thr: true } : {}),
      ...(a.ra !== undefined ? { ra: a.ra } : {}),
      ...(a.w ? { w: true } : {}),
      ...(a.b ? { b: true } : {}),
      ...(a.skip ? { skip: true } : {}),
      ...(a.via ? { via: a.via } : {}),
      // Automation nur als Kennung (keine ID im Protokoll)
      ...(a.q ? { auto: kennung(a.q) } : {}),
    })),
  };
}

/** Alles vergessen (Tests, Abmelden) */
export function resetAnfragen() {
  ring = [];
  ringAt = 0;
  seq += 1;
  counts = new Map();
  quellen = new Map();
  loaded = false;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  queueNotify();
}
