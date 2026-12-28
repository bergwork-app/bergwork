// Netz und Uhr im Protokoll (#330, Fehlerkatalog #328 C1/C3/C4). Vorher stand bei einer Störung je Anfrage nur
// „0 network – Failed to fetch“ da: seit wann, ob es vorbei ist, ob das Netz weg war oder ein Proxy bzw. eine TLS-Prüfung
// Graph sperrte, und ob die Geräteuhr stimmt, ließ sich aus dem ZIP nicht sagen. Jetzt:
//   [netz] offline seit 10:02:11 (TypeError: Failed to fetch, Browser meldet online)
//   [netz] Graph nicht erreichbar (zertifikat), Anmeldedienst schon – Proxy, Firewall oder TLS-Prüfung?
//   [netz] wieder online nach 842 s (17 Anfragen ohne Verbindung)
//   [uhr] Geräteuhr weicht 7 min von Microsoft ab (geht vor)
// Beobachtet wird der fetch des Graph-Transports (graph/sync.ts reicht ihn durch `netzFetch`): eine Antwort, egal
// welcher Status, heißt online; ein Fehler ohne Antwort (nicht abgebrochen) heißt offline. Die Gegenprobe (Graph und
// Anmeldedienst direkt, mit `Date`-Kopf, den die Webview nicht herausgibt) macht die Rust-Seite
// (src-tauri/src/netzpruefung.rs): einmal nach dem Start, nach dem Aufwachen, beim Wegfall und beim Wiederkommen.

import { appLog } from "./applog";
import { onWake } from "./wake";
import { tauriAufruf } from "./seite";

export interface NetzZiel {
  erreichbar: boolean;
  status?: number | null;
  /** `dns` | `verbindung` | `zeit` | `zertifikat` | `tls` | `proxy` | `sonst` */
  art?: string | null;
  /** Gerät minus Microsoft in Sekunden */
  uhrS?: number | null;
}
export interface NetzPruefung {
  graph: NetzZiel;
  anmeldung: NetzZiel;
}
export type NetzAnlass = "start" | "aufwachen" | "offline" | "online";

/** Ab dieser Abweichung warnt das Protokoll (Token-Gültigkeit, `Retry-After` als Datum) */
export const UHR_GRENZE_S = 120;

const internals = () => tauriAufruf();

let pruefer: (() => Promise<NetzPruefung | null>) | null = null;
let offlineSeit: number | null = null;
let ohneVerbindung = 0;
let uhrGemeldet: number | null = null;
let installiert = false;

/** wie die Zeitstempel des Protokolls: UTC */
const zeit = (ms: number) => `${new Date(ms).toISOString().slice(11, 19)}Z`;
/** Gegenprobe höchstens so oft (außer beim Wegfall) */
const PRUEF_ABSTAND_MS = 30_000;
let geprueftAt = Number.NEGATIVE_INFINITY;
const browserOnline = () => (typeof navigator === "undefined" ? "?" : navigator.onLine === false ? "offline" : "online");

function grund(error: unknown): string {
  const e = error as { name?: unknown; message?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : "Fehler"; // i18n-ignore (Protokoll)
  const message = typeof e?.message === "string" ? e.message.split("\n")[0]!.slice(0, 80) : "";
  return message ? `${name}: ${message}` : name;
}

function abgebrochen(error: unknown, init?: RequestInit): boolean {
  return init?.signal?.aborted === true || (error as { name?: unknown } | null)?.name === "AbortError";
}

/** Gegenprobe vorgeben (Tests); `null` = Rust-Seite, sonst keine */
export function setNetzPruefung(fn: (() => Promise<NetzPruefung | null>) | null): void {
  pruefer = fn;
}

function standardPruefung(): Promise<NetzPruefung | null> {
  const api = internals();
  return api ? api.invoke<NetzPruefung>("netz_pruefen") : Promise.resolve(null);
}

/** Uhr gegen Microsoft: Warnung ab {@link UHR_GRENZE_S}, erneut nur bei deutlich anderer Abweichung */
export function uhrPruefen(abweichungS: number | null | undefined, anlass: NetzAnlass): string | null {
  if (typeof abweichungS !== "number" || !Number.isFinite(abweichungS)) return null;
  const aus = Math.abs(abweichungS) > UHR_GRENZE_S;
  let line: string | null = null;
  if (aus && (uhrGemeldet === null || Math.abs(uhrGemeldet - abweichungS) > 60)) {
    const min = Math.round(Math.abs(abweichungS) / 60);
    // i18n-ignore (Protokoll)
    line = `Geräteuhr weicht ${min} min von Microsoft ab (${abweichungS > 0 ? "geht vor" : "geht nach"}, ${anlass})`;
    appLog("warn", "uhr", line);
    uhrGemeldet = abweichungS;
  } else if (!aus && (anlass === "start" || uhrGemeldet !== null)) {
    // i18n-ignore (Protokoll)
    line = `Geräteuhr stimmt (Abweichung ${Math.round(abweichungS)} s, ${anlass})`;
    appLog("info", "uhr", line);
    uhrGemeldet = null;
  }
  return line;
}

/** Ergebnis der Gegenprobe deuten: Netz weg, Proxy/Firewall, Zertifikat, oder nur das Fenster betroffen */
export function deute(p: NetzPruefung): string {
  const g = p.graph;
  const a = p.anmeldung;
  // i18n-ignore-start (Protokoll)
  if (!g.erreichbar && (g.art === "zertifikat" || g.art === "tls")) return `Graph nicht erreichbar (${g.art}), Anmeldedienst ${a.erreichbar ? "schon" : `auch nicht (${a.art ?? "?"})`} – TLS-Prüfung durch Proxy oder Virenschutz?`;
  if (!g.erreichbar && a.erreichbar) return `Graph nicht erreichbar (${g.art ?? "?"}), Anmeldedienst schon – Proxy, Firewall oder Störung bei Microsoft?`;
  if (!g.erreichbar && g.art === "proxy") return "Proxy lehnt ab (Graph und Anmeldedienst)";
  if (!g.erreichbar) return `keine Verbindung zu Microsoft (Graph ${g.art ?? "?"}, Anmeldedienst ${a.art ?? "?"}) – Netz weg`;
  if (!a.erreichbar) return `Anmeldedienst nicht erreichbar (${a.art ?? "?"}), Graph schon`;
  return `Graph und Anmeldedienst aus der App erreichbar (HTTP ${g.status ?? "?"}), das Fenster nicht – Proxy-Einstellung von Windows bzw. WebView?`;
  // i18n-ignore-end
}

/** Gegenprobe mit Protokollzeilen; gibt die Deutung zurück (Tests) */
export async function pruefeNetz(anlass: NetzAnlass, now = Date.now()): Promise<string | null> {
  if (anlass !== "offline" && now - geprueftAt < PRUEF_ABSTAND_MS) return null;
  geprueftAt = now;
  let p: NetzPruefung | null = null;
  try {
    p = await (pruefer ?? standardPruefung)();
  } catch {
    return null;
  }
  if (!p) return null;
  uhrPruefen(p.graph.uhrS ?? p.anmeldung.uhrS, anlass);
  if (anlass !== "offline" || offlineSeit === null) return null;
  const line = deute(p);
  appLog(p.graph.erreichbar ? "info" : "warn", "netz", line);
  return line;
}

/** Fehler ohne Antwort (kein Abbruch durch Zeitlimit bzw. Aufwachen) */
export function netzFehler(error: unknown, now = Date.now()): void {
  ohneVerbindung += 1;
  if (offlineSeit !== null) return;
  offlineSeit = now;
  // i18n-ignore (Protokoll)
  appLog("warn", "netz", `offline seit ${zeit(now)} (${grund(error)}, Browser meldet ${browserOnline()})`);
  void pruefeNetz("offline");
}

/** Antwort von Microsoft (gleich welcher Status) */
export function netzAntwort(now = Date.now()): void {
  if (offlineSeit === null) return;
  const s = Math.round((now - offlineSeit) / 1000);
  // i18n-ignore (Protokoll)
  appLog("info", "netz", `wieder online nach ${s} s (${ohneVerbindung} Anfragen ohne Verbindung)`);
  offlineSeit = null;
  ohneVerbindung = 0;
  void pruefeNetz("online");
}

/** Stand (Diagnose, Tests) */
export const netzStand = () => ({ offlineSeit, ohneVerbindung });

/** Nur für Tests */
export function resetNetz(): void {
  offlineSeit = null;
  ohneVerbindung = 0;
  uhrGemeldet = null;
  pruefer = null;
  geprueftAt = Number.NEGATIVE_INFINITY;
}

function installieren(): void {
  if (installiert) return;
  installiert = true;
  onWake(() => {
    setTimeout(() => void pruefeNetz("aufwachen"), 10_000);
  });
  if (typeof window !== "undefined") window.addEventListener("offline", () => netzFehler(new Error("offline-Ereignis")));
  setTimeout(() => void pruefeNetz("start"), 20_000);
}

/**
 * fetch des Graph-Transports beobachten – nur gegen Microsoft Graph in der App (nicht gegen den Prüfserver der Tests,
 * dort bleibt der fetch unverändert); das Verhalten des fetch bleibt gleich.
 */
export function netzFetch(inner: typeof fetch | undefined, baseUrl: string, beobachten = /^https:\/\/graph\.microsoft\.com\//.test(baseUrl) && !!internals()): typeof fetch | undefined {
  if (!beobachten) return inner;
  installieren();
  return async (input, init) => {
    try {
      const res = await (inner ?? fetch)(input, init);
      netzAntwort();
      return res;
    } catch (error) {
      if (!abgebrochen(error, init)) netzFehler(error);
      throw error;
    }
  };
}
