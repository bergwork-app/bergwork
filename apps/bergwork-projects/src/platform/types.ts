// Plattform-Vertrag: Web-Vorschau (Beispieldaten im Browser) und Tauri (Desktop jetzt, später iOS/Android).
// Das Frontend fragt Fähigkeiten ab (`caps`) statt „Desktop“ anzunehmen.

import type { State } from "../domain/types";
import type { RolePlace } from "../domain/mounts";

export type AppMode = "demo" | "real";

/** So liegt der Zustand gespeichert (Tauri: `state.json` im App-Datenordner) */
export interface Envelope {
  format: 1;
  mode: AppMode;
  state: State;
  /** Knoten, die beim letzten Abgleich auf der Platte lagen (Dreiwegeabgleich, siehe localfs.mergeScan) */
  known?: string[];
  savedAt?: string;
  /** Letzter Journaleintrag, der im Schnappschuss schon enthalten ist (inkrementelles Speichern) */
  seq?: number;
  /** Auszug mailabhängiger Zahlen für den Start (domain/digest.ts; nur im Schnappschuss) */
  digest?: Record<string, unknown>;
}

/**
 * Inkrementelles Speichern großer Zustände (platform/persist.ts): ein Schnappschuss und danach je Speichern nur ein
 * Journaleintrag (JSON-Zeile mit `seq`, Patches und ggf. Modus/Abgleich-Buchhaltung).
 */
/**
 * Gespeicherter Zustand beim Start: Text (Zeilenformat, platform/sections.ts), Blöcke aus ganzen Zeilen (Text oder
 * UTF-8, Zeilenumbrüche zwischen den Blöcken entfallen) oder schon einzelne Zeilen.
 */
export type BootState = string | (string | Uint8Array)[] | { lines: (string | Uint8Array)[] };

export interface StateJournal {
  /**
   * Gespeicherter Schnappschuss oder null: Text im Zeilenformat (platform/sections.ts) – ganz oder als Blöcke (Text
   * oder UTF-8), die nur an Zeilengrenzen geteilt sind (ohne die Zeilenumbrüche dazwischen: Block = ganze Zeilen)
   */
  loadSnapshot(): Promise<BootState | null>;
  /** Journalzeilen nach dem Schnappschuss (älteste zuerst) */
  load(): Promise<string[]>;
  append(lines: string[]): Promise<void>;
  /**
   * `append`/`snapshot` lösen erst auf, wenn die Daten auf der Platte stehen (Desktop/Android: Rust schreibt mit
   * `sync_data` bzw. `sync_all`). Fehlt = keine Zusage (Web)
   */
  durable?: boolean;
  /**
   * Schnappschuss schreiben (Teile aneinandergehängt = Zeilenformat; ein Teil `"\n"` steht allein) und Einträge bis
   * `seq` verwerfen
   */
  snapshot(parts: string[], seq: number): Promise<void>;
  /** Alles verwerfen (Zustand liegt wieder klein im localStorage) */
  clear?(): Promise<void>;
}

export interface Capabilities {
  /** Echte Ordner auf diesem Gerät (Desktop) */
  localFiles: boolean;
  /** Eigene Fensterknöpfe in der Titelleiste (Fenster ohne Systemleiste) */
  windowControls: boolean;
  /** „Im Explorer zeigen“ / „Öffnen mit Standardprogramm“ */
  reveal: boolean;
  /** Handy/Tablet-App: Dateien direkt online, keine lokalen Sync-Ordner */
  mobile: boolean;
}

export interface DeviceInfo {
  deviceId: string;
  hostName: string;
  userName: string;
  platform: "win32" | "linux" | "darwin" | "android" | "ios" | "web";
  version: string;
  sep: "\\" | "/";
  mobile: boolean;
  /** Ende-zu-Ende-Test läuft (Testschnittstelle `window.__bergworkTest`) */
  e2e?: boolean;
  /** Sprachen des Betriebssystems (BCP 47, bevorzugte zuerst; Desktop) */
  locales?: string[];
}

/** Cloud-Zustand im Sync-Ordner: nur online (Platzhalter) bzw. immer auf diesem Gerät; fehlt = lokal vorhanden */
export type CloudState = "online" | "pinned";

/** Ein Eintrag aus dem Einlesen eines Ordners; `rel` mit „/“ relativ zur Wurzel. Nur Metadaten, nie Inhalte. */
export interface ScanEntry {
  rel: string;
  kind: "file" | "folder";
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
  cloud?: CloudState;
  /** Windows: versteckt bzw. Systemdatei */
  hidden?: boolean;
  /** Ordner ohne Zugriff (Rechte, z. B. `System Volume Information`): „Kein Zugriff“ statt Betreten (#235) */
  denied?: boolean;
}

// ---------------------------------------------------------------- Datei-Index (Rust, src-tauri/src/index.rs)

export interface IndexItem {
  rootId: string;
  /** relativ zur Wurzel, mit „/“ */
  rel: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  mtimeMs: number;
  cloud?: CloudState;
  /** Ordner: Anzahl Einträge */
  count?: number;
  /** Windows: versteckt bzw. Systemdatei (wie `ScanEntry.hidden`) */
  hidden?: boolean;
}

export interface IndexPage {
  total: number;
  offset: number;
  generation: number;
  items: IndexItem[];
  /** nach Datum gruppiert (`IndexListOpts.groups`): Einträge je Gruppe in Reihenfolge, die letzte = älter */
  groups?: number[];
}

export interface IndexHits {
  total: number;
  items: IndexItem[];
  micros: number;
}

export interface IndexRootStatus {
  rootId: string;
  path: string;
  ready: boolean;
  building: boolean;
  files: number;
  folders: number;
  generation: number;
}

export type IndexSort = "name" | "modified" | "size" | "type";

/**
 * Reihenfolge einer Index-Ordnerliste. Standard: Ordner zuerst. `mixed`: Ordner zwischen den Dateien; `groups`:
 * Untergrenzen von Datumsgruppen (ms, domain/files-groups `dateBounds`) – Gruppe für Gruppe, Ordner gemischt.
 */
export interface IndexListOpts {
  sort?: IndexSort;
  desc?: boolean;
  mixed?: boolean;
  groups?: number[];
  offset?: number;
  limit?: number;
}

export interface SearchScope {
  /** nur diese Wurzeln (leer = alle) */
  roots?: string[];
  /** nur unterhalb dieses Ordners */
  rootId?: string;
  rel?: string;
  kind?: "file" | "folder";
}

/** Fundstelle im Inhalt: eine Zeile, `parts` abwechselnd normal/markiert (beginnt normal) */
export interface ContentSpot {
  /** Seite, Folie bzw. Blatt (ab 1) */
  page?: number;
  /** Zeile in der Seite (ab 1); fehlt bei Microsoft 365 */
  line?: number;
  parts: string[];
  /** aus der Texterkennung */
  ocr?: boolean;
}

export interface FulltextHit {
  rootId: string;
  rel: string;
  name: string;
  score: number;
  /** was `page` bedeutet */
  unit: "none" | "page" | "slide" | "sheet";
  spots: ContentSpot[];
  /** weitere Fundstellen */
  more: number;
}

export interface FulltextFound {
  hits: FulltextHit[];
  /** Dateien mit Treffer (bis zur Zählgrenze) */
  total: number;
  capped: boolean;
  micros: number;
}

export interface FulltextStatus {
  enabled: boolean;
  documents: number;
  running: boolean;
  /** Dateien, die noch aufs erste Lesen warten */
  pending?: number;
  /** Seiten/Bilder, die noch auf die Texterkennung warten */
  ocrPending?: number;
  paused?: "battery" | "fullscreen" | "busy";
  /** Platz des Index auf der Platte */
  bytes?: number;
  /** PDF-Leser vorhanden */
  pdf?: boolean;
  /** Texterkennung fehlt (Grund) */
  ocrMissing?: string;
  error?: string;
}

/** Gelesener Text einer Datei je Seite (große Vorschau: Sprung zur Fundstelle) */
export interface PageText {
  page?: number;
  ocr?: boolean;
  text: string;
}

/** Deutung einer eingegebenen Koordinate (src-tauri/src/coords.rs, #181) */
export interface CoordReading {
  /** "utm32", "utm33", "gk3", "wgs" */
  system: string;
  lat: number;
  lon: number;
  /** Werte in diesem System (Rechts-/Hochwert bzw. Länge/Breite) */
  x: number;
  y: number;
  /** aus mehreren möglichen Systemen geraten */
  guessed: boolean;
}

export interface CoordHit {
  rootId: string;
  rel: string;
  name: string;
  /** System der Koordinaten in der Datei */
  system: string;
  /** Zone der Datei geraten (Rechtswerte ohne Zonenvorsatz) */
  zoneGuessed?: boolean;
  /** Abstand zur Box in m (0 = innen) */
  distance: number;
  points: number;
  /** Box der Datei in ETRS89 [Süd, West, Nord, Ost] (Karte der Suche, #246) */
  bounds?: [number, number, number, number];
}

export interface CoordFound {
  readings: CoordReading[];
  chosen: number;
  reading?: CoordReading;
  hits: CoordHit[];
  total: number;
  micros: number;
}

export interface FileIndexApi {
  list(rootId: string, rel: string, opts?: IndexListOpts): Promise<IndexPage | null>;
  search(query: string, scope?: SearchScope, limit?: number): Promise<IndexHits>;
  stat(rootId: string, rel: string): Promise<IndexItem | null>;
  /** mehrere Einträge einer Wurzel in einem Aufruf */
  stats(rootId: string, rels: string[]): Promise<(IndexItem | null)[]>;
  status(): Promise<IndexRootStatus[]>;
  fulltext(query: string, roots?: string[], limit?: number): Promise<FulltextFound>;
  /** gelesener Text einer Datei (alle Seiten) */
  fulltextText(rootId: string, rel: string): Promise<PageText[]>;
  /** Koordinatensuche über die beim Indizieren gefundenen Boxen (#181); nur mit lokalem Index */
  coordSearch?(query: string, roots?: string[], limit?: number): Promise<CoordFound>;
  setFulltext(enabled: boolean): Promise<FulltextStatus>;
  fulltextStatus(): Promise<FulltextStatus>;
  /** neuer Stand der Inhaltssuche (neue Treffer möglich) */
  onFulltext?(listener: () => void): Promise<() => void>;
  /** Index einer Wurzel geändert (aufgebaut oder nachgeführt) */
  onChange(listener: (rootId: string) => void): Promise<() => void>;
}

/** Vom OneDrive-Client synchronisierter Ordner (Windows-Registry bzw. Umgebungsvariablen) */
export interface SyncRoot {
  kind: "onedrive" | "sharepoint";
  label: string;
  path: string;
  url?: string;
  email?: string;
  tenant?: string;
  /** Ordner der Bibliothek, den `path` abbildet (domain/sync-scope.ts; fehlt = noch nicht bestimmt bzw. Bibliothek) */
  scope?: string | null;
}

export interface Stamp {
  size: number;
  mtimeMs: number;
}

/** Operationen, die die Rust-Schicht ausführt (src-tauri/src/fsops.rs, `Op`) */
export type DiskOp =
  | { op: "mkdir"; path: string }
  | { op: "copy"; from: string; to: string }
  | { op: "move"; from: string; to: string }
  /** `confirmed`: vom Nutzer bestätigt (domain/delete-guard); sonst lehnt Rust Ordner mit Inhalt und Massen ab */
  | { op: "trash"; id: string; path: string; members: string[]; confirmed?: boolean; permanent?: boolean }
  | { op: "restore"; id: string; to: string }
  | { op: "purge"; id: string; confirmed?: boolean };

export interface OpResult {
  ok: boolean;
  error?: string;
  stamp?: Stamp;
  /** endgültig gelöscht (Laufwerk ohne Papierkorb, nach „Endgültig löschen“) */
  purged?: boolean;
  /** gescheitert, weil etwas darin in einem anderen Programm offen ist (Rust hat schon einige Sekunden wiederholt, #173) */
  locked?: boolean;
  /** Programme, die es offen halten (Windows Restart Manager); fehlt = unbekannt */
  lockedBy?: string[];
}

/** Dateityp je Endung (Windows, aus der Zuordnung des Systems; die Datei selbst wird nicht gelesen) */
export interface FileTypeInfo {
  /** Endung ohne Punkt, klein */
  ext: string;
  /** Standardprogramm („Adobe Acrobat“) */
  appName?: string;
  /** Symbol des Standardprogramms (data:-URL, PNG) */
  appIcon?: string;
  /** Dateityp-Symbol wie im Explorer (data:-URL, PNG) */
  typeIcon?: string;
  /** Typname wie im Explorer („Adobe Acrobat Document“) */
  typeName?: string;
  canPrint: boolean;
}

/** Programm aus „Öffnen mit ›“ */
export interface OpenWithApp {
  id: string;
  name: string;
  icon?: string;
  /** Standardprogramm der Endung */
  default: boolean;
}

/** Laufwerk unter „Dieser PC“ (src-tauri/src/drives.rs) */
export interface Drive {
  /** Wurzel zum Öffnen (`E:\`, `/media/flo/STICK`) */
  path: string;
  /** Bezeichnung des Datenträgers; leer = keine */
  label: string;
  /** Windows: Laufwerksbuchstabe */
  letter?: string;
  kind: "fixed" | "removable" | "network" | "optical";
  /** Systemlaufwerk (C: bzw. /) */
  system: boolean;
  /** Kennung des Datenträgers (Seriennummer/UUID), stabil über Buchstaben hinweg */
  volume: string;
  fs?: string;
  total?: number;
  free?: number;
  /** Windows `subst` (#406): Ziel des Laufwerks (`C:\\Projekte`); `volume` ist dann `subst:<ZIEL>` */
  subst?: string;
}

export interface DrivesApi {
  list(): Promise<Drive[]>;
  /** Einstecken/Abziehen: neue Liste */
  onChange(listener: (drives: Drive[]) => void): Promise<() => void>;
  /** „Sicher entfernen“; Fehler „busy“, solange eine Datei darauf offen ist */
  eject?(path: string): Promise<void>;
  /** Ordner auf einem Netzlaufwerk als UNC-Pfad (`Z:\CAD` → `\\nas\cad\CAD`); lokal → null */
  uncPath?(path: string): Promise<string | null>;
  /** Gibt es diese Ordner? (nur Bestand #406, höchstens 64 Pfade) */
  ordnerDa?(pfade: string[]): Promise<boolean[]>;
}

/** Tragbares Gerät ohne Laufwerksbuchstaben unter „Dieser PC“ (MTP/WPD: Trimble-Controller, Handy; src-tauri/src/devices.rs) */
export interface PortableDevice {
  /** Shell-Pfad des Geräts */
  id: string;
  name: string;
}

/** Eintrag auf einem Gerät (eine Ebene) */
export interface DeviceEntry {
  /** relativer Name in seinem Ordner: ein Schritt im Pfad (Gerät + Pfad spricht den Eintrag an, #233) */
  key: string;
  name: string;
  folder: boolean;
  size?: number;
  /** ms seit 1970 */
  modified?: number;
}

export interface DevicesApi {
  list(): Promise<PortableDevice[]>;
  /** Einstecken/Abziehen: neue Liste */
  onChange(listener: (devices: PortableDevice[]) => void): Promise<() => void>;
  /** Eine Ebene: Gerät + Pfad aus relativen Namen (leer = Speicher des Geräts). Fehler `device:<schritt>:<ebene>:0x<hr>` */
  children(device: string, path: string[]): Promise<DeviceEntry[]>;
  /** Herauskopieren in einen Ordner auf der Platte (Desktop); nie überschreiben, liefert die Namen dort */
  copyOut?(device: string, items: string[][], dest: string): Promise<string[]>;
  /** Hineinkopieren von der Platte (Desktop); nie überschreiben, liefert die Namen auf dem Gerät */
  copyIn?(paths: string[], device: string, folder: string[]): Promise<string[]>;
  /** Datei als Zwischendatei im Standardprogramm öffnen (Desktop); `stamp` = Stand aus der Liste (Zwischenkopie wiederverwenden) */
  open?(device: string, path: string[], stamp?: { modified?: number; size?: number }): Promise<void>;
  /** Vorschau (#263, Desktop): Pfad der Zwischenkopie auf der Platte (je Gerät, Datei und Stand einmal kopiert) */
  preview?(device: string, path: string[], stamp: { modified?: number; size?: number }): Promise<string>;
  /** Web-Vorschau: Inhalt einer Datei (zum Ablegen in den Beispieldaten) */
  read?(device: string, path: string[]): Promise<Uint8Array>;
  /** Web-Vorschau: Dateien auf das Gerät legen */
  put?(device: string, folder: string[], files: { name: string; size: number }[]): Promise<string[]>;
}

/** Aufruf von Windows (#248, src-tauri/src/shellopen.rs): Standard-App bzw. Explorer-Rechtsklick */
export type ShellOpen = { kind: "url"; url: string } | { kind: "file"; path: string } | { kind: "open"; path: string } | { kind: "project"; path: string };

export interface ShellApi {
  /** wartende Aufrufe abholen (Start und weitere) */
  take(): Promise<ShellOpen[]>;
  on(listener: () => void): Promise<() => void>;
  /** Inhalt einer Datei, die als Aufruf ankam (.ics, .vcf) */
  read(path: string): Promise<string>;
  /** Windows-Kontextmenü der Auswahl am Mauszeiger (Hilfsprozess); nur lokale Pfade */
  menu?(paths: string[]): Promise<void>;
  /** Explorer-Eintrag „Im Projekt öffnen“ für diese Projektordner (leer = entfernen); nur auf Klick */
  projectVerb?(roots: string[], label: string): Promise<boolean>;
  projectVerbOn?(): Promise<boolean>;
  /** Windows-Einstellungen „Standard-Apps“ mit berg:work */
  defaultApps?(): Promise<void>;
}

/** `laufwerk`: Laufwerk bzw. Netzfreigabe gerade nicht da – nicht gelöscht (src-tauri/src/fsops.rs `folder_state`) */
export type OrdnerStand = "da" | "fehlt" | "laufwerk" | "zugriff" | "unbekannt";

export interface FilesApi {
  /** Rollen anmelden; Antwort: Ort und Unterordner je Rolle (Desktop, src-tauri/src/places.rs), sonst nichts.
   * `browse`: Laufwerk unter „Dieser PC“ – nur beim Öffnen lesen (kein Index, Volltext, Dateiwächter);
   * `stateOnly`: eingetragene Ordner ohne Rolle (Hauptablage), nur für `folderStates`;
   * `searchInclude`/`searchExclude`: „In Suche aufnehmen“ je Ordner (Pfade relativ zur Rolle, domain/search-scope.ts) */
  setRoots(roots: { id: string; path: string; browse?: boolean; searchInclude?: string[]; searchExclude?: string[] }[], stateOnly?: string[]): Promise<RolePlace[] | void>;
  /** Bisher kopierte Bytes (Kopieren über Laufwerke; Fortschritt in der Übertragungsliste) */
  copyProgress?(): Promise<number>;
  /** Hineinziehen aus dem Explorer über echte Pfade (#305): Pfade eines Ablegens (WebView2), null = nicht verfügbar */
  dropPaths?(id: string): Promise<string[] | null>;
  /** Inhalt abgelegter Einträge (relativ, Ordner mit „/“; `error` = nicht lesbar) */
  dropList?(sources: string[]): Promise<{ rel: string; size: number; mtimeMs: number; error?: string }[]>;
  /** Abgelegtes in einen Ordner kopieren (Bytes über `copyProgress`, Abbrechen über `copyCancel`) */
  importPaths?(sources: string[], dest: string, resolution: "keep-both" | "replace" | "skip"): Promise<{ tops: string[]; files: number; skipped: number; failed: [string, string][]; canceled: boolean }>;
  /** Laufende Kopien abbrechen (halbe Kopien und Zwischendateien werden entfernt) */
  copyCancel?(): Promise<void>;
  /** Windows: Dateien hinausziehen (Explorer, Outlook); "copy" abgelegt, "none" abgebrochen */
  dragOut?(paths: string[]): Promise<"copy" | "none">;
  /** Dateien in die Zwischenablage des Betriebssystems (Strg V im Explorer fügt sie als Kopie ein) */
  copyToClipboard?(paths: string[]): Promise<void>;
  /** Änderungsnummer der Zwischenablage des Betriebssystems (Windows) */
  clipboardSequence?(): Promise<number>;
  /** Ordner einlesen; `rel` = nur dieser Unterordner, `maxDepth` 1 = nur direkte Einträge. null = Wurzel fehlt */
  scan(root: string, rel?: string | null, maxDepth?: number): Promise<ScanEntry[] | null>;
  apply(ops: DiskOp[]): Promise<OpResult[]>;
  /** `createNew`: nur anlegen – gibt es die Datei schon, schlägt es mit „exists“ fehl (nie still überschreiben) */
  /** `modifiedMs`: Änderungszeit der Quelle übernehmen (Hineingezogenes, #296) */
  write(path: string, data: Uint8Array, opts?: { createNew?: boolean; modifiedMs?: number }): Promise<Stamp>;
  /** Inhalt lesen. Nur-online-Dateien nur mit `download` (lädt sie herunter), sonst Fehler „online: …“ */
  read(path: string, opts?: { download?: boolean }): Promise<Uint8Array>;
  /** Bergwork-Papierkorb: Knoten-ID → mitgelöschte Knoten */
  trashIndex(): Promise<Record<string, string[]>>;
  syncRoots(): Promise<SyncRoot[]>;
  /** Gibt es diese Ordner? 0 = fehlt, 1 = leer, 2 = mit Inhalt; nur in Sync-Ordnern des OneDrive-Clients (domain/sync-scope.ts) */
  syncDirStates?(paths: string[]): Promise<number[]>;
  /** Stand eingetragener Ordner (Ablagen, `stateOnly`), sonst „unbekannt“ (#398) */
  folderStates?(paths: string[]): Promise<OrdnerStand[]>;
  /** `base`: nur anlegen, wenn dieser Ordner (Hauptablage) existiert – sonst Fehler „base-missing“ */
  mkdirp(path: string, base?: string): Promise<void>;
  open(path: string): Promise<void>;
  reveal(path: string): Promise<void>;
  pickFolder(title?: string, defaultPath?: string): Promise<string | null>;
  /** Bekannte Ordner des Systems (Downloads, Desktop …); fehlt in Tests/älteren Hüllen */
  knownFolder?(kind: "downloads" | "desktop" | "documents" | "pictures"): Promise<string | null>;
  /** Änderungen auf der Platte: je Wurzel der betroffene Unterordner oder null (alles) */
  /** Seit dem gespeicherten Index-Stand hinzugekommene Dateien (Neustart, „alles neu“); `take` holt Gemerktes ab */
  onAdded?(listener: (batch: { rootId: string; rels: string[] }) => void): Promise<() => void>;
  takeAdded?(): Promise<{ rootId: string; rels: string[] }[]>;
  onChange(listener: (changes: { rootId: string; rel: string | null }[]) => void): Promise<() => void>;
  /** Datei-Index (Desktop); fehlt in Tests/älteren Hüllen */
  index?: FileIndexApi;
  /** Nur Windows: Symbol und Standardprogramm je Endung (zwischengespeichert) */
  typeInfo?(exts: string[]): Promise<FileTypeInfo[]>;
  /** Nur Windows: hat die Endung ein Standardprogramm? null = unbekannt (keine Antwort in der Zeitgrenze) */
  hasApp?(name: string): Promise<boolean | null>;
  /** Nur Windows: empfohlene Programme für die Endung der Datei, Standard zuerst */
  openWithList?(path: string): Promise<OpenWithApp[]>;
  /** Nur Windows: Datei mit einem Programm aus `openWithList` öffnen */
  openWith?(path: string, id: string): Promise<void>;
  /** Nur Windows: Dialog „Öffnen mit“ samt „Immer diese App verwenden“; false = abgebrochen */
  openWithDialog?(path: string): Promise<boolean>;
  /** Nur Windows: über das Verb „Drucken“ der Endung */
  print?(path: string): Promise<void>;
  /** Nur Windows: Eigenschaften-Fenster des Systems */
  systemProperties?(path: string): Promise<void>;
  /** Wie viel der Datei auf diesem Gerät liegt (OneDrive „nur online“: wächst beim Herunterladen); nur Metadaten */
  presence?(path: string): Promise<{ size: number; onDisk: number; remote: boolean }>;
  /** Heruntergeladene Datei in den Download-Ordner legen (eindeutiger Name); liefert den Pfad */
  saveDownload?(name: string, data: Uint8Array): Promise<string>;
  /** Datei im Download-Ordner öffnen bzw. (`reveal`) im Explorer zeigen */
  openDownload?(path: string, reveal?: boolean): Promise<void>;
  /** Nur Windows, im OneDrive-Ordner: „Immer auf diesem Gerät behalten“ (true) bzw. „Speicherplatz freigeben“ */
  setOffline?(path: string, keep: boolean): Promise<number>;
  /** Ausschnitt einer Datei (Vorschau großer Dateien); nie bei „nur online“ */
  readRange?(path: string, offset: number, length: number): Promise<Uint8Array>;
  /** Vorschau-Dienste der Desktop-App (src-tauri/src/preview) */
  preview?: PreviewApi;
}

/** Steckbrief + Draufsicht einer Punktwolke (src-tauri/src/preview/points.rs) */
export interface PointCloudInfo {
  format: string;
  version?: string | null;
  points: number;
  estimated: boolean;
  bounds?: [number, number, number, number, number, number] | null;
  crs?: string | null;
  attributes: string[];
  classes: [number, number][];
  scans?: number | null;
  sampled: number;
  partial: boolean;
  width: number;
  height: number;
  /** PNG base64 */
  png: string;
  ms: number;
}

export interface PreviewApi {
  /** DWG → DXF (acadrust) */
  dwgToDxf(path: string): Promise<Uint8Array>;
  /** `hydrate`: Datei wurde gerade ausdrücklich geholt (OneDrive „nur online“, #366) – auch als Platzhalter lesen */
  pointCloud(path: string, size?: number, hydrate?: boolean): Promise<PointCloudInfo>;
  /** Windows-Vorschaubild (installierte Handler, Hilfsprozess); null = keins */
  shellImage(path: string, size?: number): Promise<Uint8Array | null>;
  /** Anhang ohne Pfad als Zwischendatei ablegen; liefert den Pfad */
  tempFile(name: string, data: Uint8Array): Promise<string>;
  /** OneDrive-Platzhalter stückweise holen lassen (lesen und verwerfen, #366); gelesene Bytes, 0 = Ende */
  hydrate?(path: string, offset: number, length: number): Promise<number>;
  /** Zwischenspeicher für Punktwolken, die nur online liegen (#366; src-tauri/src/preview/fetch.rs) */
  cache?: PreviewCacheApi;
}

/** Download in den Zwischenspeicher der App: Schlüssel = Datei und Stand, nie im Projektordner. Geladen wird in Rust
 * (#366b: kein CORS, keine CSP, ohne Range auf die Platte statt in den Speicher) */
export interface PreviewCacheApi {
  /** fertig geladen (`path`) bzw. wie weit ein abgebrochener Download kam (`part`) */
  status(key: string, name: string): Promise<{ path: string | null; part: number }>;
  /**
   * Von der Download-Adresse laden (Range-Stücke, Retry-After, Fortsetzen ab `part`). `expired`: Adresse abgelaufen
   * bzw. nicht berechtigt (401/403/404/410) – neue holen und erneut aufrufen. Abbrechen über `signal`.
   */
  fetch(key: string, name: string, url: string, size: number, progress: (done: number, total: number) => void, signal: AbortSignal): Promise<{ path?: string | null; expired?: number | null; canceled?: boolean }>;
  discard(key: string, name: string): Promise<void>;
}

export interface WindowApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  startDragging(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(listener: () => void): Promise<() => void>;
  /** Vor dem Schließen (auch Alt+F4): z. B. Zustand speichern; `true` = nicht schließen, nur verstecken (Hintergrund) */
  onCloseRequested(handler: () => Promise<boolean | void> | boolean | void): Promise<() => void>;
}

/** Systembenachrichtigungen der Handy-App (Tauri-Plugin; die Webview am Handy kennt die Notification-API nicht) */
export interface NativeNotifications {
  /** `request`: fragen, falls noch nicht entschieden (Android 13+: Systemdialog) */
  permission(request: boolean): Promise<"granted" | "denied" | "default">;
  show(n: { id: number; title: string; body: string }): Promise<void>;
  /** Ersetzt alle vorab geplanten Meldungen der App (die App läuft im Hintergrund nicht); liefert die Anzahl */
  schedule(items: { id: number; at: number; title: string; body: string }[]): Promise<number>;
  /** Kennung der zuletzt angetippten Meldung, einmal (danach null) */
  take(): Promise<number | null>;
}

export interface Platform {
  kind: "web" | "tauri";
  caps: Capabilities;
  /** Gerät; erst nach `init()` gefüllt */
  info: DeviceInfo;
  init(): Promise<void>;
  /** Gespeicherter Zustand (Web: Text aus dem localStorage, Desktop: Bytes von state.json) */
  loadState(): Promise<BootState | null>;
  saveState(json: string): Promise<void>;
  /** Inkrementelles Speichern (Desktop immer, Web nur für große Zustände) */
  journal?: StateJournal;
  /** Web-Adressen und Microsoft-Protokolle (ms-word:, msteams: …) */
  openUrl(url: string): Promise<void>;
  /** Links auf berg:work-Objekte, mit denen das Betriebssystem die App aufrief (`bergwork://o/…`, Desktop) */
  links?: { take(): Promise<string[]>; on(listener: () => void): Promise<() => void> };
  /** Sprache der App an die native Seite melden (Fehlertexte, Anmeldeseiten) */
  setLocale?(lang: "de" | "en"): void;
  files?: FilesApi;
  /** Android: öffentliche Downloads auch ohne Dateiabgleich. Kennung nur für diese App-Sitzung. */
  downloads?: {
    save(name: string, blob: Blob, canceled?: () => boolean): Promise<string>;
    open(path: string, share?: boolean): Promise<void>;
  };
  /** „Dieser PC“: Laufwerke (Desktop; Web-Vorschau simuliert) */
  drives?: DrivesApi;
  /** „Dieser PC“: tragbare Geräte ohne Laufwerksbuchstaben (Desktop Windows; Web-Vorschau simuliert) */
  devices?: DevicesApi;
  window?: WindowApi;
  /** Hintergrundbetrieb der Automationen (Desktop, src-tauri/src/background.rs): Symbol im Infobereich, Autostart */
  background?: BackgroundApi;
  /** Offene Projekte im Explorer-Schnellzugriff (nur Windows, src-tauri/src/quickaccess.rs, platform/quick-access.ts) */
  quickAccess?: QuickAccessApi;
  /** Eine Anfrage ins Netz für Automationen (`bw.http`, src-tauri/src/net.rs); fehlt im Browser (dort `fetch`) */
  net?: { fetch(request: NetRequest): Promise<NetResponse> };
  /** Nur Handy-App; sonst Notification-API der Webview (platform/notify.ts) */
  notifications?: NativeNotifications;
}

export interface NetRequest {
  url: string;
  method?: string;
  headers?: [string, string][];
  body?: string;
}

export interface NetResponse {
  status: number;
  headers: [string, string][];
  body: string;
  base64: boolean;
}

export interface QuickAccessStatus {
  available: boolean;
  /** Einstellung dieses Geräts */
  enabled: boolean;
  /** von berg:work angeheftet */
  pinned: number;
  failed: number;
  /** zum Umordnen gelöst und neu angeheftet (dieser Abgleich) */
  moved?: number;
  /** Aufrufe an den Schnellzugriff (Auflisten, Anheften, Lösen) in diesem Abgleich */
  calls?: number;
  /** nicht fertig geworden (Höchstzahl erreicht bzw. Explorer antwortete nicht): beim nächsten Abgleich weiter */
  incomplete?: boolean;
}

export interface QuickAccessApi {
  /** `enabled` setzt die Einstellung dieses Geräts (ohne: wie gemerkt); `paths` = Ordner der offenen Projekte */
  sync(enabled: boolean | undefined, paths: string[]): Promise<QuickAccessStatus>;
}

export interface BackgroundApi {
  /** `keep`: Schließen versteckt nur; `autostart`: bei der Anmeldung versteckt starten */
  set(keep: boolean, autostart: boolean): Promise<void>;
  keep(): Promise<boolean>;
}
