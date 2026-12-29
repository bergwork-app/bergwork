// Mock-Graph-Server: deterministischer Microsoft-Graph-Ersatz für Tests und Vorschau.
// `createMockGraph()` liefert `fetch` (ohne Netz, für Vitest) und `handle(Request)` (für den HTTP-Wrapper
// mock-graph/serve.ts). Unterstützt genau die Endpunkte, die Bergwork nutzt – inkl. Delta, $batch, Paging,
// ETags/If-Match (Planner, Dateien), Anmeldung (Token, Auth-Code + PKCE) und eingestreuten Fehlern (401/429/412/5xx).

import { outlookSlots } from "../mailbox-gate";
import { expandEvent } from "../../domain/calendar-series";
import { addDays, dayKey, fromDayKey } from "../../domain/dates";
import { fromGraphTime, recurrenceFromGraph } from "../convert";
import { zonedToIso } from "../../domain/zones";
import { buildTenant, type MockSeed } from "./data";
import { buildMime, parseMime } from "../mime";
import { b64, driveChild, driveItemJson, drivePath, folderCTag, guid, itemETag, itemGuid, keepVersion, mailbox, mockId, newDrive, newItemId, putFile, unb64, type Json, type MockDrive, type MockDriveItem, type MockMailbox, type MockTenant } from "./store";

export interface RecordedRequest {
  method: string;
  /** Pfad ab /v1.0 inkl. Query */
  path: string;
  body: unknown;
  headers: Record<string, string>;
  status: number;
}

export interface Injection {
  method?: string;
  path: RegExp;
  status: number;
  /** wie oft (Standard 1) */
  times?: number;
  retryAfter?: number;
  body?: Json;
  /** erst ausführen, dann den Fehler melden (Antwort ging verloren: 504 vom Gateway, Verbindung abgerissen) */
  after?: boolean;
  /** nur Anfragen mit diesem Header (z. B. `client-request-id` der Gruppenchat-Suche, nicht der Abgleich) */
  header?: string;
  /** nur Anfragen, deren (JSON-)Körper das erfüllt (z. B. Upload-Sitzung mit `fileSize`, #372) */
  when?: (body: unknown) => boolean;
  // status 0: keine Verbindung (fetch wirft)
}

export interface MockGraphOptions {
  kind?: "work" | "personal";
  /** Antwortzeit je Anfrage (ms): gleichzeitige Anfragen überlappen wie im Netz (Zählung `concurrency`) */
  latencyMs?: number;
  /** Basisadresse (für nextLink/deltaLink), Standard https://graph.microsoft.com */
  origin?: string;
  /** Prüfung gegen die offizielle API-Beschreibung: liefert Verstöße (leer = in Ordnung) */
  validate?: (method: string, path: string, body: unknown, contentType: string) => string[];
  /** Seitengröße für Listen ohne $top */
  pageSize?: number;
  /** Admin-Zustimmung schon erteilt (Standard ja); nein = nur selbst bestätigbare Berechtigungen, bis `/adminconsent` */
  adminConsent?: boolean;
  /** Unternehmen ohne Bergwork-Einrichtung (keine einrichtung.json) – erster Start des Chefs */
  fresh?: boolean;
  /** TeamMember.ReadWrite.All, Channel.Delete.All schon erteilt (bis 0.1.92 eigene Stufe; Standard nein = Büro mit der Freigabe von heute) */
  optionalConsent?: boolean;
  /** Sites.Manage.All schon erteilt (#344; Standard nein) */
  datenConsent?: boolean;
  /**
   * Microsofts Standardrichtlinie (`microsoft-user-default-recommended`, 2025/2026): ohne Admin-Zustimmung gibt es nur das
   * Konto (User.Read), nicht die selbst bestätigbaren Rechte wie mit `adminConsent: false` allein (ältere Mandanten)
   */
  nurKonto?: boolean;
  /** angemeldete Person ist Globaler Administrator (`wids` im ID-Token bzw. `directoryRoles`) */
  admin?: boolean;
  /** „buero“: antwortet wie der echte Büro-Mandant laut Protokollen (interne Notiz mock-buero-profil) */
  profil?: "buero";
  /** Startwert der Zufallsfolge des Profils (gleicher Wert = gleiche Fehler in gleicher Reihenfolge) */
  zufallsStart?: number;
  /** Anteile der zeitweisen Fehler im Profil „buero“ (0–1) */
  quoten?: Partial<BueroQuoten>;
  /** jedes Konto mit Lizenz hat sein OneDrive (App-Ordner für die persönlichen Einstellungen), wie im Profil „buero“ */
  oneDriveAlle?: boolean;
  /**
   * OneNote drosselt wie Microsoft (#307, Rückmeldung 02.–04.12.2026): ab so vielen Anfragen je Minute und Nutzer (auch Teile
   * eines `$batch`) 429 mit Code 20166, ohne Retry-After
   */
  oneNoteLimit?: number;
  /** OneNote antwortet so viel später (ms), z. B. um die Ladeanzeige der Notizen zu sehen (#307) */
  oneNoteDelayMs?: number;
}

/** zeitweise Fehler im Büro-Mandanten: Anteil der jeweiligen Anfragen */
export interface BueroQuoten {
  /** GET Planner: 429 mit Retry-After 14–120 s */
  planner429: number;
  /** GET Planner: 503 */
  planner503: number;
  /** GET …/onenote/notebooks: 400 */
  onenote400: number;
  /** Folge-Abruf eines Mail-Deltas ($deltatoken/$skiptoken): 400 */
  delta400: number;
  /** PUT Dateiinhalt mit If-Match: 412 notAllowed */
  put412: number;
}
const BUERO_QUOTEN: BueroQuoten = { planner429: 0.1, planner503: 0.01, onenote400: 0.5, delta400: 0.05, put412: 0.05 };

/** Berechtigungen, die nur ein Administrator erteilen kann (docs/GRAPH.md §3) */
const ADMIN_ONLY = new Set(["TeamMember.Read.All", "Channel.Create", "ChannelMessage.Read.All", "ChannelMessage.ReadWrite"]);

type Ctx = { method: string; url: URL; segs: string[]; body: any; text: string; bytes: Uint8Array; headers: Headers; user: string };
type Result = { status: number; body?: unknown; headers?: Record<string, string>; raw?: string | Uint8Array };

const ok = (body: unknown, status = 200): Result => ({ status, body });
const err = (status: number, code: string, message: string): Result => ({ status, body: { error: { code, message } } });

/**
 * Zeiten eines Termins wie Exchange annehmen: ganztägig nur Mitternacht bis Mitternacht (Ende exklusiv, nach dem
 * Beginn), sonst ablehnen; Zeiten mit Zeitzonennamen gespeichert als UTC (Abruf mit `Prefer: outlook.timezone="UTC"`).
 */
function eventTimesIn(input: Json): { error: string } | { body: Json } {
  const body: Json = { ...input };
  const midnight = (t: Json | undefined) => !t || /T00:00(:00(\.0+)?)?$/.test(String(t.dateTime ?? ""));
  if (body.isAllDay) {
    if (!midnight(body.start) || !midnight(body.end)) return { error: "Ganztägig: Beginn und Ende müssen Mitternacht sein" };
    if (body.start && body.end && body.start.timeZone !== body.end.timeZone) return { error: "Ganztägig: verschiedene Zeitzonen" };
    if (body.start && body.end && String(body.end.dateTime).slice(0, 10) <= String(body.start.dateTime).slice(0, 10)) return { error: "Ganztägig: Ende muss nach dem Beginn liegen" };
    return { body };
  }
  for (const k of ["start", "end"]) {
    const v = body[k];
    if (!v?.timeZone || v.timeZone === "UTC") continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v.dateTime));
    if (!m) return { error: `${k}: ungültige Zeit` };
    body[k] = { dateTime: zonedToIso(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0), v.timeZone).replace(/Z$/, ""), timeZone: "UTC" };
  }
  return { body };
}
const noContent: Result = { status: 204 };

export function createMockGraph(options: MockGraphOptions = {}) {
  const seedData: MockSeed = buildTenant(options.kind ?? "work", undefined, { fresh: options.fresh });
  const t: MockTenant = seedData.tenant;
  const origin = (options.origin ?? "https://graph.microsoft.com").replace(/\/$/, "");
  /** Stücke der Upload-Sitzungen (Tests) */
  const uploadLog: { range: string; length: number; auth: boolean }[] = [];
  /** Abrufe der Download-Adressen (#366): Range und Antwort je Stück */
  const downloads: { path: string; range: string | null; status: number }[] = [];
  /** Upload-Sitzungen: Outlook-Anhang (`message`) oder Datei in einem Drive (`drive`) */
  const uploads = new Map<string, { message?: Json; mb?: MockMailbox; todo?: Json; drive?: { d: MockDrive; parentId: string; user: string }; name: string; contentType: string; size: number; data: Uint8Array; got: number }>();
  const requests: RecordedRequest[] = [];
  const allRequests: RecordedRequest[] = [];
  const violations: string[] = [];
  // OneNote-Drossel (#307): Zeitpunkte der Anfragen je Nutzer in der letzten Minute; Zähler für Tests
  const oneNoteTimes = new Map<string, number[]>();
  const oneNoteCount = { requests: 0, throttled: 0 };
  function oneNoteDrossel(url: URL, user: string): Result | undefined {
    if (!url.pathname.includes("/onenote/")) return undefined;
    oneNoteCount.requests += 1;
    if (!options.oneNoteLimit) return undefined;
    const now = Date.now();
    const times = (oneNoteTimes.get(user) ?? []).filter((at) => now - at < 60_000);
    if (times.length >= options.oneNoteLimit) {
      oneNoteTimes.set(user, times);
      oneNoteCount.throttled += 1;
      return { status: 429, body: { error: { code: "20166", message: "The application has sent too many requests to this user's OneNote in a short period of time." } } };
    }
    times.push(now);
    oneNoteTimes.set(user, times);
    return undefined;
  }
  let injections: Injection[] = [];
  /** `lieferAlteFassung`: Einträge vor ihrem letzten PATCH und wie oft sie noch so geliefert werden */
  let altSchalter: { path: RegExp; times: number } | null = null;
  const vorige = new Map<string, Json>();
  /** Einzelner Eintrag an dieser Adresse (Aufgabe, Termin, Kontakt, Mail) samt seiner Ablage */
  function eintragAn(pathname: string): { wo: Map<string, Json>; id: string } | null {
    const m = /\/(?:planner\/(tasks)|(events|contacts|messages))\/([^/]+)$/.exec(pathname);
    if (!m) return null;
    const id = decodeURIComponent(m[3]!);
    if (m[1]) return t.tasks.has(id) ? { wo: t.tasks as Map<string, Json>, id } : null;
    for (const mb of t.mailboxes.values()) {
      const wo = (mb as unknown as Record<string, Map<string, Json> | undefined>)[m[2]!];
      if (wo?.has(id)) return { wo, id };
    }
    return null;
  }
  /** `exchangeSchreibtUm` */
  let umschreiben: { alias?: Record<string, string>; antwortHtml?: boolean } | null = null;
  /** gesendete Kopie erst nach so vielen ms auffindbar (echtes Exchange: Postausgang, Suche; ungemessen), Uhr dazu */
  let gesendetVerzoegerung: { ms: number; now: () => number } | null = null;
  /** Testhilfe: Exchange übernimmt `internetMessageId` am Entwurf nicht (400) */
  let messageIdGesperrt = false;
  const buero = options.profil === "buero";
  const quoten: BueroQuoten = { ...BUERO_QUOTEN, ...options.quoten };
  let zufallsStand = (options.zufallsStart ?? 0x5eed) >>> 0;
  /** feste Zufallsfolge (gleiche Anfragen → gleiche Fehler) */
  const zufall = () => {
    zufallsStand = (Math.imul(zufallsStand, 1103515245) + 12345) >>> 0;
    return (zufallsStand >>> 8) / 0x1000000;
  };
  /** Gruppenadressen (Microsoft-365-Gruppe statt Postfach): Kalender über users/ → 403 */
  const gruppenAdressen = new Set<string>();
  /** Konten ohne Exchange-Postfach (z. B. Cloud-Admin ohne Lizenz): Postfach-/Kalenderpfade 404, getSchedule Fehler je Eintrag */
  const ohneExchange = new Set<string>();
  /** Postfach → Benutzer ohne Zugriff (Exchange meldet dann 404 statt 403) */
  const ohneZugriff = new Map<string, Set<string>>();
  /**
   * Verzögertes Auflisten wie bei Planner/To Do (eventual consistency): solange `lag` an ist, fehlen neu angelegte
   * Aufgaben und Buckets in den Listen (`GET …/tasks`, `…/buckets`), bis `settle()`; einzeln abrufbar bleiben sie
   */
  let lag = false;
  const lagging = new Set<string>();
  const listed = (x: Json) => !lagging.has(x.id);
  const tokens = new Map<string, string>();
  const codes = new Map<string, { user: string; challenge: string; redirect: string; scope: string }>();
  let tokenCounter = 0;
  const pageSize = options.pageSize ?? 100;
  let consented = options.adminConsent !== false;
  /** optionale Stufe (TeamMember.ReadWrite.All, Channel.Delete.All): nur über den Zustimmungslink mit genau diesen */
  let optionalConsented = !!options.optionalConsent;
  /** Stufe Datenbibliothek (Sites.Manage.All): nur über den Zustimmungslink mit genau dieser (die Registrierung kennt sie noch nicht) */
  let datenConsented = !!options.datenConsent;
  /** erteilte Berechtigungen des Mandanten (ohne Admin-Zustimmung fehlen die Admin-Berechtigungen) */
  const scopesNow = () => (t.personal ? SCOPES.personal : !consented && options.nurKonto ? ["User.Read"] : [...SCOPES.work.filter((x) => consented || !ADMIN_ONLY.has(x)), ...(optionalConsented ? SCOPES.optional : []), ...(datenConsented ? SCOPES.daten : [])]);
  const wids = options.admin ? ["62e90394-69f5-4237-9190-012177145e10"] : undefined;

  // ------------------------------------------------------------ Anmeldung
  function issue(user: string) {
    tokenCounter += 1;
    // Wie ein Entra-Zugriffstoken aufgebaut (unsigniert), damit Werkzeuge wie Dev Proxy die Berechtigungen (scp) lesen können
    const u = t.users.get(user);
    const claims = { aud: "https://graph.microsoft.com", iss: `https://sts.windows.net/${t.tenantId}/`, tid: t.tenantId, oid: user, upn: u?.mail, name: u?.displayName, scp: scopesNow().join(" "), jti: `mock-${tokenCounter}`, exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = `${b64url(JSON.stringify({ typ: "JWT", alg: "none" }))}.${b64url(JSON.stringify(claims))}.mock`;
    tokens.set(token, user);
    return token;
  }
  function accountOf(userId: string) {
    const u = t.users.get(userId)!;
    return { name: u.displayName, email: u.mail, tenantId: t.tenantId, userId: u.id, scopes: scopesNow(), ...(wids ? { directoryRoles: wids } : {}) };
  }
  const defaultUser = () => [...t.users.values()].find((u) => u.mail.toLowerCase() === seedData.me.toLowerCase())!.id;
  const userByMail = (mail?: string) => (mail ? [...t.users.values()].find((u) => u.mail.toLowerCase() === mail.toLowerCase())?.id : undefined) ?? defaultUser();

  async function handleAuth(req: Request, url: URL): Promise<Response | null> {
    if (url.pathname === "/mock/login" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { user?: string };
      const user = userByMail(body.user);
      return json(200, { access_token: issue(user), account: accountOf(user) });
    }
    // Admin-Zustimmung wie Entra v2.0 (`/{tenant}/v2.0/adminconsent`): erteilt sie und leitet zurück
    const consent = url.pathname.match(/^\/([^/]+)\/v2\.0\/adminconsent$/);
    if (consent && req.method === "GET") {
      if (url.searchParams.get("client_id") === null) return json(400, { error: "invalid_request", error_description: "AADSTS900144: client_id missing" });
      // eine Liste, eine Zustimmung (domain/access.ts `adminConsentUrl`): ausdrücklich die Liste bzw. `.default` erteilt alles
      const only = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
      if (only.length && !only.some((x) => x.endsWith("/.default")) && !SCOPES.work.every((w) => only.some((x) => x.endsWith(`/${w}`)) || w === "TeamMember.Read.All"))
        return json(400, { error: "invalid_request", error_description: "AADSTS70011: scope ohne die eine Liste" });
      consented = true;
      optionalConsented = true;
      datenConsented = true;
      const back = new URL(url.searchParams.get("redirect_uri") || "http://localhost");
      back.searchParams.set("admin_consent", "True");
      back.searchParams.set("tenant", t.tenantId);
      if (url.searchParams.get("state")) back.searchParams.set("state", url.searchParams.get("state")!);
      return new Response(null, { status: 302, headers: { location: back.toString() } });
    }
    if (url.pathname === "/mock/consent" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as { granted?: boolean };
      consented = body.granted !== false;
      return json(200, { consented });
    }
    // Auth-Code + PKCE wie Entra (für die Rust-Anmeldung gegen den Mock)
    const m = url.pathname.match(/^\/([^/]+)\/oauth2\/v2\.0\/(authorize|token)$/);
    if (!m) return null;
    if (m[2] === "authorize") {
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      const code = mockId("code-");
      codes.set(code, { user: userByMail(url.searchParams.get("login_hint") ?? undefined), challenge: url.searchParams.get("code_challenge") ?? "", redirect, scope: url.searchParams.get("scope") ?? "" });
      const target = new URL(redirect);
      target.searchParams.set("code", code);
      target.searchParams.set("state", url.searchParams.get("state") ?? "");
      return new Response(null, { status: 302, headers: { location: target.toString() } });
    }
    const form = new URLSearchParams(await req.text());
    const scope = form.get("scope") ?? "";
    if (form.get("grant_type") === "authorization_code") {
      const c = codes.get(form.get("code") ?? "");
      if (!c) return json(400, { error: "invalid_grant", error_description: "AADSTS70008: code expired" });
      codes.delete(form.get("code")!);
      const verifier = form.get("code_verifier") ?? "";
      if ((await s256(verifier)) !== c.challenge) return json(400, { error: "invalid_grant", error_description: "AADSTS501481: code_verifier does not match" });
      if (form.get("redirect_uri") !== c.redirect) return json(400, { error: "invalid_grant", error_description: "AADSTS50011: redirect_uri mismatch" });
      return json(200, tokenResponse(c.user, scope || c.scope));
    }
    if (form.get("grant_type") === "refresh_token") {
      const user = (form.get("refresh_token") ?? "").replace(/^rt-/, "");
      if (!t.users.has(user)) return json(400, { error: "invalid_grant", error_description: "AADSTS700082: refresh token expired" });
      const missing = notGranted(scope);
      // wie Entra (#382): nicht erteilte Rechte ergeben keinen gekürzten Erfolg, sondern AADSTS65001; nur `.default`
      // liefert, was erteilt ist (src-tauri/src/auth/mod.rs `silent_full` hängt an genau diesem Unterschied)
      if (missing.length) return json(400, { error: "invalid_grant", error_description: "AADSTS65001: The user or administrator has not consented to use the application.", suberror: "consent_required" });
      return json(200, tokenResponse(user, scope));
    }
    return json(400, { error: "unsupported_grant_type" });
  }

  /** angefragte Graph-Rechte ohne OIDC und Präfix */
  const askedScopes = (scope: string) => scope.split(" ").filter((x) => x && !/^(openid|profile|email|offline_access)$/.test(x)).map((x) => x.replace("https://graph.microsoft.com/", ""));
  /** angefragt, aber im Mandanten nicht erteilt (`.default` fragt nur nach dem Erteilten) */
  const notGranted = (scope: string) => {
    const have = new Set(scopesNow().map((x) => x.toLowerCase()));
    return askedScopes(scope).filter((x) => x !== ".default" && !have.has(x.toLowerCase()));
  };
  function tokenResponse(user: string, scope: string) {
    const u = t.users.get(user)!;
    const idToken = [b64url(JSON.stringify({ alg: "none", typ: "JWT" })), b64url(JSON.stringify({ tid: t.tenantId, oid: u.id, name: u.displayName, preferred_username: u.mail, sub: u.id, ...(wids ? { wids } : {}) })), ""].join(".");
    const asked = scope.split(" ").filter((x) => x && !/^(openid|profile|offline_access)$/.test(x)).map((x) => x.replace("https://graph.microsoft.com/", ""));
    // `.default` = alles, was für die App erteilt ist
    const wanted = asked.includes(".default") ? scopesNow() : asked;
    const granted = wanted.filter((x) => consented || (options.nurKonto ? x === "User.Read" : !ADMIN_ONLY.has(x))).filter((x) => optionalConsented || !SCOPES.optional.includes(x)).filter((x) => datenConsented || !SCOPES.daten.includes(x));
    return { token_type: "Bearer", scope: granted.join(" "), expires_in: 3600, access_token: issue(user), refresh_token: `rt-${user}`, id_token: idToken };
  }

  // ------------------------------------------------------------ Einstieg
  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // Upload-Sitzung für große Anhänge (Exchange: vorab berechtigt, Token wäre ein Fehler)
    if (url.pathname.startsWith("/mock-upload/")) return toResponse(await uploadPart(req, url.pathname.split("/").pop()!));
    // Download-Adresse einer Datei (`@microsoft.graph.downloadUrl`, #366): vorab berechtigt, ohne Token, mit Range
    if (url.pathname.startsWith("/mock-download/")) return toResponse(downloadPart(req, url));
    // Erkennungszeichen (Dev-Proxy-Lauf prüft vorab, dass die Umleitung greift – ohne Token)
    // Testhilfe: Adresse der Projekt-Bibliothek und Konten (Einrichtung per Link im Browser-Test)
    if (url.pathname === "/v1.0/$bergwork-mock") return json(200, { mock: true, tenantId: t.tenantId, projectsLibrary: seedData.state.setup?.projectsStorage.url, users: [...t.users.values()].map((u) => u.mail) });
    const auth = await handleAuth(req, url);
    if (auth) return auth;
    const bytes = req.method === "GET" || req.method === "DELETE" ? new Uint8Array() : new Uint8Array(await req.arrayBuffer());
    // gleichzeitige Outlook-Anfragen je Postfach zählen (wie Exchange: je App und Postfach höchstens vier, $batch wie Graph)
    const slots = outlookLoad(req, url, bytes);
    for (const [k, n] of slots) {
      const v = (concurrentNow.get(k) ?? 0) + n;
      concurrentNow.set(k, v);
      if (v > (concurrentPeak.get(k) ?? 0)) concurrentPeak.set(k, v);
    }
    let result: Result;
    try {
      if (options.latencyMs) await new Promise((r) => setTimeout(r, options.latencyMs));
      // OneNote langsamer (#307, Ladeanzeige der Notizen); `$batch` mit OneNote-Teilen ebenso
      if (options.oneNoteDelayMs && (url.pathname.includes("/onenote/") || (url.pathname.endsWith("/$batch") && /\/onenote\//.test(new TextDecoder().decode(bytes ?? new Uint8Array()))))) await new Promise((r) => setTimeout(r, options.oneNoteDelayMs));
      result = await route(req.method, url, bytes, req.headers, true);
    } finally {
      for (const [k, n] of slots) concurrentNow.set(k, (concurrentNow.get(k) ?? 0) - n);
    }
    // Status 0 (Testhilfe): Verbindung weg – fetch wirft wie im Browser (mit `after`: erst ausgeführt, Antwort verloren)
    if (result.status === 0) throw new TypeError("Failed to fetch");
    return toResponse(result);
  }

  const concurrentNow = new Map<string, number>();
  const concurrentPeak = new Map<string, number>();
  /** Plätze je Postfach (Adresse), die eine Anfrage bei Outlook belegt */
  function outlookLoad(req: Request, url: URL, bytes: Uint8Array): Map<string, number> {
    if (!url.pathname.startsWith("/v1.0/")) return new Map();
    const who = tokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
    const self = who ? String(t.users.get(who)?.mail ?? "") || undefined : undefined;
    let body: unknown;
    if (url.pathname === "/v1.0/$batch") {
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        body = undefined;
      }
    }
    const raw = outlookSlots({ method: req.method, path: url.pathname + url.search, body }, self);
    const out = new Map<string, number>();
    for (const [k, n] of raw) {
      // /users/{id} und /users/{adresse} sind dasselbe Postfach
      const id = k.startsWith("u:") ? k.slice(2) : "";
      const user = id ? [...t.users.values()].find((u) => String(u.id).toLowerCase() === id || String(u.mail ?? "").toLowerCase() === id) : undefined;
      const key = user ? `u:${String(user.mail).toLowerCase()}` : k;
      out.set(key, (out.get(key) ?? 0) + n);
    }
    return out;
  }

  async function route(method: string, url: URL, bytes: Uint8Array, headers: Headers, top: boolean): Promise<Result> {
    const text = new TextDecoder().decode(bytes);
    const rel = url.pathname.replace(/^\/v1\.0/, "") + url.search;
    const contentType = headers.get("content-type") ?? "";
    let body: any = undefined;
    if (text && contentType.includes("json")) {
      try {
        body = JSON.parse(text);
      } catch {
        return record(method, rel, text, headers, err(400, "BadRequest", "Ungültiges JSON"));
      }
    }
    const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const user = tokens.get(token);
    if (!user) return record(method, rel, body ?? text, headers, err(401, "InvalidAuthenticationToken", "Access token is empty or invalid"));
    const inj = injections.find((i) => (!i.method || i.method === method) && i.path.test(rel) && (!i.header || headers.has(i.header)) && (!i.when || i.when(body)));
    if (inj?.after) {
      inj.times = (inj.times ?? 1) - 1;
      if (inj.times <= 0) injections = injections.filter((i) => i !== inj);
      const segs = url.pathname.replace(/^\/v1\.0\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
      await dispatch({ method, url, segs, body, text, bytes, headers, user }).catch(() => undefined);
      return record(method, rel, body ?? text, headers, { status: inj.status, body: inj.body ?? { error: { code: "GatewayTimeout", message: `Mock-Fehler ${inj.status} nach Ausführung` } } });
    }
    if (inj) {
      inj.times = (inj.times ?? 1) - 1;
      if (inj.times <= 0) injections = injections.filter((i) => i !== inj);
      if (inj.status === 401) tokens.delete(token);
      return record(method, rel, body ?? text, headers, { status: inj.status, body: inj.body ?? { error: { code: inj.status === 429 ? "TooManyRequests" : inj.status === 412 ? "PreconditionFailed" : "Injected", message: `Mock-Fehler ${inj.status}` } }, headers: inj.retryAfter !== undefined ? { "retry-after": String(inj.retryAfter) } : undefined });
    }
    if (options.validate && url.pathname.startsWith("/v1.0/") && !url.pathname.startsWith("/v1.0/$batch")) {
      const problems = options.validate(method, url.pathname.replace(/^\/v1\.0/, ""), body, contentType);
      if (problems.length) {
        violations.push(...problems.map((p) => `${method} ${rel}: ${p}`));
        return record(method, rel, body ?? text, headers, err(400, "BadRequest", problems.join("; ")));
      }
    }
    const fehler = oneNoteDrossel(url, user) ?? (buero ? bueroFehler(method, url, headers, user) : undefined);
    if (fehler) return top ? record(method, rel, body ?? text, headers, fehler) : fehler;
    const segs = url.pathname.replace(/^\/v1\.0\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    let result: Result;
    try {
      const alt = altSchalter && eintragAn(url.pathname);
      const davor = alt && method === "PATCH" ? structuredClone(alt.wo.get(alt.id)!) : null;
      if (alt && method === "GET" && altSchalter!.times > 0 && altSchalter!.path.test(rel) && vorige.has(alt.id)) {
        // „liefert noch die vorige Fassung“: für diese eine Antwort liegt sie wieder da
        altSchalter!.times -= 1;
        const jetzt = alt.wo.get(alt.id)!;
        alt.wo.set(alt.id, vorige.get(alt.id)!);
        try {
          const res = structuredClone(await dispatch({ method, url, segs, body, text, bytes, headers, user }));
          if (res) return top ? record(method, rel, body ?? text, headers, res) : res;
        } finally {
          alt.wo.set(alt.id, jetzt);
        }
      }
      result = (await dispatch({ method, url, segs, body, text, bytes, headers, user })) ?? err(404, "ResourceNotFound", `Mock kennt ${method} ${url.pathname} nicht`);
      // nur ein angenommenes Schreiben macht den Stand davor zum vorigen, ein abgelehntes (412) nicht
      if (davor && result.status < 300) vorige.set(alt!.id, davor);
    } catch (e) {
      result = err(500, "MockError", String((e as Error)?.stack ?? e));
    }
    return top ? record(method, rel, body ?? text, headers, result) : result;
  }

  /**
   * Profil „buero“: Antworten des echten Büro-Mandanten (Protokolle 0.1.19–0.1.28, 11/2026), die der übrige Mock nicht
   * von selbst gibt. Nur Verhalten (Methode, Pfad, Status, Code), keine Inhalte.
   */
  function bueroFehler(method: string, url: URL, headers: Headers, user: string): Result | undefined {
    const p = decodeURIComponent(url.pathname.replace(/^\/v1\.0/, ""));
    // App-Ordner im Mandanten abgelehnt (GET und PUT)
    if (/^\/me\/drive\/special\/approot\b/.test(p)) return err(400, "invalidRequest", "Invalid request");
    // Vorschaubilder über Freigabelinks
    if (method === "GET" && /^\/shares\/[^/]+\/driveItem\/thumbnails\b/.test(p)) return err(404, "itemNotFound", "The resource could not be found.");
    if (method === "GET" && /\/onenote\/notebooks$/.test(p) && zufall() < quoten.onenote400) return err(400, "BadRequest", "Bad Request");
    if (method === "GET" && /^\/(groups\/[^/]+\/)?planner\//.test(p)) {
      const r = zufall();
      if (r < quoten.planner503) return err(503, "ServiceUnavailable", "Service Unavailable");
      if (r < quoten.planner503 + quoten.planner429) return { status: 429, body: { error: { code: "TooManyRequests", message: "Too Many Requests" } }, headers: { "retry-after": String(14 + Math.floor(zufall() * 107)) } };
    }
    if (method === "GET" && /\/mailFolders\/[^/]+\/messages\/delta$/.test(p) && (url.searchParams.has("$deltatoken") || url.searchParams.has("$skiptoken")) && zufall() < quoten.delta400) return err(400, "BadRequest", "Bad Request");
    // Ordnerlisten mit $expand lehnt Exchange ab
    if (method === "GET" && /\/mailFolders(\/[^/]+(\/childFolders)?)?$/.test(p) && url.searchParams.has("$expand")) return err(400, "BadRequest", "Bad Request");
    if (method === "PUT" && /^\/drives\/[^/]+\/items\/[^/]+\/content$/.test(p) && headers.get("if-match") && zufall() < quoten.put412) return err(412, "notAllowed", "ETag does not match current item's value");
    const m = /^\/users\/([^/]+)\/(.+)$/.exec(p);
    if (!m) return undefined;
    const who = m[1]!.toLowerCase();
    const sub = m[2]!;
    const kalender = /^(calendarView|calendar(\/|$)|events|calendars)/.test(sub);
    if (gruppenAdressen.has(who) && kalender) return err(403, "ErrorGroupIsUsedInNonGroupURI", "The group mailbox is used in a non-group URI.");
    const nutzer = t.users.get(m[1]!) ?? [...t.users.values()].find((u) => u.mail.toLowerCase() === who);
    const adresse = nutzer?.mail.toLowerCase() ?? who;
    const bekannt = !!nutzer || t.mailboxes.has(adresse);
    const gesperrt = ohneZugriff.get(adresse)?.has(user);
    if (bekannt && !gesperrt) return undefined;
    if (!/^(mailFolders|messages|contacts|contactFolders|calendarView|calendar|events|calendars)\b/.test(sub)) return undefined;
    if (/^contacts\b/.test(sub)) return err(404, "ErrorItemNotFound", "Default folder Contacts not found.");
    if (sub === "mailFolders") return err(404, "ErrorItemNotFound", "Default folder Root not found.");
    return err(404, "ErrorItemNotFound", "The specified object was not found in the store.");
  }

  function record(method: string, path: string, body: unknown, headers: Headers, result: Result): Result {
    const h: Record<string, string> = {};
    headers.forEach((v, k) => {
      if (k !== "authorization") h[k] = v;
    });
    requests.push({ method, path: decodeURIComponent(path), body, headers: h, status: result.status });
    return result;
  }

  // ------------------------------------------------------------ Router
  async function dispatch(c: Ctx): Promise<Result | undefined> {
    const [a, b] = c.segs;
    if (a === "$batch" && c.method === "POST") return batch(c);
    if (a === "me") return principal(c, c.user, c.segs.slice(1));
    if (a === "users" && b) {
      const id = [...t.users.values()].find((u) => u.id === b || u.mail.toLowerCase() === b.toLowerCase())?.id;
      const box = t.mailboxes.get(b.toLowerCase());
      if (!id && !box) return err(404, "ErrorInvalidUser", `Unbekannt: ${b}`);
      if (t.noAccess?.has(b.toLowerCase())) return err(403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
      return principal(c, id ?? `box:${b.toLowerCase()}`, c.segs.slice(2));
    }
    if (a === "organization") return t.organization ? ok({ value: [t.organization] }) : err(403, "Authorization_RequestDenied", "Persönliches Konto");
    if (a === "teams") return teams(c, c.segs.slice(1));
    if (a === "chats") return chats(c, c.segs.slice(1));
    if (a === "groups" && b) return groups(c, b, c.segs.slice(2));
    if (a === "planner") return planner(c, c.segs.slice(1));
    if (a === "sites") return sites(c, c.segs.slice(1));
    if (a === "search" && b === "query" && c.method === "POST") return searchQuery(c);
    // Freigabe über die Adresse (`u!` + base64url): „Link einfügen“ (Ablage) und Datei-Verweise in Teams-Nachrichten
    if (a === "shares" && b && c.segs[2] === "driveItem") return shares(c, b);
    if (a === "drives" && b) {
      const d = t.drives.get(b);
      return d ? drive(c, d, c.segs.slice(2)) : err(404, "itemNotFound", "Drive");
    }
    return undefined;
  }

  async function batch(c: Ctx): Promise<Result> {
    const reqs = (c.body?.requests ?? []) as { id: string; method: string; url: string; headers?: Record<string, string>; body?: unknown; dependsOn?: string[] }[];
    if (reqs.length > 20) return err(400, "BadRequest", "Höchstens 20 Anfragen je Batch");
    const responses: { id: string; status: number; headers: Record<string, string>; body: unknown }[] = [];
    for (const r of reqs) {
      // dependsOn wie Graph: Vorgänger gescheitert → 424 Failed Dependency
      const failed = (r.dependsOn ?? []).some((d) => {
        const prev = responses.find((x) => x.id === d);
        return !prev || prev.status < 200 || prev.status >= 300;
      });
      if (failed) {
        responses.push({ id: r.id, status: 424, headers: {}, body: { error: { code: "FailedDependency", message: "Failed dependency" } } });
        continue;
      }
      // wie Graph: Kopfzeilen der äußeren Anfrage (etwa `Prefer`) gelten nicht für die Teilanfragen – nur die Anmeldung
      const headers = new Headers();
      const auth = c.headers.get("authorization");
      if (auth) headers.set("authorization", auth);
      for (const [k, v] of Object.entries(r.headers ?? {})) headers.set(k, v);
      const url = new URL(`${origin}/v1.0${r.url.startsWith("/") ? "" : "/"}${r.url}`);
      const res = await route(r.method, url, new TextEncoder().encode(r.body === undefined ? "" : JSON.stringify(r.body)), headers, true);
      responses.push({ id: r.id, status: res.status, headers: res.headers ?? {}, body: res.body });
    }
    return ok({ responses });
  }

  // ------------------------------------------------------------ Benutzer: Profil, Mail, Kalender, Kontakte, OneDrive, To Do, OneNote
  async function principal(c: Ctx, who: string, rest: string[]): Promise<Result | undefined> {
    const user = who.startsWith("box:") ? undefined : t.users.get(who);
    const address = user?.mail ?? who.slice(4);
    const [r0] = rest;
    if (!r0) return user ? ok(user) : err(404, "ErrorInvalidUser", address);
    // Konto ohne Exchange-Postfach (Cloud-Admin ohne Lizenz): alles am Postfach 404 wie Exchange Online
    if (address && ohneExchange.has(address.toLowerCase()) && ["mailFolders", "messages", "contacts", "contactFolders", "calendarView", "calendar", "events", "calendars", "mailboxSettings"].includes(r0))
      return err(404, "MailboxNotEnabledForRESTAPI", "The mailbox is either inactive, soft-deleted, or is hosted on-premise.");
    if (r0 === "followedSites" && c.method === "GET") {
      if (t.personal) return err(400, "BadRequest", "SharePoint ist für persönliche Konten nicht verfügbar");
      const ids = t.followedSites?.get(who) ?? [];
      const list = [...t.sites.values()].filter((x) => ids.includes(x.id));
      return page(c, list.map((x) => ({ id: x.id, webUrl: x.webUrl, displayName: decodeURIComponent(x.webUrl.split("/").pop() ?? ""), name: decodeURIComponent(x.webUrl.split("/").pop() ?? "") })));
    }
    if (r0 === "ownedObjects") {
      // eigene Gruppen (Besitzer), nur der Gruppen-Typ
      const owned = t.team && t.team.members.some((m) => m.userId === who && (m.roles as string[] | undefined)?.includes("owner")) ? [{ "@odata.type": "#microsoft.graph.group", id: t.team.id, displayName: t.team.displayName }] : [];
      return ok({ value: owned });
    }
    if (r0 === "joinedTeams") {
      if (t.personal) return err(400, "BadRequest", "Teams ist für persönliche Konten nicht verfügbar");
      // wie Graph: keine OData-Parameter (Florians Mandant lehnte `?$select=id&$top=1` mit 400 ab, 20.11.2026)
      if ([...c.url.searchParams.keys()].some((k) => k.startsWith("$"))) return err(400, "BadRequest", "Query option is not allowed");
      const all = [t.team, ...t.otherTeams].filter((x): x is NonNullable<typeof x> => !!x && x.members.some((m) => m.userId === who));
      return ok({ value: all.map((x) => ({ id: x.id, displayName: x.displayName, webUrl: x.webUrl })) });
    }
    if (r0 === "chats") {
      if (t.personal) return err(400, "BadRequest", "Chats sind für persönliche Konten nicht verfügbar");
      if (rest[1]) return chats(c, rest.slice(1));
      const list = [...t.chats.values()].filter((ch) => (ch.members as Json[]).some((m) => m.userId === who));
      const expand = c.url.searchParams.get("$expand") ?? "";
      // lastMessagePreview (Graph: $expand=lastMessagePreview, $orderby nur lastMessagePreview/createdDateTime desc)
      const preview = (ch: Json): Json | null => {
        const last = [...((ch.messages as Map<string, Json> | undefined)?.values() ?? [])].filter((m) => !m.replyToId).sort((a, b) => String(b.createdDateTime).localeCompare(String(a.createdDateTime)))[0];
        return last ? { id: last.id, createdDateTime: last.createdDateTime, isDeleted: !!last.deletedDateTime, messageType: last.messageType ?? "message", eventDetail: null, body: last.body, from: last.from ?? null } : null;
      };
      const orderby = c.url.searchParams.get("$orderby");
      if (orderby && orderby.replace(/\s+/g, " ") !== "lastMessagePreview/createdDateTime desc") return err(400, "BadRequest", "Only lastMessagePreview/createdDateTime desc is supported");
      const shown = list.map((ch) => ({ ch, p: preview(ch) }));
      if (orderby) shown.sort((a, b) => String(b.p?.createdDateTime ?? "").localeCompare(String(a.p?.createdDateTime ?? "")));
      // Graph: beim Auflisten liefert `$expand=members` höchstens 25 Mitglieder (Hinweis in „List chats“)
      const capped = (j: Json) => (Array.isArray(j.members) ? { ...j, members: (j.members as Json[]).slice(0, 25) } : j);
      return page(c, shown.map(({ ch, p }) => ({ ...capped(chatJson(ch, expand.includes("members"), who)), ...(expand.includes("lastMessagePreview") ? { lastMessagePreview: p } : {}) })));
    }
    if (r0 === "mailFolders" || r0 === "messages") return mail(c, mailbox(t, address, user?.id), rest);
    if (r0 === "calendarView" || r0 === "events" || r0 === "calendar") {
      const mb = mailbox(t, address, user?.id);
      // Kalender anderer: nur mit Freigabe (Outlook „Freigeben“), sonst 403 wie Exchange
      const foreign = !!user && user.id !== c.user && (mb.calendarAccess === "denied" || mb.calendarAccess === "limited" || mb.calendarAccess === "none");
      if (foreign && !(r0 === "calendar" && rest[1] === "getSchedule")) return err(403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
      if (r0 === "calendar" && !rest[1] && c.method === "GET") return ok({ id: DEFAULT_CALENDAR, name: "Kalender", canEdit: !user || user.id === c.user || mb.calendarAccess !== "read", isDefaultCalendar: true, color: mb.calendarColor ?? "auto", hexColor: "" });
      if (r0 === "calendar" && rest[1] === "getSchedule" && c.method === "POST") return schedule(c);
      // Standardkalender: …/calendar/calendarView (Kalender-Probe für Kollegen)
      if (r0 === "calendar" && rest[1] === "calendarView") return calendar(c, mb, rest.slice(1));
      if (r0 === "calendar") return undefined;
      if (user && user.id !== c.user && mb.calendarAccess === "read" && c.method !== "GET") return err(403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
      return calendar(c, mb, rest);
    }
    if (r0 === "calendars") return calendars(c, mailbox(t, address, user?.id), rest.slice(1));
    if (r0 === "contacts") return contacts(c, mailbox(t, address, user?.id), rest);
    if (r0 === "contactFolders" && c.method === "GET") {
      const mb = mailbox(t, address, user?.id);
      const folders = [...(mb.contactFolders?.values() ?? [])];
      const [, fid, r2] = rest;
      if (!fid) return page(c, folders.filter((f) => !f._parent).map(clean));
      if (r2 === "childFolders") return page(c, folders.filter((f) => f._parent === fid).map(clean));
      if (r2 === "contacts") return page(c, [...mb.contacts.values()].filter((x) => x._folder === fid).map(clean));
    }
    if (r0 === "outlook" && rest[1] === "masterCategories" && c.method === "GET") return ok({ value: mailbox(t, address, user?.id).categories ?? [] });
    if (r0 === "mailboxSettings" && c.method === "GET") {
      const wh = mailbox(t, address, user?.id).workingHours ?? { daysOfWeek: [], startTime: "08:00:00.0000000", endTime: "17:00:00.0000000", timeZone: { name: "UTC" } };
      return rest[1] === "workingHours" ? ok(wh) : ok({ workingHours: wh });
    }
    if (r0 === "drive") {
      // Büro: jedes Konto mit Lizenz hat sein OneDrive (der übrige Mock nur der Startnutzer)
      if ((buero || options.oneDriveAlle) && user && !t.userDrives.has(who)) {
        const own = newDrive(t, "OneDrive", `https://mock-my.sharepoint.com/personal/${user.mail.replace(/[@.]/g, "_")}/Documents`, who);
        t.userDrives.set(who, own.id);
      }
      const d = t.drives.get(t.userDrives.get(who) ?? "");
      if (!d) return err(404, "itemNotFound", "OneDrive");
      if (rest[1] === "special" && rest[2]?.startsWith("approot")) {
        const approot = drivePath(d, d.rootId, "Apps/Bergwork Projects", true)!;
        const remainder = decodeURIComponent(c.url.pathname).split("/special/approot")[1] ?? "";
        return remainder ? driveAddress(c, d, approot, remainder.replace(/^:/, "")) : itemOps(c, d, approot);
      }
      if (!rest[1]) return ok({ id: d.id, name: d.name, webUrl: d.webUrl, driveType: t.personal ? "personal" : "business" });
      return drive(c, d, rest.slice(1));
    }
    if (r0 === "todo") return todo(c, who, rest.slice(1));
    // mir zugewiesene Planner-Aufgaben aller Pläne (`GET /me/planner/tasks`)
    if (r0 === "planner" && rest[1] === "tasks" && !rest[2] && c.method === "GET") return ok({ value: [...t.tasks.values()].filter((x) => who in ((x.assignments as Record<string, unknown> | undefined) ?? {})).map(etagged) });
    if (r0 === "onenote") return onenote(c, `user:${who}`, rest.slice(1));
    return undefined;
  }

  // ------------------------------------------------------------ Mail
  function folderByName(mb: MockMailbox, idOrName: string) {
    return mb.folders.get(idOrName) ?? [...mb.folders.values()].find((f) => f._wellKnown === idOrName.toLowerCase());
  }

  /** Message-ID wie Exchange: fest je Nachricht, bleibt beim Verschieben und in den zugestellten Kopien gleich */
  const messageIdOf = (m: Json) => (m.internetMessageId ??= `<${String(m.id).replace(/[^A-Za-z0-9-]/g, "")}@mock.outlook>`);

  /** Nachricht als MIME (`GET …/messages/{id}/$value`) */
  function messageMime(m: Json): string {
    const addr = (r: Json) => ({ name: r?.emailAddress?.name ?? "", email: r?.emailAddress?.address ?? "" });
    return buildMime({
      from: addr(m.from),
      to: (m.toRecipients ?? []).map(addr),
      cc: (m.ccRecipients ?? []).map(addr),
      subject: m.subject ?? "",
      body: m.body?.content ?? "",
      date: m.sentDateTime ?? m.receivedDateTime,
      messageId: messageIdOf(m),
      inReplyTo: m._inReplyTo,
      references: m._references,
    });
  }

  /** HTML → Text wie Graph bei `Prefer: outlook.body-content-type="text"` (grob: Blöcke als Zeilen) */
  function htmlText(html: string): string {
    return html
      .replace(/<(style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      // eingebettete Bilder wie Graph/Exchange: „[cid:…]“ im Text
      .replace(/<img\b[^>]*?\bsrc\s*=\s*["']?cid:([^"'\s>]+)[^>]*>/gi, "[cid:$1]")
      .replace(/<\/(p|div|tr|li)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** Körper eines Antwort-/Weiterleitungsentwurfs wie Exchange */
  function quotedDraftHtml(m: Json): string {
    const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
    const who = (r: Json) => esc(r?.emailAddress?.name ? `${r.emailAddress.name} <${r.emailAddress.address}>` : String(r?.emailAddress?.address ?? ""));
    const body = m.body?.contentType === "html" ? (/<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(m.body.content ?? "")?.[1] ?? m.body.content ?? "") : `<div>${esc(String(m.body?.content ?? "")).replace(/\n/g, "<br>")}</div>`;
    const head = [`<b>From:</b> ${who(m.from)}`, `<b>Sent:</b> ${esc(String(m.sentDateTime ?? m.receivedDateTime ?? ""))}`, `<b>To:</b> ${((m.toRecipients ?? []) as Json[]).map(who).join("; ")}`, `<b>Subject:</b> ${esc(String(m.subject ?? ""))}`].join("<br>");
    const style = t.replyDraftHtml ?? "outlook";
    const quoted =
      style === "leer"
        ? ""
        : style === "ohne-kopf"
          ? body
          : style === "ohne-ids"
            ? `<hr style="display:inline-block;width:98%" tabindex="-1"><div dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000">${head}</font><div>&nbsp;</div></div>${body}`
            : `<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000">${head}</font><div>&nbsp;</div></div>${body}`;
    return `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>${quoted}</body></html>`;
  }

  /**
   * IDs wie Graph (#293): ohne `Prefer: IdType="ImmutableId"` (je Anfrage, in `$batch` je Teilanfrage) liefert Outlook
   * veränderliche REST-IDs, die bei jedem Verschieben wechseln; die alte gibt dann 404. Unveränderliche IDs (die
   * gespeicherten) gelten in Pfaden immer.
   */
  const wantsImmutable = (c: Ctx) => /IdType\s*=\s*"?ImmutableId"?/i.test(c.headers.get("prefer") ?? "");
  const restId = (m: Json) => `${m.id}-r${m._moves ?? 0}`;
  const outId = (m: Json, c: Ctx) => (wantsImmutable(c) ? m.id : restId(m));
  function findMessage(mb: MockMailbox, id: string | undefined): Json | undefined {
    if (!id) return undefined;
    const direct = mb.messages.get(id);
    if (direct) return direct;
    const rest = /^(.+)-r(\d+)$/.exec(id);
    const m = rest ? mb.messages.get(rest[1]!) : undefined;
    return m && String(m._moves ?? 0) === rest![2] ? m : undefined;
  }

  function messageJson(m: Json, c: Ctx) {
    messageIdOf(m);
    const { _attachments, _seq, _inReplyTo, _references, _mime, _sichtbarAb, _moves, ...rest } = m;
    void _moves;
    void _sichtbarAb;
    void _mime;
    void _seq;
    void _inReplyTo;
    void _references;
    const out: Json = { ...rest, id: outId(m, c) };
    delete out._eventId;
    // Antwort-Header wie Exchange als MAPI-Eigenschaften (PidTagInReplyToId 0x1042, PidTagInternetReferences 0x1039)
    const thread = [...(_references ?? []), ...(_inReplyTo && !(_references ?? []).includes(_inReplyTo) ? [_inReplyTo] : [])];
    const headers = thread.length ? [{ id: "String 0x1039", value: thread.join(" ") }, ...(_inReplyTo ? [{ id: "String 0x1042", value: _inReplyTo }] : [])] : [];
    // Prefer: outlook.body-content-type="text" wie Graph: HTML-Körper als Text (sonst wie gespeichert)
    if (out.body?.contentType === "html" && /body-content-type\s*=\s*"?text/i.test(c.headers.get("prefer") ?? "") && !/body-content-type\s*=\s*"?html/i.test(c.headers.get("prefer") ?? "")) out.body = { contentType: "text", content: (umschreiben ? exchangeText : htmlText)(out.body.content ?? "") };
    if (!wantsProps(c)) delete out.singleValueExtendedProperties;
    else out.singleValueExtendedProperties = filterProps(mergeProps(m.singleValueExtendedProperties, headers), c);
    void _attachments;
    return out;
  }

  /** Exchange speichert HTML nicht, wie es kam: eigener Kopf mit Stilen, Klassen, geschützte Leerzeichen, andere Umbrüche */
  function exchangeHtml(body: Json): Json {
    if (body?.contentType !== "html") return body;
    const innen = String(body.content).replace(/<(p|div)(?=[\s>])/gi, '<$1 class="MsoNormal"').replace(/<\/(p|div)>/gi, "&nbsp;</$1>\r\n\r\n").replace(/, /g, ",&nbsp;");
    return { contentType: "html", content: `<html><head><meta name="Generator" content="Exchange"><style>p.MsoNormal { margin: 0 }</style></head><body>\r\n${innen.replace(/<\/?(html|body)[^>]*>|<head>[\s\S]*?<\/head>/gi, "")}</body></html>` };
  }
  /** Exchange wandelt HTML anders in Text als die App: Alternativtext für Bilder, eigene Aufzählung, Tabellen je Zelle */
  function exchangeText(html: string): string {
    let n = 0;
    return htmlText(
      html
        .replace(/<img\b[^>]*\balt\s*=\s*"([^"]+)"[^>]*>/gi, "[$1]")
        .replace(/<ol\b[^>]*>/gi, () => ((n = 0), ""))
        .replace(/<li\b[^>]*>/gi, () => `  ${(n += 1)}.  `)
        .replace(/<td\b[^>]*>/gi, "\n\n")
        .replace(/<blockquote\b[^>]*>/gi, "\n________________________________\n")
        .replace(/<\/blockquote>/gi, "\n"),
    );
  }
  const exchangeAdressen = (m: Json) => {
    for (const k of ["toRecipients", "ccRecipients", "bccRecipients"]) for (const r of (m[k] ?? []) as Json[]) r.emailAddress = { ...r.emailAddress, address: umschreiben?.alias?.[String(r.emailAddress?.address).toLowerCase()] ?? r.emailAddress?.address };
  };
  /** Antwort auf Anlegen bzw. Ändern im Betrieb von Exchange; danach schreibt es noch einmal um und wechselt die Fassung */
  function exchangeAntwort(mb: MockMailbox, m: Json, c: Ctx): Json {
    if (!umschreiben) return messageJson(m, c);
    exchangeAdressen(m);
    m.body = exchangeHtml(m.body);
    const antwort = messageJson(m, c);
    if (umschreiben.antwortHtml) antwort.body = structuredClone(m.body);
    if (m.body.contentType === "html") m.body = { contentType: "html", content: String(m.body.content).replace("<body>", '<body lang="DE">\r\n') };
    touch(mb, m, m.parentFolderId);
    return antwort;
  }

  function touch(mb: MockMailbox, m: Json, folder: string, type: "upsert" | "remove" = "upsert") {
    m._seq = t.seq;
    m.changeKey = mockId("CQAAAB");
    // wie Graph `message`: Anlegen und letzte Änderung (eigene verwaiste Entwürfe erkennt die App daran, #283)
    const jetzt = new Date().toISOString();
    m.createdDateTime ??= jetzt;
    if (type === "upsert") m.lastModifiedDateTime = jetzt;
    mb.log.push({ seq: t.seq++, folder, id: m.id, type });
  }

  async function mail(c: Ctx, mb: MockMailbox, rest: string[]): Promise<Result | undefined> {
    const [r0, id, r2, r3, r4] = rest;
    if (r0 === "mailFolders") {
      if (!id) {
        if (c.method === "GET") return page(c, [...mb.folders.values()].filter((f) => !mb.folders.has(f.parentFolderId)).map(folderJson));
        if (c.method === "POST") return createFolder(mb, rootFolder(mb), c.body?.displayName);
      }
      const f = folderByName(mb, id!);
      if (!f) return err(404, "ErrorItemNotFound", "Ordner");
      if (!r2) {
        if (c.method === "GET") return ok(folderJson(f));
        if (c.method === "PATCH") {
          if (c.body?.displayName) f.displayName = c.body.displayName;
          return ok(folderJson(f));
        }
        if (c.method === "DELETE") {
          mb.folders.delete(f.id);
          return noContent;
        }
      }
      if (r2 === "childFolders") {
        if (c.method === "GET") return page(c, filterList(c, [...mb.folders.values()].filter((x) => x.parentFolderId === f.id).map(folderJson)));
        if (c.method === "POST") return createFolder(mb, f.id, c.body?.displayName);
      }
      if (r2 === "move" && c.method === "POST") {
        f.parentFolderId = c.body.destinationId;
        return ok(folderJson(f), 201);
      }
      if (r2 === "messages" && r3 === "delta") return messageDelta(c, mb, f.id);
      if (r2 === "messages" && r4 === "permanentDelete" && c.method === "POST") {
        if (findMessage(mb, r3)?.parentFolderId !== f.id) return err(404, "ErrorItemNotFound", "Nachricht");
        return mail(c, mb, rest.slice(2));
      }
      if (r2 === "messages" && !r3) {
        // $filter (z. B. ältere Mails: receivedDateTime lt …) und $orderby wie bei /messages
        if (c.method === "GET") return page(c, orderList(c, filterList(c, [...mb.messages.values()].filter((m) => m.parentFolderId === f.id))).map((m) => messageJson(m, c)));
        if (c.method === "POST") return createMessage(c, mb, f.id);
      }
      return undefined;
    }
    // /messages
    if (!id) {
      if (c.method === "GET") return page(c, orderList(c, searchList(c, filterList(c, [...mb.messages.values()]))).map((m) => messageJson(m, c)));
      if (c.method === "POST") return createMessage(c, mb, folderByName(mb, "drafts")!.id);
      return undefined;
    }
    const m = findMessage(mb, id);
    if (!m) return err(404, "ErrorItemNotFound", "Nachricht");
    // `_mime` (Base64): Original-Bytes wie aus Exchange, z. B. 8bit-Teile in windows-1252
    if (r2 === "$value" && c.method === "GET") return { status: 200, raw: m._mime ? Uint8Array.from(atob(m._mime), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(messageMime(m)), headers: { "content-type": "text/plain" } };
    if (!r2) {
      if (c.method === "GET") {
        const out = messageJson(m, c);
        // Termineinladung (eventMessage): `$expand=microsoft.graph.eventMessage/event(…)` hängt den Kalendertermin an
        if (m._eventId && (c.url.searchParams.get("$expand") ?? "").includes("eventMessage/event")) {
          const ev = mb.events.get(m._eventId);
          out.event = ev ? eventJson(ev, c) : null;
        }
        return ok(out);
      }
      if (c.method === "PATCH") {
        // wie Graph: Betreff, Text und Empfänger nur am Entwurf änderbar („Updatable only if isDraft = true“)
        if (!m.isDraft && ["subject", "body", "toRecipients", "ccRecipients", "bccRecipients"].some((k) => k in c.body)) return err(400, "ErrorInvalidPropertyUpdateSentMessage", "nur am Entwurf");
        // If-Match (W/"changeKey") wie Outlook: veraltet → 412 (Marken der Automationen: erstes Gerät gewinnt)
        const ifMatch = c.headers.get("if-match");
        if (ifMatch && ifMatch.replace(/^W\//, "").replace(/"/g, "") !== m.changeKey) return err(412, "ErrorIrresolvableConflict", "Die Nachricht wurde zwischenzeitlich geändert");
        for (const k of ["subject", "body", "toRecipients", "ccRecipients", "bccRecipients", "isRead", "flag", "categories"]) if (k in c.body) m[k] = c.body[k];
        // Graph: `internetMessageId` nur am Entwurf änderbar („Updatable only if isDraft is true“)
        if ("internetMessageId" in c.body) {
          if (!m.isDraft || messageIdGesperrt) return err(400, "ErrorInvalidPropertyUpdateSentMessage", "internetMessageId nur am Entwurf");
          m.internetMessageId = c.body.internetMessageId;
        }
        if (t.stripBodyIds && m.body?.contentType === "html") m.body = { ...m.body, content: String(m.body.content).replace(/\s+id\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "") };
        if (c.body.singleValueExtendedProperties) m.singleValueExtendedProperties = mergeProps(m.singleValueExtendedProperties, c.body.singleValueExtendedProperties);
        touch(mb, m, m.parentFolderId);
        return ok(exchangeAntwort(mb, m, c));
      }
      if (c.method === "DELETE") {
        const ifMatch = c.headers.get("if-match");
        if (ifMatch && ifMatch.replace(/^W\//, "").replace(/"/g, "") !== m.changeKey) return err(412, "ErrorIrresolvableConflict", "Die Nachricht wurde zwischenzeitlich geändert");
        moveMessage(mb, m, folderByName(mb, "deleteditems")!.id);
        return noContent;
      }
    }
    if (r2 === "move" && c.method === "POST") {
      const dest = folderByName(mb, c.body?.destinationId ?? "");
      if (!dest) return err(400, "ErrorInvalidIdMalformed", "Zielordner");
      moveMessage(mb, m, dest.id);
      return ok(messageJson(m, c), 201);
    }
    if (r2 === "permanentDelete" && c.method === "POST") {
      mb.messages.delete(m.id);
      mb.log.push({ seq: t.seq++, folder: m.parentFolderId, id: m.id, type: "remove" });
      return noContent;
    }
    if ((r2 === "createReply" || r2 === "createReplyAll" || r2 === "createForward") && c.method === "POST") {
      // Wie Exchange: Entwurf in HTML mit Outlooks Marken (appendonsend, divRplyFwdMsg), Kopf und dem Original
      // darunter. createForward kopiert alle Anhänge (auch eingebettete, mit neuen IDs), createReply keinen – die
      // cid-Bilder im zitierten Text muss der Client selbst nachtragen (wie Outlook es tut).
      const draft: Json = {
        ...structuredClone(m),
        // wie Exchange: der Entwurf bekommt eine eigene Message-ID (nicht die des Originals)
        internetMessageId: undefined,
        id: mockId("AAMkAD-msg-"),
        _moves: undefined,
        // neue Nachricht: eigene Zeitstempel (`touch`)
        createdDateTime: undefined,
        lastModifiedDateTime: undefined,
        parentFolderId: folderByName(mb, "drafts")!.id,
        isDraft: true,
        isRead: true,
        subject: `${r2 === "createForward" ? "WG" : "AW"}: ${m.subject}`,
        from: { emailAddress: { address: mb.address } },
        toRecipients: r2 === "createForward" ? [] : [m.from],
        body: { contentType: "html", content: quotedDraftHtml(m) },
        _attachments: r2 === "createForward" ? (m._attachments as Json[]).map((a) => ({ ...structuredClone(a), id: mockId("AAMkAD-att-") })) : [],
        // wie Graph: `message` im Aufruf trägt schreibbare Eigenschaften gleich in den Entwurf (hier die erweiterten)
        singleValueExtendedProperties: (c.body?.message as Json | undefined)?.singleValueExtendedProperties ?? undefined,
      };
      mb.messages.set(draft.id, draft);
      touch(mb, draft, draft.parentFolderId);
      return ok(messageJson(draft, c), 201);
    }
    if (r2 === "send" && c.method === "POST") {
      if (!m.isDraft) return err(400, "ErrorInvalidOperation", "Bereits gesendet");
      const rcpt = (k: string) => ((m[k] ?? []) as Json[]).map((r) => String(r.emailAddress?.address ?? ""));
      zaehle("mail", [...rcpt("toRecipients"), ...rcpt("ccRecipients"), ...rcpt("bccRecipients")], mb.address, String(m.subject ?? ""), "POST messages/send");
      // Wie Exchange: Entwurf verschwindet, Kopie in „Gesendete Elemente“ (gleiche Konversation, Eigenschaften bleiben)
      mb.messages.delete(m.id);
      mb.log.push({ seq: t.seq++, folder: m.parentFolderId, id: m.id, type: "remove" });
      const sent: Json = { ...m, id: mockId("AAMkAD-msg-"), isDraft: false, parentFolderId: folderByName(mb, "sentitems")!.id, sentDateTime: new Date().toISOString(), receivedDateTime: new Date().toISOString() };
      if (gesendetVerzoegerung) sent._sichtbarAb = gesendetVerzoegerung.now() + gesendetVerzoegerung.ms;
      mb.messages.set(sent.id, sent);
      touch(mb, sent, sent.parentFolderId);
      deliver(sent, mb.address);
      return { status: 202 };
    }
    if (r2 === "attachments") {
      const atts = m._attachments as Json[];
      if (r3 === "createUploadSession" && c.method === "POST") {
        const item = c.body?.AttachmentItem ?? {};
        const id = mockId("upl-");
        uploads.set(id, { message: m, mb, name: item.name, contentType: item.contentType ?? "application/octet-stream", size: Number(item.size), data: new Uint8Array(Number(item.size)), got: 0 });
        return ok({ uploadUrl: `${origin}/mock-upload/${id}`, expirationDateTime: new Date(Date.now() + 3600_000).toISOString(), nextExpectedRanges: ["0-"] }, 201);
      }
      if (!r3) {
        // wie Graph: $select der Liste kennt nur Felder des Basistyps microsoft.graph.attachment (contentId gehört zu
        // fileAttachment – Rückmeldung 30.11.2026: „Nicht gesendet … Could not find a property named 'contentId'“)
        const sel = (c.url.searchParams.get("$select") ?? "").split(",").filter(Boolean);
        const bad = sel.find((f) => !["id", "name", "contentType", "size", "isInline", "lastModifiedDateTime"].includes(f));
        if (c.method === "GET" && bad) return err(400, "BadRequest", `Parsing OData Select and Expand failed: Could not find a property named '${bad}' on type 'microsoft.graph.attachment'.`);
        if (c.method === "GET") return ok({ value: atts.map(({ _content, ...a }) => (void _content, { "@odata.type": "#microsoft.graph.fileAttachment", ...a })) });
        if (c.method === "POST") {
          const a = { id: mockId("AAMkAD-att-"), name: c.body.name, contentType: c.body.contentType, size: Math.floor((c.body.contentBytes.length * 3) / 4), isInline: !!c.body.isInline, ...(c.body.contentId ? { contentId: c.body.contentId } : {}), _content: c.body.contentBytes };
          atts.push(a);
          m.hasAttachments = true;
          touch(mb, m, m.parentFolderId);
          return ok({ "@odata.type": "#microsoft.graph.fileAttachment", ...a, _content: undefined }, 201);
        }
      }
      const a = atts.find((x) => x.id === r3);
      if (!a) return err(404, "ErrorItemNotFound", "Anhang");
      if (r4 === "$value") return { status: 200, raw: Uint8Array.from(atob(a._content), (ch) => ch.charCodeAt(0)), headers: { "content-type": a.contentType } };
      // Einzelner Anhang wie Outlook: fileAttachment mit contentId und contentBytes
      if (!r4 && c.method === "GET") {
        const { _content, ...meta } = a;
        return ok({ "@odata.type": "#microsoft.graph.fileAttachment", contentId: null, ...meta, contentBytes: _content });
      }
      if (c.method === "DELETE") {
        m._attachments = atts.filter((x) => x !== a);
        return noContent;
      }
    }
    return undefined;
  }

  /** PUT eines Stücks: Content-Range prüfen, beim letzten Stück Anhang anlegen (201 + Location wie Exchange) */
  async function uploadPart(req: Request, id: string): Promise<Result> {
    const u = uploads.get(id);
    if (!u || (req.method !== "PUT" && req.method !== "GET")) return err(404, "ErrorItemNotFound", "Upload-Sitzung");
    // Stand der Sitzung (#309): OneDrive/SharePoint wie dokumentiert; bei Outlook (Mail, To Do) nicht belegt – der Mock
    // lehnt ab, damit die App ohne Stand auskommen muss (Wache 19:14)
    if (req.method === "GET") return u.drive ? ok({ expirationDateTime: new Date(Date.now() + 3600_000).toISOString(), nextExpectedRanges: [`${u.got}-`] }) : err(405, "MethodNotAllowed", "GET an die Upload-Sitzung");
    if (req.headers.get("authorization")) return err(401, "InvalidAuthenticationToken", "uploadUrl ist vorab berechtigt – kein Token");
    const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(req.headers.get("content-range") ?? "");
    const bytes = new Uint8Array(await req.arrayBuffer());
    // Sitzung ohne `fileSize` (#372): das erste Stück nennt die Gesamtgröße
    if (range && u.size < 0 && u.got === 0) {
      u.size = Number(range[3]);
      u.data = new Uint8Array(u.size);
    }
    if (!range || Number(range[3]) !== u.size || Number(range[1]) !== u.got || Number(range[2]) - Number(range[1]) + 1 !== bytes.length) return err(400, "InvalidRange", "Content-Range");
    u.data.set(bytes, u.got);
    u.got += bytes.length;
    uploadLog.push({ range: range[0]!, length: bytes.length, auth: false });
    if (u.got < u.size) return ok({ nextExpectedRanges: [`${u.got}-`] });
    uploads.delete(id);
    let bin = "";
    for (let i = 0; i < u.data.length; i += 0x8000) bin += String.fromCharCode(...u.data.subarray(i, i + 0x8000));
    if (u.drive) {
      // Drive: mit dem letzten Stück entsteht die Datei, Antwort ist das driveItem (201)
      const { d, parentId, user } = u.drive;
      const item = putFile(d, parentId, u.name, btoa(bin), u.contentType, user);
      return ok(driveItemJson(t, d, item), 201);
    }
    if (u.todo) {
      // To Do: wie Outlook – 201 und `Location` (Outlook-REST-Schreibweise `Attachments('…')`), kein Körper
      const a = { id: mockId("AAMkAD-tatt-"), name: u.name, contentType: u.contentType, size: u.size, lastModifiedDateTime: new Date().toISOString(), _content: btoa(bin) };
      (u.todo._attachments as Json[]).push(a);
      return { status: 201, headers: { location: `https://outlook.office.com/api/v2.0/Users('mock')/TaskFolders('l')/Tasks('${u.todo.id}')/Attachments('${a.id}')` } };
    }
    const a = { id: mockId("AAMkAD-att-"), name: u.name, contentType: u.contentType, size: u.size, isInline: false, _content: btoa(bin) };
    (u.message!._attachments as Json[]).push(a);
    u.message!.hasAttachments = true;
    touch(u.mb!, u.message!, u.message!.parentFolderId);
    return { status: 201, headers: { location: `${origin}/v1.0/me/messages('${u.message!.id}')/attachments('${a.id}')` } };
  }

  const rootFolder = (mb: MockMailbox) => [...mb.folders.values()][0]!.parentFolderId as string;

  function createFolder(mb: MockMailbox, parent: string, name: string): Result {
    if (!name) return err(400, "ErrorInvalidRequest", "displayName fehlt");
    if ([...mb.folders.values()].some((f) => f.parentFolderId === parent && f.displayName.toLowerCase() === name.toLowerCase())) return err(409, "ErrorFolderExists", "A folder with the specified name already exists.");
    const id = mockId("AAMkAD-f-");
    const f = { id, displayName: name, parentFolderId: parent, childFolderCount: 0 };
    mb.folders.set(id, f);
    return ok(folderJson(f), 201);
  }

  const folderJson = (f: Json) => ({ id: f.id, displayName: f.displayName, parentFolderId: f.parentFolderId, childFolderCount: [...t.mailboxes.values()].flatMap((m) => [...m.folders.values()]).filter((x) => x.parentFolderId === f.id).length });

  function createMessage(c: Ctx, mb: MockMailbox, folder: string): Result {
    const now = new Date().toISOString();
    // MIME-Format (Content-Type text/plain, Base64): Header wie In-Reply-To/References bleiben erhalten
    if (!c.body && /text\/plain/i.test(c.headers.get("content-type") ?? "")) {
      let mime;
      try {
        mime = parseMime(new TextDecoder().decode(Uint8Array.from(atob(c.text.trim()), (ch) => ch.charCodeAt(0))));
      } catch {
        return err(400, "ErrorMimeContentInvalidBase64String", "MIME nicht Base64");
      }
      const rcpt = (a: { name: string; email: string }) => ({ emailAddress: { name: a.name, address: a.email } });
      const parent = mime.inReplyTo ? [...mb.messages.values()].find((x) => messageIdOf(x) === mime.inReplyTo) : undefined;
      c = { ...c, body: { subject: mime.subject, body: { contentType: "text", content: mime.body }, toRecipients: mime.to.map(rcpt), ccRecipients: mime.cc.map(rcpt) } };
      const res = createMessage(c, mb, folder);
      const created = findMessage(mb, (res.body as Json).id)!;
      created._inReplyTo = mime.inReplyTo;
      created._references = mime.references;
      // wie Exchange: Message-ID aus dem MIME wird `internetMessageId`
      if (mime.messageId) created.internetMessageId = mime.messageId;
      if (parent) created.conversationId = parent.conversationId;
      return ok(messageJson(created, c), 201);
    }
    const m: Json = {
      id: mockId("AAMkAD-msg-"),
      conversationId: mockId("AAQkAD-conv-new-"),
      parentFolderId: folder,
      subject: c.body.subject ?? "",
      body: c.body.body ?? { contentType: "text", content: "" },
      from: { emailAddress: { address: mb.address, name: t.users.get(mb.userId ?? "")?.displayName ?? mb.address } },
      toRecipients: c.body.toRecipients ?? [],
      ccRecipients: c.body.ccRecipients ?? [],
      bccRecipients: c.body.bccRecipients ?? [],
      receivedDateTime: now,
      sentDateTime: now,
      isRead: true,
      isDraft: true,
      flag: { flagStatus: "notFlagged" },
      categories: [],
      hasAttachments: false,
      webLink: "https://outlook.office365.com/owa/?ItemID=new",
      singleValueExtendedProperties: c.body.singleValueExtendedProperties,
      _attachments: [],
    };
    mb.messages.set(m.id, m);
    touch(mb, m, folder);
    return ok(exchangeAntwort(mb, m, c), 201);
  }

  function moveMessage(mb: MockMailbox, m: Json, dest: string) {
    const from = m.parentFolderId;
    // veränderliche REST-ID wechselt mit dem Ordner (Graph: nur `IdType="ImmutableId"` bleibt gleich)
    m._moves = (m._moves ?? 0) + 1;
    mb.log.push({ seq: t.seq++, folder: from, id: m.id, type: "remove" });
    m.parentFolderId = dest;
    touch(mb, m, dest);
    return true;
  }

  /** Gesendete Mail an Empfänger im Mandanten zustellen */
  function deliver(m: Json, fromAddress: string) {
    for (const r of [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])] as Json[]) {
      const mb = t.mailboxes.get(String(r.emailAddress?.address ?? "").toLowerCase());
      if (!mb || mb.address.toLowerCase() === fromAddress.toLowerCase()) continue;
      const inbox = folderByName(mb, "inbox")!;
      const copy: Json = { ...structuredClone(m), id: mockId("AAMkAD-msg-"), parentFolderId: inbox.id, isRead: false, singleValueExtendedProperties: undefined };
      // wie Exchange: eine Antwort (In-Reply-To/References) landet im Verlauf, den der Empfänger schon hat
      const thread = [m._inReplyTo, ...(m._references ?? [])].filter(Boolean);
      const parent = thread.length ? [...mb.messages.values()].find((x) => thread.includes(messageIdOf(x))) : undefined;
      if (parent) copy.conversationId = parent.conversationId;
      mb.messages.set(copy.id, copy);
      touch(mb, copy, inbox.id);
    }
  }

  function messageDelta(c: Ctx, mb: MockMailbox, folder: string): Result {
    const token = c.url.searchParams.get("$deltatoken");
    const skip = Number(c.url.searchParams.get("$skiptoken") ?? 0);
    const size = Number(/odata\.maxpagesize=(\d+)/.exec(c.headers.get("prefer") ?? "")?.[1] ?? pageSize);
    const since = token ? Number(token) : 0;
    if (token && (Number.isNaN(since) || since > t.seq)) return err(410, "SyncStateNotFound", "Delta-Token ungültig");
    const filterFrom = /receivedDateTime\s+ge\s+(\S+)/.exec(c.url.searchParams.get("$filter") ?? "")?.[1];
    let items: Json[];
    if (!token) items = [...mb.messages.values()].filter((m) => m.parentFolderId === folder && (!filterFrom || m.receivedDateTime >= filterFrom)).map((m) => messageJson(m, c));
    else {
      const changed = new Map<string, Json>();
      for (const e of mb.log) {
        if (e.seq <= since || e.folder !== folder) continue;
        const m = mb.messages.get(e.id);
        if (e.type === "upsert" && m && m.parentFolderId === folder) changed.set(e.id, messageJson(m, c));
        else if (!m || m.parentFolderId !== folder) changed.set(e.id, { id: e.id, "@removed": { reason: m ? "changed" : "deleted" } });
      }
      items = [...changed.values()];
    }
    const pageItems = items.slice(skip, skip + size);
    const base = `${origin}/v1.0${c.url.pathname.replace(/^\/v1\.0/, "")}`;
    const q = new URLSearchParams(c.url.search);
    if (skip + size < items.length) {
      q.set("$skiptoken", String(skip + size));
      return ok({ value: pageItems, "@odata.nextLink": `${base}?${q}` });
    }
    // Graph merkt sich $select/$expand/$filter im Delta-Link
    const dq = new URLSearchParams(c.url.search);
    dq.delete("$skiptoken");
    dq.set("$deltatoken", String(t.seq - 1));
    return ok({ value: pageItems, "@odata.deltaLink": `${base}?${dq}` });
  }

  // ------------------------------------------------------------ Kalender
  function instancesOf(master: Json, from: Date, to: Date): Json[] {
    const r = recurrenceFromGraph(master.recurrence, fromGraphTime(master.start));
    if (!r) return [];
    const local = { id: master.id, ownerId: "", title: "", start: fromGraphTime(master.start), end: fromGraphTime(master.end), attendeeIds: [], recurrence: { ...r, exceptions: [...(master._cancelled ?? []), ...Object.keys(master._exceptions ?? {})] } };
    return expandEvent(local, from, to).map((o) => {
      const day = dayKey(o.start);
      const { _cancelled, _exceptions, _local, recurrence, ...rest } = master;
      void _cancelled;
      void _exceptions;
      void _local;
      void recurrence;
      return { ...rest, id: `${master.id}_${day}`, type: "occurrence", seriesMasterId: master.id, recurrence: null, start: { dateTime: o.start.replace("Z", ""), timeZone: "UTC" }, end: { dateTime: o.end.replace("Z", ""), timeZone: "UTC" }, _day: day };
    });
  }

  function eventJson(e: Json, c: Ctx) {
    const out: Json = {};
    for (const [k, v] of Object.entries(e)) if (!k.startsWith("_")) out[k] = v;
    if (!wantsProps(c)) delete out.singleValueExtendedProperties;
    else out.singleValueExtendedProperties = filterProps(e.singleValueExtendedProperties, c);
    return out;
  }

  function findEvent(mb: MockMailbox, id: string): { event?: Json; master?: Json; day?: string } {
    const direct = mb.events.get(id);
    if (direct) return { event: direct };
    const m = id.match(/^(.+)_(\d{4}-\d{2}-\d{2})$/);
    const master = m && mb.events.get(m[1]!);
    return master ? { master, day: m![2] } : {};
  }

  /**
   * Frei/Gebucht anderer (getSchedule, https://learn.microsoft.com/graph/api/calendar-getschedule): auch ohne
   * Kalenderfreigabe (Standard „Kann sehen, wann ich beschäftigt bin“). Höchstens 20 Adressen, Zeitraum höchstens 62
   * Tage; Unbekannte bzw. ohne jede Freigabe (`none`) bekommen einen Fehler je Eintrag (freeBusyError), die Antwort
   * bleibt 200. `availabilityView`: ein Zeichen je Intervall (0 frei, 1 mit Vorbehalt, 2 gebucht, 3 abwesend,
   * 4 woanders), das stärkste gewinnt. Zeiten in UTC (der Client fragt mit `Prefer: outlook.timezone="UTC"`).
   */
  function schedule(c: Ctx): Result {
    const from = new Date(fromGraphTime(c.body?.startTime));
    const to = new Date(fromGraphTime(c.body?.endTime));
    if (!Array.isArray(c.body?.schedules) || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return err(400, "ErrorInvalidRequest", "schedules/startTime/endTime fehlen");
    if (c.body.schedules.length > 20) return err(400, "ErrorInvalidParameter", "Too many schedules requested. The maximum is 20.");
    if (to.getTime() - from.getTime() > 62 * 86_400_000) return err(400, "ErrorInvalidParameter", "The requested time duration specified is too long.");
    const interval = Number(c.body.availabilityViewInterval ?? 30);
    if (!(interval >= 5 && interval <= 1440)) return err(400, "ErrorInvalidParameter", "availabilityViewInterval must be between 5 and 1440.");
    const CODE: Record<string, number> = { free: 0, tentative: 1, busy: 2, oof: 3, workingElsewhere: 4 };
    const RANK = [0, 1, 4, 2, 3].reduce<Record<number, number>>((m, code, i) => ((m[code] = i), m), {});
    const value = (c.body.schedules as string[]).map((address) => {
      const mb = t.mailboxes.get(address.toLowerCase());
      if (!mb || ![...t.users.values()].some((u) => u.mail?.toLowerCase() === address.toLowerCase())) return { scheduleId: address, error: { message: "The user or mailbox could not be found.", responseCode: "ErrorMailRecipientNotFound" } };
      if (ohneExchange.has(address.toLowerCase())) return { scheduleId: address, error: { message: "The user or mailbox could not be found.", responseCode: "ErrorMailRecipientNotFound" } };
      if (mb.calendarAccess === "none") return { scheduleId: address, error: { message: "The caller does not have free/busy viewing rights on the Calendar folder.", responseCode: "ErrorNoFreeBusyAccess" } };
      const items: Json[] = [];
      for (const e of mb.events.values()) {
        if (e._calendarId || e.isCancelled) continue;
        const list = e.type === "seriesMaster" ? instancesOf(e, from, to) : new Date(fromGraphTime(e.start)) < to && new Date(fromGraphTime(e.end)) > from ? [e] : [];
        // „Titel und Orte“ freigegeben: Exchange liefert Betreff und Ort mit
        for (const x of list) items.push({ status: x.showAs ?? "busy", start: x.start, end: x.end, isPrivate: false, ...(mb.calendarAccess === "limited" ? { subject: x.subject ?? "", location: x.location?.displayName ?? "" } : {}) });
      }
      const slots = Math.ceil((to.getTime() - from.getTime()) / (interval * 60_000));
      const view = Array.from({ length: slots }, () => 0);
      for (const x of items) {
        const code = CODE[String(x.status)] ?? 2;
        const a = Math.max(0, Math.floor((new Date(fromGraphTime(x.start)).getTime() - from.getTime()) / (interval * 60_000)));
        const b = Math.min(slots, Math.ceil((new Date(fromGraphTime(x.end)).getTime() - from.getTime()) / (interval * 60_000)));
        for (let i = a; i < b; i += 1) if (RANK[code]! > RANK[view[i]!]!) view[i] = code;
      }
      return { scheduleId: address, availabilityView: view.join(""), scheduleItems: items };
    });
    return ok({ value });
  }

  /** Teams-Link und Antwortstatus der Teilnehmer wie Outlook nach dem Speichern */
  function meetingDefaults(e: Json) {
    if (e.isOnlineMeeting && !e.onlineMeeting) e.onlineMeeting = { joinUrl: `https://teams.microsoft.com/l/meetup-join/19%3ameeting_${mockId("m")}%40thread.v2/0` };
    if (Array.isArray(e.attendees)) e.attendees = e.attendees.map((a: Json) => ({ ...a, status: a.status ?? { response: "none", time: "0001-01-01T00:00:00Z" } }));
    return e;
  }

  /**
   * Außenwirkung (domain/aussen.ts): was Exchange laut Doku an die Teilnehmer verschickt – POST mit Teilnehmern =
   * Einladung an alle, PATCH des Organisators = Aktualisierung bzw. Absage/Einladung an Geänderte, DELETE des
   * Organisators = Absage an alle. Nur Nachbildung; `t.post` zählt mit.
   */
  const MEETING_FIELDS = ["subject", "start", "end", "isAllDay", "location", "locations", "body", "recurrence", "isOnlineMeeting", "attendees"];
  const attendeeMails = (e: Json): string[] => ((e?.attendees ?? []) as Json[]).filter((a) => a.type !== "resource").map((a) => String(a.emailAddress?.address ?? "").toLowerCase()).filter(Boolean);
  /** Benachrichtigung an andere mitzählen (alle Arten; nur Nachbildung, interne Notiz aussenwirkung) */
  type PostArt = NonNullable<MockTenant["post"]>[number]["art"];
  function zaehle(art: PostArt, an: string[], von: string, betreff: string, via: string) {
    for (const x of an.map((a) => a.toLowerCase()).filter(Boolean)) if (x !== von.toLowerCase()) (t.post ??= []).push({ art, an: x, von, betreff, via });
  }
  const mailOf = (uid?: string) => (uid ? (t.users.get(uid)?.mail ?? uid) : "");
  function notify(mb: MockMailbox, e: Json, art: "invite" | "update" | "cancel", an: string[], via: string) {
    if (e?.isOrganizer === false) return;
    for (const x of an) if (x !== mb.address.toLowerCase()) (t.post ??= []).push({ art, an: x, von: mb.address, betreff: String(e?.subject ?? ""), via });
  }
  function notifyPatch(mb: MockMailbox, e: Json, body: Json, vorher: Json, via: string) {
    const before = attendeeMails(vorher);
    const meeting = Object.keys(body).some((k) => MEETING_FIELDS.includes(k));
    if (!meeting) return;
    const after = attendeeMails(e);
    if (Array.isArray(body.attendees)) {
      notify(mb, e, "cancel", before.filter((x) => !after.includes(x)), via);
      notify(mb, e, "invite", after.filter((x) => !before.includes(x)), via);
    }
    const alle = Object.keys(body).some((k) => k !== "attendees" && MEETING_FIELDS.includes(k));
    const optional = (ev: Json) => new Set(attendeeMails({ attendees: (ev.attendees ?? []).filter((a: Json) => a.type === "optional") }));
    const war = optional(vorher), ist = optional(e);
    notify(mb, e, "update", after.filter((x) => before.includes(x) && (alle || war.has(x) !== ist.has(x))), via);
  }

  /** Sichtbare Felder einer Besprechung, die Exchange in die Kopien der Eingeladenen überträgt */
  const SHARED_EVENT = ["subject", "start", "end", "isAllDay", "location", "locations", "isOnlineMeeting", "onlineMeeting", "attendees", "body", "recurrence", "type", "showAs", "sensitivity", "iCalUId", "organizer"];

  /** Einladung zustellen (nur mit `deliverInvites`): Kopie je Kollege unter den Teilnehmern */
  function deliverInvite(mb: MockMailbox, e: Json) {
    if (!t.deliverInvites) return;
    const copies: { address: string; id: string }[] = [];
    for (const a of (e.attendees ?? []) as Json[]) {
      const address = String(a.emailAddress?.address ?? "").toLowerCase();
      const box = address && address !== mb.address.toLowerCase() ? t.mailboxes.get(address) : undefined;
      if (!box || ![...t.users.values()].some((u) => u.mail?.toLowerCase() === address)) continue;
      const copy: Json = { id: mockId("AAMkAD-evt-"), changeKey: mockId("DwAAAB"), webLink: "https://outlook.office365.com/calendar/item/invite", isOrganizer: false, responseStatus: { response: "notResponded" }, isCancelled: false, _cancelled: [], reminderMinutesBeforeStart: 15, isReminderOn: true, categories: [] };
      for (const k of SHARED_EVENT) if (k in e) copy[k] = structuredClone(e[k]);
      box.events.set(copy.id, copy);
      copies.push({ address, id: copy.id });
    }
    if (copies.length) e._copies = copies;
  }

  /** Änderung des Organisators in die Kopien (ihre eigenen erweiterten Eigenschaften bleiben) */
  function updateCopies(e: Json) {
    for (const ref of e._copies as { address: string; id: string }[]) {
      const copy = t.mailboxes.get(ref.address)?.events.get(ref.id);
      if (!copy) continue;
      for (const k of SHARED_EVENT) if (k in e) copy[k] = structuredClone(e[k]);
      copy.changeKey = mockId("DwAAAB");
    }
  }

  /** Vorkommen beim Organisator geändert: Ausnahme auch in den Kopien */
  function deliverException(master: Json, exc: Json, day: string) {
    for (const ref of master._copies as { address: string; id: string }[]) {
      const box = t.mailboxes.get(ref.address);
      const cm = box?.events.get(ref.id);
      if (!box || !cm) continue;
      const copy: Json = { ...structuredClone(cm), id: mockId("AAMkAD-evt-"), type: "exception", seriesMasterId: cm.id, recurrence: null, changeKey: mockId("DwAAAB"), originalStart: exc.originalStart, iCalUId: exc.iCalUId };
      delete copy._copies;
      delete copy._exceptions;
      delete copy.singleValueExtendedProperties;
      for (const k of ["subject", "start", "end", "isAllDay"]) if (k in exc) copy[k] = structuredClone(exc[k]);
      box.events.set(copy.id, copy);
      cm._exceptions = { ...(cm._exceptions ?? {}), [day]: copy.id };
    }
  }

  /** PATCH ersetzt nur genannte Eigenschaften, erweiterte einzeln nach ihrer Kennung. */
  function patchEvent(e: Json, body: Json) {
    const { singleValueExtendedProperties, ...felder } = body;
    if (singleValueExtendedProperties) e.singleValueExtendedProperties = mergeProps(e.singleValueExtendedProperties, singleValueExtendedProperties);
    if ("location" in felder && !("locations" in felder)) e.locations = felder.location?.displayName ? [felder.location] : [];
    if ("locations" in felder && !("location" in felder)) e.location = felder.locations?.[0] ?? { displayName: "" };
    const before = new Map(((e.attendees ?? []) as Json[]).map((a) => [String(a.emailAddress?.address ?? "").toLowerCase(), a.status]));
    const online = e.onlineMeeting;
    Object.assign(e, felder);
    if (online) Object.assign(e, { isOnlineMeeting: true, onlineMeeting: online });
    if (Array.isArray(body.attendees)) e.attendees = (body.attendees as Json[]).map((a) => ({ ...a, status: before.get(String(a.emailAddress?.address ?? "").toLowerCase()) ?? a.status }));
    meetingDefaults(e);
    e.changeKey = mockId("DwAAAB");
  }

  async function calendar(c: Ctx, mb: MockMailbox, rest: string[]): Promise<Result | undefined> {
    const [r0, id, r2] = rest;
    if ((c.method === "POST" || c.method === "PATCH") && c.body && ("start" in c.body || "end" in c.body)) {
      const r = eventTimesIn(c.body);
      if ("error" in r) return err(400, "ErrorInvalidRequest", r.error);
      c.body = r.body;
    }
    // Delta der Kalenderansicht des Standardkalenders (Puls, graph/sync.ts): wie …/calendars/{id}/calendarView/delta
    if (r0 === "calendarView" && /^delta(\(\))?$/.test(rest[1] ?? "") && c.method === "GET") return eventDelta(c, mb, DEFAULT_CALENDAR, (e) => !e._calendarId);
    if (r0 === "calendarView") {
      const from = new Date(c.url.searchParams.get("startDateTime") ?? "");
      const to = new Date(c.url.searchParams.get("endDateTime") ?? "");
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return err(400, "ErrorInvalidParameter", "startDateTime/endDateTime fehlen");
      const out: Json[] = [];
      for (const e of mb.events.values()) {
        if (e._calendarId) continue;
        if (e.type === "seriesMaster") out.push(...instancesOf(e, from, to).map((o) => eventJson(o, c)));
        else if (new Date(fromGraphTime(e.start)) < to && new Date(fromGraphTime(e.end)) > from) out.push(eventJson(e, c));
      }
      return page(c, out.sort((a, b) => a.start.dateTime.localeCompare(b.start.dateTime)));
    }
    if (!id) {
      if (c.method === "GET") return page(c, filterList(c, [...mb.events.values()]).map((e) => eventJson(e, c)));
      if (c.method === "POST") {
        if (!c.body?.start || !c.body?.end) return err(400, "ErrorInvalidRequest", "start/end fehlen");
        const e: Json = { isAllDay: false, attendees: [], location: { displayName: "" }, sensitivity: "normal", ...c.body, id: mockId("AAMkAD-evt-"), type: c.body.recurrence ? "seriesMaster" : "singleInstance", changeKey: mockId("DwAAAB"), webLink: "https://outlook.office365.com/calendar/item/new", responseStatus: { response: "organizer" }, isOrganizer: true, isCancelled: false, _cancelled: [], organizer: { emailAddress: { address: mb.address } } };
        e.iCalUId = `040000008200E00074C5B7101A82E008-${e.id}`;
        meetingDefaults(e);
        mb.events.set(e.id, e);
        logEvent(mb, e);
        deliverInvite(mb, e);
        notify(mb, e, "invite", attendeeMails(e), "POST events");
        return ok(eventJson(e, c), 201);
      }
      return undefined;
    }
    const { event, master, day } = findEvent(mb, id);
    if (!event && !master) return err(404, "ErrorItemNotFound", "Termin");
    if (r2 === "instances") {
      const from = new Date(c.url.searchParams.get("startDateTime") ?? "");
      const to = new Date(c.url.searchParams.get("endDateTime") ?? "");
      const inst = instancesOf(event!, from, to).map((o) => eventJson(o, c));
      const exc = Object.values(event!._exceptions ?? {}).map((x) => mb.events.get(x as string)).filter((x) => x && new Date(fromGraphTime(x.start)) < to && new Date(fromGraphTime(x.end)) > from).map((x) => eventJson(x!, c));
      return ok({ value: [...inst, ...exc] });
    }
    if (r2 && ["accept", "decline", "tentativelyAccept"].includes(r2) && c.method === "POST") {
      const target = event ?? master!;
      target.responseStatus = { response: r2 === "accept" ? "accepted" : r2 === "decline" ? "declined" : "tentativelyAccepted", time: new Date().toISOString() };
      // Graph: sendResponse ist Standard true – nur ausdrücklich false schickt dem Organisator nichts
      if (c.body?.sendResponse !== false) zaehle("response", [String(target.organizer?.emailAddress?.address ?? "organizer@unknown")], mb.address, String(target.subject ?? ""), `POST ${r2}`);
      return { status: 202 };
    }
    if (r2) return undefined;
    const occ = master && instancesOf(master, fromDayKey(day!), addDays(fromDayKey(day!), 1)).find((o) => o._day === day);
    if (!event && !occ) return err(404, "ErrorItemNotFound", "Vorkommen");
    if (c.method === "GET") return ok(eventJson(event ?? occ!, c));
    if (c.method === "PATCH" || c.method === "DELETE") {
      // If-Match (W/"changeKey") wie Outlook: veraltet → 412
      const ifMatch = c.headers.get("if-match");
      if (ifMatch && ifMatch.replace(/^W\//, "").replace(/"/g, "") !== (event ?? occ!).changeKey) return err(412, "ErrorIrresolvableConflict", "Der Termin wurde zwischenzeitlich geändert");
    }
    if (c.method === "PATCH") {
      if (master) {
        // Vorkommen ändern → Ausnahme
        const exc: Json = { ...structuredClone(occ!), id: mockId("AAMkAD-evt-"), type: "exception", originalStart: fromGraphTime(occ!.start), iCalUId: `${master.iCalUId ?? master.id}-${day}` };
        patchEvent(exc, c.body);
        notifyPatch(mb, { ...exc, isOrganizer: master.isOrganizer }, c.body, master, "PATCH instance");
        mb.events.set(exc.id, exc);
        master._exceptions = { ...(master._exceptions ?? {}), [day!]: exc.id };
        if (master._copies) deliverException(master, exc, day!);
        return ok(eventJson(exc, c));
      }
      // Outlook: eine einmal angelegte Teams-Besprechung bleibt (isOnlineMeeting false wird ignoriert); Antworten bleiben
      const vorher = { attendees: event!.attendees };
      patchEvent(event!, c.body);
      if ("recurrence" in c.body) event!.type = c.body.recurrence ? "seriesMaster" : "singleInstance";
      logEvent(mb, event!);
      notifyPatch(mb, event!, c.body, vorher, "PATCH events");
      if (event!._copies) updateCopies(event!);
      return ok(eventJson(event!, c));
    }
    if (c.method === "DELETE") {
      notify(mb, event ?? master!, "cancel", attendeeMails(event ?? master!), master ? "DELETE instance" : "DELETE events");
      if (master) master._cancelled = [...(master._cancelled ?? []), day!];
      else {
        // Organisator löscht: bei den Eingeladenen abgesagt (wie Exchange)
        for (const ref of (event!._copies ?? []) as { address: string; id: string }[]) {
          const copy = t.mailboxes.get(ref.address)?.events.get(ref.id);
          if (copy) copy.isCancelled = true;
        }
        mb.events.delete(event!.id);
        logEvent(mb, event!, "remove");
        const parent = event!.seriesMasterId && mb.events.get(event!.seriesMasterId);
        if (parent) parent._cancelled = [...(parent._cancelled ?? []), event!._originalDay ?? dayKey(fromGraphTime(event!.start))];
      }
      return noContent;
    }
    return undefined;
  }

  // ------------------------------------------------------------ weitere Kalender (Zeitkalender), Termin-Delta
  const DEFAULT_CALENDAR = "AAMkAD-cal-default";

  function logEvent(mb: MockMailbox, e: Json, type: "upsert" | "remove" = "upsert") {
    (mb.eventLog ??= []).push({ seq: t.seq++, calendar: e._calendarId ?? DEFAULT_CALENDAR, id: e.id, type });
  }

  function newEvent(mb: MockMailbox, body: Json, calendarId?: string): Json {
    const e: Json = { isAllDay: false, attendees: [], location: { displayName: "" }, ...body, id: mockId("AAMkAD-evt-"), type: body.recurrence ? "seriesMaster" : "singleInstance", changeKey: mockId("DwAAAB"), webLink: "https://outlook.office365.com/calendar/item/new", responseStatus: { response: "organizer" }, isCancelled: false, _cancelled: [], organizer: { emailAddress: { address: mb.address } }, ...(calendarId ? { _calendarId: calendarId } : {}) };
    mb.events.set(e.id, e);
    logEvent(mb, e);
    return e;
  }

  async function calendars(c: Ctx, mb: MockMailbox, rest: string[]): Promise<Result | undefined> {
    const cals = (mb.calendars ??= new Map());
    const [id, r1, r2] = rest;
    const json = (x: Json) => ({
      id: x.id,
      name: x.name,
      color: x.color ?? "auto",
      canEdit: true,
      isDefaultCalendar: x.id === DEFAULT_CALENDAR,
      ...(wantsProps(c) && x.singleValueExtendedProperties ? { singleValueExtendedProperties: filterProps(x.singleValueExtendedProperties, c) } : {}),
    });
    if (!id) {
      if (c.method === "GET") return page(c, [{ id: DEFAULT_CALENDAR, name: "Kalender" }, ...cals.values()].map(json));
      if (c.method === "POST") {
        if (!c.body?.name) return err(400, "ErrorInvalidRequest", "name fehlt");
        if ([...cals.values()].some((x) => x.name === c.body.name)) return err(409, "ErrorFolderExists", "Kalender gibt es schon");
        const cal = { id: mockId("AAMkAD-cal-"), name: c.body.name, color: c.body.color, singleValueExtendedProperties: c.body.singleValueExtendedProperties };
        cals.set(cal.id, cal);
        return ok(json(cal), 201);
      }
      return undefined;
    }
    const cal = id === DEFAULT_CALENDAR ? { id, name: "Kalender" } : cals.get(id);
    if (!cal) return err(404, "ErrorItemNotFound", "Kalender");
    if (!r1) {
      if (c.method === "GET") return ok(json(cal));
      if (c.method === "DELETE" && id !== DEFAULT_CALENDAR) {
        cals.delete(id);
        for (const e of [...mb.events.values()]) if (e._calendarId === id) mb.events.delete(e.id);
        return noContent;
      }
      return undefined;
    }
    const inCal = (e: Json) => (id === DEFAULT_CALENDAR ? !e._calendarId : e._calendarId === id);
    if (r1 === "events" && !r2) {
      if (c.method === "GET") return page(c, filterList(c, [...mb.events.values()].filter(inCal)).map((e) => eventJson(e, c)));
      if (c.method === "POST") {
        if (!c.body?.start || !c.body?.end) return err(400, "ErrorInvalidRequest", "start/end fehlen");
        return ok(eventJson(newEvent(mb, c.body, id === DEFAULT_CALENDAR ? undefined : id), c), 201);
      }
      return undefined;
    }
    if (r1 === "calendarView" && /^delta(\(\))?$/.test(r2 ?? "") && c.method === "GET") return eventDelta(c, mb, id, inCal);
    return undefined;
  }

  /** calendarView/delta: erster Abruf = alle Termine im Fenster, danach Änderungen seit dem Token (ohne erweiterte Eigenschaften, wie Graph) */
  function eventDelta(c: Ctx, mb: MockMailbox, calendar: string, inCal: (e: Json) => boolean): Result {
    const token = c.url.searchParams.get("$deltatoken");
    const skip = Number(c.url.searchParams.get("$skiptoken") ?? 0);
    const size = Number(/odata\.maxpagesize=(\d+)/.exec(c.headers.get("prefer") ?? "")?.[1] ?? pageSize);
    const since = token ? Number(token) : 0;
    if (token && (Number.isNaN(since) || since > t.seq)) return err(410, "SyncStateNotFound", "Delta-Token ungültig");
    const from = new Date(c.url.searchParams.get("startDateTime") ?? "");
    const to = new Date(c.url.searchParams.get("endDateTime") ?? "");
    if (!token && (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()))) return err(400, "ErrorInvalidParameter", "startDateTime/endDateTime fehlen");
    const plain = (e: Json) => {
      const { singleValueExtendedProperties, ...rest } = eventJson(e, c);
      void singleValueExtendedProperties;
      return rest;
    };
    let items: Json[];
    if (!token) items = [...mb.events.values()].filter((e) => inCal(e) && new Date(fromGraphTime(e.start)) < to && new Date(fromGraphTime(e.end)) > from).map(plain);
    else {
      const changed = new Map<string, Json>();
      for (const x of mb.eventLog ?? []) {
        if (x.seq <= since || x.calendar !== calendar) continue;
        const e = mb.events.get(x.id);
        changed.set(x.id, e && x.type === "upsert" ? plain(e) : { id: x.id, "@removed": { reason: "deleted" } });
      }
      items = [...changed.values()];
    }
    const pageItems = items.slice(skip, skip + size);
    const base = `${origin}/v1.0${c.url.pathname.replace(/^\/v1\.0/, "")}`;
    if (skip + size < items.length) {
      const q = new URLSearchParams(c.url.search);
      q.set("$skiptoken", String(skip + size));
      return ok({ value: pageItems, "@odata.nextLink": `${base}?${q}` });
    }
    const dq = new URLSearchParams(c.url.search);
    dq.delete("$skiptoken");
    dq.set("$deltatoken", String(t.seq - 1));
    return ok({ value: pageItems, "@odata.deltaLink": `${base}?${dq}` });
  }

  /** Testhilfe: Termin „in Outlook“ ändern/anlegen/löschen (mit neuem changeKey und Delta-Eintrag) */
  function outlookEvent(address: string) {
    const mb = t.mailboxes.get(address.toLowerCase())!;
    const timeCal = () => [...(mb.calendars?.values() ?? [])].find((x) => x.singleValueExtendedProperties?.some((p: Json) => p.value === "time-calendar"));
    return {
      calendar: timeCal,
      events: () => [...mb.events.values()].filter((e) => e._calendarId && e._calendarId === timeCal()?.id),
      edit(id: string, patch: Json) {
        const e = mb.events.get(id)!;
        Object.assign(e, patch);
        e.changeKey = mockId("DwAAAB");
        logEvent(mb, e);
        return e;
      },
      create(body: Json) {
        return newEvent(mb, body, timeCal()!.id);
      },
      remove(id: string) {
        const e = mb.events.get(id)!;
        mb.events.delete(id);
        logEvent(mb, e, "remove");
      },
      deleteCalendar() {
        const cal = timeCal()!;
        mb.calendars!.delete(cal.id);
        for (const e of [...mb.events.values()]) if (e._calendarId === cal.id) mb.events.delete(e.id);
      },
    };
  }

  // ------------------------------------------------------------ Kontakte
  async function contacts(c: Ctx, mb: MockMailbox, rest: string[]): Promise<Result | undefined> {
    const id = rest[1];
    const json = (x: Json) => {
      const out = { ...x };
      if (!wantsProps(c)) delete out.singleValueExtendedProperties;
      else out.singleValueExtendedProperties = filterProps(x.singleValueExtendedProperties, c);
      return out;
    };
    if (!id) {
      // nur der Standardordner „Kontakte“ – Unterordner über /contactFolders
      if (c.method === "GET") return page(c, filterList(c, [...mb.contacts.values()].filter((x) => !x._folder)).map(json));
      if (c.method === "POST") {
        const x = { ...c.body, id: mockId("AAMkAD-con-"), changeKey: mockId("EQAAAB"), createdDateTime: new Date().toISOString() };
        mb.contacts.set(x.id, x);
        return ok(json(x), 201);
      }
    }
    const x = mb.contacts.get(id!);
    if (!x) return err(404, "ErrorItemNotFound", "Kontakt");
    if (c.method === "GET") return ok(json(x));
    if (c.method === "PATCH") {
      const ifMatch = c.headers.get("if-match");
      if (ifMatch && ifMatch.replace(/^W\//, "").replace(/"/g, "") !== x.changeKey) return err(412, "ErrorIrresolvableConflict", "Der Kontakt wurde zwischenzeitlich geändert");
      // fehlt = unverändert, `null` = gelöscht, Listen ersetzt; erweiterte Eigenschaften je ID
      const { singleValueExtendedProperties, ...rest } = c.body as Json;
      // Graph darf den Anzeigenamen beim Ändern anderer Felder aus Vor- und Nachname neu bilden.
      if (!("displayName" in rest) && (x.givenName || x.surname)) x.displayName = [x.givenName, x.surname].filter(Boolean).join(" ");
      Object.assign(x, rest, { changeKey: mockId("EQAAAB") });
      if (singleValueExtendedProperties) x.singleValueExtendedProperties = mergeProps(x.singleValueExtendedProperties, singleValueExtendedProperties);
      return ok(json(x));
    }
    if (c.method === "DELETE") {
      mb.contacts.delete(x.id);
      return noContent;
    }
    return undefined;
  }

  // ------------------------------------------------------------ Teams
  async function teams(c: Ctx, rest: string[]): Promise<Result | undefined> {
    const [id, r1, chId, r3, msgId, r5, replyId, r7] = rest;
    const team = [t.team, ...t.otherTeams].find((x) => x?.id === id);
    if (!team) return err(404, "NotFound", "Team");
    if (!team.members.some((m) => m.userId === c.user)) return err(403, "Forbidden", "Kein Mitglied");
    if (r1 === "members") {
      // Aufnehmen / Rolle ändern wie Graph: nur Besitzer (403 sonst), Mitglied schon drin = 409
      if (c.method === "GET") return ok({ value: team.members });
      const owner = team.members.some((m) => m.userId === c.user && (m.roles as string[] | undefined)?.includes("owner"));
      if (!owner) return err(403, "Forbidden", "Only team owners can change members.");
      const bound = String(c.body?.["user@odata.bind"] ?? "");
      const uid = /users\('([^']+)'\)/.exec(bound)?.[1];
      if (c.method === "POST" && !chId) {
        const u = uid ? t.users.get(uid) : undefined;
        if (!u) return err(404, "NotFound", "User");
        if (team.members.some((m) => m.userId === uid)) return err(409, "Conflict", "Already a member");
        const row = { id: mockId("member-"), userId: uid, displayName: u.displayName, email: u.mail, roles: (c.body?.roles as string[] | undefined) ?? [] };
        team.members.push(row);
        zaehle("team", [u.mail], mailOf(c.user), String(team.displayName ?? ""), "POST teams/members");
        return ok(row, 201);
      }
      if (c.method === "PATCH" && chId) {
        const row = team.members.find((m) => m.id === chId);
        if (!row) return err(404, "NotFound", "Member");
        row.roles = (c.body?.roles as string[] | undefined) ?? [];
        return ok(row);
      }
      return undefined;
    }
    // Standardkanal „Allgemein“/„General“: der zuerst angelegte
    if (r1 === "primaryChannel" && c.method === "GET") {
      const first = [...team.channels.values()][0];
      if (!first) return err(404, "NotFound", "Kanal");
      const { messages, ...out } = first;
      void messages;
      return ok(out);
    }
    if (r1 !== "channels") return undefined;
    if (!chId) {
      if (c.method === "GET") return ok({ value: filterList(c, [...team.channels.values()].map(({ messages, ...ch }) => (void messages, ch))) });
      if (c.method === "POST") {
        const name = String(c.body?.displayName ?? "");
        if (!name || name.length > 50 || /[~#%&*{}+/\\:<>?|'"]/.test(name)) return err(400, "BadRequest", "Ungültiger Kanalname");
        if ([...team.channels.values()].some((x) => x.displayName.toLowerCase() === name.toLowerCase())) return err(400, "NameAlreadyExists", "Channel name already existed");
        const nid = `19:${guid(`new-channel:${name}`).replace(/-/g, "")}@thread.tacv2`;
        const ch = { id: nid, displayName: name, description: c.body.description, membershipType: c.body.membershipType ?? "standard", webUrl: `https://teams.microsoft.com/l/channel/${encodeURIComponent(nid)}`, messages: new Map() };
        team.channels.set(nid, ch);
        // Teams meldet neue Standardkanäle ggf. in der Aktivität – Mail laut Doku nicht belegt; mitgezählt als „channel“
        zaehle("channel", team.members.map((m) => String(m.email ?? mailOf(m.userId as string))), mailOf(c.user), name, "POST teams/channels");
        const { messages, ...out } = ch;
        void messages;
        return ok(out, 201);
      }
    }
    const ch = team.channels.get(chId!);
    if (!ch) return err(404, "NotFound", "Kanal");
    // einzelner Kanal (Teams liefert ihn über die ID, auch solange die Kanalliste ihn noch nicht zeigt)
    if (!r3 && c.method === "GET") {
      const { messages, ...out } = ch;
      void messages;
      return ok(out);
    }
    // Kanal löschen (wie Teams: Standardkanal nie; wiederherstellbar ist hier nicht nachgebildet)
    if (!r3 && c.method === "DELETE") {
      if (ch === [...team.channels.values()][0]) return err(400, "BadRequest", "Der Standardkanal kann nicht gelöscht werden");
      team.channels.delete(ch.id);
      return noContent;
    }
    // Dateiordner des Kanals in der Team-Ablage (wie SharePoint: Ordner mit dem Kanalnamen)
    if (r3 === "filesFolder" && c.method === "GET") {
      const d = t.drives.get(t.groupDrives.get(team.id) ?? "");
      if (!d) return err(404, "NotFound", "Team-Ablage");
      const folder = drivePath(d, d.rootId, encodeURIComponent(String(ch.displayName)), true, c.user)!;
      return ok(driveItemJson(t, d, folder));
    }
    if (r3 !== "messages") return undefined;
    if (c.method === "POST" && (!msgId || rest[5] === "replies") && !rest[7]) zaehle("message", team.members.map((m) => String(m.email ?? mailOf(m.userId as string))), mailOf(c.user), String(ch.displayName ?? ""), "POST channel messages");
    const hosted = hostedValue(c, ch.messages, msgId, rest.slice(5));
    if (hosted) return hosted;
    return messages(c, ch.messages, msgId, r5, replyId, r7, true);
  }

  /** Eingebettetes Bild einer Nachricht (`…/hostedContents/{id}/$value`, auch in Antworten); Inhalt in `_hosted` */
  function hostedValue(c: Ctx, store: Map<string, Json>, msgId: string | undefined, rest: string[]): Result | undefined {
    let [r0, r1, r2, r3, r4] = rest;
    let m = msgId ? store.get(msgId) : undefined;
    if (r0 === "replies") {
      m = r1 ? store.get(r1) : undefined;
      [r0, r1, r2] = [r2, r3, r4];
    }
    if (r0 !== "hostedContents" || r2 !== "$value" || c.method !== "GET") return undefined;
    const data = (m?._hosted as Record<string, string> | undefined)?.[r1 ?? ""];
    return data ? { status: 200, raw: Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)), headers: { "content-type": "image/png" } } : err(404, "NotFound", "Inhalt");
  }

  /**
   * Inhalt einer neuen bzw. bearbeiteten Nachricht wie Teams: Jeder Anhang braucht sein `<attachment id>` im Text (und
   * umgekehrt), sonst 400. Ein Datei-Anhang (`reference`) zeigt nur, wenn `contentUrl` eine Datei ist und `id` die GUID
   * aus deren eTag – sonst lässt Teams ihn still weg (die Nachricht erscheint leer). Eingebettete Bilder kommen als
   * `hostedContents` mit `@microsoft.graph.temporaryId`, im Text `../hostedContents/{temporaryId}/$value`; Teams legt
   * sie ab und schreibt die Adresse um. `path` = Graph-Pfad der Nachricht (ohne /v1.0).
   */
  function messageContent(c: Ctx, path: string): Result | { body: Json; attachments: Json[]; hosted: Record<string, string> } {
    let content = String(c.body?.body?.content ?? "");
    const atts = ((c.body?.attachments ?? []) as Json[]).map((a) => ({ ...a }));
    const tags = [...content.matchAll(/<attachment\s+id="([^"]*)"\s*>\s*<\/attachment>/gi)].map((x) => x[1]!);
    for (const a of atts) if (!a.id || !tags.includes(a.id)) return err(400, "BadRequest", `Attachment with id '${a.id ?? ""}' not found in message body`);
    for (const id of tags) if (!atts.some((a) => a.id === id)) return err(400, "BadRequest", `Attachment with id '${id}' in message body has no attachment`);
    const keep: Json[] = [];
    for (const a of atts) {
      if (a.contentType !== "reference") {
        keep.push(a);
        continue;
      }
      const hit = a.contentUrl ? itemAt(String(a.contentUrl)) : undefined;
      if (hit && !hit.item.folder && canRead(c.user, hit.d, hit.item) && String(a.id).toUpperCase() === itemGuid(hit.item.id)) keep.push(a);
      else content = content.replace(new RegExp(`<attachment\\s+id="${String(a.id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*>\\s*</attachment>`, "gi"), "");
    }
    const hosted: Record<string, string> = {};
    for (const h of (c.body?.hostedContents ?? []) as Json[]) {
      const temp = h["@microsoft.graph.temporaryId"];
      if (!temp || !h.contentBytes || !h.contentType) return err(400, "BadRequest", "hostedContent braucht temporaryId, contentBytes und contentType");
      const ref = `../hostedContents/${temp}/$value`;
      if (!content.includes(ref)) return err(400, "BadRequest", `hostedContent '${temp}' is not referenced in message body`);
      const id = btoa(`id=${mockId("hc-")}`).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
      hosted[id] = h.contentBytes;
      content = content.split(ref).join(`https://graph.microsoft.com/v1.0${path}/hostedContents/${id}/$value`);
    }
    return { body: { contentType: c.body?.body?.contentType ?? "html", content }, attachments: keep, hosted };
  }

  function messages(c: Ctx, store: Map<string, Json>, msgId?: string, r5?: string, replyId?: string, r7?: string, threads = false): Result | undefined {
    const author = t.users.get(c.user)!;
    const create = (replyTo?: string): Result => {
      if (!c.body?.body?.content) return err(400, "BadRequest", "body fehlt");
      // Teams: Millisekunden-Zeitstempel, eindeutig im Chat bzw. Kanal (Beiträge und Antworten teilen sich den Speicher).
      // Vorher Date.now() + Anzahl + Zufall bis 1000: zwei Nachrichten unter 1 s Abstand kollidierten zu etwa 1:1000, die
      // zweite überschrieb die erste (chat-attachments.contract auf land/projects-0155 @92b61e5fd, 28.11.2026)
      let stamp = Date.now();
      while (store.has(String(stamp))) stamp += 1;
      const id = String(stamp);
      const prepared = messageContent(c, `${c.url.pathname.replace(/^\/v1\.0/, "")}/${id}`);
      if ("status" in prepared) return prepared;
      const m = { id, replyToId: replyTo ?? null, messageType: "message", createdDateTime: new Date().toISOString(), lastModifiedDateTime: new Date().toISOString(), lastEditedDateTime: null, deletedDateTime: null, from: { user: { id: author.id, displayName: author.displayName } }, body: prepared.body, attachments: prepared.attachments, reactions: [], webUrl: `https://teams.microsoft.com/l/message/${id}`, etag: id, ...(Object.keys(prepared.hosted).length ? { _hosted: prepared.hosted } : {}) };
      store.set(id, m);
      const { _hosted, ...out } = m as Json;
      void _hosted;
      return ok(out, 201);
    };
    if (!msgId) {
      if (c.method === "POST") return create();
      const top = store;
      const list = [...top.values()].filter((m) => !m.replyToId).sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime));
      const expand = threads && c.url.searchParams.get("$expand") === "replies";
      return page(c, list.map((m) => (expand ? { ...m, replies: [...top.values()].filter((r) => r.replyToId === m.id) } : m)));
    }
    let m = store.get(msgId);
    if (!m) return err(404, "NotFound", "Nachricht");
    if (r5 === "replies") {
      if (!replyId) return c.method === "POST" ? create(m.id) : ok({ value: [...store.values()].filter((r) => r.replyToId === m!.id) });
      m = store.get(replyId);
      if (!m) return err(404, "NotFound", "Antwort");
      r5 = r7;
    }
    if (!r5) {
      if (c.method === "GET") return ok(m);
      if (c.method === "PATCH") {
        if (m.from?.user?.id !== c.user) return err(403, "Forbidden", "Nur eigene Nachrichten");
        if (c.body?.body) {
          const prepared = messageContent(c, c.url.pathname.replace(/^\/v1\.0/, ""));
          if ("status" in prepared) return prepared;
          m.body = prepared.body;
          m.attachments = prepared.attachments;
          if (Object.keys(prepared.hosted).length) m._hosted = { ...(m._hosted ?? {}), ...prepared.hosted };
        }
        m.lastEditedDateTime = new Date().toISOString();
        return noContent;
      }
    }
    if ((r5 === "softDelete" || r5 === "undoSoftDelete") && c.method === "POST") {
      if (m.from?.user?.id !== c.user) return err(403, "Forbidden", "Nur eigene Nachrichten");
      m.deletedDateTime = r5 === "softDelete" ? new Date().toISOString() : null;
      return noContent;
    }
    if ((r5 === "setReaction" || r5 === "unsetReaction") && c.method === "POST") {
      const type = c.body?.reactionType;
      if (r5 === "setReaction") zaehle("reaction", [mailOf(m.from?.user?.id as string)], mailOf(c.user), String(type ?? ""), "POST setReaction");
      if (!type) return err(400, "BadRequest", "reactionType fehlt");
      m.reactions = (m.reactions as Json[]).filter((r) => !(r.reactionType === type && r.user?.user?.id === c.user));
      if (r5 === "setReaction") m.reactions.push({ reactionType: type, createdDateTime: new Date().toISOString(), user: { user: { id: c.user } } });
      return noContent;
    }
    return undefined;
  }

  function chatJson(ch: Json, members = false, who?: string) {
    const { messages, pinned, reads, ...rest } = ch;
    void messages;
    void pinned;
    if (!members) delete rest.members;
    // Gelesen-Stand der angemeldeten Person (Graph liefert `viewpoint` nur delegiert, beim Auflisten mit)
    if (who) rest.viewpoint = { isHidden: false, lastMessageReadDateTime: (reads as Map<string, string> | undefined)?.get(who) ?? "0001-01-01T00:00:00Z" };
    return rest;
  }

  async function chats(c: Ctx, rest: string[]): Promise<Result | undefined> {
    if (t.personal) return err(400, "BadRequest", "Chats sind für persönliche Konten nicht verfügbar");
    const [id, r1, msgId, r3] = rest;
    if (!id) {
      if (c.method !== "POST") return undefined;
      const binds = ((c.body?.members ?? []) as Json[]).map((m) => /users\('([^']+)'\)/.exec(m["user@odata.bind"] ?? "")?.[1]).filter(Boolean) as string[];
      if (binds.length < 2 || !binds.includes(c.user)) return err(400, "BadRequest", "Mitglieder fehlen");
      if (c.body.chatType === "oneOnOne") {
        const existing = [...t.chats.values()].find((x) => x.chatType === "oneOnOne" && binds.every((b) => (x.members as Json[]).some((m) => m.userId === b)));
        if (existing) return ok(chatJson(existing), 201);
      }
      const nid = `19:${mockId("chat")}@thread.v2`;
      const ch = { id: nid, topic: c.body.topic ?? null, chatType: c.body.chatType, createdDateTime: new Date().toISOString(), webUrl: `https://teams.microsoft.com/l/chat/${nid}/0`, members: binds.map((u) => ({ id: mockId("cm"), userId: u, displayName: t.users.get(u)?.displayName, email: t.users.get(u)?.mail })), messages: new Map(), pinned: new Map() };
      t.chats.set(nid, ch);
      return ok(chatJson(ch), 201);
    }
    const ch = t.chats.get(id);
    if (!ch) return err(404, "NotFound", "Chat");
    if (!r1) {
      if (c.method === "PATCH") {
        if (ch.chatType !== "group") return err(400, "BadRequest", "Nur Gruppenchats haben ein Thema");
        ch.topic = c.body.topic;
        return ok(chatJson(ch));
      }
      return ok(chatJson(ch, true));
    }
    if (r1 === "members" && c.method === "GET" && !rest[2]) return page(c, ch.members as Json[]);
    if (r1 === "messages") {
      if (c.method === "POST" && !msgId) zaehle("message", (ch.members as Json[]).map((m) => mailOf(m.userId as string)), mailOf(c.user), String(ch.topic ?? ""), "POST chat messages");
      return hostedValue(c, ch.messages, msgId, rest.slice(3)) ?? messages(c, ch.messages, msgId, r3);
    }
    // Gelesen/ungelesen für eine Person (wie Teams): Stand je Benutzer
    if ((r1 === "markChatReadForUser" || r1 === "markChatUnreadForUser") && c.method === "POST") {
      const uid = c.body?.user?.id as string | undefined;
      if (!uid || !(ch.members as Json[]).some((m) => m.userId === uid)) return err(400, "BadRequest", "user fehlt oder ist kein Mitglied");
      const reads = ((ch as Json).reads ??= new Map<string, string>()) as Map<string, string>;
      if (r1 === "markChatReadForUser") reads.set(uid, new Date().toISOString());
      else reads.set(uid, (c.body.lastMessageReadDateTime as string | undefined) ?? "0001-01-01T00:00:00Z");
      return noContent;
    }
    if (r1 === "pinnedMessages") {
      if (!msgId) {
        if (c.method === "GET") return ok({ value: [...ch.pinned].map(([pid, mid]) => ({ id: pid, message: ch.messages.get(mid) })) });
        if (c.method === "POST") {
          const mid = /messages\/([^/?]+)$/.exec(c.body?.["message@odata.bind"] ?? "")?.[1];
          if (!mid || !ch.messages.has(mid)) return err(400, "BadRequest", "Nachricht");
          const pid = mockId("pin");
          ch.pinned.set(pid, mid);
          return ok({ id: pid }, 201);
        }
      }
      if (c.method === "DELETE") {
        ch.pinned.delete(msgId!);
        return noContent;
      }
    }
    return undefined;
  }

  // ------------------------------------------------------------ Gruppen: Planner, Ablage, OneNote
  async function groups(c: Ctx, groupId: string, rest: string[]): Promise<Result | undefined> {
    if (!t.team || t.team.id !== groupId) return err(404, "Request_ResourceNotFound", "Gruppe");
    const [r0, r1] = rest;
    // Planner wie echt: Pläne einer Gruppe liest nur, wer Mitglied ist (sonst 403)
    if (r0 === "planner" && r1 === "plans") {
      if (!t.team.members.some((m) => m.userId === c.user)) return err(403, "Forbidden", "You do not have the required permissions to access this item.");
      return ok({ value: [...t.plans.values()].filter((p) => p.container.containerId === groupId).map(etagged) });
    }
    if (r0 === "drive") {
      const d = t.drives.get(t.groupDrives.get(groupId)!)!;
      return drive(c, d, rest.slice(1));
    }
    if (r0 === "onenote") return onenote(c, groupId, rest.slice(1));
    return undefined;
  }

  /**
   * ETag wie Planner: eine Aufgabe führt Zähler ihrer Details (Verweise, Checkliste, ob es eine Beschreibung gibt) – ändern
   * sie sich, ändert sich auch der ETag der Aufgabe (reiner Text der Beschreibung bzw. eines Punkts nicht)
   */
  const etagOf = (x: Json) => {
    const d = t.tasks.get(x.id) === x ? t.details.get(x.id) : undefined;
    if (!d) return `W/"v${x._v ?? 1}"`;
    const checklist = Object.values((d.checklist ?? {}) as Record<string, Json | null>).filter(Boolean) as Json[];
    return `W/"v${x._v ?? 1}-${Object.values(d.references ?? {}).filter(Boolean).length}.${checklist.length}.${checklist.filter((c) => !c.isChecked).length}.${d.description ? 1 : 0}"`;
  };
  const etagged = (x: Json) => {
    const out: Json = {};
    for (const [k, v] of Object.entries(x)) if (!k.startsWith("_")) out[k] = v;
    out["@odata.etag"] = etagOf(x);
    return out;
  };

  function ifMatch(c: Ctx, x: Json): Result | null {
    const h = c.headers.get("if-match");
    if (!h) return err(400, "BadRequest", "If-Match fehlt");
    // Zähler der Details im ETag einer Aufgabe (etagOf): Ändern prüft die Fassung der Aufgabe selbst
    // Büro: der volle ETag zählt (Details mit Verweisen/Checkliste geändert → veraltet) und Planner meldet 409 statt 412
    if (buero && h !== "*" && h !== etagOf(x)) return err(409, "Conflict", "The attempted changes conflicted with already accepted changes. Please re-fetch the changes and reapply.");
    if (h !== "*" && h.replace(/-[\d.]+"$/, '"') !== `W/"v${x._v ?? 1}"`) return err(412, "PreconditionFailed", "The If-Match header value does not match");
    return null;
  }

  function changed(c: Ctx, x: Json): Result {
    x._v = (x._v ?? 1) + 1;
    return /return=representation/.test(c.headers.get("prefer") ?? "") ? ok(etagged(x)) : noContent;
  }

  async function planner(c: Ctx, rest: string[]): Promise<Result | undefined> {
    if (t.personal) return err(403, "Forbidden", "Planner ist für persönliche Konten nicht verfügbar");
    const [kind, id, sub] = rest;
    // wie echt: Pläne der Firmengruppe nur für Mitglieder (lesen und schreiben)
    const planOf = (): string | undefined =>
      kind === "plans" ? (id ?? undefined) : kind === "buckets" ? (id ? t.buckets.get(id)?.planId : c.body?.planId) : kind === "tasks" ? (id ? t.tasks.get(id)?.planId : c.body?.planId) : undefined;
    const group = (planOf() && t.plans.get(planOf()!)?.container.containerId) || (kind === "plans" && !id ? /groups\/([^/]+)$/.exec(c.body?.container?.url ?? "")?.[1] : undefined);
    if (group && t.team && group === t.team.id && !t.team.members.some((m) => m.userId === c.user)) return err(403, "Forbidden", "You do not have the required permissions to access this item.");
    if (kind === "plans") {
      if (!id && c.method === "POST") {
        const groupId = /groups\/([^/]+)$/.exec(c.body?.container?.url ?? "")?.[1];
        if (!groupId || !c.body.title) return err(400, "BadRequest", "container/title fehlen");
        const p = { id: mockId("plan-"), title: c.body.title, container: { url: c.body.container.url, containerId: groupId, type: "group" }, _v: 1 };
        t.plans.set(p.id, p);
        return ok(etagged(p), 201);
      }
      const p = t.plans.get(id!);
      if (!p) return err(404, "NotFound", "Plan");
      if (sub === "buckets") return ok({ value: [...t.buckets.values()].filter((b) => b.planId === p.id && listed(b)).map(etagged) });
      if (sub === "tasks") return ok({ value: [...t.tasks.values()].filter((x) => x.planId === p.id && listed(x)).map(etagged) });
      if (c.method === "GET") return ok(etagged(p));
      if (c.method === "PATCH") {
        const bad = ifMatch(c, p);
        if (bad) return bad;
        Object.assign(p, c.body);
        return changed(c, p);
      }
      // Plan löschen (wie Planner: mit seinen Buckets und Aufgaben, kein Papierkorb)
      if (c.method === "DELETE") {
        const bad = ifMatch(c, p);
        if (bad) return bad;
        t.plans.delete(p.id);
        for (const [k, b] of t.buckets) if (b.planId === p.id) t.buckets.delete(k);
        for (const [k, x] of t.tasks) if (x.planId === p.id) t.tasks.delete(k);
        return noContent;
      }
    }
    // wie Planner: `<vorher> <nachher>!` mit vorher ≥ nachher lehnt der Dienst mit 400 ab (Protokoll 30.11.2026)
    if ((kind === "buckets" || kind === "tasks") && (c.method === "POST" || c.method === "PATCH") && hintReversed(c.body?.orderHint)) return err(400, "", "The request is invalid:\nSpecified order hint is in an invalid format: Previous order hint is greater than the next order hint.");
    if (kind === "buckets") {
      if (!id && c.method === "POST") {
        if (!c.body?.planId || !t.plans.has(c.body.planId) || !c.body.name) return err(400, "BadRequest", "planId/name fehlen");
        const b = { id: mockId("bkt-"), name: c.body.name, planId: c.body.planId, orderHint: resolveHint(c.body.orderHint), _v: 1 };
        t.buckets.set(b.id, b);
        if (lag) lagging.add(b.id);
        return ok(etagged(b), 201);
      }
      const b = t.buckets.get(id!);
      if (!b) return err(404, "NotFound", "Bucket");
      if (c.method === "GET") return ok(etagged(b));
      const bad = c.method === "PATCH" || c.method === "DELETE" ? ifMatch(c, b) : null;
      if (bad) return bad;
      if (c.method === "PATCH") {
        Object.assign(b, c.body, c.body.orderHint ? { orderHint: resolveHint(c.body.orderHint) } : {});
        return changed(c, b);
      }
      if (c.method === "DELETE") {
        t.buckets.delete(b.id);
        for (const [k, x] of t.tasks) if (x.bucketId === b.id) {
          t.tasks.delete(k);
          t.details.delete(k);
        }
        return noContent;
      }
    }
    if (kind === "tasks") {
      if (!id && c.method === "POST") {
        if (!c.body?.planId || !t.plans.has(c.body.planId) || !c.body.title) return err(400, "BadRequest", "planId/title fehlen");
        const x: Json = { percentComplete: 0, priority: 5, assignments: {}, appliedCategories: {}, dueDateTime: null, ...c.body, id: mockId("tsk-"), createdDateTime: new Date().toISOString(), createdBy: { user: { id: c.user } }, orderHint: resolveHint(c.body.orderHint), _v: 1 };
        x.bucketId ??= [...t.buckets.values()].find((b) => b.planId === x.planId)?.id;
        cleanNulls(x.assignments);
        // Planner mailt jedem Zuständigen außer dem, der zuweist
        zaehle("assign", Object.keys(x.assignments ?? {}).map((uid) => mailOf(uid)), mailOf(c.user), String(x.title ?? ""), "POST planner/tasks");
        t.tasks.set(x.id, x);
        t.details.set(x.id, { id: x.id, description: "", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
        if (lag) lagging.add(x.id);
        return ok(etagged(x), 201);
      }
      const x = t.tasks.get(id!);
      if (!x) return err(404, "NotFound", "Aufgabe");
      if (sub === "details") {
        const d = t.details.get(x.id)!;
        if (c.method === "GET") return ok(etagged(d));
        if (c.method === "PATCH") {
          const bad = ifMatch(c, d);
          if (bad) return bad;
          if ("description" in c.body) d.description = c.body.description;
          if (c.body.previewType) d.previewType = c.body.previewType;
          for (const [k, v] of Object.entries(c.body.checklist ?? {})) {
            if (v === null) delete d.checklist[k];
            else d.checklist[k] = { ...(d.checklist[k] ?? {}), ...(v as Json) };
          }
          // Verweise wie Planner: Schlüssel = Adresse mit %xx für % . : @ # (sonst 400), neue mit @odata.type,
          // höchstens 10 je Aufgabe (403 wie die Planner-Grenzen), null entfernt
          const refs = (c.body.references ?? {}) as Record<string, Json | null>;
          for (const [k, v] of Object.entries(refs)) {
            if (/[.:@#]/.test(k) || /%(?![0-9A-Fa-f]{2})/.test(k)) return err(400, "BadRequest", `Schema validation failed: invalid property name ${k}`);
            let url = "";
            try {
              url = decodeURIComponent(k);
            } catch {
              return err(400, "BadRequest", "invalid reference key");
            }
            if (!/^https?:\/\//i.test(url)) return err(400, "BadRequest", "reference key must be an absolute URL");
            if (v && !d.references[k] && v["@odata.type"] !== "#microsoft.graph.plannerExternalReference") return err(400, "BadRequest", "@odata.type required for new references");
          }
          const next = { ...d.references };
          for (const [k, v] of Object.entries(refs)) {
            if (v === null) delete next[k];
            else {
              const { "@odata.type": _type, ...rest } = v;
              void _type;
              next[k] = { alias: null, type: "Other", previewPriority: " !", ...(next[k] ?? {}), ...rest, lastModifiedBy: { user: { id: c.user } }, lastModifiedDateTime: new Date().toISOString() };
            }
          }
          if (Object.keys(next).length > 10) return err(403, "Forbidden", "MaximumReferencesOnTask");
          d.references = next;
          return changed(c, d);
        }
      }
      if (sub) return undefined;
      if (c.method === "GET") return ok(etagged(x));
      const bad = c.method === "PATCH" || c.method === "DELETE" ? ifMatch(c, x) : null;
      if (bad) return bad;
      if (c.method === "PATCH") {
        const { assignments, appliedCategories, orderHint, ...restBody } = c.body as Json;
        Object.assign(x, restBody);
        if (assignments) {
          const neu = Object.entries(assignments as Json).filter(([uid, v]) => v && !(uid in (x.assignments ?? {}))).map(([uid]) => mailOf(uid));
          zaehle("assign", neu, mailOf(c.user), String(x.title ?? ""), "PATCH planner/tasks");
          x.assignments = { ...x.assignments, ...assignments };
          cleanNulls(x.assignments);
        }
        if (appliedCategories) x.appliedCategories = { ...x.appliedCategories, ...appliedCategories };
        if (orderHint) x.orderHint = resolveHint(orderHint);
        if (restBody.percentComplete === 100) x.completedDateTime ??= new Date().toISOString();
        if (restBody.percentComplete !== undefined && restBody.percentComplete < 100) x.completedDateTime = null;
        return changed(c, x);
      }
      if (c.method === "DELETE") {
        t.tasks.delete(x.id);
        t.details.delete(x.id);
        return noContent;
      }
    }
    return undefined;
  }

  // ------------------------------------------------------------ To Do
  async function todo(c: Ctx, user: string, rest: string[]): Promise<Result | undefined> {
    const store = t.todo.get(user) ?? { lists: new Map() };
    t.todo.set(user, store);
    const [r0, listId, r2, taskId, r4, itemId] = rest;
    if (r0 !== "lists") return undefined;
    if (!listId) {
      if (c.method === "GET") return page(c, [...store.lists.values()].map(({ tasks, ...l }) => (void tasks, l)));
      if (c.method === "POST") {
        if (!c.body?.displayName) return err(400, "invalidRequest", "displayName fehlt");
        const l = { id: mockId("AAMk-list-"), displayName: c.body.displayName, wellknownListName: "none", tasks: new Map<string, Json>() };
        store.lists.set(l.id, l);
        const { tasks, ...out } = l;
        void tasks;
        return ok(out, 201);
      }
    }
    const list = store.lists.get(listId!);
    if (!list) return err(404, "ErrorItemNotFound", "Liste");
    if (!r2) {
      if (c.method === "PATCH") {
        list.displayName = c.body.displayName ?? list.displayName;
        return ok({ id: list.id, displayName: list.displayName });
      }
      return ok({ id: list.id, displayName: list.displayName });
    }
    if (r2 !== "tasks") return undefined;
    const expand = c.url.searchParams.get("$expand") ?? "";
    // wie To Do: Dateien nie im Aufgabenobjekt (nur `hasAttachments`), Checkliste und Links nur erweitert
    const view = (x: Json) => {
      const { checklistItems, linkedResources = [], _attachments, ...r } = x;
      return { ...r, hasAttachments: ((_attachments as Json[] | undefined) ?? []).length > 0, ...(expand.includes("checklistItems") ? { checklistItems } : {}), ...(expand.includes("linkedResources") ? { linkedResources } : {}) };
    };
    if (!taskId) {
      if (c.method === "GET") return page(c, [...list.tasks.values()].filter(listed).map(view));
      if (c.method === "POST") {
        if (!c.body?.title) return err(400, "invalidRequest", "title fehlt");
        const x = { status: "notStarted", importance: "normal", isReminderOn: false, ...c.body, id: mockId("AAMk-todo-"), createdDateTime: new Date().toISOString(), checklistItems: [], linkedResources: [], _attachments: [], "@odata.etag": 'W/"v1"' };
        list.tasks.set(x.id, x);
        if (lag) lagging.add(x.id);
        return ok(view(x), 201);
      }
    }
    const x = list.tasks.get(taskId!);
    if (!x) return err(404, "ErrorItemNotFound", "Aufgabe");
    x._attachments ??= [];
    x.linkedResources ??= [];
    if (!r4) {
      if (c.method === "GET") return ok(view(x));
      if (c.method === "PATCH") {
        Object.assign(x, c.body);
        if (c.body.status === "completed") x.completedDateTime = { dateTime: new Date().toISOString().replace("Z", ""), timeZone: "UTC" };
        return ok(view(x));
      }
      if (c.method === "DELETE") {
        list.tasks.delete(x.id);
        return noContent;
      }
    }
    if (r4 === "attachments") {
      // To Do: unter 3 MB direkt, sonst Upload-Sitzung; höchstens 25 MB; Liste ohne contentBytes
      const atts = x._attachments as Json[];
      const meta = ({ _content, ...a }: Json) => (void _content, { "@odata.type": "#microsoft.graph.taskFileAttachment", ...a });
      if (itemId === "createUploadSession" && c.method === "POST") {
        const info = c.body?.attachmentInfo ?? {};
        if (info.attachmentType !== "file" || !info.name || !(Number(info.size) > 0)) return err(400, "invalidRequest", "attachmentInfo");
        if (Number(info.size) > 25 * 1024 * 1024) return err(400, "invalidRequest", "Attachment size exceeds the limit");
        const id = mockId("upl-");
        uploads.set(id, { todo: x, name: info.name, contentType: info.contentType ?? "application/octet-stream", size: Number(info.size), data: new Uint8Array(Number(info.size)), got: 0 });
        return ok({ uploadUrl: `${origin}/mock-upload/${id}`, expirationDateTime: new Date(Date.now() + 3600_000).toISOString(), nextExpectedRanges: ["0-"] }, 200);
      }
      if (!itemId) {
        if (c.method === "GET") return page(c, atts.map(meta));
        if (c.method === "POST") {
          if (c.body?.["@odata.type"] !== "#microsoft.graph.taskFileAttachment" || !c.body.name || typeof c.body.contentBytes !== "string") return err(400, "invalidRequest", "taskFileAttachment");
          const b64 = c.body.contentBytes as string;
          const size = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
          if (size >= 3 * 1024 * 1024) return err(413, "RequestBodyTooLarge", "Use an upload session for attachments of 3 MB or more");
          const a = { id: mockId("AAMkAD-tatt-"), name: c.body.name, contentType: c.body.contentType ?? "application/octet-stream", size, lastModifiedDateTime: new Date().toISOString(), _content: c.body.contentBytes };
          atts.push(a);
          return ok(meta(a), 201);
        }
      }
      const a = atts.find((y) => y.id === itemId);
      if (!a) return err(404, "ErrorItemNotFound", "Anhang");
      if (rest[6] === "$value" && c.method === "GET") return { status: 200, raw: Uint8Array.from(atob(a._content), (ch) => ch.charCodeAt(0)), headers: { "content-type": a.contentType } };
      if (c.method === "GET") return ok({ ...meta(a), contentBytes: a._content });
      if (c.method === "DELETE") {
        x._attachments = atts.filter((y) => y !== a);
        return noContent;
      }
    }
    if (r4 === "linkedResources") {
      const links = x.linkedResources as Json[];
      if (!itemId) {
        if (c.method === "GET") return page(c, links);
        if (c.method === "POST") {
          if (!c.body?.webUrl && !c.body?.externalId) return err(400, "invalidRequest", "webUrl fehlt");
          const l = { id: mockId("lr-"), webUrl: c.body.webUrl ?? null, displayName: c.body.displayName ?? null, applicationName: c.body.applicationName ?? null, externalId: c.body.externalId ?? null };
          links.push(l);
          return ok(l, 201);
        }
      }
      const l = links.find((y) => y.id === itemId);
      if (!l) return err(404, "ErrorItemNotFound", "Link");
      if (c.method === "GET") return ok(l);
      if (c.method === "DELETE") {
        x.linkedResources = links.filter((y) => y !== l);
        return noContent;
      }
    }
    if (r4 === "checklistItems") {
      const items = x.checklistItems as Json[];
      if (!itemId && c.method === "POST") {
        const it = { id: mockId("chk-"), displayName: c.body.displayName, isChecked: !!c.body.isChecked };
        items.push(it);
        return ok(it, 201);
      }
      // List checklistItems (Graph v1.0)
      if (!itemId && c.method === "GET") return ok({ value: items });
      const it = items.find((i) => i.id === itemId);
      if (!it) return err(404, "ErrorItemNotFound", "Eintrag");
      if (c.method === "PATCH") return ok(Object.assign(it, c.body));
      if (c.method === "DELETE") {
        x.checklistItems = items.filter((i) => i !== it);
        return noContent;
      }
    }
    return undefined;
  }

  // ------------------------------------------------------------ OneNote
  async function onenote(c: Ctx, owner: string, rest: string[]): Promise<Result | undefined> {
    const store: OneNoteStore = t.onenote.get(owner) ?? { notebooks: new Map(), sections: new Map(), pages: new Map() };
    t.onenote.set(owner, store);
    const [r0, id, r2] = rest;
    const sectionsOf = (nb: string) => [...store.sections.values()].filter((s) => s._notebook === nb).map(clean);
    if (r0 === "notebooks") {
      if (!id) {
        if (c.method === "GET") {
          const expand = c.url.searchParams.get("$expand")?.startsWith("sections");
          return page(c, filterList(c, [...store.notebooks.values()]).map((nb) => (expand ? { ...nb, sections: sectionsOf(nb.id) } : nb)));
        }
        if (c.method === "POST") {
          const name = c.body?.displayName;
          if (!name || /[?*\\/:<>|&#'%~]/.test(name)) return err(400, "20117", "Ungültiger Notizbuchname");
          if ([...store.notebooks.values()].some((nb) => nb.displayName.toLowerCase() === name.toLowerCase())) return err(409, "20117", "An item with this name already exists in this location.");
          const nid = `1-${guid(`nb-new:${owner}:${name}`)}`;
          const nb = { id: nid, displayName: name, links: { oneNoteWebUrl: { href: `https://onenote.mock/nb/${nid}` }, oneNoteClientUrl: { href: `onenote:https://onenote.mock/nb/${nid}` } } };
          store.notebooks.set(nid, nb);
          return ok(nb, 201);
        }
      }
      if (r2 === "sections" && c.method === "POST") {
        if (!store.notebooks.has(id!)) return err(404, "20102", "Notizbuch");
        const sid = `1-${guid(`sec-new:${id}:${c.body?.displayName}`)}`;
        const sec = { id: sid, displayName: c.body.displayName, _notebook: id, links: { oneNoteWebUrl: { href: `https://onenote.mock/sec/${sid}` } } };
        store.sections.set(sid, sec);
        return ok(clean(sec), 201);
      }
      return undefined;
    }
    if (r0 === "sections" && r2 === "pages") {
      const sec = store.sections.get(id!);
      if (!sec) return err(404, "20102", "Abschnitt");
      if (c.method === "GET") return page(c, [...store.pages.values()].filter((p) => p._section === id).map(clean));
      if (c.method === "POST") {
        const ct = c.headers.get("content-type") ?? "";
        let html = c.text;
        // multipart/form-data (Bilder, Dateien): „Presentation“ = HTML, übrige Teile = Ressourcen (`name:teil`)
        if (ct.includes("multipart/form-data")) {
          const parts = multipartParts(c.bytes, /boundary=([^;]+)/.exec(ct)?.[1] ?? "");
          const pres = parts.find((x) => x.name === "Presentation");
          if (!pres || !/text\/html/.test(pres.type)) return err(400, "20110", "Presentation-Teil fehlt");
          html = new TextDecoder().decode(pres.data);
          const res = (store.resources ??= new Map());
          for (const part of parts) {
            if (part.name === "Presentation") continue;
            const rid = `0-${mockId("res")}!1-${id}`;
            res.set(rid, { mime: part.type, b64: bytesB64(part.data) });
            html = html.split(`name:${part.name}`).join(resourceUrl(owner, rid));
          }
          if (/name:[\w-]+/.test(html)) return err(400, "20111", "Teil fehlt");
        } else if (!ct.includes("text/html")) return err(415, "20110", "HTML erwartet");
        const title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? "";
        const pid = `1-${mockId("pg")}!1-${id}`;
        const pg = { id: pid, title, createdDateTime: new Date().toISOString(), lastModifiedDateTime: new Date().toISOString(), order: 0, _section: id, _html: outputHtml(html), links: { oneNoteWebUrl: { href: `https://onenote.mock/pg/${pid}` } } };
        store.pages.set(pid, pg);
        return ok(clean(pg), 201);
      }
    }
    if (r0 === "pages" && r2 === "content") {
      const pg = store.pages.get(id!);
      if (!pg) return err(404, "20102", "Seite");
      // mit Freihand (includeInkML=true): multipart/related wie Graph, sonst HTML
      if (pg._inkml && c.url.searchParams.get("includeInkML") === "true") {
        const b = "MockInkBoundary";
        return { status: 200, raw: `--${b}\r\nContent-Type: text/html\r\n\r\n${pg._html}\r\n--${b}\r\nContent-Type: application/inkml+xml\r\n\r\n${pg._inkml}\r\n--${b}--\r\n`, headers: { "content-type": `multipart/related; boundary=${b}` } };
      }
      return { status: 200, raw: pg._html, headers: { "content-type": "text/html" } };
    }
    // Bild bzw. Datei einer Seite (nur mit Token, wie jede Anfrage an den Mock)
    if (r0 === "resources" && (r2 === "$value" || r2 === "content") && c.method === "GET") {
      const r = store.resources?.get(id!);
      return r ? { status: 200, raw: Uint8Array.from(atob(r.b64), (ch) => ch.charCodeAt(0)), headers: { "content-type": r.mime } } : err(404, "20102", "Ressource");
    }
    return undefined;
  }

  /** Adresse einer Ressource, wie Graph sie ins Seiten-HTML schreibt */
  function resourceUrl(owner: string, rid: string) {
    const who = owner.startsWith("user:") ? `users('${owner.slice(5)}')` : `groups/${owner}`;
    return `${origin}/v1.0/${who}/onenote/resources/${rid}/$value`;
  }

  /** Eingabe-HTML → Ausgabe wie OneNote: Bilder mit data-fullres-src und Typ, Dateien mit Typ */
  function outputHtml(html: string): string {
    return html.replace(/<img\b([^>]*?)src="([^"]+\/onenote\/resources\/[^"]+)"([^>]*)\/?>/gi, (_m, a: string, src: string, b: string) => `<img${a}src="${src}" data-src-type="image/png" data-fullres-src="${src}" data-fullres-src-type="image/png"${b.replace(/\/$/, "")} />`);
  }

  /** Ressource direkt anlegen (Test-Hilfe `$bergwork-onenote`) */
  function putResource(owner: string, mime: string, b64: string): string {
    const store = t.onenote.get(owner)!;
    const rid = `0-${mockId("res")}!1-mock`;
    (store.resources ??= new Map()).set(rid, { mime, b64 });
    return resourceUrl(owner, rid);
  }

  const clean = (x: Json) => Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith("_")));

  // ------------------------------------------------------------ SharePoint / OneDrive
  /**
   * Microsoft Search (`POST /search/query`, nur driveItem): Dateinamen (`filename:"…"`, auch mit OR) bzw. Wörter im Namen,
   * über alle Bibliotheken des Mandanten außer fremden OneDrives; Bibliotheken in `unindexed` fehlen (Index hinkt nach)
   */
  async function searchQuery(c: Ctx): Promise<Result> {
    if (t.personal) return err(400, "BadRequest", "Microsoft Search ist für persönliche Konten nicht verfügbar");
    const req = (c.body?.requests ?? [])[0] as { entityTypes?: string[]; query?: { queryString?: string }; from?: number; size?: number } | undefined;
    if (!req?.entityTypes?.includes("driveItem")) return err(400, "BadRequest", "entityTypes");
    const q = req.query?.queryString ?? "";
    const names = [...q.matchAll(/filename:"?([^"\s)]+)"?/gi)].map((m) => m[1]!.toLowerCase());
    const words = names.length ? [] : q.split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());
    const hits: Json[] = [];
    for (const d of t.drives.values()) {
      const owner = [...t.userDrives].find(([, id]) => id === d.id)?.[0];
      if ((owner && owner !== c.user) || t.unindexed?.has(d.id)) continue;
      for (const item of d.items.values()) {
        if (item.folder || !item.parentId) continue;
        const n = item.name.toLowerCase();
        if (names.length ? !names.includes(n) : !words.every((w) => n.includes(w))) continue;
        hits.push({ hitId: item.id, rank: hits.length + 1, summary: "", resource: { "@odata.type": "#microsoft.graph.driveItem", ...driveItemJson(t, d, item) } });
      }
    }
    const from = req.from ?? 0;
    const size = req.size ?? 25;
    return ok({ value: [{ searchTerms: names.length ? names : words, hitsContainers: [{ hits: hits.slice(from, from + size), total: hits.length, moreResultsAvailable: hits.length > from + size }] }] });
  }

  /**
   * Jede Dokumentbibliothek liegt in SharePoint in einer Site, die über `host:/sites/<Name>` auffindbar ist. Bibliotheken
   * des Mocks ohne eingetragene Site (Team-Ablage, später angelegte) bekommen sie hier aus ihrer Adresse.
   */
  /** angelegte Listen bzw. Bibliotheken (#344: Datenbibliothek, versteckt) */
  const listeAngelegt: { name: string; hidden: boolean }[] = [];
  function siteOfDrives(host: string, path: string) {
    const base = decodeURIComponent(`https://${host}${path}`).toLowerCase();
    const drives = [...t.drives.values()].filter((d) => decodeURIComponent(d.webUrl).toLowerCase().startsWith(`${base}/`));
    if (!drives.length) return undefined;
    const site = { id: `${host},${guid(`site:${base}`)},${guid(`web:${base}`)}`, webUrl: `https://${host}${path}`, drives: drives.map((d) => d.id) };
    t.sites.set(`${host}:${path}`, site);
    return site;
  }

  async function sites(c: Ctx, rest: string[]): Promise<Result | undefined> {
    if (t.personal) return err(403, "accessDenied", "SharePoint ist für persönliche Konten nicht verfügbar");
    const raw = c.url.pathname.replace(/^\/v1\.0\/sites\//, "");
    const m = /^([^:/]+):(\/[^:]+?)(?::)?$/.exec(decodeURIComponent(raw));
    if (m) {
      const key = `${m[1]}:${m[2]}`.replace(/\/+$/, "");
      const site = t.sites.get(key) ?? [...t.sites.entries()].find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1] ?? siteOfDrives(m[1]!, m[2]!.replace(/\/+$/, ""));
      if (!site) return err(404, "itemNotFound", "Site");
      // Site einer privaten Gruppe (Team-Ablage): nur für Mitglieder, sonst 403 wie SharePoint
      const readable = site.drives.map((id) => t.drives.get(id)).some((d) => d && canRead(c.user, d, d.items.get(d.rootId)!));
      return readable ? ok({ id: site.id, webUrl: site.webUrl }) : err(403, "accessDenied", "Access denied");
    }
    const site = [...t.sites.values()].find((s) => s.id === rest[0]);
    if (!site) return err(404, "itemNotFound", "Site");
    // Bibliotheken der Site: eingetragene und später angelegte (Adresse unter der Site, z. B. „berg:work-Daten“, #344)
    const base = decodeURIComponent(site.webUrl).toLowerCase().replace(/\/+$/, "");
    const libs = () => [...new Set([...site.drives, ...[...t.drives.values()].filter((d) => decodeURIComponent(d.webUrl).toLowerCase().startsWith(`${base}/`)).map((d) => d.id)])].map((id) => t.drives.get(id)!).filter(Boolean);
    if (!rest[1] && c.method === "GET") return ok({ id: site.id, webUrl: site.webUrl });
    const hidden = (d: MockDrive) => !!(d as MockDrive & { hidden?: boolean }).hidden;
    const listId = (d: MockDrive) => guid(`list:${d.id}`);
    // versteckte Bibliotheken (`list.hidden`) stehen nicht unter `drives`, nur unter den Listen der Site
    if (rest[1] === "drives") return ok({ value: libs().filter((d) => !hidden(d)).map((d) => ({ id: d.id, name: d.name, webUrl: d.webUrl })) });
    if (rest[1] === "lists" && c.method === "GET" && !rest[2]) return ok({ value: libs().map((d) => ({ id: listId(d), displayName: d.name, name: d.name.replace(/[^A-Za-z0-9-]/g, ""), list: { template: "documentLibrary", hidden: hidden(d) } })) });
    if (rest[1] === "lists" && rest[2] && rest[3] === "drive" && c.method === "GET") {
      const d = libs().find((x) => listId(x) === rest[2]);
      return d ? ok({ id: d.id, name: d.name, webUrl: d.webUrl, driveType: "documentLibrary" }) : err(404, "itemNotFound", "Liste");
    }
    // Liste bzw. Bibliothek anlegen (#344): Sites.Manage.All nötig (delegiert)
    if (rest[1] === "lists" && c.method === "POST" && !rest[2]) {
      if (!scopesNow().includes("Sites.Manage.All")) return err(403, "accessDenied", "Sites.Manage.All fehlt");
      const name = String((c.body as { displayName?: unknown } | undefined)?.displayName ?? "");
      if (!name) return err(400, "invalidRequest", "displayName");
      if (libs().some((d) => d.name.toLowerCase() === name.toLowerCase())) return err(409, "nameAlreadyExists", "Liste");
      const isHidden = !!(c.body as { list?: { hidden?: unknown } } | undefined)?.list?.hidden;
      const d = newDrive(t, name, `${site.webUrl}/${encodeURIComponent(name.replace(/[^A-Za-z0-9-]/g, ""))}`);
      if (isHidden) (d as MockDrive & { hidden?: boolean }).hidden = true;
      site.drives.push(d.id);
      listeAngelegt.push({ name, hidden: isHidden });
      return ok({ id: listId(d), displayName: name, webUrl: d.webUrl, list: { template: "documentLibrary", hidden: isHidden } }, 201);
    }
    return undefined;
  }

  const withoutPath = (x: Json): Json => (x.parentReference?.path ? { ...x, parentReference: { driveId: x.parentReference.driveId, id: x.parentReference.id } } : x);
  /** Delta-Stände je Laufwerk: Token → Fingerabdruck aller Elemente (erkennt auch Änderungen, die Tests direkt machen) */
  const driveSnaps = new Map<string, Map<string, string>[]>();
  const itemSig = (x: MockDriveItem) => `${x.version}|${x.name}|${x.parentId}|${x.lastModifiedDateTime}|${x.content?.length ?? 0}`;

  /**
   * /drives/{id}/root/delta wie OneDrive/SharePoint: ohne Token alle Elemente, `?token=latest` nur den aktuellen Stand
   * (leer), mit `$deltatoken` die seitdem geänderten bzw. gelöschten (`deleted`, nur ID)
   */
  function driveDelta(c: Ctx, d: MockDrive): Result {
    const snaps = driveSnaps.get(d.id) ?? [];
    driveSnaps.set(d.id, snaps);
    const token = c.url.searchParams.get("$deltatoken") ?? c.url.searchParams.get("token");
    const now = new Map([...d.items.values()].map((x) => [x.id, itemSig(x)]));
    let value: Json[];
    if (token === "latest") value = [];
    else if (token === null) value = [...d.items.values()].map((x) => withoutPath(driveItemJson(t, d, x)));
    else {
      const before = snaps[Number(token)];
      if (!before) return err(410, "resyncRequired", "Delta-Token ungültig");
      value = [];
      // wie OneDrive for Business/SharePoint: Delta liefert `parentReference.path` nicht (Elemente über die ID verfolgen)
      for (const x of d.items.values()) if (before.get(x.id) !== now.get(x.id)) value.push(withoutPath(driveItemJson(t, d, x)));
      for (const id of before.keys()) if (!now.has(id)) value.push({ id, deleted: { state: "deleted" }, parentReference: { driveId: d.id } });
    }
    // unveränderter Stand: dasselbe Zeichen wie zuletzt (sonst wüchse der Mock je Puls um einen Fingerabdruck aller
    // Elemente und überdeckte Speichermessungen der App, graph/heap-331.test.ts, tests/heap-takte.spec.ts)
    const last = snaps.at(-1);
    const same = !!last && last.size === now.size && [...now].every(([id, sig]) => last.get(id) === sig);
    if (!same) snaps.push(now);
    const base = `${origin}/v1.0${c.url.pathname.replace(/^\/v1\.0/, "")}`;
    const q = new URLSearchParams(c.url.search);
    q.delete("token");
    q.set("$deltatoken", String(snaps.length - 1));
    return ok({ value, "@odata.deltaLink": `${base}?${q}` });
  }

  /** /drives/{id}/… bzw. /me/drive/… (ab „root“, „items“) */
  async function drive(c: Ctx, d: MockDrive, rest: string[]): Promise<Result | undefined> {
    const raw = decodeURIComponent(c.url.pathname);
    // Adressierung über Pfad: …/root:/a/b[:/content|:/children] bzw. …/items/{id}:/a/b[:…]
    const pathMatch = /\/(root|items\/[^/:]+):(\/[^:]*)?(?::\/?(.*))?$/.exec(raw);
    if (pathMatch) {
      const from = pathMatch[1] === "root" ? d.items.get(d.rootId)! : d.items.get(pathMatch[1]!.slice(6));
      if (!from) return err(404, "itemNotFound", "Element");
      return driveAddress(c, d, from, `${pathMatch[2] ?? ""}${pathMatch[3] !== undefined ? `:/${pathMatch[3]}` : ""}`);
    }
    const [r0, id, r2] = rest;
    if (r0 === "root" && /^delta(\(\))?$/.test(id ?? "") && c.method === "GET") return driveDelta(c, d);
    if (r0 === "root") return itemOps(c, d, d.items.get(d.rootId)!, id);
    if (r0 === "items" && id) {
      const item = d.items.get(id);
      if (!item) return err(404, "itemNotFound", "Element");
      if (r2 === "versions") return versionOps(c, d, item, rest[3], rest[4]);
      return itemOps(c, d, item, r2);
    }
    if (!r0) {
      const group = [...t.groupDrives].find(([, id]) => id === d.id)?.[0];
      const user = [...t.userDrives].find(([, id]) => id === d.id)?.[0];
      const owner = group ? { group: { id: group, displayName: t.team?.id === group ? t.team.displayName : "Gruppe" } } : user ? { user: { id: user, displayName: t.users.get(user)?.displayName } } : undefined;
      return ok({ id: d.id, name: d.name, webUrl: d.webUrl, driveType: user ? (t.personal ? "personal" : "business") : "documentLibrary", ...(owner ? { owner } : {}) });
    }
    // Suche nach Namen im ganzen Drive (vereinfachtes KQL): /drives/{id}/search(q='name')
    const search = /^search\(q='(.*)'\)$/.exec(decodeURIComponent(r0 ?? ""));
    if (search) {
      const q = search[1]!.replace(/''/g, "'").toLowerCase();
      return ok({ value: [...d.items.values()].filter((x) => x.parentId && x.name.toLowerCase().includes(q)).map((x) => driveItemJson(t, d, x)) });
    }
    return undefined;
  }

  /** `/shares/u!{base64url}/driveItem`: Adresse → Drive (längstes passendes webUrl) → Element */
  function shares(c: Ctx, id: string): Result {
    if (!id.startsWith("u!")) return err(400, "invalidRequest", "Freigabe-ID");
    let url: string;
    try {
      url = new TextDecoder().decode(Uint8Array.from(atob(id.slice(2).replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)));
    } catch {
      return err(400, "invalidRequest", "Freigabe-ID");
    }
    const hit = itemAt(url);
    if (!hit) return err(404, "itemNotFound", "The sharing link no longer exists, or you do not have permission to access it.");
    const { d, item } = hit;
    // Dateien (z. B. in einer Teams-Nachricht): nur mit Zugriff – eigenes OneDrive, Mitglied des Teams oder freigegeben
    if (!item.folder && !canRead(c.user, d, item)) return err(403, "accessDenied", "You do not have permission to access this item.");
    // `/driveItem/content`: Inhalt (Datei-Verweis in einer Teams-Nachricht)
    if (c.segs[3] === "content" && c.method === "GET") return { status: 200, raw: bytesOf(item), headers: { "content-type": item.mimeType ?? "application/octet-stream" } };
    // Dateien: kurzlebige Download-Adresse wie Graph (ohne Anmeldung abrufbar, Range möglich; #366)
    return ok(item.folder ? driveItemJson(t, d, item) : { ...driveItemJson(t, d, item), "@microsoft.graph.downloadUrl": `${origin}/mock-download/${encodeURIComponent(d.id)}/${encodeURIComponent(item.id)}?tempauth=${mockId("ta")}` });
  }

  /**
   * Inhalt einer Datei als Bytes, je Fassung des Inhalts einmal dekodiert (#367, Windows-Abnahme 0.1.89): vorher baute
   * jedes Range-Stück die ganze Datei neu, über ein Zwischen-Array je Byte – 89 MB brauchten 176 s, 176 MB endeten mit
   * „invalid array length“. Die Stücke sind Ausschnitte dieser Bytes (nicht verändern).
   */
  const contentBytes = new WeakMap<MockDriveItem, { src: string; bytes: Uint8Array }>();
  function bytesOf(item: MockDriveItem): Uint8Array {
    const src = item.content ?? "";
    const hit = contentBytes.get(item);
    if (hit && hit.src === src) return hit.bytes;
    const node = (globalThis as { Buffer?: { from(data: string, encoding: "base64"): Uint8Array } }).Buffer;
    let bytes: Uint8Array;
    if (node) bytes = node.from(src, "base64");
    else {
      const bin = atob(src);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    }
    contentBytes.set(item, { src, bytes });
    return bytes;
  }

  /** GET der Download-Adresse: ganze Datei (200) bzw. `Range: bytes=a-b` (206 mit Content-Range); eingeschleuste Fehler gelten auch hier */
  function downloadPart(req: Request, url: URL): Result {
    const inj = injections.find((i) => (!i.method || i.method === req.method) && i.path.test(url.pathname));
    if (inj) {
      inj.times = (inj.times ?? 1) - 1;
      if (inj.times <= 0) injections = injections.filter((i) => i !== inj);
      downloads.push({ path: url.pathname, range: req.headers.get("range"), status: inj.status });
      return { status: inj.status, body: { error: { code: "Injected", message: `Mock-Fehler ${inj.status}` } }, headers: inj.retryAfter !== undefined ? { "retry-after": String(inj.retryAfter) } : undefined };
    }
    const [driveId, itemId] = url.pathname.split("/").slice(2).map(decodeURIComponent);
    const item = t.drives.get(driveId ?? "")?.items.get(itemId ?? "");
    if (req.method !== "GET" || !item || item.folder || !url.searchParams.get("tempauth")) return err(404, "itemNotFound", "Download");
    const all = bytesOf(item);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
    const type = item.mimeType ?? "application/octet-stream";
    if (!range) {
      downloads.push({ path: url.pathname, range: null, status: 200 });
      return { status: 200, raw: all, headers: { "content-type": type } };
    }
    const from = Number(range[1]);
    const to = Math.min(range[2] ? Number(range[2]) : all.length - 1, all.length - 1);
    if (from >= all.length || to < from) return { status: 416, headers: { "content-range": `bytes */${all.length}` } };
    downloads.push({ path: url.pathname, range: range[0]!, status: 206 });
    return { status: 206, raw: all.subarray(from, to + 1), headers: { "content-type": type, "content-range": `bytes ${from}-${to}/${all.length}` } };
  }

  /** Adresse eines Elements (webUrl) → Drive (längstes passendes webUrl) und Element */
  function itemAt(url: string): { d: MockDrive; item: MockDriveItem } | undefined {
    const norm = (u: string) => decodeURIComponent(u).replace(/\/+$/, "").toLowerCase();
    const want = norm(url);
    const d = [...t.drives.values()].filter((x) => want === norm(x.webUrl) || want.startsWith(`${norm(x.webUrl)}/`)).sort((a, b) => b.webUrl.length - a.webUrl.length)[0];
    if (!d) return undefined;
    const rest = decodeURIComponent(url).replace(/\/+$/, "").slice(decodeURIComponent(d.webUrl).replace(/\/+$/, "").length);
    const item = drivePath(d, d.rootId, rest.split("/").map(encodeURIComponent).join("/"));
    return item ? { d, item } : undefined;
  }

  /**
   * Darf `user` das Element lesen? OneDrive: nur die Besitzerin und wem es (oder ein Ordner darüber) freigegeben ist;
   * Team-Ablage: Mitglieder des Teams; Bibliotheken ohne Besitzer (Firmen-Site): alle im Mandanten.
   */
  function canRead(user: string, d: MockDrive, item: MockDriveItem): boolean {
    const ownerUser = [...t.userDrives].find(([, id]) => id === d.id)?.[0];
    const ownerGroup = [...t.groupDrives].find(([, id]) => id === d.id)?.[0];
    if (ownerUser === user) return true;
    if (ownerGroup && [t.team, ...t.otherTeams].find((x) => x?.id === ownerGroup)?.members.some((m) => m.userId === user)) return true;
    if (!ownerUser && !ownerGroup) return true;
    for (let cur: MockDriveItem | undefined = item; cur; cur = cur.parentId ? d.items.get(cur.parentId) : undefined) if (cur.grants?.includes(user)) return true;
    return false;
  }

  /** Ziel „/a/b“ oder „/a/b:/content“ ab `from` */
  function driveAddress(c: Ctx, d: MockDrive, from: MockDriveItem, address: string): Result | undefined {
    const [path, action] = address.split(":/");
    const target = drivePath(d, from.id, path ?? "");
    // Große Datei: Upload-Sitzung (…/{parent}:/{name}:/createUploadSession), Stücke an die vorab berechtigte uploadUrl
    if (action === "createUploadSession" && c.method === "POST") {
      const parts = (path ?? "").split("/").filter(Boolean);
      const name = parts.pop()!;
      const parent = drivePath(d, from.id, parts.join("/"), true, c.user)!;
      const item = (c.body?.item ?? {}) as Json;
      if (driveChild(d, parent.id, name) && item["@microsoft.graph.conflictBehavior"] === "fail") return err(409, "nameAlreadyExists", "The specified item name already exists.");
      // `fileSize` ist bei Graph freiwillig (#372): ohne Angabe gilt die Gesamtgröße aus dem ersten Content-Range
      const size = item.fileSize === undefined ? -1 : Number(item.fileSize);
      if (item.fileSize !== undefined && (!Number.isFinite(size) || size <= 0)) return err(400, "invalidRequest", "fileSize ungültig");
      const id = mockId("upl-");
      uploads.set(id, { drive: { d, parentId: parent.id, user: c.user }, name, contentType: "application/octet-stream", size, data: new Uint8Array(Math.max(0, size)), got: 0 });
      return ok({ uploadUrl: `${origin}/mock-upload/${id}`, expirationDateTime: new Date(Date.now() + 3600_000).toISOString(), nextExpectedRanges: ["0-"] });
    }
    if (action === "content" && c.method === "PUT") {
      const parts = (path ?? "").split("/").filter(Boolean);
      const name = parts.pop()!;
      const parent = drivePath(d, from.id, parts.join("/"), true, c.user)!;
      const existing = driveChild(d, parent.id, name);
      // nur anlegen, wenn neu (Sperrdateien der Automationen: erstes Gerät gewinnt)
      if (existing && c.url.searchParams.get("@microsoft.graph.conflictBehavior") === "fail") return err(409, "nameAlreadyExists", "The specified item name already exists.");
      if (existing) {
        const bad = fileIfMatch(c, existing);
        if (bad) return bad;
      }
      const item = putFile(d, parent.id, name, bodyBase64(c), c.headers.get("content-type") ?? "application/octet-stream", c.user);
      return ok(driveItemJson(t, d, item), existing ? 200 : 201);
    }
    if (!target) return err(404, "itemNotFound", "The resource could not be found.");
    return itemOps(c, d, target, action);
  }

  /** Versionsverlauf: auflisten (neueste zuerst, die aktuelle oben), Inhalt einer Fassung, Fassung wiederherstellen */
  function versionOps(c: Ctx, d: MockDrive, item: MockDriveItem, vid?: string, action?: string): Result {
    const id = (v: number) => `${v}.0`;
    const current = { id: id(item.version), lastModifiedDateTime: item.lastModifiedDateTime, size: Math.floor(((item.content ?? "").length * 3) / 4), ...(item.lastModifiedBy ? { lastModifiedBy: { user: { id: item.lastModifiedBy } } } : {}) };
    const older = [...(item.history ?? [])].reverse().map((h) => ({ id: id(h.version), lastModifiedDateTime: h.lastModifiedDateTime, size: Math.floor(((h.content ?? "").length * 3) / 4), ...(h.lastModifiedBy ? { lastModifiedBy: { user: { id: h.lastModifiedBy } } } : {}) }));
    if (!vid) return c.method === "GET" ? ok({ value: [current, ...older] }) : err(405, "notSupported", "Methode");
    const h = vid === id(item.version) ? { content: item.content } : (item.history ?? []).find((x) => id(x.version) === vid);
    if (!h) return err(404, "itemNotFound", "Fassung");
    if (action === "content" && c.method === "GET") return { status: 200, raw: Uint8Array.from(atob(h.content ?? ""), (ch) => ch.charCodeAt(0)), headers: { "content-type": item.mimeType ?? "application/octet-stream" } };
    if (action === "restoreVersion" && c.method === "POST") {
      keepVersion(item);
      item.content = h.content;
      item.version += 1;
      item.contentVersion = item.version;
      item.lastModifiedDateTime = new Date().toISOString();
      item.lastModifiedBy = c.user;
      return noContent;
    }
    return err(400, "invalidRequest", "Fassung");
  }

  function fileIfMatch(c: Ctx, item: MockDriveItem): Result | null {
    const h = c.headers.get("if-match");
    if (h && h !== itemETag(item)) return err(412, "resourceModified", "ETag does not match");
    return null;
  }

  function bodyBase64(c: Ctx): string {
    let bin = "";
    for (const b of c.bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function itemOps(c: Ctx, d: MockDrive, item: MockDriveItem, action?: string): Result | undefined {
    if (!action) {
      if (c.method === "GET") return ok(driveItemJson(t, d, item));
      if (c.method === "PATCH") {
        const bad = fileIfMatch(c, item);
        if (bad) return bad;
        if (c.body.parentReference?.id && !d.items.has(c.body.parentReference.id)) return err(400, "invalidRequest", "Zielordner");
        const parent = c.body.parentReference?.id ?? item.parentId;
        const name = c.body.name ?? item.name;
        const clash = driveChild(d, parent, name);
        if (clash && clash.id !== item.id) return err(409, "nameAlreadyExists", "Name existiert");
        item.parentId = parent;
        item.name = name;
        item.version += 1;
        item.lastModifiedDateTime = new Date().toISOString();
        return ok(driveItemJson(t, d, item));
      }
      if (c.method === "DELETE") {
        // wie Graph: mit if-match nur, wenn eTag (oder cTag) noch stimmt (412); der cTag eines Ordners deckt seinen Inhalt ab
        const want = c.headers.get("if-match");
        if (want && want !== itemETag(item) && !(item.folder && want === folderCTag(d, item))) return err(412, "resourceModified", "ETag does not match");
        const drop = (id: string) => {
          for (const x of [...d.items.values()]) if (x.parentId === id) drop(x.id);
          d.items.delete(id);
        };
        drop(item.id);
        return noContent;
      }
    }
    // Freigabe an Personen (Teams: Datei im Chat für die Chatmitglieder freigeben)
    if (action === "invite" && c.method === "POST") {
      if (!canRead(c.user, d, item)) return err(403, "accessDenied", "Access denied");
      const recipients = (c.body?.recipients ?? []) as Json[];
      const roles = (c.body?.roles ?? []) as string[];
      if (!recipients.length || !roles.length) return err(400, "invalidRequest", "recipients und roles sind Pflicht");
      if (c.body?.sendInvitation !== false) zaehle("share", recipients.map((r) => String(r.email ?? mailOf(r.objectId as string))), mailOf(c.user), String(item?.name ?? ""), "POST invite");
      const users = recipients.map((r) => [...t.users.values()].find((u) => (r.objectId && u.id === r.objectId) || (r.email && u.mail.toLowerCase() === String(r.email).toLowerCase())));
      if (users.some((u) => !u)) return err(400, "invalidRequest", "Unbekannter Empfänger");
      item.grants = Array.from(new Set([...(item.grants ?? []), ...users.map((u) => u!.id)]));
      return ok({ value: users.map((u) => ({ id: mockId("perm-"), roles, grantedTo: { user: { id: u!.id, displayName: u!.displayName, email: u!.mail } } })) });
    }
    if (action === "children") {
      if (c.method === "GET") return page(c, [...d.items.values()].filter((x) => x.parentId === item.id).map((x) => driveItemJson(t, d, x)));
      if (c.method === "POST") {
        const name = c.body?.name;
        if (!name) return err(400, "invalidRequest", "name fehlt");
        const clash = driveChild(d, item.id, name);
        const behavior = c.body["@microsoft.graph.conflictBehavior"] ?? "fail";
        if (clash && behavior === "fail") return err(409, "nameAlreadyExists", "The specified item name already exists.");
        if (clash && behavior === "replace") return ok(driveItemJson(t, d, clash), 201);
        let finalName = name;
        for (let n = 1; driveChild(d, item.id, finalName); n += 1) finalName = `${name} ${n}`;
        const now = new Date().toISOString();
        const created: MockDriveItem = { id: newItemId(d), name: finalName, parentId: item.id, folder: !!c.body.folder, version: 1, createdDateTime: now, lastModifiedDateTime: now, lastModifiedBy: c.user };
        d.items.set(created.id, created);
        return ok(driveItemJson(t, d, created), 201);
      }
    }
    if (action === "content") {
      if (c.method === "GET") {
        if (item.folder) return err(400, "invalidRequest", "Ordner");
        // Dateikonvertierung (`?format=pdf`): einfaches PDF mit dem Dateinamen
        if (c.url.searchParams.get("format") === "pdf") return { status: 200, raw: mockPdf(item.name), headers: { "content-type": "application/pdf" } };
        return { status: 200, raw: bytesOf(item), headers: { "content-type": item.mimeType ?? "application/octet-stream" } };
      }
      if (c.method === "PUT") {
        const bad = fileIfMatch(c, item);
        if (bad) return bad;
        keepVersion(item);
        item.content = bodyBase64(c);
        item.version += 1;
        item.contentVersion = item.version;
        item.lastModifiedDateTime = new Date().toISOString();
        item.lastModifiedBy = c.user;
        return ok(driveItemJson(t, d, item));
      }
    }
    return undefined;
  }

  // ------------------------------------------------------------ Listen
  function page(c: Ctx, items: Json[]): Result {
    const top = Number(c.url.searchParams.get("$top") ?? /odata\.maxpagesize=(\d+)/.exec(c.headers.get("prefer") ?? "")?.[1] ?? pageSize);
    const skip = Number(c.url.searchParams.get("$skiptoken") ?? 0);
    const slice = items.slice(skip, skip + top);
    if (skip + top < items.length) {
      const q = new URLSearchParams(c.url.search);
      q.set("$skiptoken", String(skip + top));
      return ok({ value: slice, "@odata.nextLink": `${origin}${c.url.pathname}?${q}` });
    }
    return ok({ value: slice });
  }

  /** $orderby=receivedDateTime asc|desc (stabil nach ID) */
  function orderList(c: Ctx, items: Json[]): Json[] {
    const o = /^receivedDateTime(?:[ +](asc|desc))?$/.exec(c.url.searchParams.get("$orderby") ?? "");
    if (!o) return items;
    const dir = o[1] === "desc" ? -1 : 1;
    return [...items].sort((a, b) => dir * (String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)) || String(a.id).localeCompare(String(b.id))));
  }

  /** $search="wörter": alle Wörter in Betreff, Text oder Absender (vereinfachtes KQL) */
  function searchList(c: Ctx, items: Json[]): Json[] {
    const q = c.url.searchParams.get("$search");
    if (!q) return items;
    const words = q.replace(/"/g, "").toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((m) => {
      const hay = `${m.subject ?? ""} ${m.body?.content ?? ""} ${m.from?.emailAddress?.address ?? ""} ${m.from?.emailAddress?.name ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  /** $filter: `displayName eq '…'`, `receivedDateTime ge …`, Bergwork-ID in erweiterten Eigenschaften */
  function filterList(c: Ctx, items0: Json[]): Json[] {
    // gesendete Kopie noch nicht auffindbar (Testhilfe `gesendetVerzoegern`)
    const items = gesendetVerzoegerung ? items0.filter((x) => !(typeof x._sichtbarAb === "number" && x._sichtbarAb > gesendetVerzoegerung!.now())) : items0;
    const f = c.url.searchParams.get("$filter");
    if (!f) return items;
    const midEq = /^internetMessageId eq '(.*)'$/.exec(f);
    if (midEq) return items.filter((x) => x.internetMessageId === midEq[1]!.replace(/''/g, "'"));
    const uidEq = /^iCalUId eq '(.*)'$/.exec(f);
    if (uidEq) return items.filter((x) => x.iCalUId === uidEq[1]!.replace(/''/g, "'"));
    const eq = /^displayName eq '(.*)'$/.exec(f);
    if (eq) return items.filter((x) => String(x.displayName).toLowerCase() === eq[1]!.replace(/''/g, "'").toLowerCase());
    const prop = /ep\/id eq '([^']+)' and ep\/value eq '([^']+)'/.exec(f);
    if (prop) return items.filter((x) => (x.singleValueExtendedProperties as Json[] | undefined)?.some((p) => p.id.toLowerCase() === prop[1]!.toLowerCase() && p.value === prop[2]));
    // Eingang ab/vor einem Zeitpunkt (Nachholen der Automationen, ältere Mails eines Ordners)
    const time = /^receivedDateTime[ +](ge|lt)[ +](\S+)$/.exec(f);
    if (time) return items.filter((x) => (time[1] === "ge" ? String(x.receivedDateTime) >= time[2]! : String(x.receivedDateTime) < time[2]!));
    return items;
  }

  return {
    /**
     * OneNote-Seite einspielen (#290): Ressourcen als `{{schlüssel}}` im HTML (werden zu Graph-Adressen), Freihand als
     * InkML (Antwort mit includeInkML=true). Legt bei Bedarf Notizbuch und Abschnitt des Benutzers an.
     */
    oneNotePage(input: { userMail?: string; title: string; html: string; resources?: { key: string; mime: string; b64: string }[]; inkml?: string }) {
      const mail = (input.userMail ?? seedData.me).toLowerCase();
      const uid = [...t.users.values()].find((u) => u.mail.toLowerCase() === mail)?.id ?? mail;
      const owner = `user:${uid}`;
      const store: OneNoteStore = t.onenote.get(owner) ?? { notebooks: new Map(), sections: new Map(), pages: new Map() };
      t.onenote.set(owner, store);
      let nb = [...store.notebooks.values()][0];
      if (!nb) {
        const nid = `1-${mockId("nb")}`;
        nb = { id: nid, displayName: "Notizbuch", links: { oneNoteWebUrl: { href: `https://onenote.mock/nb/${nid}` }, oneNoteClientUrl: { href: `onenote:https://onenote.mock/nb/${nid}` } } };
        store.notebooks.set(nid, nb);
      }
      let sec = [...store.sections.values()].find((x) => x._notebook === nb!.id);
      if (!sec) {
        const sid = `1-${mockId("sec")}`;
        sec = { id: sid, displayName: "Allgemein", _notebook: nb.id, links: { oneNoteWebUrl: { href: `https://onenote.mock/sec/${sid}` } } };
        store.sections.set(sid, sec);
      }
      let html = input.html;
      for (const r of input.resources ?? []) html = html.split(`{{${r.key}}}`).join(putResource(owner, r.mime, r.b64));
      const pid = `1-${mockId("pg")}!1-${sec.id}`;
      const now = new Date().toISOString();
      const pg: Json = { id: pid, title: input.title, createdDateTime: now, lastModifiedDateTime: now, order: [...store.pages.values()].filter((p) => p._section === sec!.id).length, _section: sec.id, _html: outputHtml(html), links: { oneNoteWebUrl: { href: `https://onenote.mock/pg/${pid}` }, oneNoteClientUrl: { href: `onenote:https://onenote.mock/pg/${pid}` } } };
      if (input.inkml) pg._inkml = input.inkml;
      store.pages.set(pid, pg);
      return { id: pid, owner };
    },
    /** gespeichertes HTML einer OneNote-Seite (Tests) */
    oneNoteHtml(pageId: string): string | undefined {
      for (const st of t.onenote.values()) if (st.pages.has(pageId)) return st.pages.get(pageId)!._html as string;
      return undefined;
    },
    /**
     * Dokumentbibliothek auf der Site eines Laufwerks anlegen (wie „Neu › Dokumentbibliothek“ in SharePoint, #344):
     * `driveId` = eine Bibliothek derselben Site (z. B. die Hauptablage). Liefert das neue Laufwerk.
     */
    /** per Graph angelegte Listen (Name, versteckt) */
    listeAngelegt,
    bibliothekAnlegen(driveId: string, name: string) {
      const near = t.drives.get(driveId);
      if (!near) throw new Error("Laufwerk unbekannt");
      const u = new URL(near.webUrl);
      const segs = decodeURIComponent(u.pathname).split("/").filter(Boolean).slice(0, 2);
      const siteUrl = `${u.origin}/${segs.join("/")}`;
      const d = newDrive(t, name, `${siteUrl}/${encodeURIComponent(name.replace(/[^A-Za-z0-9-]/g, ""))}`);
      for (const site of t.sites.values()) if (decodeURIComponent(site.webUrl).toLowerCase() === decodeURIComponent(siteUrl).toLowerCase()) site.drives.push(d.id);
      return d;
    },
    tenant: t,
    seed: seedData,
    uploadLog,
    downloads,
    requests,
    violations,
    /** OneNote-Anfragen (auch gedrosselte) und davon mit 429/20166 beantwortet (#307) */
    oneNoteCount,
    /** Mock-Antworten wie fetch (für createGraphHttp und die Mock-Anmeldung) */
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(typeof input === "string" && input.startsWith("/") ? `${origin}${input}` : input, init);
      return handle(req);
    }) as typeof fetch,
    handle,
    /** Was Exchange an andere verschickt hätte (Einladung/Aktualisierung/Absage) – nur Mock-Nachbildung */
    post: () => [...(t.post ?? [])],
    clearPost() {
      t.post = [];
    },
    /** Profil „buero“: Adresse ist eine Microsoft-365-Gruppe (Kalender über users/ → 403 ErrorGroupIsUsedInNonGroupURI) */
    gruppenAdresse(address: string) {
      gruppenAdressen.add(address.toLowerCase());
    },
    /** Konto ohne Exchange-Postfach (Cloud-Admin ohne Lizenz): Postfach und Kalender 404 MailboxNotEnabledForRESTAPI */
    ohneExchange(address: string) {
      ohneExchange.add(address.toLowerCase());
    },
    /** Profil „buero“: Benutzer hat keinen Zugriff auf das (geteilte) Postfach – Exchange antwortet 404 */
    ohnePostfachZugriff(address: string, userMail: string) {
      const uid = [...t.users.values()].find((u) => u.mail.toLowerCase() === userMail.toLowerCase())?.id ?? userMail;
      const set = ohneZugriff.get(address.toLowerCase()) ?? new Set<string>();
      set.add(uid);
      ohneZugriff.set(address.toLowerCase(), set);
    },
    /** höchste Zahl gleichzeitiger Outlook-Anfragen je Postfach (`u:<adresse>`) seit dem Start bzw. `resetConcurrency` */
    concurrency: () => Object.fromEntries(concurrentPeak),
    resetConcurrency: () => concurrentPeak.clear(),
    /** Fehler einstreuen (401 macht das Token ungültig) */
    inject(i: Injection) {
      injections.push({ times: 1, ...i });
    },
    /**
     * Die nächsten `times` Lesezugriffe auf einen Eintrag (Aufgabe, Termin, Kontakt, Mail) liefern noch die Fassung vor dessen
     * letztem PATCH – wie Microsoft 365 kurz nach dem Schreiben. Vor dem ersten eigenen Schreiben einschalten (`times` 0)
     */
    lieferAlteFassung(path: RegExp, times = 1) {
      altSchalter = { path, times };
    },
    /**
     * Entwürfe wie am echten Exchange: HTML umgeschrieben (Kopf, Stile, Klassen), Text anders gewandelt, Adressen durch Hauptadressen
     * ersetzt (`alias`), die Fassung wechselt nach dem Schreiben noch einmal; `antwortHtml`: Antworten nennen den Text als HTML
     */
    exchangeSchreibtUm(o: { alias?: Record<string, string>; antwortHtml?: boolean } = {}) {
      umschreiben = o;
    },
    /** alle noch offenen eingeschleusten Fehler zurücknehmen */
    clearInjections() {
      injections = [];
    },
    /** gesendete Kopien erst `ms` nach dem Senden in Listen und Suchen (Uhr `now`); zugestellt wird sofort */
    gesendetVerzoegern(ms: number, now: () => number = Date.now) {
      gesendetVerzoegerung = { ms, now };
    },
    /** `internetMessageId` am Entwurf nicht änderbar (wie ein Exchange, das die Eigenschaft ablehnt) */
    messageIdNichtAenderbar(on = true) {
      messageIdGesperrt = on;
    },
    /** Neu Angelegtes (Planner-Aufgaben/-Buckets, To-Do-Aufgaben) fehlt in Listen, bis `settle()` (eventual consistency) */
    lagLists(on = true) {
      lag = on;
    },
    /** verzögert Gelistetes erscheint jetzt in den Listen */
    settle() {
      lagging.clear();
    },
    /** alle Tokens ungültig (abgelaufen) */
    expireTokens() {
      tokens.clear();
    },
    issueToken: (mail?: string) => issue(userByMail(mail)),
    account: (mail?: string) => accountOf(userByMail(mail)),
    clearRequests() {
      allRequests.push(...requests);
      requests.length = 0;
    },
    /** Aufzeichnung ganz verwerfen (Langläufe, die den Speicher der App messen: graph/heap-331.test.ts, tests/heap-takte.spec.ts) */
    forgetRequests() {
      requests.length = 0;
      allRequests.length = 0;
    },
    /** alle Anfragen seit dem Start (auch nach clearRequests) */
    allRequests: () => [...allRequests, ...requests],
    /** Hilfen für Tests: Postfach und Ordner per Name */
    mailbox: (address: string) => t.mailboxes.get(address.toLowerCase())!,
    folder: (address: string, name: string) => {
      const mb = t.mailboxes.get(address.toLowerCase())!;
      return [...mb.folders.values()].find((f) => f._wellKnown === name || f.displayName === name)!;
    },
    /** Termine im Zeitkalender „in Outlook“ ändern (Zwei-Wege-Test) */
    outlook: (address: string) => outlookEvent(address),
    /** Neue Mail von außen zustellen (Delta-Test) */
    /** `internetMessageId`: dieselbe Mail in mehreren Postfächern (An/CC) – Exchange vergibt je Postfach eigene IDs und Konversationen */
    receive(address: string, m: { subject: string; from: string; body?: string; conversationId?: string; internetMessageId?: string; to?: string[]; cc?: string[]; inReplyTo?: string; references?: string[]; attachments?: { name: string; contentType?: string; content: string }[] }) {
      const mb = t.mailboxes.get(address.toLowerCase())!;
      const inbox = [...mb.folders.values()].find((f) => f._wellKnown === "inbox")!;
      const now = new Date().toISOString();
      const atts = (m.attachments ?? []).map((a) => ({ id: mockId("AAMkAD-att-"), name: a.name, contentType: a.contentType ?? "application/pdf", size: a.content.length, isInline: false, _content: btoa(a.content) }));
      const msg: Json = { id: mockId("AAMkAD-msg-"), conversationId: m.conversationId ?? mockId("AAQkAD-conv-ext-"), parentFolderId: inbox.id, subject: m.subject, body: { contentType: "text", content: m.body ?? "" }, from: { emailAddress: { address: m.from, name: m.from } }, toRecipients: (m.to ?? [address]).map((a) => ({ emailAddress: { address: a } })), ccRecipients: (m.cc ?? []).map((a) => ({ emailAddress: { address: a } })), bccRecipients: [], receivedDateTime: now, sentDateTime: now, isRead: false, isDraft: false, flag: { flagStatus: "notFlagged" }, categories: [], hasAttachments: atts.length > 0, _attachments: atts, ...(m.internetMessageId ? { internetMessageId: m.internetMessageId } : {}), ...(m.inReplyTo ? { _inReplyTo: m.inReplyTo, _references: m.references ?? [m.inReplyTo] } : {}) };
      // wie Outlook: jede Nachricht hat eine Adresse (Suche in älteren Mails öffnet sie, #412)
      msg.webLink = `https://outlook.office365.com/owa/?ItemID=${msg.id}`;
      mb.messages.set(msg.id, msg);
      touch(mb, msg, inbox.id);
      return msg;
    },
    /** In Outlook gesendete Mail in einen Ordner des Postfachs legen (Standard „Gesendete Elemente“); `from` z. B. info@ bei „Senden als“ aus dem eigenen Postfach */
    sent(address: string, m: { subject: string; from?: string; to: string[]; body?: string; conversationId?: string; folder?: string; attachments?: { name: string; contentType?: string; content: string }[] }) {
      const mb = t.mailboxes.get(address.toLowerCase())!;
      const folder = [...mb.folders.values()].find((f) => f._wellKnown === (m.folder ?? "sentitems") || f.displayName === m.folder)!;
      const now = new Date().toISOString();
      const atts = (m.attachments ?? []).map((a) => ({ id: mockId("AAMkAD-att-"), name: a.name, contentType: a.contentType ?? "application/pdf", size: a.content.length, isInline: false, _content: btoa(a.content) }));
      const msg: Json = { id: mockId("AAMkAD-msg-"), conversationId: m.conversationId ?? mockId("AAQkAD-conv-sent-"), parentFolderId: folder.id, subject: m.subject, body: { contentType: "text", content: m.body ?? "" }, from: { emailAddress: { address: m.from ?? address, name: m.from ?? address } }, toRecipients: m.to.map((a) => ({ emailAddress: { address: a } })), ccRecipients: [], bccRecipients: [], receivedDateTime: now, sentDateTime: now, isRead: true, isDraft: false, flag: { flagStatus: "notFlagged" }, categories: [], hasAttachments: atts.length > 0, _attachments: atts };
      // wie Outlook: jede Nachricht hat eine Adresse (Suche in älteren Mails öffnet sie, #412)
      msg.webLink = `https://outlook.office365.com/owa/?ItemID=${msg.id}`;
      mb.messages.set(msg.id, msg);
      touch(mb, msg, folder.id);
      return msg;
    },
  };

  // ------------------------------------------------------------ erweiterte Eigenschaften
  function wantsProps(c: Ctx) {
    return (c.url.searchParams.get("$expand") ?? "").includes("singleValueExtendedProperties");
  }
}

export type MockGraph = ReturnType<typeof createMockGraph>;

/** Berechtigungen, die der Mock als erteilt meldet */
export const SCOPES = {
  work: ["User.Read", "Mail.ReadWrite", "MailboxSettings.Read", "Mail.ReadWrite.Shared", "Mail.Send", "Mail.Send.Shared", "Calendars.ReadWrite", "Calendars.ReadWrite.Shared", "Contacts.ReadWrite", "Contacts.ReadWrite.Shared", "Team.ReadBasic.All", "TeamMember.Read.All", "Channel.ReadBasic.All", "Channel.Create", "ChannelMessage.Read.All", "ChannelMessage.ReadWrite", "ChannelMessage.Send", "Chat.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite.All", "Files.ReadWrite.All", "Sites.Read.All"],
  /** bis 0.1.92 eigene Stufe, seit 0.1.93 Teil der einen Liste (graph/scopes.ts); Standard-Mock = Büro ohne sie */
  optional: ["TeamMember.ReadWrite.All", "Channel.Delete.All"],
  /** Datenbibliothek (#344), ebenso Teil der einen Liste; Standard-Mock ohne */
  daten: ["Sites.Manage.All"],
  personal: ["User.Read", "Mail.ReadWrite", "MailboxSettings.Read", "Mail.Send", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All"],
};

function filterProps(props: Json[] | undefined, c: { url: URL }): Json[] | undefined {
  if (!props) return undefined;
  const expand = c.url.searchParams.get("$expand") ?? "";
  const ids = [...expand.matchAll(/id eq '([^']+)'/g)].map((m) => m[1]!.toLowerCase());
  const out = props.filter((p) => !ids.length || ids.includes(p.id.toLowerCase()));
  return out.length ? out : undefined;
}

function mergeProps(a: Json[] | undefined, b: Json[]): Json[] {
  const out = [...(a ?? [])];
  for (const p of b) {
    const i = out.findIndex((x) => x.id.toLowerCase() === p.id.toLowerCase());
    if (i >= 0) out[i] = p;
    else out.push(p);
  }
  return out;
}

function cleanNulls(o: Json) {
  for (const k of Object.keys(o)) if (o[k] === null) delete o[k];
}

/** Planner-orderHint „<vorher> <nachher>!“ → Zeichenkette, die dazwischen sortiert (wie Planner) */
function resolveHint(hint: string | undefined): string {
  if (!hint) return "8585";
  const m = /^(\S*) (\S*)!$/.exec(hint);
  return m ? between(m[1] ?? "", m[2] ?? "") : hint;
}

/** `<vorher> <nachher>!` mit vorher ≥ nachher (beide gesetzt) */
function hintReversed(hint: unknown): boolean {
  if (typeof hint !== "string") return false;
  const m = /^(\S*) (\S*)!$/.exec(hint);
  return !!m && !!m[1] && !!m[2] && !(m[1] < m[2]);
}

export function between(a: string, b: string): string {
  let out = "";
  let upper = b;
  for (let i = 0; i < 64; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 33;
    const cb = upper && i < upper.length ? upper.charCodeAt(i) : 127;
    if (ca === cb) {
      out += String.fromCharCode(ca);
      continue;
    }
    const mid = Math.floor((ca + cb) / 2);
    if (mid > ca) return out + String.fromCharCode(mid);
    out += String.fromCharCode(ca);
    upper = "";
  }
  return `${out}P`;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function toResponse(r: Result): Response {
  const headers: Record<string, string> = { ...(r.headers ?? {}) };
  if (r.raw !== undefined) return new Response(r.raw as BodyInit, { status: r.status, headers });
  if (r.status === 204 || r.status === 202 || r.body === undefined) return new Response(null, { status: r.status, headers });
  headers["content-type"] ??= "application/json";
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}

function b64url(s: string) {
  return b64(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export { unb64 };

/** Kleinstes gültiges PDF (eine Seite mit Text) für die simulierte Dateikonvertierung */
function mockPdf(title: string): Uint8Array {
  const text = title.replace(/[()\\]/g, " ");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 14 Tf 60 780 Td (${text}) Tj ET`.length} >>\nstream\nBT /F1 14 Tf 60 780 Td (${text}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** multipart/form-data zerlegen (Bytes, Teile mit Name und Typ) */
function multipartParts(bytes: Uint8Array, boundary: string): { name: string; type: string; data: Uint8Array }[] {
  const b = boundary.replace(/^"|"$/g, "");
  const text = Array.from(bytes, (x) => String.fromCharCode(x)).join("");
  const out: { name: string; type: string; data: Uint8Array }[] = [];
  for (const raw of text.split(`--${b}`)) {
    if (!raw || raw.startsWith("--")) continue;
    const sep = raw.indexOf("\r\n\r\n");
    if (sep < 0) continue;
    const head = raw.slice(0, sep);
    const body = raw.slice(sep + 4).replace(/\r\n$/, "");
    const name = /name="([^"]+)"/i.exec(head)?.[1] ?? "";
    const type = /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim() ?? "application/octet-stream";
    out.push({ name, type, data: Uint8Array.from(body, (ch) => ch.charCodeAt(0)) });
  }
  return out;
}

function bytesB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

type OneNoteStore = MockTenant["onenote"] extends Map<string, infer V> ? V : never;
