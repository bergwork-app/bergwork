// Darf berg:work in den lokalen Ordner einer Ablage schreiben? (#334, Rückmeldung 17.12.2026). Die IT hatte die
// OneDrive-Synchronisierung umgehängt, die Projektordner fehlten auf der Platte. 40 Minuten danach legte „Mailanhänge
// ablegen“ unter dem alten Pfad neue Ordner samt Dateien an (Rust `create_dir_all` holte die fehlende Wurzel wieder). Diese
// Ordner standen außerhalb jeder Synchronisierung und kamen nie in Microsoft 365 an.
//
// Lokal geschrieben wird nur, wenn
//  - der Ordner der Ablage auf der Platte da ist,
//  - er zum Sync-Eintrag der richtigen Bibliothek gehört (kein fremdes Konto, keine Verknüpfung, die anderswohin zeigt,
//    kein Eintrag, den der OneDrive-Client nicht mehr führt),
//  - das Ziel in diesem Ordner liegt.
// Sonst geht die Ablage online (platform/filesync.ts `onlineAblegen`). Reine Funktionen, ohne Platte und Zustand testbar.

import type { StorageLocation } from "../domain/types";
import type { SyncRoot } from "./types";
import { normScopeUrl, scopedUrl } from "../domain/sync-scope";

/** Wie der Ordner der Ablage beim OneDrive-Client eingetragen ist */
export type SyncArt = "sync" | "verknüpfung" | "keiner" | "anderes Konto" | "unbekannt";

/** Warum lokal nicht geschrieben wird (Protokoll, ohne Pfade und Namen) */
export type Grund =
  | "Ordner fehlt"
  | "kein Sync-Eintrag"
  | "anderes Konto"
  | "andere Bibliothek"
  | "Verknüpfung zeigt woanders hin"
  | "anderer Ordner der Bibliothek"
  | "außerhalb der Ablage"
  | "online gestellt";

export interface SyncBefund {
  art: SyncArt;
  /** gehört zum Ort der Ablage in Microsoft 365; null = nicht feststellbar (dann entscheidet nur der Ordner selbst) */
  passt: boolean | null;
  /** lokaler Ordner auf diesem Gerät selbst gewählt (nicht aus dem Sync-Eintrag abgeleitet) */
  gewaehlt: boolean;
  grund?: Grund;
}

const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
const key = (p: string, caseless: boolean) => {
  const s = slash(p).normalize("NFC");
  return caseless ? s.toLowerCase() : s;
};

/** Liegt `path` in `dir` (oder ist es derselbe Ordner)? Rein lexikalisch, ohne „..“ */
export function innerhalb(path: string, dir: string, caseless = true): boolean {
  if (!path || !dir || /(^|[\\/])\.\.([\\/]|$)/.test(path)) return false;
  const a = key(path, caseless);
  const b = key(dir, caseless);
  return !!b && (a === b || a.startsWith(`${b}/`));
}

/** Ablage mit Ort in Microsoft 365, dessen lokaler Ordner vom OneDrive-Client kommen muss */
export const inMicrosoft365 = (storage: StorageLocation | undefined): storage is StorageLocation => !!storage && storage.kind !== "network" && !!storage.url;

/**
 * Sync-Eintrag zum lokalen Ordner einer Ablage: der engste Eintrag des OneDrive-Clients, der ihn enthält. `raw` null bzw.
 * leer: nicht gelesen (ältere Hülle, Linux, Tests) – dann nicht feststellbar, nie ein Grund gegen lokal.
 */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
export function syncBefund(rootPath: string, storage: StorageLocation | undefined, raw: readonly SyncRoot[] | null, opts: { me?: string; gewaehlt?: boolean; caseless?: boolean } = {}): SyncBefund {
  const gewaehlt = !!opts.gewaehlt;
  const caseless = opts.caseless ?? true;
  if (!inMicrosoft365(storage)) return { art: "keiner", passt: true, gewaehlt };
  if (!raw?.length) return { art: "unbekannt", passt: null, gewaehlt };
  let entry: SyncRoot | undefined;
  for (const r of raw) if (innerhalb(rootPath, r.path, caseless) && (!entry || slash(r.path).length > slash(entry.path).length)) entry = r;
  if (!entry) return gewaehlt ? { art: "keiner", passt: true, gewaehlt } : { art: "keiner", passt: false, gewaehlt, grund: "kein Sync-Eintrag" };
  const me = opts.me?.toLowerCase();
  if (entry.email && me && entry.email.toLowerCase() !== me) return { art: "anderes Konto", passt: false, gewaehlt, grund: "anderes Konto" };
  // Verknüpfung in „Eigene Dateien“: der Eintrag liegt im OneDrive-Ordner eines Kontos
  const shortcut = entry.kind === "sharepoint" && raw.some((o) => o.kind === "onedrive" && o !== entry && innerhalb(entry!.path, o.path, caseless) && slash(o.path) !== slash(entry!.path));
  const art: SyncArt = shortcut ? "verknüpfung" : "sync";
  if (!entry.url) return { art, passt: null, gewaehlt };
  const lib = normScopeUrl(storage.url);
  const at = normScopeUrl(entry.url);
  const sameLib = lib === at || lib.startsWith(`${at}/`) || at.startsWith(`${lib}/`);
  if (!sameLib) return { art, passt: false, gewaehlt, grund: shortcut ? "Verknüpfung zeigt woanders hin" : "andere Bibliothek" };
  const scoped = scopedUrl({ url: entry.url, scope: entry.scope });
  // Ordner des Eintrags in der Bibliothek nicht zu belegen: nicht feststellbar
  if (scoped === null) return { art, passt: null, gewaehlt };
  // bei einer Verknüpfung ohne bestimmten Ordner lässt sich nicht sagen, welcher Teil der Bibliothek dort liegt
  if (shortcut && entry.scope === undefined) return { art, passt: null, gewaehlt };
  const full = [lib, ...storage.path.split("/").filter(Boolean).map((x) => x.normalize("NFC").toLowerCase())].join("/");
  if (full !== scoped && !full.startsWith(`${scoped}/`)) return { art, passt: false, gewaehlt, grund: shortcut ? "Verknüpfung zeigt woanders hin" : "anderer Ordner der Bibliothek" };
  // Der Ordner selbst darf anders heißen als der Ort in Microsoft 365 (Projekt umbenannt, OneDrive zieht nach, #281)
  return { art, passt: true, gewaehlt };
}
// i18n-ignore-end

/** Was über den Ordner einer Ablage bekannt ist */
export interface LokalLage {
  /** lokaler Ordner der Ablage auf diesem Gerät */
  rootPath: string;
  /** false = beim letzten Einlesen nicht auf der Platte; undefined = noch nicht eingelesen */
  vorhanden?: boolean;
  befund: SyncBefund;
  /** auf diesem Gerät auf „online lesen“ gestellt */
  online?: boolean;
}

/**
 * Darf hierhin lokal geschrieben werden? null = ja, sonst der Grund. `ziel`: Pfad des neuen Eintrags (bzw. sein nächster
 * vorhandener Elternordner); er muss im Ordner der Ablage liegen.
 */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
export function lokalNichtSicher(lage: LokalLage, ziel?: string, caseless = true): Grund | null {
  if (lage.online) return "online gestellt";
  if (lage.vorhanden === false) return "Ordner fehlt";
  if (lage.befund.passt === false) return lage.befund.grund ?? "kein Sync-Eintrag";
  if (ziel !== undefined && !innerhalb(ziel, lage.rootPath, caseless)) return "außerhalb der Ablage";
  return null;
}
// i18n-ignore-end

// ---------------------------------------------------------------- Vergleich lokal ↔ online

/** Einträge der obersten Ebenen: direkt im Ordner der Ablage (Ordner/Dateien) und eine Ebene darunter (Summe) */
export interface Kopf {
  ordner: number;
  dateien: number;
  /** Einträge in den Ordnern der obersten Ebene */
  darunter: number;
  /** online mehr als eine Seite: Zahlen sind Untergrenzen */
  mehr?: boolean;
}

export const kopfSumme = (k: Kopf) => k.ordner + k.dateien + k.darunter;

/** Einträge eines lokalen Einlesens mit Tiefe 2 zählen (`rel` relativ zum Ordner der Ablage) */
export function kopfAusScan(entries: readonly { rel: string; kind: "file" | "folder"; hidden?: boolean }[]): Kopf {
  const k: Kopf = { ordner: 0, dateien: 0, darunter: 0 };
  for (const e of entries) {
    if (e.hidden) continue;
    const parts = slash(e.rel).split("/").filter(Boolean);
    // eigene Dateien der App (.bergwork) und Zwischendateien zählen nicht (online gibt es sie nicht bzw. anders)
    if (!parts.length || parts.some((p) => p.startsWith("."))) continue;
    if (parts.length === 1) {
      if (e.kind === "folder") k.ordner += 1;
      else k.dateien += 1;
    } else if (parts.length === 2) k.darunter += 1;
  }
  return k;
}

/**
 * Große Abweichung zwischen lokal und online? Ab 3 Einträgen Unterschied und mindestens einem Viertel des größeren
 * Stands (kleine Unterschiede bringt OneDrive gerade, ein Kollege legt eben ab). Online mehr als eine Seite: nur,
 * wenn lokal weniger da ist.
 */
export function grosseAbweichung(lokal: Kopf, online: Kopf): boolean {
  const n = kopfSumme(lokal);
  const m = kopfSumme(online);
  if (online.mehr && n >= m) return false;
  const diff = Math.abs(n - m);
  return diff >= 3 && diff >= Math.ceil(0.25 * Math.max(n, m));
}

// ---------------------------------------------------------------- Link zum Synchronisieren

/** SharePoint-Kennungen eines Ordners (Graph `sharepointIds`) */
export interface SpIds {
  siteId?: string;
  webId?: string;
  listId?: string;
  listItemUniqueId?: string;
  siteUrl?: string;
}

const guid = (x: string | undefined) => (x ? (x.startsWith("{") ? x : `{${x}}`) : undefined);

/**
 * Link „In OneDrive synchronisieren“ (`odopen://sync`): mit Site-, Web- und Listen-ID wie die Schaltfläche
 * „Synchronisieren“ in SharePoint (dann wählt der OneDrive-Client genau diesen Ordner), ohne Kennungen die Web-Adresse
 * des Ordners bzw. der Bibliothek.
 */
export function syncLink(storage: StorageLocation | undefined, ort: { webUrl?: string; ids?: SpIds; email?: string } = {}): string | null {
  const ids = ort.ids;
  const folderName = storage?.path.split("/").filter(Boolean).pop() ?? "";
  if (ids?.siteId && ids.webId && ids.listId) {
    const q = new URLSearchParams();
    q.set("siteId", guid(ids.siteId)!);
    q.set("webId", guid(ids.webId)!);
    q.set("listId", guid(ids.listId)!);
    if (ort.email) q.set("userEmail", ort.email);
    q.set("webUrl", ids.siteUrl ?? storage?.url ?? ort.webUrl ?? "");
    if (storage?.library) q.set("listTitle", storage.library);
    // Unterordner: nur mit seiner Kennung (sonst synchronisiert der Client die ganze Bibliothek)
    if (folderName && ids.listItemUniqueId) {
      q.set("folderId", ids.listItemUniqueId);
      q.set("folderName", folderName);
      if (ort.webUrl) q.set("folderUrl", ort.webUrl);
    }
    q.set("scope", "OPENLIST");
    return `odopen://sync/?${q.toString()}`;
  }
  // ohne Kennungen kann der OneDrive-Client den Ordner nicht sicher wählen: die Web-Adresse (dort „Synchronisieren“)
  return ort.webUrl ?? (inMicrosoft365(storage) ? storage.url : null);
}
