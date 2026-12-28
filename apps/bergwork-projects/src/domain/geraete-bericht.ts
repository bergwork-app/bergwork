// Gerätebericht fürs Team (#340, Rückmeldung 18.12.2026: sehen, wie die Ordner bei den anderen im Team synchronisiert
// sind, damit Konflikte auffallen).
//
// Jedes Gerät meldet seinen Zustand über einen austauschbaren Speicher (graph/geraete-berichte.ts: Bibliothek
// „berg:work-Daten“ aus #344, `geraete/<Gerät>.json`; ohne Bibliothek keine Berichte): wer (Entra-ID,
// Anzeigename), welches Gerät (Name, App-Fassung), zuletzt gesehen, je Ablage nur die Zustandsklasse aus #334 (sync,
// verknüpfung, keiner, anderes Konto, fehlt, passt nicht, gewählt) und der Leseweg, der letzte Vergleich lokal ↔ online
// (nur Zahlen), Drosselung, Online-Ausweichablagen und von Bergwork angelegte Orte (nur Zahl und Zeit). Kein lokaler
// Pfad, kein Datei- oder Ordnername. Jedes Gerät schreibt nur seinen eigenen Bericht und löscht nie einen fremden.
//
// Die Lage fürs Team wertet der Überblick aus (features/ueberblick/team.ts, Quelle team-quelle.ts). Doppelt angelegte
// Ordner prüft #346 (platform/ordner-pruefung.ts). Rein, ohne Netz und Oberfläche (Tests daneben).

export const BERICHT_FORMAT = 1;
/** Bei Änderung höchstens so oft schreiben */
export const BERICHT_MIN_ABSTAND_MS = 30 * 60_000;
/** Ohne Änderung so oft als Lebenszeichen („zuletzt gesehen“) */
export const BERICHT_LEBENSZEICHEN_MS = 24 * 3600_000;
/** So viele Online-Ausweichablagen in 24 h gelten als „viel“ */
export const AUSWEICH_VIEL = 5;
/** So viele Ablagen höchstens je Bericht (Projektordner einer großen Hauptablage) */
export const BERICHT_ABLAGEN_MAX = 600;

/** Zustandsklasse des lokalen Orts (#334 `SyncArt` mit „vorhanden“ und „passt“) */
export type LokalKlasse = "sync" | "verknüpfung" | "keiner" | "anderes Konto" | "fehlt" | "passt nicht" | "gewählt";
// i18n-ignore (Zustandscodes in der Datei, nicht für Nutzer)
export const LOKAL_KLASSEN: readonly LokalKlasse[] = ["sync", "verknüpfung", "keiner", "anderes Konto", "fehlt", "passt nicht", "gewählt"];
export type AblageArtB = "main" | "company" | "project" | "other";

export interface BerichtAblage {
  /** Kennung der Ablage, im Team gleich: „main“, Ablage-ID (`root:<Projekt>`, Unternehmensablage) */
  id: string;
  art: AblageArtB;
  /** null = Gerät ohne lokale Ablagen (Web, Handy) */
  lokal: LokalKlasse | null;
  liest: "lokal" | "online" | "keiner";
  /** letzter Vergleich der obersten Ebenen: Zahlen lokal (null = kein lokaler Ordner) und online */
  vergleich?: { lokal: number | null; online: number; gross: boolean };
  /** Online-Ausweichablagen in den letzten 24 h */
  ausweich?: number;
}

export interface GeraeteBericht {
  format: number;
  /** zufällige Gerätekennung (wie in personen.json, kein Name, keine Hardware-ID) */
  geraet: string;
  person: { aad: string; name?: string };
  /** Gerätename */
  name?: string;
  app?: string;
  /** Plattform (windows, darwin, web, ios, android) */
  plattform?: string;
  seen: string;
  drossel: boolean;
  ausweich24h: number;
  angelegt: { n24h: number; zuletzt?: string };
  ablagen: BerichtAblage[];
  /**
   * Vom Überblick (#343) vorgesehen, hier nicht geliefert: Dateikonflikte bräuchten Dateinamen (nicht im Bericht), das
   * Konto des OneDrive-Clients kennt #334 nur als „anderes Konto“. Fremde Berichte können sie mitbringen.
   */
  konflikte?: { datei: string; ablage?: string; staende?: { name: string; at: string }[] }[];
  konto?: string;
}

/** Inhalt ohne „zuletzt gesehen“: gleich = nichts geändert */
export type BerichtInhalt = Omit<GeraeteBericht, "seen" | "format" | "konflikte" | "konto">;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const str = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);
const ARTEN = new Set<string>(["main", "company", "project", "other"]);
const KLASSEN = new Set<string>(LOKAL_KLASSEN);
const WEGE = new Set<string>(["lokal", "online", "keiner"]);

/** Gelesene Datei prüfen; unbekannte Bauart bzw. Kaputtes = null (stört nichts) */
export function parseBericht(json: unknown): GeraeteBericht | null {
  if (!isObj(json) || json.format !== BERICHT_FORMAT) return null;
  const geraet = str(json.geraet, 80);
  const seen = str(json.seen, 40);
  if (!geraet || !seen || Number.isNaN(Date.parse(seen)) || !isObj(json.person) || !str(json.person.aad, 80)) return null;
  const ablagen: BerichtAblage[] = [];
  for (const raw of Array.isArray(json.ablagen) ? json.ablagen.slice(0, BERICHT_ABLAGEN_MAX) : []) {
    if (!isObj(raw) || !str(raw.id, 120) || !ARTEN.has(raw.art as string) || !WEGE.has(raw.liest as string)) continue;
    const lokal = raw.lokal === null ? null : KLASSEN.has(raw.lokal as string) ? (raw.lokal as LokalKlasse) : undefined;
    if (lokal === undefined) continue;
    const v = isObj(raw.vergleich) && num(raw.vergleich.online) !== undefined && (raw.vergleich.lokal === null || num(raw.vergleich.lokal) !== undefined) ? { lokal: raw.vergleich.lokal as number | null, online: raw.vergleich.online as number, gross: raw.vergleich.gross === true } : undefined;
    const ausweich = num(raw.ausweich);
    ablagen.push({ id: raw.id as string, art: raw.art as AblageArtB, lokal, liest: raw.liest as BerichtAblage["liest"], ...(v ? { vergleich: v } : {}), ...(ausweich ? { ausweich } : {}) });
  }
  const angelegt = isObj(json.angelegt) ? json.angelegt : {};
  const konflikte: NonNullable<GeraeteBericht["konflikte"]> = [];
  for (const k of Array.isArray(json.konflikte) ? json.konflikte.slice(0, 100) : [])
    if (isObj(k) && str(k.datei, 300)) konflikte.push({ datei: k.datei as string, ...(str(k.ablage, 120) ? { ablage: k.ablage as string } : {}), ...(Array.isArray(k.staende) ? { staende: k.staende.filter((x): x is { name: string; at: string } => isObj(x) && !!str(x.name) && !!str(x.at, 40)).slice(0, 10) } : {}) });
  const zuletzt = str(angelegt.zuletzt, 40);
  return {
    format: BERICHT_FORMAT,
    geraet,
    person: { aad: json.person.aad as string, ...(str(json.person.name) ? { name: json.person.name as string } : {}) },
    ...(str(json.name, 120) ? { name: json.name as string } : {}),
    ...(str(json.app, 40) ? { app: json.app as string } : {}),
    ...(str(json.plattform, 20) ? { plattform: json.plattform as string } : {}),
    seen,
    drossel: json.drossel === true,
    ausweich24h: num(json.ausweich24h) ?? 0,
    angelegt: { n24h: num(angelegt.n24h) ?? 0, ...(zuletzt && !Number.isNaN(Date.parse(zuletzt)) ? { zuletzt } : {}) },
    ablagen,
    ...(konflikte.length ? { konflikte } : {}),
    ...(str(json.konto, 200) ? { konto: json.konto as string } : {}),
  };
}

/** Stabile Unterschrift des Inhalts (Reihenfolge der Ablagen egal) */
export function berichtSig(b: BerichtInhalt): string {
  const ablagen = [...b.ablagen].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return JSON.stringify({ ...b, ablagen });
}

/**
 * Jetzt schreiben? Nie geschrieben → ja; geändert → frühestens BERICHT_MIN_ABSTAND_MS nach dem letzten Schreiben;
 * unverändert → als Lebenszeichen nach BERICHT_LEBENSZEICHEN_MS.
 */
export function berichtFaellig(last: { sig: string; at: number } | null | undefined, sig: string, now: number): boolean {
  if (!last) return true;
  const seit = now - last.at;
  if (sig !== last.sig) return seit >= BERICHT_MIN_ABSTAND_MS;
  return seit >= BERICHT_LEBENSZEICHEN_MS;
}

/** Datei zum Schreiben */
export const berichtDoc = (inhalt: BerichtInhalt, now: number): GeraeteBericht => ({ format: BERICHT_FORMAT, ...inhalt, seen: new Date(now).toISOString() });
