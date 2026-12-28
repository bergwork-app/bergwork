// Protokoll der App (`app.log` neben `auth.log` im Datenordner, Windows: `%APPDATA%\app.bergwork.projects\`).
// Die Rust-Seite schreibt (Größe begrenzt, eine ältere Datei `app.1.log`), hier wird gesammelt und gebündelt
// geschickt. Hinein gehören nur Bereiche, Anzahlen, Dauer, HTTP-Status, Fehlermeldungen und Stacks – nie Tokens,
// Mail-/Dateiinhalte, Betreffzeilen oder Namen. Aufrufer geben deshalb nur technische Angaben weiter; zusätzlich
// kürzt `scrub` lange tokenartige Folgen und Mailadressen (die Rust-Seite noch einmal).
// Ohne Tauri (Web-Vorschau, Tests) bleibt es bei der Konsole und dem Speicher der letzten Zeilen (Fehlerbericht).

import { kennzeichnenFehlerAbholen, seitenNummer, tauriAufruf } from "./seite";
type Level = "info" | "warn" | "error";

interface Line {
  level: Level;
  msg: string;
}

const MAX_LINE = 4000;
/** Die letzten Zeilen dieser Sitzung (Fehlerbericht ohne Dateizugriff) */
const recent: string[] = [];
let queue: Line[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let installed = false;
const started = typeof performance !== "undefined" ? performance.now() : 0;

const internals = () => tauriAufruf();

/**
 * Graph-Pfadadressierung: `…/root:/Projekte/Plan.pdf:/content`, `…/items/<id>:/Name.pdf:/createUploadSession`. Der Name
 * steht sonst im Klartext im Protokoll – so kam am 17.12.2026 ein Dateiname über eine abgelehnte Upload-Sitzung ins
 * Diagnose-ZIP (#330, Fehlerkatalog #328 A31). Name bis `:` bzw. `?`; schon gekürzte (`#…`, `…`) bleiben.
 */
const GRAPH_NAME = /(\/(?:root|approot|items\/[^/\s:?]+)):\/(?!\/)([^:?\n]+)/g;

/** Name fürs Protokoll: Kurz-Kennung und Endung, `Plan Müller.pdf` → `#a1b2c3.pdf` */
export function nameKurz(name: string): string {
  let plain = name.trim();
  try {
    plain = decodeURIComponent(plain);
  } catch {
    /* nicht kodiert */
  }
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(plain)?.[1];
  return `${kurz(plain)}${ext ? `.${ext.toLowerCase()}` : ""}`;
}

/** Lange tokenartige Folgen, Mailadressen und Namen in Graph-Pfaden unkenntlich machen */
export function scrub(text: string): string {
  return text
    .replace(GRAPH_NAME, (all, pre: string, name: string) => (name.startsWith("#") || name.startsWith("…") ? all : `${pre}:/${nameKurz(name)}`))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[mail]")
    .replace(/[A-Za-z0-9\-_.~+/=%]{40,}/g, "[…]")
    .slice(0, MAX_LINE);
}

function send() {
  timer = undefined;
  const lines = queue;
  queue = [];
  const api = internals();
  if (!api || !lines.length) return;
  // still: Protokoll darf nie stören
  void api.invoke("app_log", { lines }).catch(() => undefined);
}

const taps = new Set<(level: Level, text: string) => void>();

/** Zeilen mitlesen (Tests des Team-Protokolls); liefert die Abmeldung */
export function onAppLog(fn: (level: Level, text: string) => void): () => void {
  taps.add(fn);
  return () => void taps.delete(fn);
}

/** Eine Zeile ins Protokoll; `error` wird sofort geschickt (das Fenster kann gleich danach sterben) */
export function appLog(level: Level, area: string, msg: string): void {
  const text = scrub(`[${area}] ${msg}`);
  for (const fn of taps) fn(level, text);
  const at = ((performance.now() - started) / 1000).toFixed(1);
  recent.push(`+${at}s ${level} ${text}`);
  if (recent.length > 300) recent.splice(0, recent.length - 300);
  queue.push({ level, msg: text });
  if (level === "error") {
    clearTimeout(timer);
    send();
  } else timer ??= setTimeout(send, 1000);
}

/** Gesammelte Zeilen sofort schicken (z. B. vor einem Neuladen der Seite) */
export function flushLog(): void {
  clearTimeout(timer);
  send();
}

export const logInfo = (area: string, msg: string) => appLog("info", area, msg);

/** Letzte Zeilen dieser Sitzung (für den Fehlerbericht) */
export const recentLog = (): string[] => [...recent];

/** Fehler als Text mit Stack (ohne Inhalte – Meldungen kommen aus dem Code, nicht aus Daten) */
export function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}\n${(error.stack ?? "").split("\n").slice(1, 14).join("\n")}`;
  return String(error);
}

const argText = (a: unknown) => (a instanceof Error ? errorText(a) : typeof a === "string" ? a : (() => {
  try {
    return JSON.stringify(a)?.slice(0, 300) ?? String(a);
  } catch {
    return String(a);
  }
})());

/** Tauris Antwort auf die eigene Drop-Nachricht (#305, features/files/incoming.ts `postDrop`): für Tauri kein Aufruf,
 * darum `console.error` mit genau dieser Kennung – kein Fehler der App, nicht ins Protokoll */
const tauriDropAnswer = (text: string) => text.includes('invalid type: string "bergwork-drop:') && text.includes("expected struct Message");

/** Konsole, `window.onerror`, unbehandelte Promise-Fehler und Messpunkte ins Protokoll; einmal beim Start */
export function installAppLog(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  // Seitenschutz (#400): ohne Schutz gestartet, weil das Kennzeichnen scheiterte
  const ohneSchutz = kennzeichnenFehlerAbholen();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (ohneSchutz) appLog("warn", "seite", `Seitennummer nicht gesetzt, Start ohne Schutz: ${ohneSchutz.slice(0, 120)}`);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  else if (tauriAufruf() && !seitenNummer() && !import.meta.env.DEV) appLog("info", "seite", "keine Seitennummer in der Seite, Start ohne Schutz");
  for (const level of ["error", "warn"] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      try {
        const text = args.map(argText).join(" ");
        if (!tauriDropAnswer(text)) appLog(level, "console", text);
      } catch {
        /* Protokoll darf nie selbst stören */
      }
    };
  }
  // protokoll-namen-ok: `e.filename` ist die Skriptadresse der App
  window.addEventListener("error", (e) => appLog("error", "window", `${e.message} @ ${e.filename}:${e.lineno}:${e.colno}\n${e.error ? errorText(e.error) : ""}`));
  window.addEventListener("unhandledrejection", (e) => appLog("error", "promise", errorText(e.reason)));
  window.addEventListener("beforeunload", () => send());
  // Versteckte Entwicklerwerkzeuge (Release mit Tauri-Feature `devtools`): Strg+Umschalt+Alt+I
  window.addEventListener("keydown", (e) => {
    // still: Protokoll darf nie stören
    if (e.ctrlKey && e.shiftKey && e.altKey && e.key.toLowerCase() === "i") void internals()?.invoke("app_open_devtools").catch(() => undefined);
  });
  // Speicher des Fensters (nur Chromium/WebView2) alle 30 s, solange etwas passiert
  const mem = (performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  if (mem) {
    let last = 0;
    setInterval(() => {
      const mb = Math.round(mem.usedJSHeapSize / 1e6);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (Math.abs(mb - last) >= 25) logInfo("speicher", `JS-Heap ${mb} MB von ${Math.round(mem.jsHeapSizeLimit / 1e6)} MB`);
      last = mb;
    }, 30_000);
  }
}

// ---------------------------------------------------------------- Speicher und Lebenszeichen (#330, Lücke 5)

/** Ab hier warnt das Protokoll (am 15.12.2026 stürzte der Fenster-Prozess bei 4,2 GB ab) */
export const HEAP_WARN_MB = 2500;
const HEAP_WARN_EVERY_MS = 3_600_000;
let heapParts: (() => Record<string, number>) | undefined;
let heapWarnAt = Number.NEGATIVE_INFINITY;

/** Anzahlen der Store-Bereiche für die Warnzeile (billig: nur Längen) */
export function setHeapParts(fn: (() => Record<string, number>) | undefined): void {
  heapParts = fn;
}

/** Warnzeile ab {@link HEAP_WARN_MB}, höchstens einmal je Stunde; gibt die Zeile zurück */
export function heapWarnung(mb: number, now = Date.now()): string | null {
  if (mb < HEAP_WARN_MB || now - heapWarnAt < HEAP_WARN_EVERY_MS) return null;
  heapWarnAt = now;
  let teile = "";
  try {
    const parts = heapParts?.() ?? {};
    teile = Object.entries(parts)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, n]) => `${k} ${n}`)
      .join(", ");
  } catch {
    /* Protokoll darf nie selbst stören */
  }
  // i18n-ignore (Protokoll)
  const line = `JS-Heap ${mb} MB über ${HEAP_WARN_MB} MB${teile ? ` – größte Bereiche nach Anzahl: ${teile}` : ""}`;
  appLog("warn", "speicher", line);
  return line;
}

/** Nur für Tests */
export function resetHeapWarnung(): void {
  heapWarnAt = Number.NEGATIVE_INFINITY;
  heapParts = undefined;
}

let pulsTimer: ReturnType<typeof setInterval> | undefined;

/**
 * Lebenszeichen alle 30 s an die Lauf-Marke (src-tauri/src/lauf.rs): beim nächsten Start steht im Protokoll, wann der
 * Lauf zuletzt lebte und mit welchem Heap – nur im Hauptfenster
 */
export function startLaufPuls(): void {
  const api = internals();
  if (!api || pulsTimer) return;
  const beat = () => {
    const mb = heapMb();
    if (mb !== null) heapWarnung(mb);
    // still: Protokoll darf nie stören
    void api.invoke("app_lauf_puls", { heapMb: mb }).catch(() => undefined);
  };
  beat();
  pulsTimer = setInterval(beat, 30_000);
}

/** Messpunkt mit Zeit seit Start */
export function logMark(name: string, extra = ""): void {
  // i18n-ignore (Protokoll, nicht für Nutzer) – protokoll-namen-ok: Name des Messpunkts
  logInfo("start", `${name} nach ${Math.round(performance.now())} ms${extra ? ` ${extra}` : ""}`);
}

/** JS-Heap in MB (WebView2/Chromium), sonst null */
export function heapMb(): number | null {
  const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? Math.round(mem.usedJSHeapSize / 1e6) : null;
}

// ---------------------------------------------------------------- Kennungen kürzen (Team-Protokoll, platform/teamlog.ts)

/** Kurz-Hash einer Kennung (FNV-1a, 24 Bit): gleich auf allen Geräten; leer → „–“ */
export function kurz(id: string | null | undefined): string {
  if (!id) return "–";
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `#${(h >>> 0).toString(16).padStart(8, "0").slice(0, 6)}`;
}

/**
 * ETag gekürzt: Graph-Dateien tragen `"{<Element-ID>},<Fassung>"` → `#a1b2c3.12` (Element gehasht, Fassung lesbar –
 * so sieht man auf einen Blick, ob zwei Personen dieselbe Fassung gesehen haben); andere ETags ganz gehasht.
 */
export function etagKurz(etag: string | null | undefined): string {
  if (!etag) return "–";
  const raw = etag.replace(/^W\//, "").replace(/^"|"$/g, "");
  const m = /^\{?([^{},]+)\}?,(\d+)$/.exec(raw);
  return m ? `${kurz(m[1]!.toLowerCase())}.${m[2]}` : kurz(raw);
}

/** ETag-Wechsel „alt→neu“ bzw. nur „neu“ */
export const etagWechsel = (before: string | null | undefined, after: string | null | undefined) =>
  !before || before === after ? etagKurz(after) : `${etagKurz(before)}→${etagKurz(after)}`;
