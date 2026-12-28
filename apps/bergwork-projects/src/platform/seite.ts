// Nummer dieser Seite (#400) – **nur unter Android**: Rust vergibt sie beim Ausliefern der Seite, fortlaufend
// (`<meta name="bergwork-seite">`, src-tauri/src/seite.rs `NUMMERN`). Jeder Aufruf an die Rust-Seite trägt sie in der
// Kopfzeile; je Fenster führt Rust nur Aufrufe der zuletzt ausgelieferten Seite aus – eine ältere löst eine jüngere nie ab,
// unabhängig von der Uhr. Android lief nach dem Neuerzeugen der Activity die alte Seite unsichtbar weiter und schrieb ihre
// überholte Warteschlange zurück.
// Am Desktop gibt es keine Nummer und damit keinen Schutz: WebKitGTK registriert `tauri://` nur einmal je Web-Kontext, der
// Handler des Hauptfensters vergab die Nummern der Projektfenster unter `main` und sperrte das Hauptfenster aus
// (f7095a598 unter Linux, Datenverlust). Ohne Nummer reicht `seiteAufruf` Argumente und Fehler unverändert durch.
//
// Aufrufweg: Tauri legt `__TAURI_INTERNALS__.invoke` schreibgeschützt an (core.js: `Object.defineProperty(…, { value })`),
// es lässt sich nicht umhüllen (4bc3e612a startete deshalb nicht). Darum geht jeder Aufruf über `seiteAufruf`:
// - eigene Stellen über `tauriAufruf()` (statt `__TAURI_INTERNALS__` direkt; Wächter scripts/seite-aufruf.test.mjs),
// - `@tauri-apps/api` und alles, was dessen core.js einbindet, beim Bauen über platform/tauri-core.ts (vite.config.ts).
// Die Kopfzeile geht immer als einfaches Objekt mit: Android ruft über `window.ipc.postMessage` mit JSON auf (ipc-protocol.js,
// `canUseCustomProtocol = osName !== 'android'`), ein `Headers`-Objekt würde dort zu `{}`; Rust liest `options.headers` als
// Zuordnung von Zeichenketten (tauri ipc/protocol.rs `HeaderMap`).
//
// Abgewiesen: Eine unsichtbare (alte) Seite schweigt – keine Aufrufe, keine Graph-Anfragen (graph/http.ts). Eine
// sichtbare Seite läuft nie stumm weiter: sie lädt einmal von selbst neu (bekommt dabei eine neue, jüngere Nummer);
// geschieht das binnen einer Minute erneut, steht „Änderungen auf diesem Gerät nicht gespeichert“ mit „Neu laden“ da.
// Android lädt nie von selbst neu, dort gleich der Hinweis (siehe `Erholung.selbstNeuLaden`).
// Ohne eigene Abhängigkeiten im Startpfad – läuft als erstes Modul in main.tsx; Texte und Hinweis erst im Fehlerfall.
// Geht beim Kennzeichnen etwas schief, startet die Seite ohne Schutz (nie ohne Start).

export const SEITE_KOPF = "x-bergwork-seite";
/** Antwort der Rust-Seite an eine abgelöste Seite */
export const ABGELOEST = "bergwork:seite-abgeloest";
const META = "bergwork-seite";
/** sessionStorage: Zeitpunkt des letzten selbsttätigen Neuladens (gegen Schleifen) */
const NEU_GELADEN = "bergwork-seite-neu-geladen";
const NEU_LADEN_SPERRE_MS = 60_000;
const HINWEIS_ABSTAND_MS = 30_000;

type Kopfzeilen = HeadersInit | Record<string, string>;
export interface AufrufOptionen {
  headers?: Kopfzeilen;
}
type RohInvoke = (cmd: string, args?: unknown, options?: AufrufOptionen) => Promise<unknown>;
interface Internals {
  invoke?: RohInvoke;
}
/** Wie `__TAURI_INTERNALS__` für die eigenen Stellen: nur `invoke`, mit Seitennummer */
export interface TauriAufruf {
  invoke<T = unknown>(cmd: string, args?: unknown, options?: AufrufOptionen): Promise<T>;
}

/** Was eine abgewiesene Seite tut (Tests ersetzen es) */
export interface Erholung {
  sichtbar(): boolean;
  /**
   * Darf die Seite von selbst neu laden? Android nie (#400): eine WebView, die beim Neuerzeugen der Activity mitten im
   * Start nie an einem Fenster hing und nie pausiert wurde, meldet „visible“ (Chromium `IsClientVisible`) – sie bekäme
   * beim Neuladen die jüngere Nummer und löste die sichtbare Seite ab. Dort nur der Hinweis mit „Neu laden“.
   */
  selbstNeuLaden(): boolean;
  /** einmal, sobald die Seite sichtbar wird */
  wennSichtbar(f: () => void): void;
  neuLaden(): void;
  hinweis(): void;
  jetzt(): number;
  zuletztNeuGeladen(): number | null;
  merkeNeuGeladen(at: number): void;
}

let kennung: string | null = null;
let abgeloest = false;
let erholung: Erholung | null = null;
let erholt = false;
let hinweisAm = -Infinity;
/** Fehler beim Kennzeichnen (für die Protokollzeile, sobald das Protokoll läuft – platform/applog.ts) */
let kennzeichnenFehler: string | null = null;

/** Diese Seite ist nicht mehr die aktuelle ihres Fensters (die Rust-Seite hat einen Aufruf abgewiesen) */
export function seiteAbgeloest(): boolean {
  return abgeloest;
}

/** Nummer dieser Seite (null: ohne Schutz – Entwicklungsserver, Web, Tests, Fehler beim Kennzeichnen) */
export function seitenNummer(): string | null {
  return kennung;
}

/** Fehler beim Kennzeichnen, einmal abholen (fürs Protokoll) */
export function kennzeichnenFehlerAbholen(): string | null {
  const f = kennzeichnenFehler;
  kennzeichnenFehler = null;
  return f;
}

function nummerAusSeite(): string | null {
  const v = globalThis.document?.querySelector?.(`meta[name="${META}"]`)?.getAttribute("content")?.trim();
  return v && /^\d+$/.test(v) ? v : null;
}

const standardErholung: Erholung = {
  sichtbar: () => globalThis.document?.visibilityState === "visible",
  selbstNeuLaden: () => !/Android/i.test(globalThis.navigator?.userAgent ?? ""),
  wennSichtbar: (f) => {
    const doc = globalThis.document;
    if (!doc) return;
    const auf = () => {
      if (doc.visibilityState !== "visible") return;
      doc.removeEventListener("visibilitychange", auf);
      f();
    };
    doc.addEventListener("visibilitychange", auf);
  },
  neuLaden: () => globalThis.location?.reload(),
  hinweis: () => {
    void import("./seite-hinweis")
      .then((m) => m.seiteHinweis())
      .catch(() => undefined /* still: Fehlerbild ohne Oberfläche (Start), der nächste Versuch zeigt ihn */);
  },
  jetzt: () => Date.now(),
  zuletztNeuGeladen: () => {
    try {
      const v = Number(globalThis.sessionStorage?.getItem(NEU_GELADEN));
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  },
  merkeNeuGeladen: (at) => {
    try {
      globalThis.sessionStorage?.setItem(NEU_GELADEN, String(at));
    } catch {
      /* privat */
    }
  },
};

/** Sichtbare Seite: einmal neu laden, sonst Hinweis (höchstens alle 30 s); unsichtbare (alte) Seite: still bleiben */
function erholen() {
  const e = erholung ?? standardErholung;
  const los = () => {
    const jetzt = e.jetzt();
    const zuletzt = e.zuletztNeuGeladen();
    if (!erholt && e.selbstNeuLaden() && (zuletzt === null || jetzt - zuletzt > NEU_LADEN_SPERRE_MS)) {
      erholt = true;
      e.merkeNeuGeladen(jetzt);
      e.neuLaden();
      return;
    }
    erholt = true;
    if (jetzt - hinweisAm < HINWEIS_ABSTAND_MS) return;
    hinweisAm = jetzt;
    e.hinweis();
  };
  try {
    if (e.sichtbar()) los();
    else if (!erholt) e.wennSichtbar(los);
  } catch {
    /* still: Erholen darf nie selbst scheitern; der nächste abgewiesene Aufruf versucht es wieder */
  }
}

/** Kopfzeilen als einfaches Objekt (JSON für `postMessage`), mit der Nummer dieser Seite */
export function mitKennung(headers: Kopfzeilen | undefined, wert: string): Record<string, string> {
  let roh: Record<string, string> = {};
  if (typeof Headers === "function" && headers instanceof Headers) roh = Object.fromEntries(headers.entries());
  else if (Array.isArray(headers)) roh = Object.fromEntries(headers.map(([k, v]) => [k, v]));
  else if (headers) roh = { ...(headers as Record<string, string>) };
  for (const k of Object.keys(roh)) if (k.toLowerCase() === SEITE_KOPF) delete roh[k];
  return { ...roh, [SEITE_KOPF]: wert };
}

const istAbgeloest = (e: unknown) => e === ABGELOEST || (e instanceof Error && e.message === ABGELOEST);

/**
 * Nummer der Seite aus der ausgelieferten Seite lesen (erstes Modul, platform/seite-start.ts). Ohne Nummer
 * (Entwicklungsserver, Web, Tests) kein Schutz; scheitert etwas, ebenso – den Start verhindert es nie.
 */
export function seiteKennzeichnen(opts: { nummer?: string | null; erholung?: Erholung } = {}): void {
  try {
    if (kennung) return;
    const eigene = opts.nummer !== undefined ? opts.nummer : nummerAusSeite();
    if (opts.erholung) erholung = opts.erholung;
    kennung = eigene || null;
  } catch (e) {
    kennung = null;
    kennzeichnenFehler = e instanceof Error ? e.message : String(e);
  }
}

const roheInternals = (): Internals | undefined => (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;

/**
 * Aufruf an die Rust-Seite mit der Nummer dieser Seite. Nach einer Abweisung schlägt jeder weitere Aufruf sofort fehl
 * (sichtbare Seite: erholen). Ohne Nummer unverändert durchgereicht.
 */
export async function seiteAufruf<T = unknown>(cmd: string, args?: unknown, options?: AufrufOptionen, internals: Internals | undefined = roheInternals()): Promise<T> {
  const roh = internals?.invoke;
  // i18n-ignore (interner Fehler, nicht für Nutzer: Aufrufer prüfen vorher `tauriAufruf()`)
  if (typeof roh !== "function") throw new Error("Tauri nicht verfügbar");
  // ohne Nummer genau wie bisher (dieselben Argumente, auch für Tests mit `toHaveBeenCalledWith`)
  if (!kennung) return (await (options !== undefined ? roh.call(internals, cmd, args, options) : args !== undefined ? roh.call(internals, cmd, args) : roh.call(internals, cmd))) as T;
  if (abgeloest) {
    erholen();
    throw ABGELOEST;
  }
  try {
    return (await roh.call(internals, cmd, args, { ...options, headers: mitKennung(options?.headers, kennung) })) as T;
  } catch (e) {
    if (istAbgeloest(e)) {
      abgeloest = true;
      erholen();
    }
    throw e;
  }
}

/** Für die eigenen Stellen statt `__TAURI_INTERNALS__`: `invoke` mit Seitennummer; ohne Tauri `undefined` */
export function tauriAufruf(internals: Internals | undefined = roheInternals()): TauriAufruf | undefined {
  if (typeof internals?.invoke !== "function") return undefined;
  return { invoke: <T>(cmd: string, args?: unknown, options?: AufrufOptionen) => seiteAufruf<T>(cmd, args, options, internals) };
}

const NUR_LESEN = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Vor einer Anfrage nach außen (graph/http.ts): eine abgelöste Seite sendet nichts; vor einer schreibenden Anfrage fragt
 * die Seite die Rust-Seite (ein abgewiesener Aufruf markiert sie als abgelöst). Ohne Nummer nichts.
 */
export async function seiteSichern(method: string | undefined, internals: Internals | undefined = roheInternals()): Promise<void> {
  if (abgeloest) throw new Error(ABGELOEST);
  if (!kennung || typeof internals?.invoke !== "function" || NUR_LESEN.has((method ?? "GET").toUpperCase())) return;
  try {
    await seiteAufruf("seite_pruefen", undefined, undefined, internals);
  } catch (e) {
    if (istAbgeloest(e) || abgeloest) throw new Error(ABGELOEST);
    // andere Fehler (z. B. Befehl fehlt in Tests): nicht am Senden hindern
  }
}

/** Nur für Tests */
export function seiteZuruecksetzen(): void {
  kennung = null;
  abgeloest = false;
  erholung = null;
  erholt = false;
  hinweisAm = -Infinity;
  kennzeichnenFehler = null;
}
