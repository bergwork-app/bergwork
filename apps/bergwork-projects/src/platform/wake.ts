// Aufwachen erkennen (#268, Rückmeldung 27.11.2026): Nach Ruhezustand bzw. angehaltenem Prozess (Windows-Standby hält
// Desktop-Programme an, weckt sie zwischendurch kurz) liefen Abgleich und Update mit Anfragen von vor dem Schlaf weiter
// und hingen bis zum nächsten Aufwachen – das Update kam stundenlang nicht an. Ein Takt alle 5 s vergleicht Wanduhr und
// monotone Uhr mit dem letzten Takt: ist eine von beiden um mehr als `WAKE_GAP_MS` gesprungen, schlief der Rechner
// (bzw. die App). Dann bekommen alle Zuhörer Bescheid (offene Anfragen abbrechen und neu ansetzen, graph/http.ts; Update
// neu prüfen, platform/update.ts; gleich abgleichen, graph/sync.ts) – eine Protokollzeile mit Dauer und Anzahl.
// Jeder Zeitgeber kann `noteAlive()` zuerst rufen (Zeitlimit einer Anfrage, Wächter der Aktivitäten): beim Aufwachen
// feuern alle fälligen Zeitgeber auf einmal, wer zuerst kommt, erkennt es. `visibilitychange` und `online` prüfen sofort.

import { appLog } from "./applog";

/**
 * Ab dieser Lücke zwischen zwei Takten gilt es als Aufwachen. Über einer Minute: eine verborgene Webview drosselt
 * Zeitgeber auf einmal je Minute (Chromium „intensive throttling“), das ist kein Schlaf.
 */
export const WAKE_GAP_MS = 150_000;
const TICK_MS = 5_000;

export interface WakeClock {
  /** Wanduhr (ms seit 1970) */
  wall(): number;
  /** monotone Uhr (ms, beliebiger Nullpunkt) */
  mono(): number;
}

const realClock: WakeClock = {
  wall: () => Date.now(),
  mono: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
};

export interface WakeCounts {
  /** neu gestartete Arbeiten (Update-Prüfung) */
  restarted: number;
  /** Anfragen gleich neu gesendet (Lesen, Stück einer Upload-Sitzung) */
  resent: number;
  /** Änderungen ohne Antwort: an die Warteschlange, die zuerst sucht, ob sie angekommen sind (nie blind wiederholt) */
  unclear: number;
  /** Lesen ohne Versuche mehr: kommt als „keine Antwort“ zurück, der nächste Abgleich holt es */
  aborted: number;
}
/** Ein Zuhörer setzt neu an und sagt, wie viele laufende Schritte (Anfragen, Update …) es waren */
export type WakeListener = (sleptMs: number) => Partial<WakeCounts> | number | void;

let clock = realClock;
let lastWall = clock.wall();
let lastMono = clock.mono();
let timer: ReturnType<typeof setInterval> | undefined;
let wired = false;
const listeners = new Set<WakeListener>();
const onlineListeners = new Set<() => void>();
let lastWake: { at: number; sleptMs: number } | undefined;

/**
 * Jetzt nachsehen, ob die App geschlafen hat. Gibt die Schlafdauer zurück (0 = nicht geschlafen); bei Aufwachen sind
 * alle Zuhörer schon gelaufen.
 */
export function noteAlive(): number {
  const wall = clock.wall();
  const mono = clock.mono();
  const slept = Math.max(wall - lastWall, mono - lastMono);
  lastWall = wall;
  lastMono = mono;
  if (!(slept > WAKE_GAP_MS)) return 0;
  woke(slept);
  return slept;
}

function woke(slept: number) {
  lastWake = { at: clock.wall(), sleptMs: slept };
  const n: WakeCounts = { restarted: 0, resent: 0, unclear: 0, aborted: 0 };
  for (const l of [...listeners]) {
    try {
      const r = l(slept);
      if (typeof r === "number") n.restarted += r;
      else if (r) for (const k of Object.keys(n) as (keyof WakeCounts)[]) n[k] += r[k] ?? 0;
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "aufwachen", `Zuhörer fehlgeschlagen: ${(error as Error)?.message ?? error}`);
    }
  }
  const all = n.restarted + n.resent + n.unclear + n.aborted;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const parts = [n.resent && `${n.resent} Anfragen neu gesendet`, n.unclear && `${n.unclear} Änderungen als unklar an die Suche übergeben`, n.aborted && `${n.aborted} Lese-Anfragen abgebrochen`, n.restarted && `${n.restarted} Arbeiten neu gestartet`].filter(Boolean);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "aufwachen", `aufgewacht nach ${Math.round(slept / 1000)} s, ${all} laufende Schritte neu angesetzt${parts.length ? ` (${parts.join(", ")})` : ""}`);
}

let eventsWired = false;
function wire() {
  if (wired) return;
  wired = true;
  lastWall = clock.wall();
  lastMono = clock.mono();
  timer = setInterval(noteAlive, TICK_MS);
  if (eventsWired) return;
  eventsWired = true;
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => void noteAlive());
  if (typeof window !== "undefined")
    window.addEventListener("online", () => {
      noteAlive();
      for (const l of [...onlineListeners]) l();
    });
}

/** Beim Aufwachen benachrichtigen; Rückgabe des Zuhörers: Anzahl neu angesetzter Schritte (bzw. `WakeCounts`) */
export function onWake(listener: WakeListener): () => void {
  listeners.add(listener);
  wire();
  return () => void listeners.delete(listener);
}

/** Verbindung wieder da (`online`), nach der Prüfung auf Aufwachen */
export function onOnlineAgain(listener: () => void): () => void {
  onlineListeners.add(listener);
  wire();
  return () => void onlineListeners.delete(listener);
}

/** Letztes Aufwachen dieser Sitzung (Diagnose) */
export const lastWakeInfo = () => lastWake;

/** Nur für Tests: Uhr vorgeben (setzt die letzte Beobachtung auf jetzt) */
export function setWakeClock(c: WakeClock | null): void {
  clock = c ?? realClock;
  lastWall = clock.wall();
  lastMono = clock.mono();
}

/** Nur für Tests: Takt und Uhr zurück; die Zuhörer der Module (Transport, Aktivitäten) bleiben wie im Betrieb */
export function resetWake(): void {
  clearInterval(timer);
  timer = undefined;
  wired = false;
  lastWake = undefined;
  setWakeClock(null);
}
