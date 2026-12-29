// Drosselung durch Microsoft 365 (429/503 mit Retry-After), je Dienst: sichtbar machen und nicht den ganzen Abgleich
// aufhalten (Rückmeldung 24.11.2026: die Hälfte der Abgleichszeit war Warten auf Planner, 120 s am Stück, alle 5 Minuten).
//
// - Jede Drosselung steht im Protokoll (Dienst, Status, Retry-After, wie lange gewartet bzw. ausgelassen), ohne Inhalte.
// - Solange ein Dienst gedrosselt ist, steht in der Aktivitäten-Stelle „Microsoft 365 bremst, weiter in N s“.
// - Lesen im Abgleich (`maxWaitMs` an der Anfrage) wartet höchstens kurz; länger gedrosselte Teile lässt es aus, der
//   nächste Abgleich holt sie nach. Weitere Anfragen an denselben Dienst gehen bis zum Ende der Sperre gar nicht erst
//   raus (jede weitere Anfrage verlängert bei Microsoft die Drosselung).
// - #332 (Rückmeldung 17.12.2026, SharePoint 429 `activityLimitReached`): die Sperre gilt bis zum echten Retry-After (nicht mehr
//   höchstens 120 s), auch für Nutzeraktionen (die warten höchstens `USER_MAX_WAIT_MS`); Dauerdrosselung pausiert den
//   Dienst wachsend, dauerhaft nur 429/503 (möglicher Block) meldet sich nach 30 min.

import { appLog } from "../platform/applog";
import type { GraphRequest, GraphResponse } from "./types";
import { mailboxOf } from "./mailbox-gate";

// Nur Protokoll als Abhängigkeit: http.ts und util.ts liegen im Startpfad, die Anzeige (Aktivitäten, Texte) hängt
// graph/throttle-show.ts aus dem Abgleich ein.

/** Dienst einer Graph-Adresse (Microsoft drosselt je Dienst): planner, drive, mail, calendar, teams, onenote, todo, … */
export function serviceOf(path: string): string {
  const rel = path.replace(/^https?:\/\/[^/]+/, "").replace(/^\/(v1\.0|beta)(?=\/)/, "").split("?")[0]!.toLowerCase();
  if (rel.includes("/planner/")) return "planner";
  if (rel.includes("/onenote/")) return "onenote";
  if (rel.includes("/todo/")) return "todo";
  if (/\/(drive|drives|items|sites)(\/|$)/.test(rel) || rel.includes("/root:") || rel.includes("/root/")) return "drive";
  if (/\/(messages|mailfolders)(\/|$)/.test(rel) && !rel.includes("/chats/") && !rel.includes("/channels/")) return "mail";
  if (/\/(events|calendar|calendars|calendarview)(\/|$)/.test(rel)) return "calendar";
  if (/\/(teams|chats|joinedteams|channels)(\/|$)/.test(rel)) return "teams";
  if (/\/(contacts|contactfolders)(\/|$)/.test(rel)) return "contacts";
  return "graph";
}

/**
 * Anfragen ohne eigene Grenze (`maxWaitMs`: Senden, Öffnen, Speichern, Warteschlange) warten auf eine Drosselung
 * insgesamt höchstens so lange; länger gedrosselt → die Antwort 429/503 gleich zurück (bestehender Fehlerweg, die
 * Warteschlange versucht es nach Retry-After wieder). Bis 0.1.77 wartete jede Anfrage bis zu 4 × 120 s (#332).
 */
export const USER_MAX_WAIT_MS = 20_000;

/**
 * Outlook drosselt je App und Postfach (#338, Windows-Abnahme 0.1.78: 429 mit Retry-After 300 auf das Delta des
 * Posteingangs im Puls, der volle Abgleich las dasselbe Postfach 9 s später weiter, 413 Mail-Anfragen in den 300 s).
 * Mail, Kalender und Kontakte sperren darum je Postfach (`mail:me`, `mail:u:<adresse>`, `calendar:g:<gruppe>` …): ein
 * gedrosseltes Postfach hält kein anderes auf. Dauerdrosselung und Block zählen weiter je Dienst.
 */
const BOX_SERVICES = new Set(["mail", "calendar", "contacts"]);
function neueSperren() {
  return {
    self: (): string | undefined => undefined,
    gates: new Map<string, Gate>(),
    storms: new Map<string, Storm>(),
    series: new Map<string, Series>(),
    nachlesen: new Map<string, number>(),
    levels: new Map<string, { level: number; at: number }>(),
  };
}
const konten = new Map<string, ReturnType<typeof neueSperren>>();
let aktiv = neueSperren();

/** Ein Transport behält seine eigenen Sperren, auch bei einer verspäteten Antwort nach dem Wechsel. */
export function sperrenFuer(konto?: string, self?: () => string | undefined) {
  if (konto !== undefined) {
    const bisher = aktiv;
    // Die erste Anmeldung übernimmt bereits vor der Kontobindung gemeldete Sperren.
    aktiv = konten.get(konto) ?? (konten.size ? neueSperren() : aktiv);
    konten.set(konto, aktiv);
    if (bisher !== aktiv) {
      for (const l of blockListeners) l("", undefined);
      for (const l of listeners) l("", 0);
      for (const [k, g] of aktiv.gates) if (g.until > clock()) for (const l of listeners) l(k, g.until);
      for (const [k, s] of aktiv.series) if (s.warned) for (const l of blockListeners) l(k, s.since);
    }
  }
  if (self) aktiv.self = self;
  return aktiv;
}

/** Postfach-Schlüssel: `me` für das eigene, sonst `u:<adresse>` bzw. `g:<gruppe>` */
function boxKey(box: string, konto = aktiv): string {
  const self = konto.self()?.toLowerCase();
  return box === "me" || (self && box === `u:${self}`) ? "me" : box;
}

/** Sperr-Schlüssel einer Graph-Adresse: Dienst, bei Mail/Kalender/Kontakten Dienst und Postfach */
export function gateOf(path: string, konto = aktiv): string {
  const service = serviceOf(path);
  if (!BOX_SERVICES.has(service)) return service;
  const box = mailboxOf(path);
  return box ? `${service}:${boxKey(box, konto)}` : service;
}

/** Sperr-Schlüssel fürs Protokoll und die Anzeige: Dienst ohne Postfach */
export const serviceOfGate = (key: string) => key.split(":")[0]!;

/** Protokoll: welches Postfach (Adressen kürzt applog) */
const gateLabel = (key: string) => {
  const i = key.indexOf(":");
  if (i < 0) return key;
  const box = key.slice(i + 1);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  return `${key.slice(0, i)} ${box === "me" ? "eigenes Postfach" : `Postfach ${box.slice(2)}`}`;
};

interface Gate {
  until: number;
  /** seit dem Beginn der Sperre ausgelassene Anfragen (fürs Protokoll beim Ende) */
  skipped: number;
}

const listeners = new Set<(service: string, until: number) => void>();
let clock: () => number = () => Date.now();

/** Uhr (Tests) */
export function setThrottleClock(now: () => number) {
  clock = now;
}
export const throttleNow = () => clock();

/** Retry-After in Millisekunden. Nur ganze Sekunden oder ein HTTP-Datum. Eine nicht als Zeitpunkt
 * darstellbare Frist würde Dienst und Warteschlange dauerhaft sperren. Gültige Fristen bleiben ungekappt. */
export function retryAfter(value: string | null | undefined): number | undefined {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  const now = clock();
  if (/^\d+$/.test(raw)) {
    const ms = Number(raw) * 1000;
    return Number.isFinite(new Date(now + ms).getTime()) ? ms : undefined;
  }
  // Date.parse allein versteht auch ungültige Sekundenangaben wie "-123" als Datum.
  if (!/^[a-z]{3,9}[, ].*\d{2}:\d{2}:\d{2}/i.test(raw)) return undefined;
  const until = Date.parse(raw);
  return Number.isFinite(until) ? Math.max(0, until - now) : undefined;
}

/** Eine abgewiesene Hülle ist eine Antwort je betroffenem Dienst, mit Sperre je enthaltenem Postfach. */
export function noteBatchThrottle(paths: string[], status: number, after: number | undefined, konto = aktiv) {
  const services = new Set<string>();
  const keys = new Set<string>();
  for (const path of paths) {
    const key = gateOf(path, konto);
    if (keys.has(key)) continue;
    keys.add(key);
    const service = serviceOfGate(key);
    if (!services.has(service)) noteServiceRequest(path, status, clock(), konto);
    services.add(service);
    noteThrottle("GET", path, status, after, 0, clock(), konto);
  }
}

export const retryHeader = (h?: Record<string, string>) => retryAfter(Object.entries(h ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1]);

/** Noch vor Freigabe der Postfach-Plätze auswerten. Die Reihenfolge der Antworten ist beliebig. */
export function noteBatchResponse(req: GraphRequest, res: GraphResponse, konto = aktiv) {
  if (res.notSent || res.batchRecorded) return;
  const teile = (req.body as { requests?: { id: string; url: string; method: string }[] })?.requests ?? [];
  if (res.status === 429 || res.status === 503) {
    noteBatchThrottle(teile.map((r) => r.url), res.status, retryHeader(res.headers), konto);
    return;
  }
  const anfragen = new Map(teile.map((r) => [r.id, r]));
  if (!Array.isArray(res.body?.responses)) return;
  for (const antwort of res.body.responses) {
    const r = anfragen.get(antwort.id);
    if (!r || antwort.status === 424) continue;
    noteServiceRequest(r.url, antwort.status, clock(), konto);
    if (antwort.status === 429 || antwort.status === 503)
      noteThrottle(r.method, r.url, antwort.status, retryHeader(antwort.headers), 0, clock(), konto);
  }
}

/** Neue bzw. verlängerte Sperre melden (Anzeige, graph/throttle-show.ts) */
export function onThrottle(listener: (service: string, until: number) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const left = (key: string, now: number, konto = aktiv) => {
  const g = konto.gates.get(key);
  return g && g.until > now ? g.until - now : 0;
};

/** Wie lange (ms) ist diese Adresse noch gedrosselt (Dienst bzw. ihr Postfach)? 0 = frei */
export function throttledFor(path: string, now = clock(), konto = aktiv): number {
  const service = serviceOf(path);
  const key = gateOf(path, konto);
  return Math.max(left(service, now, konto), key === service ? 0 : left(key, now, konto));
}

/** Wie lange (ms) ist dieser Dienst (`drive`, `mail`, …) als Ganzes noch gedrosselt? 0 = frei */
export function serviceThrottledFor(service: string, now = clock()): number {
  return left(service, now);
}

/**
 * Wie lange (ms) ist dieser Dienst für ein Postfach noch gedrosselt (#338)? `box`: Adresse bzw. `me` (eigenes);
 * ohne Postfach wie `serviceThrottledFor`
 */
export function boxThrottledFor(service: string, box: string | undefined, now = clock()): number {
  const whole = left(service, now);
  if (!box || !BOX_SERVICES.has(service)) return whole;
  return Math.max(whole, left(`${service}:${boxKey(box === "me" ? "me" : `u:${box.toLowerCase()}`)}`, now));
}

/** Nachlesen hat ein eigenes Minutenbudget. Bei Fehlern nur diese Hintergrundarbeit aussetzen. */
export function nachlesePause(path: string, fehler = false) {
  const sperren = aktiv;
  const key = gateOf(path, sperren);
  const now = clock();
  if (fehler) sperren.nachlesen.set(key, now + 60_000);
  return Math.max(throttledFor(path, now), (sperren.nachlesen.get(key) ?? 0) - now);
}

/** Ausgelassene Anfrage zählen (gesperrter Dienst bzw. gesperrtes Postfach) */
export function noteSkipped(path: string, konto = aktiv) {
  const { gates } = konto;
  const service = serviceOf(path);
  const key = gateOf(path, konto);
  const g = (key !== service && left(key, clock(), konto) > 0 ? gates.get(key) : undefined) ?? gates.get(service);
  if (g) g.skipped += 1;
  if (service === "onenote") hourOf(clock()).skipped += 1;
}

/**
 * OneNote-Anfragen je Stunde (#307): Beleg am echten Konto im Diagnose-ZIP. Beim ersten Ereignis einer neuen Stunde eine
 * Zeile `[onenote] anfragen/h <Stunde>Z: N gesendet, M gedrosselt (429), K ausgelassen (Pause)` für die vorige.
 */
const hour = { key: "", sent: 0, throttled: 0, skipped: 0 };
function hourOf(now: number) {
  const key = new Date(now).toISOString().slice(0, 13);
  if (key !== hour.key) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (hour.key && (hour.sent || hour.skipped)) appLog("info", "onenote", `anfragen/h ${hour.key}Z: ${hour.sent} gesendet, ${hour.throttled} gedrosselt (429), ${hour.skipped} ausgelassen (Pause)`);
    Object.assign(hour, { key, sent: 0, throttled: 0, skipped: 0 });
  }
  return hour;
}

/**
 * Dauerdrosselung (#332, Rückmeldung 17.12.2026: SharePoint antwortete über Stunden 429 `activityLimitReached`). Microsoft zählt
 * gedrosselte Anfragen mit und verlängert die Drosselung, wer weiterfragt. Kommen für einen Dienst in 5 min mehr als
 * `STORM_LIMIT` gedrosselte Antworten (Teile eines `$batch` einzeln), pausiert der ganze Dienst, mit jedem weiteren Mal
 * doppelt so lange (1, 2, 4 … höchstens 30 min). Nach 30 min ohne solche Häufung beginnt es wieder bei 1 min.
 */
export const STORM_WINDOW_MS = 5 * 60_000;
export const STORM_LIMIT = 20;
const STORM_FIRST_MS = 60_000;
const STORM_MAX_MS = 30 * 60_000;
const STORM_RESET_MS = 30 * 60_000;
/**
 * Dauerhaft gedrosselt bzw. 503 ohne eine einzige erfolgreiche Antwort (Lücke 8): Microsoft blockiert Apps, die dauerhaft
 * zu viel fragen, dann kommt nur noch 503. Ab `BLOCK_MS` (und mindestens `BLOCK_MIN` solcher Antworten) eine Warnzeile
 * und ein Hinweis in der App (graph/throttle-show.ts), bis wieder eine Antwort durchkommt.
 */
export const BLOCK_MS = 30 * 60_000;
const BLOCK_MIN = 3;

interface Storm {
  hits: number[];
  level: number;
  at: number;
}
interface Series {
  since: number;
  n429: number;
  n503: number;
  warned: boolean;
}
const blockListeners = new Set<(service: string, since: number | undefined) => void>();

/** Dauerhaft gesperrter Dienst (`since`) bzw. wieder erreichbar (`undefined`): Hinweis in der App (graph/throttle-show.ts) */
export function onBlock(listener: (service: string, since: number | undefined) => void): () => void {
  blockListeners.add(listener);
  return () => void blockListeners.delete(listener);
}

/** Seit wann ein Dienst dauerhaft nur gedrosselt bzw. 503 antwortet (gemeldet), sonst nichts */
export function blockedServices(): Record<string, number> {
  return Object.fromEntries([...aktiv.series].filter(([, v]) => v.warned).map(([k, v]) => [k, v.since]));
}

/** Sperre eines Dienstes bzw. Postfachs (`gateOf`) bis `until` (verlängert nur); meldet die Anzeige */
function holdService(key: string, until: number, now: number, konto = aktiv): number {
  const { gates } = konto;
  const g = gates.get(key) ?? { until: 0, skipped: 0 };
  if (until <= g.until) return g.until - now;
  g.until = until;
  gates.set(key, g);
  if (konto === aktiv) for (const l of [...listeners]) l(key, until);
  return until - now;
}

function noteStorm(service: string, now: number, konto = aktiv) {
  const { storms, gates } = konto;
  const s = storms.get(service) ?? { hits: [], level: -1, at: 0 };
  storms.set(service, s);
  s.hits.push(now);
  while (s.hits.length && now - s.hits[0]! >= STORM_WINDOW_MS) s.hits.shift();
  if (s.hits.length <= STORM_LIMIT) return;
  // schon länger pausiert (Schutzschalter, Retry-After): Antworten auf vorher gesendete Anfragen steigern nicht weiter
  const g = gates.get(service);
  const level = s.level >= 0 && now - s.at < STORM_RESET_MS ? s.level + 1 : 0;
  const ms = Math.min(STORM_MAX_MS, STORM_FIRST_MS * 2 ** level);
  const count = s.hits.length;
  s.hits = [];
  if (g && g.until - now >= ms) return;
  s.level = level;
  s.at = now;
  holdService(service, now + ms, now, konto);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "drossel", `${service} pausiert für ${Math.round(ms / 1000)} s (${count} gedrosselt in 5 min)`);
}

function noteSeries(service: string, status: number, now: number, konto = aktiv) {
  const { series } = konto;
  const ok = status >= 200 && status < 400;
  const cur = series.get(service);
  if (ok) {
    if (!cur) return;
    series.delete(service);
    if (cur.warned) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "drossel", `${service} antwortet wieder (nach ${Math.round((now - cur.since) / 60_000)} min, ${cur.n503}× 503, ${cur.n429}× 429)`);
      if (konto === aktiv) for (const l of [...blockListeners]) l(service, undefined);
    }
    return;
  }
  if (status !== 429 && status !== 503) return;
  const s = cur ?? { since: now, n429: 0, n503: 0, warned: false };
  series.set(service, s);
  if (status === 503) s.n503 += 1;
  else s.n429 += 1;
  if (s.warned || now - s.since < BLOCK_MS || s.n429 + s.n503 < BLOCK_MIN) return;
  s.warned = true;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "drossel", `${service} seit ${Math.round((now - s.since) / 60_000)} min ohne erfolgreiche Antwort (${s.n503}× 503, ${s.n429}× 429) – möglicher Block durch Microsoft, Message Center prüfen`);
  if (konto === aktiv) for (const l of [...blockListeners]) l(service, s.since);
}

/**
 * Gesendete Anfrage mit Antwort zählen (Teile eines `$batch` einzeln): OneNote je Stunde, alle Dienste für die
 * Dauerdrosselung und den Block
 */
export function noteServiceRequest(path: string, status: number, now = clock(), konto = aktiv) {
  const service = serviceOf(path);
  if (status === 429 || status === 503) noteStorm(service, now, konto);
  if (status > 0) noteSeries(service, status, now, konto);
  if (service !== "onenote") return;
  const h = hourOf(now);
  h.sent += 1;
  if (status === 429) h.throttled += 1;
}

/**
 * Dienste mit eigenem Schutzschalter (#307, Rückmeldung 03./04.12.2026: OneNote antwortete über 13.000-mal 429 Grund 20166
 * ohne Retry-After, jede Anfrage wiederholte sich nach 1/2/4 s, der nächste Abgleich fragte sofort wieder an): nach
 * einer Drosselung pausieren ALLE Anfragen an den Dienst gemeinsam, ohne Retry-After mit selbst wachsender Pause.
 */
const BREAKER: Record<string, { firstMs: number; maxMs: number; resetMs: number }> = {
  onenote: { firstMs: 30_000, maxMs: 15 * 60_000, resetMs: 30 * 60_000 },
};

/** Hat der Dienst dieser Adresse einen Schutzschalter (alle Anfragen pausieren gemeinsam, keine eigenen Wiederholungen)? */
export const hasBreaker = (path: string) => !!BREAKER[serviceOf(path)];

/**
 * Drosselung melden: ins Protokoll, Sperre bis Retry-After. `waitedMs`: so lange wartet der Aufrufer jetzt (0 = lässt
 * aus, der nächste Abgleich holt nach). Liefert die Sperre in ms (0 = keine).
 */
export function noteThrottle(method: string, path: string, status: number, retryAfterMs: number | undefined, waitedMs: number, now = clock(), konto = aktiv): number {
  const { gates, levels } = konto;
  const service = serviceOf(path);
  let ms = retryAfterMs ?? 0;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "drossel", `${method} ${service} ${status}${gateOf(path, konto) === service ? "" : ` (${gateLabel(gateOf(path, konto)).slice(service.length + 1)})`}, Retry-After ${retryAfterMs === undefined ? "–" : `${Math.round(ms / 1000)} s`}, ${waitedMs > 0 ? `warte ${Math.round(waitedMs / 1000)} s` : "ausgelassen, nächster Abgleich holt nach"}`);
  // Nur 429 löst die wachsende OneNote-Pause aus. Bei 503 gilt weiterhin Retry-After.
  const breaker = status === 429 ? BREAKER[service] : undefined;
  const g = gates.get(service) ?? { until: 0, skipped: 0 };
  if (breaker) {
    // schon pausiert (Antworten auf vorher gesendete Anfragen): nicht weiter steigern
    if (g.until > now) return holdService(service, now + ms, now, konto);
    const prev = levels.get(service);
    const level = prev && now - prev.at < breaker.resetMs ? prev.level + 1 : 0;
    levels.set(service, { level, at: now });
    ms = Math.max(ms, Math.min(breaker.maxMs, breaker.firstMs * 2 ** level));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "drossel", `${service} pausiert: alle Anfragen ${Math.round(ms / 1000)} s (Stufe ${level + 1}, Retry-After ${retryAfterMs === undefined ? "–" : `${Math.round(retryAfterMs / 1000)} s`})`);
  }
  // ohne Retry-After keine Sperre (kurze Störung, wird gleich wiederholt) – außer mit Schutzschalter bzw. bei
  // Dauerdrosselung (`noteStorm`); Outlook je Postfach (#338)
  if (ms <= 0) return 0;
  return holdService(breaker ? service : gateOf(path, konto), now + ms, now, konto);
}

/** Abgelaufene Sperren beenden (mit Protokoll); liefert die noch gesperrten Dienste mit Restzeit */
export function throttleState(now = clock()): Record<string, number> {
  const { gates } = aktiv;
  for (const [key, g] of [...gates]) {
    if (g.until > now) continue;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "drossel", `${gateLabel(key)} wieder frei${g.skipped ? ` (${g.skipped} Anfragen ausgelassen)` : ""}`);
    gates.delete(key);
  }
  return Object.fromEntries([...gates].map(([k, g]) => [k, g.until - now]));
}

/** Alle Sperren aufheben (Tests, Abmelden) */
export function resetThrottle() {
  // Laufende Transporte halten ihre Sperren per Referenz. Auch der nächste Reset muss sie erreichen.
  for (const s of new Set([...konten.values(), aktiv])) {
    s.gates.clear();
    s.levels.clear();
    s.nachlesen.clear();
    s.storms.clear();
    s.series.clear();
  }
  for (const l of [...blockListeners]) l("", undefined);
  Object.assign(hour, { key: "", sent: 0, throttled: 0, skipped: 0 });
  for (const l of [...listeners]) l("", 0);
}
