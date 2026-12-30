// HTTP-Client für Microsoft Graph (fetch, läuft in Webview, Browser und Node): Token anhängen, bei 401 einmal
// erneuern, bei 429/502/503/504 (Änderungen: 429/503) nach `Retry-After` wiederholen, unveränderliche Outlook-IDs anfordern.
// Fehler werden nicht geworfen, sondern als Antwort zurückgegeben – die Warteschlange entscheidet.
// Jede Anfrage hat ein Zeitlimit (bis zur Antwort und je Stillstand beim Lesen): eine hängende Verbindung (WLAN weg,
// Rechner aus dem Ruhezustand) zählt wie „keine Antwort“, sonst blieben Abgleich und Warteschlange bis zum Neustart stehen.

import type { GraphRequest, GraphResponse, GraphTransport } from "./types";
import { t } from "../i18n";
import { appLog } from "../platform/applog";
import { hasBreaker, noteBatchResponse, noteBatchThrottle, noteServiceRequest, noteSkipped, noteThrottle, retryAfter, serviceOf, sperrenFuer, throttledFor, throttleNow, USER_MAX_WAIT_MS } from "./throttle";
export { retryAfter, USER_MAX_WAIT_MS } from "./throttle";
import { outlookSlots, type MailboxGate } from "./mailbox-gate";
import { noteAlive, onOnlineAgain, onWake } from "../platform/wake";
import { meldeGroesse } from "../platform/groessen";
import { noteAnfrage, noteBatch } from "./anfragen-puffer";
import { seiteSichern } from "../platform/seite";

export interface GraphHttpOptions {
  baseUrl: string;
  getToken: (forceRefresh: boolean) => Promise<string>;
  /** z. B. fetch aus @tauri-apps/plugin-http, falls die Webview CORS blockiert */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  /** Mitschnitt aller Anfragen (Tests, Diagnose) */
  onRequest?: (req: GraphRequest, res: GraphResponse) => void;
  /** Warten auf die Antwort (Kopfzeilen), Standard 60 s, mit Körper 120 s */
  timeoutMs?: number;
  /** Stillstand beim Lesen des Körpers, Standard 60 s */
  stallMs?: number;
  /** Warten auf das Token (Anmeldedienst), Standard 60 s – im Büro hing es einmal 10 bzw. 20 Stunden */
  tokenTimeoutMs?: number;
  /** Outlook-Ampel (graph/mailbox-gate.ts): höchstens vier gleichzeitige Anfragen je Postfach über alle Wege */
  gate?: MailboxGate;
  /** eigene Postfach-Adresse (`/me` und `/users/<ich>` sind dasselbe Postfach) */
  self?: () => string | undefined;
  konto?: string;
}

/**
 * Was gerade bei Microsoft 365 aussteht: offene Anfragen (seit wann die älteste) und ein wartender Neuversuch (Status,
 * bis wann). Nur ein Stand ohne Benachrichtigung – die aufgeklappte Aktivität liest ihn (shell/ActivityDetails.tsx).
 */
export interface GraphWait {
  open: number;
  oldest?: number;
  retry?: { status: number; until: number };
}
const inflight = new Map<number, number>();
let inflightSeq = 0;
let retryWait: GraphWait["retry"];

export function graphWait(): GraphWait {
  let oldest: number | undefined;
  for (const at of inflight.values()) if (oldest === undefined || at < oldest) oldest = at;
  return { open: inflight.size, ...(oldest !== undefined ? { oldest } : {}), ...(retryWait && retryWait.until > Date.now() ? { retry: retryWait } : {}) };
}

/**
 * Grund einer Drosselung (Fehlercode, „MailboxConcurrency“ in der Meldung) ins Protokoll – vorher stand nur Dienst und
 * Status da, ob gleichzeitige Anfragen je Postfach schuld waren, ließ sich nicht belegen (Rückmeldung 26.11.2026)
 */
function noteThrottleReason(req: Pick<GraphRequest, "method" | "path">, status: number, body: unknown) {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
  }
  const err = (parsed as { error?: { code?: string; message?: string } } | undefined)?.error;
  const concurrency = /MailboxConcurrency|concurrent/i.test(err?.message ?? "");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "drossel", `${req.method} ${serviceOf(req.path)} ${status} Grund ${err?.code || "–"}${concurrency ? " (gleichzeitige Anfragen je Postfach)" : ""}`);
}

/** Warten vor einem Neuversuch sichtbar machen (Status 0 = keine Antwort) */
async function waitRetry(sleep: (ms: number) => Promise<void>, ms: number, status: number) {
  const mine = { status, until: Date.now() + ms };
  retryWait = mine;
  try {
    await sleep(ms);
  } finally {
    if (retryWait === mine) retryWait = undefined;
  }
}

/**
 * Aufrufe, die bei Dritten etwas erzeugen bzw. auslösen (#261, Rückmeldung 27.11.2026): Termin anlegen (Einladungen),
 * Antwort an den Organisator, Mail direkt beantworten/weiterleiten, Planner-Aufgabe (Zuweisungs-Mail), Chat anlegen,
 * Teams-Nachricht bzw. -Antwort. Ein 503 kann von der Schicht davor kommen, nachdem Graph schon ausgeführt hat – ein
 * zweiter Aufruf erzeugte einen zweiten Termin samt Einladung bzw. eine zweite Nachricht. Darum wiederholt der Transport
 * sie nur bei 429 mit Retry-After; alles andere ist unklar, die Warteschlange sucht zuerst das schon Erzeugte
 * (exec.ts `classify`, `unknown`). Entwürfe, eigene Objekte und idempotente Änderungen (PATCH, DELETE) gehören nicht dazu.
 */
const FOR_OTHERS: readonly RegExp[] = [
  /\/events(\?|$)/,
  /\/events\/[^/?]+\/(accept|decline|tentativelyAccept|forward|cancel)(\?|$)/,
  // Mail senden (`POST …/send`) setzt der Sendeweg selbst `once` (Spur V, fix/projects-mail-verlauf-nachzug) – dort hängt
  // die Suche nach der gesendeten Kopie daran; hier nur die direkten Antwort-/Weiterleiten-Aufrufe
  /\/messages\/[^/?]+\/(reply|replyAll|forward)(\?|$)/,
  /^\/planner\/tasks(\?|$)/,
  /^\/chats(\?|$)/,
  /^\/chats\/[^/?]+\/messages(\/[^/?]+\/replies)?(\?|$)/,
  /^\/teams\/[^/?]+\/channels\/[^/?]+\/messages(\/[^/?]+\/replies)?(\?|$)/,
];
export const createsForOthers = (req: Pick<GraphRequest, "method" | "path" | "once">): boolean => !!req.once || (req.method === "POST" && FOR_OTHERS.some((r) => r.test(req.path)));

/**
 * Laufende Abrufe (bis die Antwort gelesen ist), damit ein Aufwachen sie abbrechen kann (#268): nach Ruhezustand ist die
 * Verbindung meist tot, und ihr Zeitlimit lief vor dem Schlaf an. Was danach geschieht, entscheidet der Aufrufer und
 * meldet es beim Abbruch (`fate`, fürs Protokoll gezählt): Lesen geht gleich neu raus („resent“); eine Änderung endet als
 * „keine Antwort“ (Status 0, gesendet) – die Warteschlange sucht zuerst, ob sie angekommen ist (exec.ts `classify` →
 * `unknown`), nie blind wiederholt („unclear“); Lesen ohne Versuche mehr kommt als „keine Antwort“ zurück („aborted“).
 */
export type WakeFate = "resent" | "unclear" | "aborted";
interface LiveFetch {
  fate(): WakeFate;
  lastAt: number;
  abort(): void;
}
const live = new Map<number, LiveFetch>();
let liveSeq = 0;
// Größen im Protokoll (platform/groessen.ts, #331): laufende Abrufe
meldeGroesse("http.laufend", () => live.size + inflight.size);
let wakeHooked = false;

/** Alle (bzw. seit `quietMs` stillen) laufenden Abrufe abbrechen; Anzahl je Ausgang */
export function abortLiveFetches(quietMs = 0, now = Date.now()): Record<WakeFate, number> {
  const out: Record<WakeFate, number> = { resent: 0, unclear: 0, aborted: 0 };
  for (const [id, f] of [...live]) {
    if (now - f.lastAt < quietMs) continue;
    live.delete(id);
    out[f.fate()] += 1;
    f.abort();
  }
  return out;
}

function hookWake() {
  if (wakeHooked) return;
  wakeHooked = true;
  onWake(() => abortLiveFetches());
  // Verbindung wieder da: Abrufe, die seit 10 s nichts mehr bekommen haben, hängen an der alten Verbindung
  onOnlineAgain(() => {
    const n = abortLiveFetches(10_000);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (n.resent + n.unclear + n.aborted) appLog("info", "graph", `Verbindung wieder da: ${n.resent} Anfragen neu gesendet, ${n.unclear} als unklar an die Suche übergeben, ${n.aborted} abgebrochen`);
  });
}

const RETRY = new Set([429, 502, 503, 504]);
const SAFE_RETRY = new Set([429, 503]);
const KEEP_HEADERS = ["etag", "retry-after", "location", "content-type", "request-id"];

/** Ordner für persönliche Bergwork-Dateien, wenn der OneDrive-App-Ordner (`special/approot`) abgelehnt wird */
export const APP_FOLDER_FALLBACK = "Apps/bergwork Projects";
const APPROOT_PATH = /^\/me\/drive\/special\/approot:\//;
/** Upload-Sitzungen (fremder Host, Adresse mit Schlüssel) im Rekorder nur als Schablone */
const UPLOAD_PATH = "/drive/uploadSession";
const BATCH_PATH = /^\/?\$batch(\?|$)/;

/** Gesendete Anfrage in den Rekorder (graph/anfragen.ts, #329): `$batch` je Teil, sonst einmal je Versuch */
function rec(req: Pick<GraphRequest, "method" | "path" | "body" | "quelle">, status: number, startedAt: number, headers?: { get(name: string): string | null } | Record<string, string>, resBody?: unknown) {
  if (BATCH_PATH.test(req.path)) return noteBatch(req.body, status, resBody, startedAt, undefined, req.quelle);
  const raw = headers ? (typeof (headers as Headers).get === "function" ? (headers as Headers).get("retry-after") : (headers as Record<string, string>)["retry-after"]) : null;
  const ra = raw ? Number(raw) : NaN;
  noteAnfrage(req.method, req.path, status, startedAt, { ...(Number.isFinite(ra) ? { retryAfterS: ra } : {}), ...(req.quelle ? { quelle: req.quelle } : {}) });
}

export function createGraphHttp(options: GraphHttpOptions): GraphTransport {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = options.maxRetries ?? 4;
  const base = options.baseUrl.replace(/\/$/, "");
  const origin = new URL(base).origin;
  const stallMs = options.stallMs ?? 60_000;
  // Drosselung je Postfach (#338): `/me` und `/users/<ich>` sperren gemeinsam
  const konto = sperrenFuer(options.konto, options.self);
  const report = (req: GraphRequest, res: GraphResponse) => {
    if (!BATCH_PATH.test(req.path)) noteServiceRequest(req.path, res.status, throttleNow(), konto);
    logGraphFailure(req, res);
    options.onRequest?.(req, res);
  };

  /**
   * fetch mit Zeitlimit bis zur Antwort; danach verlängert `arm()` je gelesenem Stück, `done()` beendet die Uhr.
   * `fate(lesend)`: was der Aufrufer nach einem Abbruch beim Aufwachen tut (`lesend` = Antwort schon da, Körper wird
   * gelesen) – nur fürs Zählen im Protokoll, muss zu seinem Weg im `catch` passen.
   */
  async function timedFetch(url: string, init: RequestInit, timeoutMs: number, fate: (reading: boolean) => WakeFate) {
    // Abgelöste Seite (#400, platform/seite.ts): nichts mehr senden; vor schreibenden Anfragen bei der Rust-Seite nachfragen
    await seiteSichern(init.method);
    hookWake();
    const ctrl = typeof AbortController === "function" ? new AbortController() : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let woke = false;
    let reading = false;
    const id = (liveSeq += 1);
    const entry: LiveFetch = {
      fate: () => fate(reading),
      lastAt: Date.now(),
      abort: () => {
        woke = true;
        clearTimeout(timer);
        ctrl?.abort();
      },
    };
    live.set(id, entry);
    const arm = (ms: number) => {
      clearTimeout(timer);
      entry.lastAt = Date.now();
      if (ctrl)
        timer = setTimeout(() => {
          // beim Aufwachen feuern alle fälligen Zeitgeber zugleich: erst nachsehen, ob die App geschlafen hat (dann
          // hat der Zuhörer diesen Abruf schon abgebrochen und zählt ihn mit)
          noteAlive();
          if (woke) return;
          timedOut = true;
          ctrl.abort();
        }, ms);
    };
    const done = () => {
      clearTimeout(timer);
      live.delete(id);
    };
    arm(timeoutMs);
    // fetch-Ersatz ohne AbortSignal (Tests, plugin-http): trotzdem nicht ewig warten
    const aborted = new Promise<never>((_, reject) => ctrl?.signal.addEventListener("abort", () => reject(woke ? new WakeAbort() : new TimeoutError())));
    // still: Antwortkörper verwerfen bzw. Abbruch ohne Zuhörer
    aborted.catch(() => undefined);
    try {
      const res = await Promise.race([doFetch(url, { ...init, signal: ctrl?.signal }), aborted]);
      reading = true;
      arm(stallMs);
      return { res, arm: () => arm(stallMs), done, timedOut: () => timedOut, woke: () => woke };
    } catch (error) {
      done();
      throw woke ? new WakeAbort() : timedOut ? new TimeoutError() : error;
    }
  }

  function urlOf(path: string): string {
    if (/^https?:\/\//.test(path)) {
      // nextLink/deltaLink; keine fremden Adressen mit dem Token beliefern
      if (new URL(path).origin !== origin) throw new Error(t("sync.foreignAddress", { path }));
      return path;
    }
    if (!path.startsWith("/")) throw new Error(t("sync.pathMustStartWith", { path }));
    return base + path;
  }

  // offene Anfrage merken, ohne den Weg der Antwort zu verlängern: der Aufrufer wartet direkt auf `send`
  function request<T = any>(req: GraphRequest): Promise<GraphResponse<T>> {
    // Erzeugen mit Wirkung bei Dritten (#261): nie selbst wiederholen, auch wenn der Aufrufer `once` nicht setzt
    if (!req.once && createsForOthers(req)) req = { ...req, once: true };
    const id = (inflightSeq += 1);
    inflight.set(id, Date.now());
    const out = route<T>(req);
    const drop = () => void inflight.delete(id);
    out.then(drop, drop);
    return out;
  }

  // Lehnt der App-Ordner einmal ab (400 invalidRequest, manche Mandanten), gehen alle weiteren Anfragen dorthin gleich
  // an den Ersatzordner – im Büro kamen sonst je Abgleich vier abgelehnte Anfragen dazu (3258 Warnungen an einem Tag)
  // Gemerkt je Konto über Neustarts hinweg (sonst eine Ablehnung je Start, beide Male mit Warnung im Protokoll)
  let appRootRefused = false;
  const refusedKey = () => `bw.approotRefused:${(options.self?.() ?? "").toLowerCase()}`;
  const refusedBefore = () => {
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem(refusedKey()) === "1";
    } catch {
      return false;
    }
  };
  function route<T = any>(req: GraphRequest): Promise<GraphResponse<T>> {
    if (!APPROOT_PATH.test(req.path)) return send<T>(req);
    if (!appRootRefused && refusedBefore()) appRootRefused = true;
    if (appRootRefused) return send<T>({ ...req, path: req.path.replace(APPROOT_PATH, `/me/drive/root:/${APP_FOLDER_FALLBACK}/`) });
    return send<T>(req).then((out) => {
      if (out.status === 400 && !appRootRefused) {
        appRootRefused = true;
        try {
          if (options.self?.()) localStorage.setItem(refusedKey(), "1");
        } catch {
          // ohne Speicher: gilt für diese Sitzung
        }
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "graph", `App-Ordner lehnt ab (HTTP 400), ab jetzt ${APP_FOLDER_FALLBACK}`);
      }
      return out;
    });
  }

  async function send<T = any>(req: GraphRequest): Promise<GraphResponse<T>> {
    const url = urlOf(req.path);
    let forceToken = false;
    // so lange darf diese Anfrage insgesamt auf Drosselung warten (#332)
    const maxWait = req.maxWaitMs ?? USER_MAX_WAIT_MS;
    let throttleWaited = 0;
    // `$batch`: die Hülle nie selbst wiederholen, die gedrosselten Teile wiederholt der Aufrufer gesammelt (util.ts
    // `batchGet`, #332: vorher bis zu 4 × 20 Teile)
    const batch = BATCH_PATH.test(req.path);
    const paths = batch ? (req.body as { requests?: { url: string }[] } | undefined)?.requests?.map((r) => r.url) ?? [] : [req.path];
    const blockedFor = (now: number) => paths.reduce((ms, path) => Math.max(ms, throttledFor(path, now, konto)), 0);
    const skip = (blocked: number): GraphResponse<T> => {
      for (const path of paths) {
        noteSkipped(path, konto);
        noteAnfrage(batch ? "GET" : req.method, path, 429, Date.now(), { skip: true, ...(req.quelle ? { quelle: req.quelle } : {}) });
      }
      return { status: 429, headers: { "retry-after": String(Math.ceil(blocked / 1000)) }, body: { error: { code: "throttled", message: "throttled" } } as T, notSent: true }; // i18n-ignore (Protokoll)
    };
    for (let attempt = 0; ; attempt += 1) {
      let token: string;
      const breaker = hasBreaker(req.path);
      const start = throttleNow();
      const blocked = blockedFor(start);
      if (blocked > 0) {
        if (blocked + throttleWaited > maxWait || paths.some((p) => hasBreaker(p) && throttledFor(p, start, konto) > 0)) return skip(blocked);
        throttleWaited += blocked;
        await waitRetry(sleep, blocked, 429);
      }
      try {
        token = await withTimeout(options.getToken(forceToken), options.tokenTimeoutMs ?? 60_000);
      } catch (error) {
        // Kein Token (abgemeldet, Freigabe entzogen, Anmeldedienst nicht erreichbar): als Antwort statt Ausnahme – die
        // Warteschlange pausiert dann, statt die Änderung als „gescheitert“ zu verwerfen (Prüfung 20.11.2026, Befund 1)
        const out = tokenFailure(error);
        report(req, out as GraphResponse<T>);
        return out as GraphResponse<T>;
      }
      const headers: Record<string, string> = { accept: "application/json", ...lower(req.headers ?? {}), authorization: `Bearer ${token}` };
      // Text als Standard (Abgleich); wer HTML will (Mailvorschau), sagt es selbst – zwei Angaben verwirft Graph nicht sauber
      const ownBody = /outlook\.body-content-type/i.test(headers.prefer ?? "");
      headers.prefer = ['IdType="ImmutableId"', ownBody ? "" : 'outlook.body-content-type="text"', headers.prefer].filter(Boolean).join(", ");
      let body: BodyInit | undefined;
      if (req.bodyBase64 !== undefined) {
        body = base64ToBytes(req.bodyBase64) as unknown as BodyInit;
        headers["content-type"] ??= req.contentType ?? "application/octet-stream";
      } else if (req.bodyText !== undefined) {
        body = req.bodyText;
        headers["content-type"] ??= req.contentType ?? "text/plain; charset=utf-8";
      } else if (req.body !== undefined) {
        body = JSON.stringify(withImmutableIds(req));
        headers["content-type"] ??= "application/json";
      }
      let res: Response;
      let timed: Awaited<ReturnType<typeof timedFetch>>;
      let t0 = Date.now();
      // Outlook: Platz an der Ampel je Postfach (bis die Antwort gelesen ist; vor dem Warten auf einen Neuversuch frei)
      const release = options.gate ? await options.gate.enter(outlookSlots(req, options.self?.()), { vorrang: req.vorrang }) : () => undefined;
      try {
      // Während Token-Abruf und Warten auf einen Platz kann eine andere Antwort den Dienst gesperrt haben.
      const beforeSend = throttleNow();
      const remaining = blockedFor(beforeSend);
      if (remaining > 0 && beforeSend + remaining > start + blocked) return skip(remaining);
      try {
        t0 = Date.now();
        timed = await timedFetch(url, { method: req.method, headers, body }, req.timeoutMs ?? options.timeoutMs ?? (body === undefined ? 60_000 : 120_000), () => (req.method !== "GET" ? "unclear" : attempt < maxRetries ? "resent" : "aborted"));
        res = timed.res;
      } catch (error) {
        release();
        rec(req, 0, t0);
        // Ohne Antwort ist unklar, ob eine Änderung angekommen ist: GET wiederholen, sonst melden. Nach dem Aufwachen
        // gleich neu senden (die alte Verbindung ist tot, warten bringt nichts)
        if (req.method === "GET" && attempt < maxRetries) {
          if (!(error instanceof WakeAbort)) await waitRetry(sleep, backoff(attempt), 0);
          continue;
        }
        const out = { status: 0, headers: {}, body: networkError(error) as T };
        report(req, out);
        return out;
      }
      if (res.status === 401 && !forceToken) {
        rec(req, 401, t0);
        forceToken = true;
        // still: Antwortkörper verwerfen bzw. Abbruch ohne Zuhörer
        await res.arrayBuffer().catch(() => undefined);
        timed.done();
        continue;
      }
      // Änderungen nur bei 429/503 gleich wiederholen (dann sicher nicht ausgeführt); 500/502/504 lassen den Ausgang offen
      // → Warteschlange prüft vor dem nächsten Versuch, ob es schon angekommen ist (sonst doppelte Mail/Termin/Beitrag).
      // `once` (Senden einer Mail): nur 429 mit Retry-After – ein 503 kann von der Schicht davor kommen, nachdem Exchange
      // schon gesendet hat (Rückmeldung 27.11.2026; bis 0.1.50 wiederholte der Transport auch `POST …/send` bei 503)
      // Schutzschalter (OneNote, #307): 429 nicht in der Anfrage wiederholen – alle Anfragen pausieren gemeinsam, die
      // Antwort nennt die Pause (`retry-after`), die Warteschlange wartet sie ab statt im 9-s-Takt
      if (res.status === 429 && breaker) {
        const pause = noteThrottle(req.method, req.path, 429, retryAfter(res.headers.get("retry-after")), 0, throttleNow(), konto);
        // kodierung-ok: JSON-Fehlermeldung einer Drosselung, nur fürs Protokoll
        const text = await res.text().catch(() => "");
        noteThrottleReason(req, 429, text);
        timed.done();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* Text bleibt */
        }
        const out = { status: 429, headers: { ...pick(res.headers), "retry-after": String(Math.max(1, Math.ceil(pause / 1000))) }, body: parsed as T };
        rec(req, 429, t0, res.headers, parsed);
        report(req, out);
        return out;
      }
      const throttled = res.status === 429 || res.status === 503;
      const after = retryAfter(res.headers.get("retry-after"));
      const wait = after ?? backoff(attempt);
      const again = !batch && attempt < maxRetries && (req.method === "GET" ? RETRY.has(res.status) || res.status === 500 : req.once ? res.status === 429 && after !== undefined : SAFE_RETRY.has(res.status));
      const retry = again && (!throttled || throttleWaited + wait <= maxWait);
      // Die Sperre gilt unabhängig davon, ob diese Anfrage selbst noch wiederholt werden darf.
      if (throttled) {
        if (batch) noteBatchThrottle(paths, res.status, after, konto);
        else noteThrottle(req.method, req.path, res.status, after, retry ? wait : 0, throttleNow(), konto);
      }
      if (retry) {
        if (throttled) throttleWaited += wait;
        noteServiceRequest(req.path, res.status, throttleNow(), konto);
        // kodierung-ok: JSON-Fehlermeldung einer Drosselung, nur fürs Protokoll
        const text = await res.text().catch(() => "");
        if (throttled) noteThrottleReason(req, res.status, text);
        rec(req, res.status, t0, res.headers);
        timed.done();
        release();
        await waitRetry(sleep, wait, res.status);
        continue;
      }
      let resBody: unknown;
      try {
        resBody = await readBody(res, req.responseType, res.ok ? req.onProgress : undefined, timed.arm);
      } catch (error) {
        rec(req, 0, t0);
        // Aufgewacht mitten im Lesen: Lesen gleich neu senden
        if (timed.woke() && req.method === "GET" && attempt < maxRetries) continue;
        // Verbindung mitten in der Antwort abgerissen: wie „keine Antwort“ (Warteschlange pausiert, nichts verworfen)
        const out = { status: 0, headers: {}, body: networkError(timed.woke() ? new WakeAbort() : timed.timedOut() ? new TimeoutError() : error) as T };
        report(req, out);
        return out;
      } finally {
        timed.done();
      }
      const out: GraphResponse<T> = { status: res.status, headers: pick(res.headers), body: resBody as T };
      if (batch) {
        if (!throttled) noteBatchResponse(req, out, konto);
        out.batchRecorded = true;
      }
      rec(req, res.status, t0, out.headers, resBody);
      if (res.status === 429 || res.status === 503) noteThrottleReason(req, res.status, resBody);
      report(req, out);
      return out;
      } finally {
        release();
      }
    }
  }

  /**
   * Upload-Sitzung: vorab berechtigte Adresse, nie mit Token (fremder Host); 5xx/Netz einmal wiederholen. Ein Stück erneut
   * zu senden ist unschädlich (derselbe Byte-Bereich der Sitzung, nichts doppelt); fehlt die Antwort mitten im Lesen, ist
   * der Stand unklar – der Aufrufer prüft (exec.ts `sendChunks`: Status 0 → unknown)
   */
  async function uploadChunk(url: string, bytes: Uint8Array, headers: Record<string, string>, opts: { timeoutMs?: number; retries?: number } = {}): Promise<GraphResponse> {
    if (!/^https:\/\//.test(url) && !url.startsWith(origin)) throw new Error("uploadUrl"); // i18n-ignore (Protokoll)
    // nur eine Ebene wiederholt (#309): `sendChunks` setzt 0 und zählt selbst
    const retries = opts.retries ?? 2;
    for (let attempt = 0; ; attempt += 1) {
      let timed: Awaited<ReturnType<typeof timedFetch>>;
      const t0 = Date.now();
      try {
        // außenwirkung: niemand – Stück einer Upload-Sitzung, die der Aufrufer angelegt hat
        timed = await timedFetch(url, { method: "PUT", headers: { "content-type": "application/octet-stream", ...lower(headers) }, body: bytes as unknown as BodyInit }, opts.timeoutMs ?? options.timeoutMs ?? 120_000, (reading) => (!reading && attempt < retries ? "resent" : "unclear"));
      } catch (error) {
        noteAnfrage("PUT", UPLOAD_PATH, 0, t0);
        if (attempt < retries) {
          await sleep(backoff(attempt));
          continue;
        }
        const out = { status: 0, headers: {}, body: networkError(error) };
        const req = { method: "PUT", path: "/uploadSession" } as const;
        logGraphFailure(req, out);
        options.onRequest?.(req, out);
        return out;
      }
      const res = timed.res;
      noteAnfrage("PUT", UPLOAD_PATH, res.status, t0);
      if ((res.status >= 500 || res.status === 429) && attempt < retries) {
        // still: Antwortkörper verwerfen bzw. Abbruch ohne Zuhörer
        await res.arrayBuffer().catch(() => undefined);
        timed.done();
        await sleep(retryAfter(res.headers.get("retry-after")) ?? backoff(attempt));
        continue;
      }
      let out: GraphResponse;
      try {
        out = { status: res.status, headers: pick(res.headers), body: await readBody(res, "json") };
      } catch (error) {
        out = { status: 0, headers: {}, body: networkError(timed.woke() ? new WakeAbort() : timed.timedOut() ? new TimeoutError() : error) };
      } finally {
        timed.done();
      }
      const req = { method: "PUT", path: "/uploadSession" } as const;
      logGraphFailure(req, out);
      options.onRequest?.(req, out);
      return out;
    }
  }

  /** Stand einer Upload-Sitzung (#309): GET an die uploadUrl, ohne Token, ohne Wiederholung (der Aufrufer zählt) */
  async function uploadStatus(url: string): Promise<GraphResponse> {
    if (!/^https:\/\//.test(url) && !url.startsWith(origin)) throw new Error("uploadUrl"); // i18n-ignore (Protokoll)
    let timed: Awaited<ReturnType<typeof timedFetch>>;
    try {
      timed = await timedFetch(url, { method: "GET" }, 30_000, () => "unclear");
    } catch (error) {
      return { status: 0, headers: {}, body: networkError(error) };
    }
    try {
      const out = { status: timed.res.status, headers: pick(timed.res.headers), body: await readBody(timed.res, "json") };
      options.onRequest?.({ method: "GET", path: "/uploadSession" }, out);
      return out;
    } catch (error) {
      return { status: 0, headers: {}, body: networkError(error) };
    } finally {
      timed.done();
    }
  }

  return { request, uploadChunk, uploadStatus };
}

/**
 * Fehler beim Holen des Tokens als Antwort: Anmeldung nötig / Freigabe fehlt → 401 (`signin`), sonst (Anmeldedienst
 * offline, Schlüsselbund …) → 0 (`network`). Beides pausiert die Warteschlange, nichts wird verworfen.
 */
export function tokenFailure(error: unknown): GraphResponse {
  const message = String((error as Error)?.message ?? error);
  // Entra lehnt ab (AADSTS-Code, falsche App-Daten): Anmeldung nötig statt endlos „keine Verbindung“; vorübergehende
  // Störung des Anmeldedienstes bleibt „keine Verbindung“
  const rejected = /AADSTS\d+|invalid_client|unauthorized_client|invalid_request/i.test(message) && !/temporarily_unavailable|server_error|AADSTS50196|AADSTS90033/i.test(message);
  const signin = rejected || /interaction_required|admin_consent_required|consent_declined|no_account|Nicht angemeldet|Not signed in|Kein Refresh-Token|No refresh token/i.test(message);
  return { status: signin ? 401 : 0, headers: {}, body: { error: { code: signin ? "signin" : "network", message } }, notSent: true };
}

/**
 * Bereich einer Graph-Adresse fürs Protokoll, ohne IDs, Adressen, Datei- oder Ordnernamen:
 * `/users/info@x/mailFolders/AAMk…/messages/delta?$select=…` → `users/…/mailFolders/…/messages/delta`
 */
export function graphArea(path: string): string {
  const rel = path
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/^\/(v1\.0|beta)(?=\/)/, "")
    .split("?")[0]!
    // Pfadadressierung (`root:/Projekte/Kunde:/children`): Ordnernamen nie ins Protokoll
    .replace(/:\/[^:]*(:|$)/g, ":…$1");
  const parts = rel.split("/").filter(Boolean).slice(0, 7);
  return parts.map((p) => (/^[A-Za-z$][A-Za-z$.]{1,39}:?(…:?)?$/.test(p) && !p.includes("..") ? p : "…")).join("/") || "/";
}

const lastLogged = new Map<string, { at: number; more: number }>();

/** Jeder Graph-Fehler ins Protokoll: Methode, Bereich, Status, Fehlercode, request-id (gleiche Fehler höchstens 1×/min) */
export function logGraphFailure(req: GraphRequest, res: GraphResponse, now = Date.now()): string | null {
  if (res.status >= 200 && res.status < 400) return null;
  const area = graphArea(req.path);
  const key = `${req.method} ${area} ${res.status}`;
  const seen = lastLogged.get(key);
  if (seen && now - seen.at < 60_000) {
    seen.more += 1;
    return null;
  }
  lastLogged.set(key, { at: now, more: 0 });
  if (lastLogged.size > 500) lastLogged.clear();
  const err = (res.body as { error?: { code?: unknown; message?: unknown; innerError?: { code?: unknown } } } | null)?.error;
  const code = [err?.code, err?.innerError?.code].filter((c) => typeof c === "string" && /^[\w.-]{1,60}$/.test(c)).join("/");
  // Microsofts Fehlertext sagt oft die Ursache (OneNote-Fehlernummer, warum der App-Ordner ablehnt); ohne Inhalte. Nicht in
  // „…“: das Protokoll-ZIP macht aus Angeführtem ein Kürzel (diagzip.rs), dann stünde dort nur „#ca7d7e“
  const why = typeof err?.message === "string" ? graphMessageShort(err.message) : "";
  const line = `${key}${code ? ` ${code}` : ""}${why ? ` – ${why} –` : ""}${res.headers["request-id"] ? ` request-id ${res.headers["request-id"]}` : ""}${seen?.more ? ` (+${seen.more} gleiche)` : ""}`; // i18n-ignore (Protokoll)
  // App-Ordner 400: gleich danach Ersatzordner (`route`), gemerkt je Konto – kein Warnfall
  appLog(res.status === 404 || (res.status === 400 && APPROOT_PATH.test(req.path)) ? "info" : "warn", "graph", line);
  return line;
}

/**
 * Fehlertext von Microsoft fürs Protokoll, ohne Inhalte: Adressen, Links, Pfade, IDs und Angeführtes werden zu „…“,
 * höchstens 160 Zeichen (Protokoll-ZIP geht an den Support)
 */
const MS_WORDS = new Set(
  "A An The This That It No Not Only One Access Bad Cannot Check Could Default Error Failed Folder Invalid Item Mailbox Please Read Request Requested Resource The Unable Unknown Value Write Conflict Precondition Microsoft Graph API OneNote OneDrive SharePoint Planner Outlook Exchange REST ETag If-Match ID URI URL UTC".split(" "),
);

export function graphMessageShort(message: string): string {
  return message
    .replace(/https?:\/\/\S+/gi, "…")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "…")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "…")
    .replace(/(["'„“‚‘])[^"'„“‚‘]{1,200}\1|„[^“]{1,200}“|'[^']{1,200}'|"[^"]{1,200}"/g, "…")
    .replace(/(^|\s)[A-Za-z]:\\\S*|(^|\s)\/\S+\/\S*/g, "$1$2…")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "…")
    // Namen (Personen, Firmen, Ordner) sind großgeschrieben: nur bekannte Wörter aus Microsofts Fehlertexten bleiben
    .replace(/[A-ZÄÖÜ][\p{L}-]*/gu, (w) => (MS_WORDS.has(w) ? w : "…"))
    .replace(/…(\s*…)+/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Promise mit Zeitgrenze (Token holen): danach `TimeoutError`, das Ergebnis eines späteren Erfolgs verfällt */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new TimeoutError()), ms)));
  // still: verspätete Ablehnung ohne Zuhörer
  p.catch(() => undefined);
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** Zeitlimit überschritten (keine Antwort bzw. Stillstand beim Lesen) */
export class TimeoutError extends Error {
  constructor() {
    super("timeout"); // i18n-ignore (Protokoll)
    this.name = "TimeoutError";
  }
}

/** Beim Aufwachen abgebrochen (#268): für die Warteschlange wie ein Zeitlimit (keine Antwort) */
export class WakeAbort extends TimeoutError {
  constructor() {
    super();
    this.message = "aborted after wake"; // i18n-ignore (Protokoll)
    this.name = "WakeAbort";
  }
}

function networkError(error: unknown) {
  const timeout = error instanceof TimeoutError;
  return { error: { code: timeout ? "timeout" : "network", message: timeout ? (error as Error).message : String((error as Error)?.message ?? error) } }; // i18n-ignore (Protokoll)
}

function lower(h: Record<string, string>) {
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
}

function pick(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KEEP_HEADERS) {
    const v = h.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

async function readBody(res: Response, type: GraphRequest["responseType"], onProgress?: GraphRequest["onProgress"], alive?: () => void): Promise<unknown> {
  if (res.status === 204) return null;
  // Inhalte stückweise: jedes Stück verlängert das Zeitlimit (große Dateien über langsames Netz)
  if (type === "base64") return bytesToBase64(res.body ? await readWithProgress(res, (loaded, total) => (alive?.(), onProgress?.(loaded, total))) : new Uint8Array(await res.arrayBuffer()));
  // kodierung-ok: Antworten der Graph-API (JSON/Text); Dateiinhalte holen alle Wege mit responseType base64
  const text = await res.text();
  if (type === "text") return text;
  if (!text) return null;
  if ((res.headers.get("content-type") ?? "").includes("json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

/** Körper stückweise lesen und den Fortschritt melden (Anhänge, Dateien) */
async function readWithProgress(res: Response, onProgress: NonNullable<GraphRequest["onProgress"]>): Promise<Uint8Array> {
  const total = Number(res.headers.get("content-length")) || undefined;
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  onProgress(0, total);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const backoff = (attempt: number) => Math.min(30_000, 500 * 2 ** attempt);

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Unveränderliche IDs auch in jeder Teilanfrage eines `$batch` (Prüfung 30.11.2026, #288): Graph wendet `Prefer` der
 * äußeren Anfrage nicht auf die Teilanfragen an. Der Puls holt Mails alle 3 s als `$batch` – ohne das kamen dort
 * veränderliche IDs, die nach jedem Verschieben ungültig sind („Mail gibt es nicht mehr“, doppelte Einträge).
 */
export function withImmutableIds(req: { path: string; body?: unknown }): unknown {
  const b = req.body as { requests?: { headers?: Record<string, string> }[] } | undefined;
  if (!/^\/?\$batch(\?|$)/.test(req.path) || !b || !Array.isArray(b.requests)) return req.body;
  return {
    ...b,
    requests: b.requests.map((r) => {
      const h = { ...(r.headers ?? {}) };
      const key = Object.keys(h).find((k) => k.toLowerCase() === "prefer");
      const cur = key ? h[key]! : "";
      if (/IdType\s*=/i.test(cur)) return r;
      if (key) delete h[key];
      h.prefer = ['IdType="ImmutableId"', cur].filter(Boolean).join(", ");
      return { ...r, headers: h };
    }),
  };
}
