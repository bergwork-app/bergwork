// Laufzeit des Dateiabgleichs (nur mit lokalen Ordnern, d. h. Tauri-Desktop):
//  - jede Änderung im Zustand → `planOps` → Rust führt sie auf der Platte aus (eine Warteschlange, der Reihe nach)
//  - Änderungen auf der Platte (Watcher, OneDrive-Client) → betroffene Ordner neu einlesen → `mergeScan` → Zustand
//  - Inhalte lokaler Dateien liest `getBlob` bei Bedarf von der Platte (domain/blobs: setBlobSource); Nur-online-Dateien
//    (Platzhalter) nie, außer über `downloadLocal`
// Der Zustand spiegelt nicht die ganze Ablage, sondern nur, was die Oberfläche braucht: die Wurzel, geöffnete und
// aufgeklappte Ordner (`ensureListed`, je eine Ebene) und Suchtreffer (`materialize`). Alles andere kennt der
// Datei-Index in Rust (Suche, große Ordner seitenweise, siehe platform/fileindex).

import { current, isDraft } from "immer";
import { withExtension } from "../domain/file-ext";
import type { FileNode, FileRoot, ID, Project, State } from "../domain/types";
import { appLog, kurz } from "./applog";
import { registerHere } from "./filesync-here";
import { getBlob, setBlobSource } from "../domain/blobs";
import { applyExternal, getKnown, getMode, getState, mutate, onStateChange, setKnown, type ChangeSource } from "../store/store";
import { toast } from "../store/ui";
import { platform } from "./index";
import { openAppLink } from "./external-link";
import type { DiskOp, FilesApi, OpResult, OrdnerStand, Stamp, ScanEntry, SyncRoot } from "./types";
import type { planMisplacedMoves } from "./sync-scopes";
import { adoptLocal, allRootPaths, containsRoot, ensureDevice, isCancelError, liveIds, localKey, localRoots, mergeScan, MISSING_KEEP_MS, nodePath, onlineRootIds, parseLocalKey, planOps, relSegments, storageLocalPath, without, type PlannedOp } from "./localfs";
import { deleteConfirmed, heldBack, knownEmptyFolder, markNotEmpty, permanentConfirmed } from "../domain/delete-guard";
import { browseOnly, childrenOf, mimeFor, mountedRoot, originalGeaendert, searchOverrides } from "../domain/files";
import { hasMounts, mountUnder } from "../domain/mounts";
import { uid } from "../domain/id";
import type { IndexItem } from "./types";
import { t } from "../i18n";
import "../i18n/vorlage-ordner";
import "../i18n/hinweise";
import { startTransfer, type TransferHandle } from "./transfers";
import { wrote, writeCanceled, writeFailed } from "./write-watch";
import { volumeOf } from "../domain/drop-mode";
import { userError } from "../ui/errors";
import { isResumed, sameBytes } from "../domain/resume";
import { ablageEntfernt } from "../domain/ablage-schutz";
import { cloudNewer, cloudVersionOf } from "../domain/cloud-version";
import { innerhalb, lokalNichtSicher, syncBefund, type Grund, type LokalLage } from "./ablage-sicher";
import { merkeAngelegt, merkeAusweich, merkeZuordnung, type Angelegt, type Ausloeser } from "./ablage-geraet";
import { fruehereOrte, merkeSyncOrte } from "./fruehere-orte";
import { normScopeUrl } from "../domain/sync-scope";

/** Warum etwas nicht lokal entsteht: lokal nicht sicher (#334) bzw. neuer Ordner, online zuerst (#346) */
// i18n-ignore (Zustandscode, nicht für Nutzer)
type Anlass = Grund | "neuer Ordner";

let files: FilesApi | undefined;
/** Wurzel-ID → lokaler Ordner (wie zuletzt an Rust gemeldet) */
let roots = new Map<ID, string>();
let rootsKey = "";
/** Wurzeln, die nur beim Öffnen gelesen werden (Laufwerke unter „Dieser PC“, domain/drives.ts) */
let browsing = new Set<ID>();
/** Von der App in den Papierkorb des Systems gelegt: ID → mitgelöschte Knoten */
let trashed = new Map<ID, ID[]>();
/** Vom OneDrive-Client synchronisierte Ordner (nie löschen) */
let syncPaths: string[] = [];
/** Sync-Einträge dieses Geräts sind zugeordnet (platform/sync-scopes.ts); vorher gilt keine Ablage als „nur online“ */
let scopesReady = false;
/** Sync-Einträge dieses Geräts mit ihrem Ordner in der Bibliothek (`scope`), sobald zugeordnet */
let scopedSyncs: SyncRoot[] | null = null;
/**
 * Sync-Einträge im Takt (#333, Fehlerkatalog #328 Lücke 7): bis 0.1.77 nur beim Start gelesen – trug der OneDrive-Client
 * eine Bibliothek aus, nur noch als Verknüpfung oder unter einem anderen Konto ein, merkte die App das nicht. Jetzt alle
 * SYNC_ENTRIES_MS und bei „viele Ablage-Ordner weg“ neu gelesen; geändert → Zeile ins Protokoll und neu zuordnen.
 */
export const SYNC_ENTRIES_MS = 10 * 60_000;
let syncEntries: { stand: import("./sync-scopes").SyncEntriesStand; changed: (raw: SyncRoot[]) => void } | null = null;
let syncEntriesTimer: Timer | undefined;
/** Zuletzt online geführte Ablagen dieses Geräts (graph/boot.ts `onlineRoots`) */
let onlineBefore = new Set<ID>();
/** In dieser Sitzung von der App angelegte Knoten (dürfen bei Rückgängig wieder gelöscht werden) */
const appCreated = new Set<ID>();
/** Knoten mit noch ausstehenden Plattenoperationen (Zähler) */
const busy = new Map<ID, number>();
let queue: Promise<void> = Promise.resolve();
const pendingScans = new Set<string>();
const missing = new Set<ID>();
/**
 * Wurzeln, deren Ordner beim Schreiben fehlte (Rust `bergwork:root-missing`, Schreibschutz #334): bis zum nächsten
 * Einlesen, das ihn findet, gilt der Ordner als nicht da (`ordnerFehlt`, #338)
 */
const fehltBeimSchreiben = new Set<ID>();
/**
 * Projektordner von OneDrive geführt und in Microsoft 365 vorhanden, aber auf der Platte nicht da: Wurzel-ID → seit
 * wann. Meist umbenannt oder verschoben in Microsoft 365 – OneDrive hat die Platte schon nachgezogen, der Abgleich kennt
 * den neuen Namen noch nicht (Rückmeldung 30.11.2026, nach dem Aufwachen). Gemeldet wird erst, wenn ein Abgleich danach den
 * Ordner auch nicht dort hingelegt hat (#288).
 */
const awaitingSync = new Map<ID, { since: number; syncs: number; path?: string; timer?: ReturnType<typeof setTimeout>; /** online angelegt (#346): wartet nur auf die Zeit, nicht auf Abgleiche */ neu?: true }>();
/**
 * Projektordner, die online zuerst entstehen (#346) und noch nicht auf der Platte stehen: Wurzel-ID → seit wann. Bis
 * OneDrive sie bringt, gilt der Ordner als „kommt über OneDrive“ (still, `awaitingSync` mit `neu`), Neues darin geht
 * online. Nie lokal vorab anlegen.
 */
const vonOnlineErwartet = new Map<ID, number>();
/** Längstens so lange still warten (ohne erfolgreichen Abgleich bzw. mit hängender Umbenennung), dann doch melden */
const MISSING_WAIT_MS = 15 * 60_000;
/** Höchstens so viele Abgleiche abwarten, solange die Umbenennung (#281) noch läuft */
const MISSING_WAIT_SYNCS = 2;
/** Nachsehen im Takt, solange gewartet wird (fängt auch die Zeitgrenze) */
const MISSING_RECHECK_MS = 60_000;

/** Fehlende Wurzeln, die Microsoft 365 kennt (wartend bzw. danach gemeldet) – für die Sammelzeile */
const cloudMissing = new Set<ID>();

/**
 * Sammelzeile je lokalem Einlesen (#327, Rückmeldung 17.12.2026: ~200 Einzelzeilen „Ablage-Ordner fehlt“, ob sie
 * zurückkamen, stand nirgends). Ereignisse eines Einlesens (Wurzeln kurz hintereinander) werden gesammelt; danach eine
 * Zeile `lokal: n vorhanden, m fehlen (k in Microsoft 365 vorhanden), j wieder da`. Einzelzeilen je Wurzel höchstens
 * ROOT_LINES_MAX je Einlesen, der Rest steht nur in der Sammelzeile. Viele auf einmal weg: deutlicher Hinweis und ein
 * Blick, ob die Sync-Ordner selbst noch da sind.
 */
export const LOCAL_SUMMARY_MS = 2000;
const ROOT_LINES_MAX = 10;
/** „Viele auf einmal weg“: ab so vielen Wurzeln bzw. diesem Anteil (bei mindestens 5 Wurzeln) */
export const MANY_GONE = 20;
const MANY_GONE_SHARE = 0.2;
interface LocalRound {
  present: Set<ID>;
  gone: Set<ID>;
  back: Set<ID>;
  lines: number;
  dropped: number;
  timer: Timer | undefined;
}
let round: LocalRound | undefined;
/** Ein Einlesen = Ereignisse ab dem ersten für LOCAL_SUMMARY_MS (festes Fenster, ein Dauerzustand hält es nicht offen) */
function localRound(): LocalRound {
  if (round) return round;
  const r: LocalRound = { present: new Set(), gone: new Set(), back: new Set(), lines: 0, dropped: 0, timer: undefined };
  round = r;
  r.timer = planen(() => {
    if (round === r) round = undefined;
    flushLocalRound(r);
  }, LOCAL_SUMMARY_MS);
  return r;
}
/** Einzelzeile je Wurzel, gedeckelt je Einlesen */
function rootLine(level: "info" | "warn", text: string) {
  const r = localRound();
  if (r.lines >= ROOT_LINES_MAX) r.dropped += 1;
  else {
    r.lines += 1;
    appLog(level, "ablage", text);
  }
}
function flushLocalRound(r: LocalRound) {
  for (const set of [r.present, r.gone, r.back]) for (const id of [...set]) if (!roots.has(id)) set.delete(id);
  const nowMissing = new Set<ID>([...missing, ...awaitingSync.keys()].filter((id) => roots.has(id)));
  const inCloud = [...nowMissing].filter((id) => cloudMissing.has(id)).length;
  const whole = r.present.size + nowMissing.size >= roots.size;
  if (r.gone.size || r.back.size || whole) {
    // i18n-ignore (Protokoll, ohne Pfad)
    appLog(r.gone.size ? "warn" : "info", "ablage", `lokal: ${r.present.size} vorhanden, ${nowMissing.size} fehlen (${inCloud} in Microsoft 365 vorhanden), ${r.back.size} wieder da${r.gone.size ? `, ${r.gone.size} neu weg` : ""}${r.dropped ? `, ${r.dropped} Einzelzeilen zusammengefasst` : ""}`);
  }
  if (r.gone.size >= MANY_GONE || (roots.size >= 5 && r.gone.size >= MANY_GONE_SHARE * roots.size)) {
    // i18n-ignore (Protokoll, ohne Pfad)
    appLog("warn", "ablage", `viele Ablage-Ordner gleichzeitig weg (${r.gone.size} von ${roots.size}) – OneDrive-Synchronisierung prüfen`);
    void checkSyncFolders();
  }
}
/** Sync-Ordner (Bibliotheksordner) noch auf der Platte und noch von OneDrive geführt? Nur Anzahlen */
async function checkSyncFolders() {
  if (!files) return;
  const known = syncPaths.length;
  const listed = await files.syncRoots().catch(() => null);
  const paths = listed ? listed.map((x) => x.path) : syncPaths;
  const states = files.syncDirStates ? await files.syncDirStates(paths).catch(() => null) : null;
  const da = states ? states.filter((x) => x > 0).length : undefined;
  // i18n-ignore (Protokoll, ohne Pfad)
  appLog(da !== undefined && da < paths.length ? "warn" : "info", "ablage", `Sync-Ordner: ${listed ? `OneDrive führt ${listed.length} (bisher ${known})` : "Liste von OneDrive nicht lesbar"}, ${da === undefined ? "auf der Platte nicht prüfbar" : `${da} von ${paths.length} auf der Platte`}`);
  if (listed) await noteSyncEntries(listed);
}

/**
 * Gelesene Sync-Einträge mit dem letzten Stand vergleichen: geändert → Zeile, neuer Stand, neu zuordnen. Gleich, aber
 * ein Eintrag noch nicht zuzuordnen (neu eingehängt, OneDrive füllt den Ordner erst, #355): erneut zuordnen. Liefert,
 * ob sich die Einträge geändert haben.
 */
async function noteSyncEntries(listed: SyncRoot[]): Promise<boolean> {
  const was = syncEntries;
  if (!was) return false;
  const scoping = await import("./sync-scopes");
  const now = scoping.syncEntriesStand(listed, getState());
  const change = scoping.syncEntriesChange(was.stand, now);
  if (!change) {
    if (scopedSyncs?.some((x) => !!x.url && x.scope === null)) was.changed(listed);
    void pruefeHauptablage();
    return false;
  }
  appLog(change.level, "ablage", change.text);
  was.stand = now;
  syncPaths = listed.map((x) => x.path);
  was.changed(listed);
  return true;
}

/** Sync-Einträge alle SYNC_ENTRIES_MS neu lesen (nicht lesbar: nächstes Mal wieder) */
function planSyncEntries() {
  abbrechen(syncEntriesTimer);
  syncEntriesTimer = planen(() => {
    syncEntriesTimer = undefined;
    void (files?.syncRoots().then(noteSyncEntries, () => false) ?? Promise.resolve()).finally(planSyncEntries);
  }, SYNC_ENTRIES_MS);
}

/** Für Tests: Sync-Einträge jetzt neu lesen (wie der Takt) */
export async function recheckSyncEntries(): Promise<void> {
  const listed = await files?.syncRoots().catch(() => null);
  if (listed) await noteSyncEntries(listed);
}

/**
 * Sync-Einträge bald neu lesen statt erst im Takt (#355, Rückmeldung 18.12.2026: die IT hat einen Ordner gelöscht und die
 * Bibliothek unter anderem Namen neu eingehängt). Anlass: der Ordner einer OneDrive-Ablage fehlt bzw. ist plötzlich
 * leer. Gebündelt (SYNC_ENTRIES_SOON_MS) und höchstens alle SYNC_ENTRIES_MIN_MS – solange Ordner fehlen, prüft das
 * Einlesen sie ohnehin jede Minute, damit kommt ein neuer Eintrag spätestens dann an.
 */
export const SYNC_ENTRIES_SOON_MS = 1500;
const SYNC_ENTRIES_MIN_MS = 30_000;
let syncEntriesSoon: Timer | undefined;
let syncEntriesSoonAt = -Infinity;
function syncEintraegeBald(anlass: string) {
  if (!syncEntries || syncEntriesSoon || uhrJetzt() - syncEntriesSoonAt < SYNC_ENTRIES_MIN_MS) return;
  syncEntriesSoon = planen(() => {
    syncEntriesSoon = undefined;
    syncEntriesSoonAt = uhrJetzt();
    void enqueue("roots", async (at) => {
      at.step = "sync-entries";
      const listed = await files?.syncRoots().catch(() => null);
      const geaendert = listed ? await noteSyncEntries(listed) : false;
      // i18n-ignore (Protokoll, ohne Pfade)
      appLog("info", "ablage", `Sync-Einträge sofort gelesen (${anlass}): ${!listed ? "nicht lesbar" : geaendert ? "geändert, Zuordnung folgt" : "unverändert"}`);
    });
  }, SYNC_ENTRIES_SOON_MS);
}

// ---------------------------------------------------------------- Selbst gewählte Ordner im früheren Sync-Ordner (#355)

/**
 * Selbst gewählter Ordner („Ordner selbst wählen“ der Hauptablage, „Ordner zuordnen …“ einer Ablage), der in einem
 * Sync-Ordner lag, den der OneDrive-Client nicht mehr führt, während er dieselbe Bibliothek jetzt woanders führt (IT hat
 * neu eingehängt, #355): die Wahl folgt dem neuen Sync-Eintrag. Bis 0.1.81 blieb sie am alten, gelöschten Ordner
 * hängen („bleibt beim Neu-Erkennen“) – Hauptablage und Projektordner fehlten, bis jemand neu zuordnete. Ordner außerhalb
 * von OneDrive (Netzlaufwerk, eigener Ordner) und Wahlen ohne neuen Eintrag derselben Bibliothek bleiben.
 */
function alteZuordnungenLoesen(syncs: readonly SyncRoot[]) {
  const frueher = fruehereOrte();
  if (!syncs.length || !frueher.length) return;
  const cl = caseless();
  const gleicheBibliothek = (a: string, b: string) => {
    const x = normScopeUrl(a);
    const y = normScopeUrl(b);
    return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
  };
  const verwaist = (pfad: string, url: string) => !syncs.some((r) => innerhalb(pfad, r.path, cl)) && frueher.some((o) => innerhalb(pfad, o.localPath, cl) && gleicheBibliothek(o.url, url));
  const deviceId = platform.info.deviceId;
  let haupt = 0;
  const wurzeln: ID[] = [];
  applyExternal((d) => {
    const device = d.devices?.find((x) => x.id === deviceId);
    const main = d.setup?.projectsStorage;
    if (!device) return false;
    for (const x of [...device.syncs]) {
      if (!x.manual || !main || main.kind === "network" || !verwaist(x.localPath, x.url)) continue;
      const ohne = device.syncs.filter((y) => y !== x);
      // nur, wenn der Ort ohne die eigene Wahl einen Ordner hat (Eintrag derselben Bibliothek, zugeordnet)
      if (!storageLocalPath(main, { ...device, syncs: ohne })) continue;
      device.syncs = ohne;
      haupt += 1;
    }
    for (const r of d.fileRoots) {
      const pfad = r.localPaths?.[deviceId];
      if (!pfad || !r.storage?.url || r.storage.kind === "network" || r.linked || r.drive || r.extra || !verwaist(pfad, r.storage.url)) continue;
      if (!storageLocalPath(r.storage, device)) continue;
      const next = { ...r.localPaths };
      delete next[deviceId];
      r.localPaths = Object.keys(next).length ? next : undefined;
      wurzeln.push(r.id);
    }
    return haupt > 0 || wurzeln.length > 0;
  });
  if (!haupt && !wurzeln.length) return;
  // i18n-ignore (Protokoll, ohne Pfade und Namen)
  appLog("warn", "ablage", `Zuordnung folgt OneDrive: selbst gewählter Ordner lag im früheren Sync-Ordner, jetzt aus dem Sync-Eintrag (Hauptablage ${haupt ? "ja" : "nein"}, ${wurzeln.length} Ablagen${wurzeln.length && wurzeln.length <= 3 ? `: ${wurzeln.map(kurz).join(", ")}` : ""})`);
}

// ---------------------------------------------------------------- Ordner der Hauptablage (#355)

/**
 * Lokaler Ordner der Hauptablage auf diesem Gerät, wie zuletzt geprüft: da bzw. fehlt (seit). Die Hauptablage ist keine
 * Wurzel des Abgleichs – bis 0.1.81 zeigte der Überblick sie „synchronisiert“, auch wenn ihr Ordner gelöscht war.
 */
let hauptablage: { pfad: string; fehlt: boolean; seit?: number; grund?: FehltGrund } | null = null;
export const hauptablageLage = () => hauptablage;
/** Warum ein Ordner nicht da ist, wenn er nicht gelöscht ist (#398): Laufwerk bzw. Freigabe nicht da, kein Zugriff */
export type FehltGrund = "laufwerk" | "zugriff";
/** je Ablage, solange ihr Ordner aus diesem Grund nicht lesbar ist */
const fehltGrund = new Map<ID, FehltGrund>();
export const ordnerGrund = (rootId: ID): FehltGrund | undefined => fehltGrund.get(rootId);
function setzeGrund(rootId: ID, grund: FehltGrund | undefined): boolean {
  if (fehltGrund.get(rootId) === grund) return false;
  if (grund) fehltGrund.set(rootId, grund);
  else fehltGrund.delete(rootId);
  ordnerGeaendert();
  return true;
}
/** Stand eines eingetragenen Ordners; ältere Hülle, Fehler, nicht eingetragen: „unbekannt“ */
async function ordnerStandVon(path: string): Promise<OrdnerStand> {
  // still: unbekannt = bisheriges Verhalten
  // i18n-ignore (Zustandscode, nicht für Nutzer)
  return (await files?.folderStates?.([path]).catch(() => null))?.[0] ?? "unbekannt";
}
const grundAus = (stand: OrdnerStand): FehltGrund | undefined => (stand === "laufwerk" || stand === "zugriff" ? stand : undefined);
/** Ordner der Hauptablage dieses Geräts (nicht: Netzlaufwerk als Hauptablage) */
function hauptPfad(s: State): string | null {
  const main = s.setup?.projectsStorage;
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  return main && device && main.kind !== "network" ? storageLocalPath(main, device) : null;
}
let hauptPruefung = 0;
let hauptTimer: Timer | undefined;
/** Jetzt nachsehen (Überblick geöffnet, „Neu einlesen“) */
export const hauptablagePruefen = (): Promise<void> => pruefeHauptablage();

/** `neu`: auch bei gleichem Ordner auf der Platte nachsehen (Sync-Einträge gelesen); sonst nur, wenn er ein anderer ist */
async function pruefeHauptablage(neu = true): Promise<void> {
  const s = getState();
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  const pfad = hauptPfad(s);
  if (!files || !pfad) {
    hauptPruefung += 1;
    if (hauptablage) ordnerGeaendert();
    hauptablage = null;
    return;
  }
  if (!neu && hauptablage?.pfad === pfad) return;
  merkeZuordnung([["main", pfad]]);
  const gefuehrt = syncPaths.some((p) => innerhalb(pfad, p, caseless()));
  const manual = !!device?.syncs.some((x) => x.manual && innerhalb(pfad, x.localPath, caseless()));
  const lauf = (hauptPruefung += 1);
  let fehlt = false;
  let grund: FehltGrund | undefined;
  if (gefuehrt && files.syncDirStates) {
    const [st] = await files.syncDirStates([pfad]).catch(() => [undefined]);
    fehlt = st === 0;
    if (fehlt) grund = grundAus(await ordnerStandVon(pfad));
  } else if (!gefuehrt && manual) {
    // selbst gewählt, außerhalb von OneDrive (#398): bis 0.1.100 galt er ungeprüft als da. „unbekannt“ (noch nicht
    // angemeldet, ältere Hülle): nichts behaupten
    const stand = await ordnerStandVon(pfad);
    if (stand === "unbekannt" && hauptablage?.pfad === pfad) return;
    fehlt = stand !== "da" && stand !== "unbekannt";
    grund = grundAus(stand);
    // OneDrive führt den Ordner nicht mehr (früher hier eingetragen, #346): fehlt für berg:work, auch wenn er noch steht
  } else fehlt = !gefuehrt && !manual && fruehereOrte().some((o) => innerhalb(pfad, o.localPath, caseless()));
  // inzwischen neu geprüft (anderer Ordner, langsames Netzlaufwerk): der jüngere Blick gilt
  if (lauf !== hauptPruefung) return;
  abbrechen(hauptTimer);
  // solange er fehlt: jede Minute ein Blick, damit „wieder da“ von selbst erscheint
  if (fehlt) hauptTimer = planen(() => void pruefeHauptablage(), MISSING_RECHECK_MS);
  const war = hauptablage;
  if (war?.pfad === pfad && war.fehlt === fehlt && war.grund === grund) return;
  hauptablage = { pfad, fehlt, ...(fehlt ? { seit: war?.pfad === pfad && war.seit ? war.seit : Date.now() } : {}), ...(grund ? { grund } : {}) };
  const art = gefuehrt ? "Sync-Eintrag besteht" : manual ? "selbst gewählt" : ""; // i18n-ignore (Protokoll)
  // i18n-ignore (Protokoll, ohne Pfad)
  if (fehlt) appLog("warn", "ablage", grund ? `Ordner der Hauptablage nicht erreichbar (${art}, ${grund === "laufwerk" ? "Laufwerk nicht da" : "kein Zugriff"})` : `Ordner der Hauptablage fehlt (${gefuehrt ? `${art}, Ordner nicht auf der Platte` : manual ? `${art}, nicht auf der Platte` : "OneDrive führt ihn nicht mehr"})`);
  else if (war?.fehlt) appLog("info", "ablage", "Ordner der Hauptablage wieder da"); // i18n-ignore (Protokoll)
  ordnerGeaendert();
  if (fehlt && !grund) syncEintraegeBald("Hauptablage fehlt"); // i18n-ignore (Protokoll)
}

function stopWaiting(rootId: ID): boolean {
  const w = awaitingSync.get(rootId);
  if (!w) return false;
  abbrechen(w.timer);
  awaitingSync.delete(rootId);
  ordnerGeaendert();
  return true;
}

// ---------------------------------------------------------------- Ordner da / fehlt (#338)

/**
 * Eine Quelle für „Ordner der Ablage da / fehlt“ (#338, Windows-Abnahme 0.1.78): Einlesen (`missing`, `awaitingSync`)
 * und Schreibschutz (`fehltBeimSchreiben`, Rust prüft beim Schreiben die Platte) schreiben hierher; Schreibschutz,
 * `lokaleLage` und damit die Ansicht „Ablagen“ (#335) lesen hier. Vorher sah die Ansicht weiter „lokal ≠ online · lokal
 * 0“, während das Ablegen schon „Ordner fehlt“ meldete: das Nach-Einlesen kam aus dem Index (alter Stand) und löschte das
 * „fehlt“ des Schutzes wieder, und die Ansicht erfuhr von keinem der beiden.
 */
export function ordnerFehlt(rootId: ID): boolean {
  return missing.has(rootId) || awaitingSync.has(rootId) || fehltBeimSchreiben.has(rootId);
}

let ordnerStand = 0;
const ordnerHoerer = new Set<() => void>();
function ordnerGeaendert() {
  ordnerStand += 1;
  for (const l of [...ordnerHoerer]) l();
}
/** Änderung an „Ordner da / fehlt“ einer Ablage melden (Ansicht „Ablagen“, useSyncExternalStore) */
export function onOrdnerLage(listener: () => void): () => void {
  ordnerHoerer.add(listener);
  return () => void ordnerHoerer.delete(listener);
}
export const ordnerLageStand = () => ordnerStand;

/**
 * Ordner der Ablage fehlt: Zeile, Vergleich auf Verdacht, Hinweis `ordner:<id>` mit „In Ablagen zeigen“, Ansicht
 * benachrichtigen – gleich, ob das Einlesen es bemerkt oder der Schreibschutz (#338). „Ordner fehlt“ geht vor „lokal ≠
 * online“: ein Hinweis „Ablage weicht ab“ derselben Ablage ist damit erledigt.
 */
function fehltMelden(rootId: ID, info?: string, warum?: string) {
  if (cloudManaged(getState(), rootId)) syncEintraegeBald("Ordner fehlt"); // i18n-ignore (Protokoll)
  if (!missing.has(rootId)) {
    rootLine("warn", `Ablage-Ordner fehlt: ${kurz(rootId)}${info ? ` – ${info}` : ""}`); // i18n-ignore (Protokoll, ohne Pfad)
    verdacht(rootId, "fehlt");
    stopWaiting(rootId);
    const root = getState().fileRoots.find((r) => r.id === rootId);
    if (root && root.kind !== "company") void import("./hinweis-melden").then((m) => m.meldeOrdnerFehlt(root, () => scan(rootId, null, 1), warum ?? m.grundFehlt(fehltGrund.get(rootId))));
    void import("./hinweise").then((h) => h.behoben(`ablage:vergleich:${rootId}`));
  }
  missing.add(rootId);
  ordnerGeaendert();
}
/** Je Wurzel: Ordner, deren direkte Einträge im Zustand stehen ("" = Wurzel) – Knoten-IDs */
const listed = new Map<ID, Set<ID | "">>();
/** Ab so vielen Einträgen wird ein Ordner nicht mehr in den Zustand gespiegelt, sondern seitenweise aus dem Index gezeigt */
export const BIG_FOLDER = 2000;

/**
 * Art eines Auftrags in der Warteschlange (Protokoll, #235). Bis 0.1.42 stand bei jedem Fehler nur „Dateiabgleich
 * Zugriff verweigert“ im Protokoll und jeder wurde zu „Teil der App nicht gestartet: Dateiabgleich“ – auch ein einzelner
 * gesperrter Systemordner unter „Dieser PC“ (Rückmeldung 27.11.2026).
 */
type JobKind = "roots" | "mkdir" | "disk-ops" | "retry" | "scan" | "merge" | "rename";
/** Schritt im Auftrag (Protokoll), vom Auftrag selbst gesetzt */
interface JobAt {
  step: string;
}

/** Ein Auftrag der Kette, der so lange läuft, hält `settled()` offen: einmal ins Protokoll (Art und Schritt) */
const JOB_SLOW_MS = 10_000;

/** Zeitgeber, der den Prozess nicht festhält (Node; im Browser ohne Wirkung) */
const lose = <T>(timer: T): T => {
  (timer as { unref?: () => void }).unref?.();
  return timer;
};

/**
 * Geplante Zeitgeber des Dateiabgleichs (Nachprüfungen, Umbenennen, Sync-Ordner, Zuordnung): nie Teil der Kette
 * (`settled()` wartet nicht auf sie). Eine neu geladene Fassung dieses Moduls (Neustart, Tests mit `vi.resetModules`)
 * räumt die der vorigen ab; Rückrufe einer abgelösten Fassung tun nichts. `stopFileSync()` räumt ausdrücklich ab.
 */
type Timer = ReturnType<typeof setTimeout>;
const registry = ((globalThis as { __bwFilesyncTimers?: { fassung: number; timers: Set<Timer> } }).__bwFilesyncTimers ??= { fassung: 0, timers: new Set() });
for (const timer of registry.timers) clearTimeout(timer);
registry.timers.clear();
const fassung = (registry.fassung += 1);

/**
 * Geplante Zeitgeber von Hand (nur Tests, #348): sie fallen erst, wenn der Test die Zeit vorspult – unter Last genau wie
 * ohne. Mit echten Zeitgebern lagen Nachprüfung, Sammelzeile und Nachholen je nach Last vor oder hinter den Schritten
 * des Tests (Rote auf Oracle unter Last).
 */
let vonHand: { jetzt: number; nr: number; offen: Map<Timer, { faellig: number; nr: number; fn: () => void }> } | undefined;

/** Zeitgeber planen (abgeräumt beim Stoppen bzw. von der nächsten Fassung) */
function planen(fn: () => void, ms: number): Timer {
  if (vonHand) {
    const uhr = vonHand;
    const timer = { vonHand: (uhr.nr += 1) } as unknown as Timer;
    uhr.offen.set(timer, {
      faellig: uhr.jetzt + ms,
      nr: uhr.nr,
      fn: () => {
        registry.timers.delete(timer);
        if (registry.fassung === fassung) fn();
      },
    });
    registry.timers.add(timer);
    return timer;
  }
  const timer: Timer = lose(
    setTimeout(() => {
      registry.timers.delete(timer);
      if (registry.fassung !== fassung) return;
      fn();
    }, ms),
  );
  registry.timers.add(timer);
  return timer;
}

/** Jetzt (ms) – in Tests mit Zeitgebern von Hand deren Uhr */
const uhrJetzt = () => vonHand?.jetzt ?? Date.now();

function abbrechen(timer: Timer | undefined) {
  if (timer === undefined) return;
  vonHand?.offen.delete(timer);
  clearTimeout(timer);
  registry.timers.delete(timer);
}

/** Alle geplanten Zeitgeber abräumen (Abmelden, Tests); offene Aufträge der Kette laufen zu Ende */
export function stopFileSync(): void {
  for (const timer of registry.timers) clearTimeout(timer);
  vonHand?.offen.clear();
  nachholenTimer = undefined;
  registry.timers.clear();
  for (const w of awaitingSync.values()) w.timer = undefined;
  syncEntriesTimer = undefined;
  syncEntriesSoon = undefined;
  renameTimer = undefined;
  missingRecheckTimer = undefined;
}

/** Nur für Tests: wie viele Zeitgeber gerade geplant sind */
export const geplanteZeitgeber = () => registry.timers.size;

/**
 * Nur für Tests (#348): geplante Zeitgeber dieser Fassung ab jetzt von Hand. `vorspulen(ms)` lässt fällige der Reihe nach
 * fallen (auch die dabei neu geplanten, soweit sie in die Spanne fallen); was sie anstoßen, wartet der Test mit
 * `settled()` ab.
 */
export function zeitgeberVonHand(): { vorspulen(ms: number): void } {
  const uhr = (vonHand ??= { jetzt: 0, nr: 0, offen: new Map() });
  return {
    vorspulen(ms) {
      const bis = uhr.jetzt + ms;
      for (;;) {
        let naechster: [Timer, { faellig: number; nr: number; fn: () => void }] | undefined;
        for (const e of uhr.offen) if (e[1].faellig <= bis && (!naechster || e[1].faellig < naechster[1].faellig || (e[1].faellig === naechster[1].faellig && e[1].nr < naechster[1].nr))) naechster = e;
        if (!naechster) break;
        uhr.offen.delete(naechster[0]);
        uhr.jetzt = naechster[1].faellig;
        naechster[1].fn();
      }
      uhr.jetzt = bis;
    },
  };
}

function enqueue(kind: JobKind, job: (at: JobAt) => Promise<void>): Promise<void> {
  const at: JobAt = { step: "start" };
  queue = queue.then(() => {
    const watch = planen(() => {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const text = `Dateiabgleich ${kind}/${at.step}: läuft seit ${JOB_SLOW_MS / 1000} s, spätere Aufträge warten`;
      appLog("warn", "ablage", text);
      console.warn(text);
    }, JOB_SLOW_MS);
    return job(at).finally(() => abbrechen(watch));
  }).catch((error) => {
    // Fehlertexte der Platte nennen Pfade: im Protokoll nur die Kurz-ID der Ablage (Protokoll geht per ZIP raus)
    const clean = typeof error === "string" ? ohnePfade(error) : error instanceof Error ? Object.assign(new Error(ohnePfade(error.message)), { name: error.name, stack: error.stack && ohnePfade(error.stack) }) : error;
    // i18n-ignore (Konsole/Protokoll)
    console.error(`Dateiabgleich ${kind}/${at.step}: ${fehlerArt(error)}`, clean);
    // „nicht gestartet“ nur, wenn die Ablagen nicht angemeldet sind (dann läuft gar nichts); sonst ein Fehler im Lauf
    void import("./hinweis-melden").then((m) => (kind === "roots" ? m.meldeFehler(clean, { key: "dateien:abgleich", bereich: "dateien", was: m.dateiabgleichText() }) : m.meldeFehler(clean, { key: `dateien:fehler:${kind}`, bereich: "dateien", was: m.dateiabgleichFehlerText() })));
  });
  return queue;
}

// ---------------------------------------------------------------- Kein Zugriff (#235)

/** Rechte fehlen (Windows os error 5, Unix EACCES) – wie `fsops::is_denied` */
export const isAccessDenied = (error: unknown) => /os error (5|13)\b|EACCES|EPERM|permission denied|access is denied|zugriff verweigert/i.test(String((error as Error)?.message ?? error));

/**
 * Ordner ohne Zugriff (Rechte, z. B. `C:\System Volume Information`), je Ablage der Pfad im Ort. Nur dieses Gerät und
 * diese Sitzung, nie im Zustand: Die Ansicht zeigt dort „Kein Zugriff“ und betritt ihn nicht (wie der Explorer).
 */
const denied = new Map<ID, Set<string>>();
const deniedListeners = new Set<() => void>();
let deniedVersion = 0;

function setDenied(rootId: ID, rel: string, on: boolean): boolean {
  const set = denied.get(rootId) ?? new Set<string>();
  if (set.has(rel) === on) return false;
  if (on) set.add(rel);
  else set.delete(rel);
  denied.set(rootId, set);
  deniedVersion += 1;
  for (const l of [...deniedListeners]) l();
  return true;
}

/** Ordner (bzw. oberste Ebene, `folderId` null) ohne Zugriff? */
export function folderDenied(rootId: ID, folderId: ID | null): boolean {
  const set = denied.get(rootId);
  if (!set?.size) return false;
  const rel = relOf(rootId, folderId ?? "");
  return rel !== null && set.has(rel);
}

/** Für `useSyncExternalStore`: ändert sich, sobald ein Ordner ohne Zugriff dazukommt oder wieder lesbar ist */
export const deniedStamp = () => deniedVersion;
export function onDeniedChange(listener: () => void): () => void {
  deniedListeners.add(listener);
  return () => void deniedListeners.delete(listener);
}

/** Wartet, bis alle Plattenoperationen erledigt sind (Fenster schließt, Tests) */
export function settled(): Promise<void> {
  planPending();
  return queue;
}

const sep = () => platform.info.sep;

// ---------------------------------------------------------------- Wurzeln

/**
 * Zusätzliche Rollen ohne Ablage im Zustand (Downloads-Ordner, Datei-Auslöser der Automationen). Rust führt sie im
 * selben Ort-Register wie die Ablagen (src-tauri/src/places.rs): Liegt eine im Bereich einer Ablage oder auf demselben
 * Ordner, teilt sie deren Index-Baum und Dateiwächter, sonst bekommt sie einen eigenen. Änderungen kommen über
 * `platform.files.onChange` mit dieser ID (z. B. `sys:downloads`), die Index-Abfragen nehmen sie wie jede Wurzel-ID.
 */
const extraRoots = new Map<string, string>();

/** Zusätzliche Rolle anmelden; liefert „abmelden“. */
export function registerWatchedRoot(id: string, path: string): () => void {
  extraRoots.set(id, path);
  if (files) rootsChanged(getState());
  return () => {
    if (extraRoots.get(id) !== path) return;
    extraRoots.delete(id);
    if (files) rootsChanged(getState());
  };
}

// ---------------------------------------------------------------- Protokoll (nur Kurz-IDs und Anzahlen, keine Namen/Pfade)
// Rückmeldung 26.11.2026: reicht das Protokoll für eine Korrektur nicht aus, soll mehr protokolliert werden – beim Büro-Befund „Ordner nur in berg:work“ stand nicht drin, ob die neue Ablage hier lokal oder online galt,
// ob der Projektordner angelegt wurde und welche Plattenvorgänge liefen.

// i18n-ignore-start (Protokolltexte, nicht für Nutzer)
/** Wie eine Ablage auf diesem Gerät geführt wird, mit Grund (zuletzt protokolliert) */
const rootClass = new Map<ID, string>();
let rootClassLogged = false;

function classOf(s: State, r: FileRoot, local: Map<ID, string>, online: Set<ID>): string {
  if (local.has(r.id)) {
    const why = r.drive ? "Laufwerk" : r.storage?.kind === "network" ? "Netzlaufwerk" : r.localPaths?.[platform.info.deviceId] ? "selbst gewählt" : "Sync-Eintrag";
    return `lokal (${why}${cloudManaged(s, r.id) ? ", OneDrive-Sync" : ""})`;
  }
  if (online.has(r.id)) return "online (Bibliothek hier nicht synchronisiert)";
  const project = r.projectId ? s.projects.find((p) => p.id === r.projectId) : undefined;
  const why = !r.storage && !r.localPaths ? "ohne Ort" : project?.archived ? "archiviert" : r.kind === "personal" && r.ownerId && r.ownerId !== s.me ? "andere Person" : !scopesReady ? "Sync-Zuordnung offen" : r.storage?.kind === "network" ? "Netzlaufwerk nicht erreichbar" : "kein Ordner auf diesem Gerät";
  return `keins (${why})`;
}

/** Je neue bzw. anders eingestufte Ablage eine Zeile „Wurzel #id: lokal|online|keins (Grund)“; beim Start eine Summe */
function logRootClasses(s: State, local: Map<ID, string>) {
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  const online = device && scopesReady ? onlineRootIds(s, device) : new Set<ID>();
  const now = new Map(s.fileRoots.map((r) => [r.id, classOf(s, r, local, online)] as const));
  const lines: string[] = [];
  for (const [id, c] of now) if (rootClass.get(id) !== c) lines.push(`Wurzel ${kurz(id)} (${s.fileRoots.find((r) => r.id === id)!.kind}): ${c}`);
  for (const id of rootClass.keys()) if (!now.has(id)) lines.push(`Wurzel ${kurz(id)}: weg`);
  const first = !rootClassLogged;
  rootClass.clear();
  for (const [id, c] of now) rootClass.set(id, c);
  rootClassLogged = true;
  if (!lines.length) return;
  if (first) {
    const n = (prefix: string) => [...now.values()].filter((c) => c.startsWith(prefix)).length;
    const managed = [...now.values()].filter((c) => c.includes("OneDrive-Sync")).length;
    appLog("info", "ablage", `Wurzeln: ${n("lokal")} lokal (davon ${managed} über OneDrive), ${n("online")} online, ${n("keins")} ohne Ordner`); // i18n-ignore (Protokoll)
    return;
  }
  for (const line of lines.slice(0, 20)) appLog("info", "ablage", line); // i18n-ignore (Protokoll)
  if (lines.length > 20) appLog("info", "ablage", `Wurzeln: ${lines.length - 20} weitere geändert`); // i18n-ignore (Protokoll)
}

/**
 * Pfade der Ablagen, Zusatz-Rollen und Sync-Ordner dieses Geräts in einem Fehlertext durch ihre Kurz-ID ersetzen (Rust
 * nennt den Pfad im Text; das Protokoll geht per ZIP raus, Rückmeldung 26.11.2026). Der Rest des Pfads (Ordner- und
 * Projektnamen) fällt mit weg, bis zum Ende der Pfadangabe („: “, „(os error“, Anführungszeichen, Zeilenende).
 */
export function ohnePfade(text: string): string {
  const bases = [...[...roots, ...extraRoots].map(([id, p]) => [p, kurz(id)] as const), ...syncPaths.map((p) => [p, kurz(p)] as const)]
    .map(([p, id]) => [p.replace(/[\\/]+$/, ""), id] as const)
    .filter(([p]) => p.length > 1)
    .sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [base, id] of bases) {
    const want = base.toLowerCase();
    for (let i = out.toLowerCase().indexOf(want); i >= 0; i = out.toLowerCase().indexOf(want, i + 1)) {
      const rest = out.slice(i + base.length);
      const end = rest.search(/: |\s?\(os error|["'“”\n]| liegt außerhalb| is outside/);
      out = `${out.slice(0, i)}[ablage ${id}]${end < 0 ? "" : rest.slice(end)}`;
    }
  }
  return out;
}

/** Art eines Plattenfehlers ohne Pfad (Rust nennt ihn im Text) */
function fehlerArt(error: unknown): string {
  const text = String((error as Error)?.message ?? error);
  if (/base-missing/.test(text)) return "Hauptablage fehlt";
  if (/außerhalb der Ablage|outside the storage/.test(text)) return "außerhalb der Ablagen";
  const os = /os error (\d+)/.exec(text);
  if (os) return `os error ${os[1]}`;
  if (/\bexists?\b|existiert/.test(text)) return "schon vorhanden";
  return "sonstiger Fehler";
}
// i18n-ignore-end

function rootsChanged(s: State): ID[] {
  // Ordner der Hauptablage (keine Wurzel, #355): nur, wenn er ein anderer ist
  void pruefeHauptablage(false);
  const next = localRoots(s, platform.info.deviceId);
  followRenames(s, next);
  logRootClasses(s, next);
  dropGoneRoots(next);
  const all = [...next, ...[...extraRoots].filter(([id]) => !next.has(id))];
  // Laufwerke unter „Dieser PC“: nur beim Öffnen lesen (Rust: kein Ort, kein Index, kein Wächter); Ordner darin und in
  // den Ablagen nach dem Suchbereich (domain/search-scope.ts: ein Baustein für „In Suche aufnehmen“)
  const browse = new Set(s.fileRoots.filter((r) => next.has(r.id) && browseOnly(r)).map((r) => r.id));
  browsing = browse;
  const payload = all.sort().map(([id, path]) => ({ id, path, ...(browse.has(id) ? { browse: true } : searchOverrides(s.fileRoots.find((r) => r.id === id))) }));
  // Hauptablage ist keine Rolle: nur ihren Stand abfragen dürfen (#398)
  const haupt = hauptPfad(s);
  const key = JSON.stringify([payload, haupt]);
  if (key === rootsKey) return [];
  const added = [...next].filter(([id, path]) => roots.get(id) !== path).map(([id]) => id);
  // vorher online geführt (aus Microsoft 365 gelesen), jetzt lokal: die Online-Knoten weg, die Platte gilt
  const wasOnline = added.filter((id) => onlineBefore.has(id));
  if (wasOnline.length) {
    const drop = new Set(wasOnline);
    for (const id of wasOnline) onlineBefore.delete(id);
    queueMicrotask(() =>
      applyExternal((d) => {
        const keep = d.files.filter((f) => !(drop.has(f.rootId) && f.graph));
        if (keep.length === d.files.length) return false;
        d.files = keep;
        return true;
      }),
    );
  }
  roots = next;
  rootsKey = key;
  merkeZuordnung(next);
  void enqueue("roots", async (at) => {
    at.step = "set-roots";
    const places = await files!.setRoots(payload, haupt ? [haupt] : []);
    // jetzt angemeldet: vorher war ihr Stand „unbekannt“
    void pruefeHauptablage();
    // Orte → Einhängepunkte (Projektordner in der Unternehmensablage gehört nur dem Projekt), nachgeladen
    at.step = "places";
    (await import("./filesync-places")).afterSetRoots(places, next, { listed, sep: platform.info.sep });
  });
  return added;
}

// ---------------------------------------------------------------- Projektordner umbenannt (#281)

/**
 * Projektordner mit neuer Bezeichnung, dessen neuer Ordner noch nicht auf der Platte liegt: Wurzel-ID → bisheriger und
 * neuer Ordner. Bis der neue da ist, bleibt die Ablage beim bisherigen. Bis 0.1.59 zeigte sie sofort auf den neuen Namen;
 * das erste Schreiben danach (Mailanhang, neuer Unterordner) legte ihn leer an, OneDrive konnte den alten nicht mehr
 * umbenennen, und der alt benannte Ordner blieb (Rückmeldung 30.11.2026, #281). Umbenannt wird nur auf einer Seite: liegt der
 * Ordner schon in Microsoft 365, dort (graph/exec.ts `project.rename`, OneDrive bringt es auf jedes Gerät, auch zu den
 * Kollegen); sonst – lokal angelegt, OneDrive hat ihn noch nicht hochgeladen – auf der Platte.
 */
const renaming = new Map<ID, Umbenennung>();
interface Umbenennung {
  from: string;
  to: string;
  since: number;
  moving?: boolean;
  told?: boolean;
  /** Rückfall (#381): nicht vor diesem Zeitpunkt selbst umbenennen (nach Fehlschlag bzw. ohne Nachweis) */
  selbstAb?: number;
  /** zuletzt protokollierter Grund, warum nicht selbst umbenannt (nur bei Änderung eine neue Zeile) */
  selbstGrund?: string;
}
/** Geprüft: die Ablage darf jetzt zum neuen Ordner wechseln (beim nächsten `rootsChanged`) */
const renameDone = new Set<ID>();
let renameTimer: ReturnType<typeof setTimeout> | undefined;
const RENAME_CHECK_MS = 3000;
/** So lange wartet die Ablage still auf OneDrive, danach eine Protokollzeile */
const RENAME_LOG_MS = 10 * 60_000;
/**
 * #381 (Rückmeldung 21.12.2026: Umbenennen eines Projekts benennt den Ordner nicht um): Online umbenannt, OneDrive zieht nicht nach
 * (z. B. eine Datei darin ist offen). So lange wartet die Ablage auf OneDrive, dann benennt die App den lokalen Ordner
 * selbst um – nur, wenn er nachweislich derselbe ist wie online (`selbstUmbenennen`).
 */
const RENAME_SELF_MS = 2 * 60_000;
/** Selbst umbenennen ging nicht bzw. nicht nachweisbar: so lange bis zum nächsten Versuch */
const RENAME_SELF_RETRY_MS = 2 * 60_000;

/** Projektordner online: Name und Einträge (Standard: der Abgleich, graph/ablage-ort.ts); Tests geben einen eigenen */
export type OnlineOrdner = (rootId: ID) => Promise<{ name: string; kinder: string[] } | { gedrosselt: true } | null>;
async function standardOnlineOrdner(rootId: ID) {
  const sync = (await import("../graph/boot")).graphSync();
  return (await sync?.projektordnerOnline?.(rootId)) ?? null;
}
let onlineOrdner: OnlineOrdner = standardOnlineOrdner;
/** Für Tests: eigener Leser (Mock-Microsoft-365) */
export function setOnlineOrdner(fn: OnlineOrdner | null) {
  onlineOrdner = fn ?? standardOnlineOrdner;
}

const parentDir = (p: string) => p.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "");

/** Wie `localRoots`, aber umbenannte Projektordner noch beim bisherigen Ordner, solange der neue fehlt */
function hereRoots(s: State, device: string): Map<ID, string> {
  const out = localRoots(s, device);
  for (const [id, r] of renaming) if (out.get(id) === r.to) out.set(id, r.from);
  return out;
}

/** Neue Bezeichnung eines Projektordners: Ablage bleibt vorerst beim bisherigen Ordner (`next` wird angepasst) */
function followRenames(s: State, next: Map<ID, string>) {
  for (const id of [...renaming.keys()]) if (!next.has(id)) renaming.delete(id);
  for (const [id, path] of next) {
    const r = renaming.get(id);
    if (r) {
      // zurückbenannt, bevor der neue Ordner da war: wieder der bisherige
      if (path === r.from) renaming.delete(id);
      else {
        r.to = path;
        next.set(id, r.from);
      }
      continue;
    }
    const was = roots.get(id);
    if (renameDone.delete(id)) continue;
    // nur Umbenennen (gleicher Elternordner); nur Groß-/Kleinschreibung: derselbe Ordner unter Windows
    if (!was || was === path || was.toLowerCase() === path.toLowerCase() || parentDir(was) !== parentDir(path)) continue;
    const root = s.fileRoots.find((x) => x.id === id);
    // selbst gewählter Ordner („Ordner wählen“): ein anderer Ordner, keine neue Bezeichnung
    if (root?.kind !== "project" || root.linked || root.localPaths?.[platform.info.deviceId]) continue;
    renaming.set(id, { from: was, to: path, since: Date.now() });
    next.set(id, was);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "ablage", `Projektordner ${kurz(id)}: neue Bezeichnung, Ablage bleibt beim bisherigen Ordner, bis der neue auf der Platte liegt`);
  }
  if (renaming.size) scheduleRenameCheck(0);
}

function scheduleRenameCheck(ms = RENAME_CHECK_MS) {
  if (renameTimer || !renaming.size) return;
  renameTimer = planen(() => {
    renameTimer = undefined;
    void checkRenamedFolders();
  }, ms);
}

/** Umbenannte Projektordner jetzt prüfen (sonst alle paar Sekunden, solange einer wartet) */
export function checkRenamedFolders(): Promise<void> {
  return enqueue("rename", checkRenames);
}

/** 0 = fehlt, 1 = leer, 2 = mit Inhalt; undefined = nicht feststellbar */
async function dirStates(rootId: ID, paths: string[]): Promise<(number | undefined)[]> {
  // im OneDrive-Ordner ohne Einlesen (Rust `dir_states`); außerhalb meldet es immer „fehlt“, dort einlesen
  if (files?.syncDirStates && cloudManaged(getState(), rootId)) {
    const found = await files.syncDirStates(paths).catch(() => null);
    if (found?.length === paths.length) return found;
  }
  return Promise.all(
    paths.map(async (p) => {
      const entries = await files!.scan(p, null, 1).catch(() => undefined);
      return entries === undefined ? undefined : entries === null ? 0 : entries.length ? 2 : 1;
    }),
  );
}

async function checkRenames(at: JobAt) {
  at.step = "rename-check";
  if (!files) return;
  let changed = false;
  // i18n-ignore-start (Protokolltexte, nicht für Nutzer – nur Kurz-IDs, keine Namen oder Pfade)
  for (const [id, r] of [...renaming]) {
    const [from, to] = await dirStates(id, [r.from, r.to]);
    if (from === undefined || to === undefined) continue;
    const secs = Math.round((Date.now() - r.since) / 1000);
    if (from === 0) {
      renameSettled(id);
      changed = true;
      // #381: wer umbenannt hat – hier nicht berg:work (das steht in der Zeile des Rückfalls), also OneDrive bzw. von Hand
      appLog(to ? "info" : "warn", "ablage", `Projektordner ${kurz(id)}: ${to ? "neuer Ordner auf der Platte" : "weder bisheriger noch neuer Ordner auf der Platte"} nach ${secs} s${to ? " (nicht von berg:work umbenannt: OneDrive bzw. von Hand)" : ""}, Ablage folgt`);
      void import("./hinweise").then((h) => h.behoben(`ordner:umbenennen:${id}`));
      continue;
    }
    if (to !== 0) {
      // beide da: nichts löschen, nichts still zusammenführen – sichtbar melden; die Ablage zeigt den neuen
      renameSettled(id);
      changed = true;
      appLog("warn", "ablage", `Projektordner ${kurz(id)}: bisheriger (${from === 2 ? "mit Inhalt" : "leer"}) und neuer Ordner beide auf der Platte nach ${secs} s – nichts gelöscht, gemeldet`);
      reportTwoFolders(id, r.from, r.to);
      continue;
    }
    // bisheriger da, neuer fehlt
    const s = getState();
    const root = s.fileRoots.find((x) => x.id === id);
    const project = root?.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
    const online = cloudManaged(s, id) && !!project?.graph?.extra?.folderId;
    if (online) {
      // Rückfall (#381): OneDrive zieht die Umbenennung nicht nach – nachweislich derselbe Ordner: selbst umbenennen
      if (!r.moving && Date.now() - r.since >= RENAME_SELF_MS && Date.now() >= (r.selbstAb ?? 0) && (await selbstUmbenennen(id, r, s))) {
        changed = true;
        continue;
      }
      if (!r.told && Date.now() - r.since >= RENAME_LOG_MS) {
        r.told = true;
        appLog("warn", "ablage", `Projektordner ${kurz(id)}: nach ${Math.round(secs / 60)} min von OneDrive noch nicht umbenannt – Ablage bleibt beim bisherigen Ordner`);
      }
      continue;
    }
    if (r.moving) continue;
    // Schreibschutz (#334): nur in einer richtig synchronisierten Ablage auf der Platte umbenennen
    const grund = nichtSicher(id, undefined, s);
    if (grund && grund !== "Ordner fehlt") {
      if (!r.told) appLog("warn", "ablage", `Projektordner ${kurz(id)}: lokal nicht sicher (${grund}), nicht auf der Platte umbenannt`);
      r.told = true;
      continue;
    }
    r.moving = true;
    const [res] = await files.apply([{ op: "move", from: r.from, to: r.to }]);
    if (res?.ok) {
      renameSettled(id);
      changed = true;
      appLog("info", "ablage", `Projektordner ${kurz(id)}: auf der Platte umbenannt (noch nicht in Microsoft 365${cloudManaged(s, id) ? ", OneDrive lädt hoch" : ""})`);
      void import("./hinweise").then((h) => h.behoben(`ordner:umbenennen:${id}`));
      continue;
    }
    appLog("warn", "ablage", `Projektordner ${kurz(id)}: auf der Platte nicht umbenannt (${fehlerArt(res?.error ?? "")}) – Ablage bleibt beim bisherigen Ordner`);
    reportNotRenamed(id, r.to, res);
  }
  // i18n-ignore-end
  if (changed) for (const id of rootsChanged(getState())) attach(id);
  renameDone.clear();
  if (renaming.size) scheduleRenameCheck();
}

/**
 * Rückfall (#381): Microsoft 365 hat umbenannt, OneDrive bringt es nach RENAME_SELF_MS nicht auf die Platte. Nur wenn der
 * lokale Ordner nachweislich derselbe ist wie online, benennt die App ihn selbst um – sonst entstünde wie bei #370 ein
 * Geisterordner bzw. „Name-PC“. Nachweis:
 * - Ablage richtig synchronisiert (Sync-Eintrag passt, `nichtSicher` leer), Ordner nicht mehr „online angelegt, kommt
 *   über OneDrive“ (`vonOnlineErwartet`/`awaitingSync`), lokal da;
 * - online (GET auf die Ordner-ID) schon mit dem neuen Namen;
 * - online leer oder mindestens ein Eintrag online auch lokal (derselbe Ordner, nicht ein zweiter gleichnamiger).
 * Rust beendet vor dem Umbenennen eigene Wächter im Ordner und setzt sie danach wieder auf (`files_apply`). Gesperrt
 * (Datei darin offen): Fehlercode ins Protokoll, Hinweis „in einem anderen Programm geöffnet“, nach RENAME_SELF_RETRY_MS
 * erneut; zieht OneDrive inzwischen nach, folgt die Ablage wie gewohnt.
 */
// i18n-ignore-start (Protokolltexte, nicht für Nutzer – nur Kurz-IDs und Anzahlen, keine Namen oder Pfade)
async function selbstUmbenennen(id: ID, r: Umbenennung, s: State): Promise<boolean> {
  const min = Math.round((Date.now() - r.since) / 60_000);
  const nicht = (grund: string) => {
    r.selbstAb = Date.now() + RENAME_SELF_RETRY_MS;
    if (r.selbstGrund !== grund) appLog("info", "ablage", `Projektordner ${kurz(id)}: nach ${min} min von OneDrive nicht umbenannt, nicht selbst umbenannt (${grund})`);
    r.selbstGrund = grund;
    return false;
  };
  const grund = nichtSicher(id, undefined, s);
  if (grund) return nicht(`lokal nicht sicher: ${grund}`);
  if (vonOnlineErwartet.has(id) || awaitingSync.has(id)) return nicht("Ordner kommt noch über OneDrive");
  const o = await onlineOrdner(id).catch(() => null);
  if (!o) return nicht("online nicht lesbar");
  if ("gedrosselt" in o) return nicht("online gedrosselt");
  const key = (n: string) => (caseless() ? n.toLowerCase() : n);
  if (key(o.name) !== key(lastSegment(r.to))) return nicht("online nicht mit dem neuen Namen");
  const entries = await files!.scan(r.from, null, 1).catch(() => undefined);
  if (!entries) return nicht("lokal nicht lesbar");
  const lokal = new Set(entries.filter((e) => !e.rel.startsWith(".")).map((e) => key(e.rel)));
  const gemeinsam = o.kinder.filter((n) => lokal.has(key(n))).length;
  const stand = `lokal ${lokal.size}, online ${o.kinder.length}, gemeinsam ${gemeinsam}`;
  if (o.kinder.length && !gemeinsam) return nicht(`nicht nachweislich derselbe Ordner: ${stand}`);
  r.moving = true;
  const [res]: (OpResult | undefined)[] = await files!.apply([{ op: "move", from: r.from, to: r.to }]).catch((error: unknown): OpResult[] => [{ ok: false, error: String(error) }]);
  r.moving = false;
  if (res?.ok) {
    renameSettled(id);
    appLog("info", "ablage", `Projektordner ${kurz(id)}: nach ${min} min von OneDrive nicht umbenannt, online schon umbenannt (${stand}) – von berg:work auf der Platte umbenannt, Ablage folgt`);
    void import("./hinweise").then((h) => h.behoben(`ordner:umbenennen:${id}`));
    return true;
  }
  r.selbstAb = Date.now() + RENAME_SELF_RETRY_MS;
  r.selbstGrund = undefined;
  appLog("warn", "ablage", `Projektordner ${kurz(id)}: nach ${min} min von OneDrive nicht umbenannt, selbst umbenennen gescheitert (${fehlerArt(res?.error ?? "")}${res?.locked ? `, gesperrt, Programme genannt ${res.lockedBy?.length ?? 0}` : ""}) – Ablage bleibt beim bisherigen Ordner, nächster Versuch in ${RENAME_SELF_RETRY_MS / 60_000} min`);
  reportNotRenamed(id, r.to, res);
  return false;
}
// i18n-ignore-end

/** Prüfung fertig: Ablage wechselt zum neuen Ordner */
function renameSettled(id: ID) {
  renaming.delete(id);
  renameDone.add(id);
}

const lastSegment = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;

function reportTwoFolders(rootId: ID, from: string, to: string) {
  const vars = { old: lastSegment(from), name: lastSegment(to) };
  void import("./hinweise").then((h) => h.melde({ key: `ordner:doppelt:${rootId}`, bereich: "dateien", was: t("vo.hw.twoFolders", vars), protokoll: t("vo.hw.twoFolders", { old: "–", name: kurz(rootId) }), warum: t("vo.hw.twoFoldersWhy"), wer: "du" }));
}

function reportNotRenamed(rootId: ID, to: string, res?: OpResult) {
  // #381: Datei bzw. Ordner darin offen – wie bei Dateivorgängen (#173) mit dem Programm, wenn Windows es nennt
  const warum = res?.locked ? (res.lockedBy?.length ? t("hw.warum.inUseBy", { app: res.lockedBy.slice(0, 2).join(", ") }) : t("hw.warum.inUse")) : t("vo.hw.notRenamedWhy");
  void import("./hinweise").then((h) =>
    h.melde({
      key: `ordner:umbenennen:${rootId}`,
      bereich: "dateien",
      was: t("vo.hw.notRenamed", { name: lastSegment(to) }),
      protokoll: t("vo.hw.notRenamed", { name: kurz(rootId) }),
      warum,
      // Programmname nur in der Anzeige, im Protokoll die Anzahl (keine Namen)
      ...(res?.lockedBy?.length ? { protokollWarum: `${t("hw.warum.inUse")} (${res.lockedBy.length})` } : {}),
      wer: "du",
      erneut: () => {
        const r = renaming.get(rootId);
        if (r) {
          r.moving = false;
          r.selbstAb = 0;
        }
        return checkRenamedFolders();
      },
    }),
  );
}

/**
 * Beim Start alle Ablagen verbinden – in Leerlaufphasen, je zehn, und erst weiter, wenn die vorigen abgeglichen sind
 * (300 Projekte: sonst eine Sekunde Abgleich mitten in den ersten Klicks). Gezeigte Ordner liest die Ansicht ohnehin
 * sofort ein (`ensureListed`).
 */
/** Anmelden der Ablagen beim Start (Tests warten darauf statt auf eine feste Pause, #348) */
let anmelden: Promise<void> = Promise.resolve();
export const ablagenAngemeldet = (): Promise<void> => anmelden;

async function attachWhenIdle(ids: ID[]) {
  const tally = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 10) {
    await new Promise<void>((resolve) => (typeof requestIdleCallback === "function" ? requestIdleCallback(() => resolve(), { timeout: 3000 }) : setTimeout(resolve, 50)));
    for (const id of ids.slice(i, i + 10)) if (roots.has(id)) attach(id, tally);
    await queue;
  }
  // beim Start eine Zeile statt je Projekt
  if (tally.size) appLog("info", "ablage", `Projektordner beim Start: ${[...tally].map(([k, n]) => `${n} ${k}`).join(", ")}`); // i18n-ignore (Protokoll)
}

const warnedBases = new Set<string>();

/** Lokaler Ordner der Unternehmensablage, unter dem diese Wurzel liegt (längster passender Pfad) */
function baseOf(s: State, rootId: ID, path: string): string | undefined {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  let best: string | undefined;
  for (const [id, p] of roots) {
    if (id === rootId || s.fileRoots.find((r) => r.id === id)?.kind !== "company") continue;
    const b = norm(p);
    const under = norm(path).startsWith(`${b}/`) || norm(path).startsWith(`${b}\\`);
    if (under && (!best || p.length > best.length)) best = p;
  }
  return best;
}

/** Lokaler Ordner der Hauptablage, wenn `path` darin liegt */
function mainBaseOf(s: State, path: string): string | undefined {
  const main = s.setup?.projectsStorage;
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  if (!main || !device) return undefined;
  const local = storageLocalPath(main, device);
  if (!local) return undefined;
  const norm = (p: string) => p.replace(/[\\/]+$/, "").normalize("NFC").toLowerCase();
  const b = norm(local);
  const p = norm(path);
  return p.startsWith(`${b}/`) || p.startsWith(`${b}\\`) ? local : undefined;
}

/**
 * Desktop: Ablagen mit Ort in Microsoft 365, für die dieses Gerät keinen lokalen Ordner hat (Bibliothek nicht
 * synchronisiert, Sync-Ordner nicht zuzuordnen) – die zeigt der Dateien-Reiter direkt aus Microsoft 365 (wie mobil).
 * Erst nach der Zuordnung der Sync-Einträge, sonst wäre beim Start kurz alles „online“.
 */
export function onlineHere(s: State): Set<ID> {
  const out = new Set<ID>();
  if (!files || !scopesReady) return out;
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  if (!device) return out;
  const online = onlineRootIds(s, device);
  onlineBefore = new Set([...onlineBefore, ...online]);
  return online;
}

/**
 * Ablage, deren Ordner der OneDrive-Client dieses Geräts führt: mit Microsoft 365 verbunden, Ort in Microsoft 365 und
 * der lokale Ordner kommt aus einem Sync-Eintrag (bzw. liegt in einem Sync-Ordner). Ordner neuer Projekte legt hier die
 * Platte an, OneDrive lädt sie hoch, Microsoft 365 übernimmt sie danach (graph/exec.ts `project.folder`) – lokal zuerst,
 * wie der Explorer (Rückmeldung 26.11.2026: andersherum wäre es schneller, und manche arbeiten zuerst lokal und nutzen
 * OneDrive nur als Sicherung). Demo, Netzlaufwerk, selbst gewählter Ordner außerhalb von
 * OneDrive: keine OneDrive-Ablage.
 */
export function cloudManaged(s: State, rootId: ID): boolean {
  if (getMode() !== "real") return false;
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root?.storage || root.storage.kind === "network" || root.linked || root.drive) return false;
  const chosen = root.localPaths?.[platform.info.deviceId];
  return !chosen || syncPaths.some((p) => containsRoot(p, chosen, sep()));
}

/**
 * Ablagen, die der OneDrive-Client dieses Geräts synchronisiert (graph/boot.ts `localSync`): dort legt die Platte an,
 * nie zusätzlich Microsoft 365. `null`, solange die Sync-Einträge noch nicht zugeordnet sind (dann wartet der Abgleich).
 */
export function syncedHere(s: State): Set<ID> | null {
  if (!files || !scopesReady) return null;
  const out = new Set<ID>();
  // lokal nicht sicher (#334): Ordner neuer Projekte legt Microsoft 365 an, nicht die Platte
  for (const id of localRoots(s, platform.info.deviceId).keys()) if (cloudManaged(s, id) && !nichtSicher(id, undefined, s)) out.add(id);
  return out;
}

/**
 * Ablagen, in denen die Platte Ordner neuer Projekte anlegt (graph/boot.ts `localSync`): seit #346 nur noch, wo der
 * Sync-Eintrag nicht feststellbar ist. Wo der OneDrive-Client die Ablage nachweislich führt, legt Microsoft 365 an
 * (`ordnerOnlineZuerst`). `null`, solange die Sync-Einträge noch nicht zugeordnet sind.
 */
export function plattenAnlage(s: State): Set<ID> | null {
  const synced = syncedHere(s);
  if (!synced) return null;
  for (const id of [...synced]) if (ordnerOnlineZuerst(id, s)) synced.delete(id);
  return synced;
}

// ---------------------------------------------------------------- Schreibschutz (#334)


/** Wie Rust den Fehler „Ordner der Ablage fehlt“ meldet (src-tauri/src/fsops.rs `ROOT_MISSING`) */
const isRootMissing = (error: string | undefined) => !!error && error.includes("bergwork:root-missing");

const caseless = () => sep() === "\\" || platform.info.platform === "darwin";

/** E-Mail-Adresse des angemeldeten Kontos (Sync-Einträge eines anderen Kontos zählen nicht) */
const myMail = (s: State) => s.people.find((p) => p.id === s.me)?.email;

/**
 * Was über den lokalen Ordner einer Ablage bekannt ist: da (letztes Einlesen), Sync-Eintrag, selbst gewählt. null = die
 * Ablage hat auf diesem Gerät keinen lokalen Ordner (bzw. der Abgleich läuft nicht).
 */
export function lokaleLage(rootId: ID, s: State = getState()): LokalLage | null {
  const path = roots.get(rootId);
  if (!files || !path) return null;
  const root = s.fileRoots.find((r) => r.id === rootId);
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  if (!root) return null;
  // Laufwerk, Netzlaufwerk, verbundener Ordner: kein OneDrive-Ort, es zählt nur der Ordner selbst
  const oneDrive = !root.linked && !root.drive && !root.extra;
  const chosen = !!root.localPaths?.[platform.info.deviceId];
  // Rückgriff der Unternehmensablage (domain/company-storage.ts): der Ort, aus dem der Ordner abgeleitet ist
  const storage = oneDrive && device && root.storageFallback && !chosen && root.storage && storageLocalPath(root.storage, device) !== path ? root.storageFallback : root.storage;
  const manual = !!device?.syncs.some((x) => x.manual && innerhalb(path, x.localPath, caseless()));
  const befund = oneDrive ? syncBefund(path, storage, scopesReady ? scopedSyncs : null, { me: myMail(s), gewaehlt: chosen || manual, caseless: caseless() }) : { art: "keiner" as const, passt: true, gewaehlt: chosen };
  return { rootPath: path, vorhanden: !ordnerFehlt(rootId), befund };
}

/** Grund, warum hier nicht lokal geschrieben wird (null = lokal sicher bzw. keine lokale Ablage) */
export function nichtSicher(rootId: ID, ziel?: string, s: State = getState()): Grund | null {
  const lage = lokaleLage(rootId, s);
  return lage ? lokalNichtSicher(lage, ziel, caseless()) : null;
}

/**
 * Neue Ordner online zuerst (#346, Notiz `lokal-zuerst-345.md`): Ablage in Microsoft 365, deren lokalen Ordner
 * nachweislich der OneDrive-Client dieses Geräts führt (Sync-Eintrag bzw. Verknüpfung der richtigen Bibliothek). Ob der
 * Client einen gleichnamigen Ordner, der lokal und online zugleich neu entsteht, zusammenführt oder als „Ordner-PCNAME“
 * doppelt, dokumentiert Microsoft nicht. Darum entstehen neue Ordner hier per Graph (`conflictBehavior: fail`, 409 →
 * vorhandenen übernehmen), OneDrive lädt sie herunter. Dateien in vorhandenen Ordnern bleiben lokal zuerst.
 * Nicht feststellbar (keine Sync-Einträge, Linux, ältere Hülle), Netzlaufwerk, selbst gewählter Ordner: nein.
 */
export function ordnerOnlineZuerst(rootId: ID, s: State = getState()): boolean {
  if (!files || !scopesReady || !cloudManaged(s, rootId)) return false;
  const lage = lokaleLage(rootId, s);
  return !!lage && (lage.befund.art === "sync" || lage.befund.art === "verknüpfung") && lage.befund.passt !== false;
}

/** Engste Ablage, in der ein Pfad liegt */
function rootOfPath(path: string): ID | undefined {
  let best: [ID, number] | undefined;
  for (const [id, base] of roots) if (innerhalb(path, base, caseless()) && (!best || base.length > best[1])) best = [id, base.length];
  return best?.[0];
}

/** Zielpfad eines Vorgangs, der etwas auf der Platte entstehen lässt bzw. verändert */
const zielOf = (op: PlannedOp): string | null =>
  op.op === "mkdir" || op.op === "create" || op.op === "write" || op.op === "trash" ? op.path : op.op === "copy" || op.op === "move" ? op.to : op.op === "restore" ? op.to : null;

/** Woher ein neuer Eintrag kommt (für „Bergwork hat hier angelegt“, ohne Namen) */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
function ausloeserOf(node: FileNode | undefined, source: string, op: PlannedOp["op"]): Ausloeser {
  if (node?.mailCopy) return "eml";
  if (node?.sourceMailId) return "mail";
  if (node?.viaCloud) return "vorlage";
  if (node?.cloudFirst) return "aufgabe";
  if (op === "copy") return "kopie";
  if (/Einlesen/.test(source)) return "einlesen";
  if (node?.kind === "file" && node.content?.type === "blob" && !parseLocalKey(node.content.key)) return "upload";
  return "änderung";
}
// i18n-ignore-end

const tiefeOf = (s: State, node: FileNode | undefined) => (node ? relSegments(s, node).length : undefined);

/**
 * Vorgänge einer Planung, die lokal nicht sicher sind, herausnehmen: Wurzel fehlt, Sync-Eintrag passt nicht, Ziel
 * außerhalb. Neues (Ordner, Dateien, Inhalte) geht stattdessen online (`onlineAblegen`); Verschieben bzw. Löschen in
 * einer Ablage, deren Ordner woanders hinzeigt, unterbleibt (der Zustand folgt beim nächsten Einlesen der Platte).
 */
function schreibSperre(ops: PlannedOp[], s: State): { ops: PlannedOp[]; online: Map<ID, { grund: Anlass; ids: ID[] }>; liegen: Map<ID, { grund: Anlass; ops: Map<string, number> }>; behalten: ID[] } {
  const online = new Map<ID, { grund: Anlass; ids: ID[] }>();
  const liegen = new Map<ID, { grund: Anlass; ops: Map<string, number> }>();
  /** nicht gelöscht (Ordner zeigt woanders hin): wieder zeigen, wie die Lösch-Bremse */
  const behalten: ID[] = [];
  if (!ops.length) return { ops, online, liegen, behalten };
  const grundJe = new Map<ID, Grund | null>();
  const zuerstJe = new Map<ID, boolean>();
  /** Ordner, die in dieser Planung online entstehen (#346): was hineinkommt, geht mit hoch */
  const neuOnline = new Set<ID>();
  const known = getKnown();
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  /** Neuer Ordner bzw. neue Datei in einem Ordner, der nicht auf der Platte steht (#346) */
  const neuerOrdner = (op: PlannedOp): boolean => {
    if (op.op === "mkdir") return true;
    if (op.op !== "create" && op.op !== "copy") return false;
    const parentId = op.op === "create" ? op.node.parentId : byId.get(op.id)?.parentId;
    if (!parentId) return false;
    const parent = byId.get(parentId);
    return neuOnline.has(parentId) || !known.has(parentId) || !!parent?.cloudFirst;
  };
  const keep: PlannedOp[] = [];
  for (const op of ops) {
    const ziel = zielOf(op);
    const rootId = ziel ? rootOfPath(ziel) : undefined;
    if (!ziel || op.op === "purge") {
      keep.push(op);
      continue;
    }
    // Ziel in keiner Ablage: Rust lehnt es ohnehin ab („außerhalb der Ablage“)
    if (!rootId) {
      keep.push(op);
      continue;
    }
    if (!grundJe.has(rootId)) grundJe.set(rootId, nichtSicher(rootId, undefined, s));
    let grund: Anlass | null = grundJe.get(rootId)!;
    // Neue Ordner online zuerst (#346): Projektordner, den OneDrive erst bringt, bzw. neuer Ordner in einer Ablage, die der
    // OneDrive-Client führt – samt dem, was hineinkommt. Dateien in vorhandenen Ordnern bleiben lokal zuerst
    // i18n-ignore (Zustandscode, nicht für Nutzer)
    if ((!grund || grund === "Ordner fehlt") && vonOnlineErwartet.has(rootId)) grund = "neuer Ordner";
    if (!grund) {
      if (!zuerstJe.has(rootId)) zuerstJe.set(rootId, ordnerOnlineZuerst(rootId, s));
      // i18n-ignore (Zustandscode, nicht für Nutzer)
      if (zuerstJe.get(rootId) && neuerOrdner(op)) grund = "neuer Ordner";
    }
    // Löschen in einem fehlenden Ordner: Rust findet nichts, nichts entsteht
    if (!grund || (op.op === "trash" && (grund === "Ordner fehlt" || grund === "neuer Ordner"))) {
      keep.push(op);
      continue;
    }
    if (op.op === "mkdir") neuOnline.add(op.id);
    if (op.op === "mkdir" || op.op === "create" || op.op === "write" || op.op === "copy") {
      const e = online.get(rootId) ?? { grund, ids: [] };
      e.ids.push(op.id);
      online.set(rootId, e);
    } else {
      const e = liegen.get(rootId) ?? { grund, ops: new Map<string, number>() };
      e.ops.set(op.op, (e.ops.get(op.op) ?? 0) + 1);
      liegen.set(rootId, e);
      if (op.op === "trash") behalten.push(op.id);
    }
  }
  return { ops: keep, online, liegen, behalten };
}

/**
 * Lokal nicht sicher: neue Ordner und Dateien zuerst in Microsoft 365 (wie #308 über den Pfad im Ordner der Ablage,
 * graph/exec-dateien.ts `uploadCloudFirst` bzw. `createFolderByPath`). Der OneDrive-Client bringt sie auf die Platte,
 * sobald die Synchronisierung wieder stimmt; bis dahin legt die Platte hier nichts an.
 */
function onlineAblegen(online: Map<ID, { grund: Anlass; ids: ID[] }>, liegen: Map<ID, { grund: Anlass; ops: Map<string, number> }>, source: string) {
  const s = getState();
  const want = new Set([...online.values()].flatMap((e) => e.ids));
  const byId = new Map(s.files.filter((f) => want.has(f.id)).map((f) => [f.id, f] as const));
  const marked: ID[] = [];
  for (const [rootId, e] of online) {
    const root = s.fileRoots.find((r) => r.id === rootId);
    const inCloud = !!root?.storage && root.storage.kind !== "network";
    let n = 0;
    for (const id of e.ids) {
      const f = byId.get(id);
      // schon oben bzw. gescheitert (#308 legt es dann auf die Platte – hier nicht): nichts weiter
      if (!f || f.graph || f.trashedAt || f.cloudFailed || !inCloud) continue;
      marked.push(id);
      n += 1;
    }
    const was = inCloud ? "online abgelegt" : "nicht abgelegt (Ablage nicht in Microsoft 365)"; // i18n-ignore (Protokoll)
    // i18n-ignore (Protokoll, ohne Pfade und Namen)
    if (e.grund === "neuer Ordner") appLog("info", "ablage", `neuer Ordner online zuerst, ${was} – ${kurz(rootId)}: ${n} von ${e.ids.length} Einträgen (${source})`);
    else {
      // i18n-ignore (Protokoll, ohne Pfade und Namen)
      appLog("warn", "ablage", `lokal nicht sicher (${e.grund}), ${was} – ${kurz(rootId)}: ${n} von ${e.ids.length} Einträgen (${source})`);
      // Zahl für den Gerätebericht fürs Team (#340)
      merkeAusweich(rootId, n);
    }
  }
  for (const [rootId, e] of liegen) {
    const vorgaenge = [...e.ops].map(([k, n]) => `${k} ${n}`).join(", ");
    // i18n-ignore (Protokoll, ohne Pfade und Namen)
    if (e.grund === "neuer Ordner") appLog("info", "ablage", `neuer Ordner online zuerst, nicht auf der Platte – ${kurz(rootId)}: ${vorgaenge} (${source})`);
    // i18n-ignore (Protokoll, ohne Pfade und Namen)
    else appLog("warn", "ablage", `lokal nicht sicher (${e.grund}), nicht ausgeführt – ${kurz(rootId)}: ${vorgaenge} (${source})`);
  }
  if (!marked.length) return;
  const set = new Set(marked);
  // eigene Änderung ohne Rückgängig: der Abgleich mit Microsoft 365 sieht sie (graph/ops.ts, `onlineAbgelegt`)
  // i18n-ignore (kein Text: stille Änderung)
  mutate("", (d) => {
    for (const f of d.files) {
      if (!set.has(f.id) || f.graph || f.trashedAt) continue;
      f.cloudFirst = true;
      f.onlineAbgelegt = true;
      // Vorlagenordner: nicht mehr die Platte, Microsoft 365 legt an
      if (f.viaCloud) delete f.viaCloud;
    }
  }, { undoable: false, quiet: "silent" });
}

// ---------------------------------------------------------------- Anhänge nie still verlieren (#339)

/** je Sitzung schon gemeldete Anhänge, deren Ordner nicht (mehr) in ihrer Ablage liegt */
const ohneOrdnerGemeldet = new Set<ID>();
let nachholenTimer: Timer | undefined;

/**
 * Mailanhänge (auch .eml), die nirgends liegen: Inhalt da (aus Outlook nachgeladen), weder auf der Platte (Inhalt zeigt
 * nicht auf die eigene Datei) noch in Microsoft 365 (keine Graph-ID), in einer Ablage, die lokal nicht sicher ist. Der
 * Weg über die Planung der Inhaltsänderung bleibt der Normalfall; dies holt nach, was er verpasst (Windows-Abnahme 0.1.78:
 * Elternordner war in eine andere Ablage gezogen, die Änderung wurde nie geplant – Anhänge lagen nirgends).
 * `ids`: nur diese Knoten, auch wenn sie schon unterwegs sind (`cloudFirst` ohne Graph-ID: neu anstoßen, erneutes
 * Zuordnen); ohne `ids` alle noch nicht angestoßenen. Liefert die Zahl der online abgelegten Knoten.
 */
export function anhaengeNachholen(ids?: ID[], source = "Nachholen" /* i18n-ignore (Protokoll) */): number {
  if (!files || !roots.size) return 0;
  const s = getState();
  const want = ids ? new Set(ids) : null;
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  const grundJe = new Map<ID, Grund | null>();
  const grundOf = (rootId: ID) => {
    if (!grundJe.has(rootId)) grundJe.set(rootId, roots.has(rootId) ? nichtSicher(rootId, undefined, s) : null);
    return grundJe.get(rootId)!;
  };
  const online = new Map<ID, { grund: Grund; ids: ID[] }>();
  const neu: ID[] = [];
  for (const f of s.files) {
    if (want ? !want.has(f.id) : !f.sourceMailId) continue;
    if (f.kind !== "file" || f.trashedAt || f.graph || f.cloudFailed || !f.content) continue;
    if (f.content.type === "blob" && parseLocalKey(f.content.key) === f.id) continue;
    if (!want && f.cloudFirst) continue;
    const grund = grundOf(f.rootId);
    if (!grund) continue;
    // Ordnerkette bis zur Ablage: sonst wüsste niemand, wohin (Pfad im Ordner der Ablage)
    let ok = true;
    for (let cur = f.parentId ? byId.get(f.parentId) : undefined, n = 0; f.parentId && n < 200; cur = cur?.parentId ? byId.get(cur.parentId) : undefined, n += 1) {
      if (!cur || cur.rootId !== f.rootId || cur.trashedAt) {
        ok = false;
        break;
      }
      if (!cur.parentId) break;
    }
    if (!ok) {
      if (!ohneOrdnerGemeldet.has(f.id)) {
        ohneOrdnerGemeldet.add(f.id);
        // i18n-ignore (Protokoll, ohne Pfade und Namen)
        appLog("warn", "ablage", `Anhang ${kurz(f.id)} liegt nirgends: Ordner nicht in seiner Ablage ${kurz(f.rootId)} – nicht abgelegt (${source})`);
      }
      continue;
    }
    if (f.cloudFirst) neu.push(f.id);
    const e = online.get(f.rootId) ?? { grund, ids: [] };
    e.ids.push(f.id);
    online.set(f.rootId, e);
  }
  if (!online.size) return 0;
  onlineAblegen(online, new Map(), source);
  // schon angestoßen, aber ohne Beleg (erneut zugeordnet): Zähler erhöhen, der Abgleich lädt neu hoch (graph/ops.ts)
  if (neu.length) {
    const set = new Set(neu);
    // i18n-ignore (kein Text: stille Änderung)
    mutate("", (d) => {
      for (const f of d.files) if (set.has(f.id) && !f.graph) f.nachgeholt = (f.nachgeholt ?? 0) + 1;
    }, { undoable: false, quiet: "silent" });
  }
  return [...online.values()].reduce((n, e) => n + e.ids.length, 0);
}

/** nach Änderungen an Dateien (auch vom Abgleich): kurz danach nachsehen, ob ein Anhang nirgends liegt */
function anhaengeNachholenBald() {
  if (nachholenTimer) return;
  nachholenTimer = planen(() => {
    nachholenTimer = undefined;
    anhaengeNachholen();
  }, 1000);
}

/** Rust fand beim Schreiben den Ordner der Ablage nicht: Ablage gilt als fehlend, Neues geht online, neu einlesen */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
function ordnerFehlteBeimSchreiben(ops: PlannedOp[], source: string) {
  const online = new Map<ID, { grund: Grund; ids: ID[] }>();
  const liegen = new Map<ID, { grund: Grund; ops: Map<string, number> }>();
  for (const op of ops) {
    const ziel = zielOf(op);
    const rootId = ziel ? rootOfPath(ziel) : undefined;
    if (!rootId) continue;
    fehltBeimSchreiben.add(rootId);
    ordnerGeaendert();
    if (op.op === "mkdir" || op.op === "create" || op.op === "write" || op.op === "copy") {
      const e = online.get(rootId) ?? { grund: "Ordner fehlt" as Grund, ids: [] };
      e.ids.push(op.id);
      online.set(rootId, e);
    } else {
      const e = liegen.get(rootId) ?? { grund: "Ordner fehlt" as Grund, ops: new Map<string, number>() };
      e.ops.set(op.op, (e.ops.get(op.op) ?? 0) + 1);
      liegen.set(rootId, e);
    }
  }
  onlineAblegen(online, liegen, source);
  // Rust hat die Platte eben geprüft: gleich als fehlend melden (Hinweis, Ansicht). Nicht sofort neu einlesen – das kam
  // bis 0.1.78 aus dem Index (alter Stand: „da, leer“) und löschte das „fehlt“ wieder (#338). Ob der Ordner zurückkommt,
  // prüfen Ordner-Ereignisse und der nächste Abgleich (`recheckMissing`)
  // i18n-ignore (Protokoll)
  for (const rootId of new Set([...online.keys(), ...liegen.keys()])) fehltMelden(rootId, `beim Schreiben bemerkt (${source})`);
}
// i18n-ignore-end

/** Neu auf der Platte Angelegtes merken (Kennung, Ablage, Auslöser – keine Namen) */
function merkeHier(ops: PlannedOp[], source: string) {
  const s = getState();
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  merkeAngelegt(
    ops.map((op) => {
      const f = byId.get(op.id);
      const ziel = zielOf(op);
      return { ziel: op.id, ablage: f?.rootId ?? (ziel ? rootOfPath(ziel) : undefined) ?? "", wo: "lokal" as const, art: op.op === "mkdir" || f?.kind === "folder" ? ("ordner" as const) : ("datei" as const), ausloeser: ausloeserOf(f, source, op.op), tiefe: tiefeOf(s, f) };
    }),
  );
}


// ---------------------------------------------------------------- Projektordner online zuerst (#346)

/**
 * Neuer Projektordner in einer Ablage, die der OneDrive-Client führt: Microsoft 365 legt ihn an (graph `project.folder`,
 * auch offline in der Warteschlange), OneDrive bringt ihn herunter. Bis dahin wartet das Einlesen still, Neues darin
 * geht online. Ersetzt „lokal anlegen, auf das Hochladen warten, nach 10 min ‚In Microsoft 365 anlegen‘“ (bis 0.1.78):
 * lud OneDrive danach doch hoch, trafen zwei neue gleichnamige Ordner aufeinander (Notiz `lokal-zuerst-345.md`, Weg 1).
 */
function erwarteVonOnline(rootId: ID) {
  if (!vonOnlineErwartet.has(rootId)) vonOnlineErwartet.set(rootId, Date.now());
}

/** Projektordner in Microsoft 365 anlegen, lokal nicht sicher (#334): per Graph, vorhandener wird übernommen (graph/ops.ts `cloudFolders`) */
function requestCloudFolder(projectId: ID) {
  appLog("info", "ablage", `Projektordner ${kurz(projectId)}: in Microsoft 365 anlegen (lokal nicht sicher)`); // i18n-ignore (Protokoll)
  // ohne Rückgängig-Schritt
  mutate(
    "",
    (d: State) => {
      if (d.graph?.cloudFolders?.includes(projectId)) return;
      d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, cloudFolders: [...new Set([...(d.graph?.cloudFolders ?? []), projectId])] };
    },
    { undoable: false, quiet: "silent" },
  );
}

/**
 * Ordner einer eben verbundenen Ablage, die noch nie auf der Platte lagen, anlegen (nur Ordner: Dateien eines
 * übernommenen Ordners liegen schon dort, sonst „Name (2)“; `mkdir` lässt Vorhandenes stehen). Läuft in der
 * Warteschlange direkt nach dem Projektordner.
 */
async function writeNewFolders(rootId: ID, path: string) {
  const s = getState();
  const known = getKnown();
  const ids = s.files.filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt && !known.has(f.id)).map((f) => f.id);
  if (!ids.length) return;
  const plan = planOps(without(s, ids), s, { roots: new Map([[rootId, path]]), sep: sep(), trashed, source: "mutate" });
  plan.ops = plan.ops.filter((o) => o.op === "mkdir");
  plan.adopt = [];
  plan.skipped = [];
  for (const o of plan.ops) appCreated.add(o.id);
  const touchedIds = touched(plan.ops);
  markBusy(touchedIds, 1);
  await execute(plan, new Set(), "Neue Ablage").finally(() => markBusy(touchedIds, -1)); // i18n-ignore (Protokoll)
}

/** War der Projektordner auf diesem Gerät schon einmal da? Kennung des Ordners gelesen oder Einträge daraus eingelesen */
function gabEsSchon(s: State, rootId: ID, project: Project | undefined): boolean {
  if (project?.localDirId) return true;
  const known = getKnown();
  return s.files.some((f) => f.rootId === rootId && known.has(f.id));
}

/** Neue bzw. umgezogene Wurzel: Projektordner anlegen, dann die oberste Ebene und alle schon gezeigten Ordner einlesen */
function attach(rootId: ID, tally?: Map<string, number>) {
  /** Ergebnis beim Anlegen des Projektordners: beim Start gezählt, sonst je Ablage eine Zeile */
  const report = (result: string) => {
    if (tally) tally.set(result, (tally.get(result) ?? 0) + 1);
    else appLog(result.startsWith("nicht") ? "warn" : "info", "ablage", `Projektordner ${kurz(rootId)}: ${result}`); // i18n-ignore (Protokoll)
  };
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === rootId);
  const path = roots.get(rootId);
  if (!root || !path) return;
  // Laufwerk: erst lesen, wenn es jemand öffnet (`ensureListed`)
  if (browsing.has(rootId)) return;
  const project = root.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
  const synced = cloudManaged(s, rootId);
  // in Microsoft 365 schon da und von OneDrive geführt: kommt von dort, nie selbst anlegen (sonst zwei gleichnamige)
  if (root.kind === "project" && !root.linked && synced && project?.graph?.extra?.folderId) report("in Microsoft 365 vorhanden, kommt über OneDrive"); // i18n-ignore (Protokoll)
  // Beim Start (Anmelden im Leerlauf, je zehn): hat das Einlesen den Ordner schon als fehlend gemeldet (umbenannt,
  // verschoben), nicht leer neu anlegen – bis 0.1.78 entstand am alten Ort ein leeres Ordnergerüst (Vorlagenordner) und
  // der Hinweis „Ordner der Ablage fehlt“ verschwand wieder (#337)
  else if (root.kind === "project" && !root.linked && tally && missing.has(rootId)) report("fehlt, nicht neu angelegt"); // i18n-ignore (Protokoll)
  else if (root.kind === "project" && !root.linked) {
    // Hauptablage, unter der der Projektordner liegt: ihr lokaler Ordner, sonst der der Unternehmensablage. Nur wenn er
    // da ist, wird angelegt – bis 0.1.20 entstand bei falsch zugeordnetem Sync-Ordner (Unterordner-Sync, Verknüpfung)
    // unter `MountPoint\Extern\Projekte\…` je Projekt ein leerer Ordner (Rückmeldung 24.11.2026)
    // Selbst gewählt (#398): den Ordner gab es bei der Wahl, er wird nie angelegt – nur, was darin noch fehlt. Bis 0.1.100
    // entstand ein gelöschter beim nächsten Start leer neu, und niemand erfuhr, dass er fehlt
    // Netzlaufwerk bzw. lokale Hauptablage (#417): beim Start ebenso, wenn es den Ordner hier schon gab – ein Kollege hat ihn
    // umbenannt oder gelöscht, oder das Laufwerk kam leer zurück. Bis 0.1.104 entstand dann am alten Ort ein leeres Gerüst,
    // das umbenannte Projekt stand doppelt da und das Einlesen nahm die Einträge der Dateien heraus
    const gewaehlt = !!root.localPaths?.[platform.info.deviceId];
    const eigen = gewaehlt || (!!tally && !synced && gabEsSchon(s, rootId, project));
    const base = eigen ? path : (mainBaseOf(s, path) ?? baseOf(s, rootId, path));
    // Schreibschutz (#334): von OneDrive geführt, aber ohne bekannten Elternordner bzw. Sync-Eintrag der Bibliothek –
    // nicht lokal anlegen (sonst entstünde der Ordner außerhalb der Synchronisierung), sondern in Microsoft 365
    // Der Projektordner selbst darf fehlen (er wird hier angelegt; dass der Elternordner da ist, prüft Rust: base-missing)
    const eigener = synced && base ? nichtSicher(rootId, undefined, s) : null;
    // i18n-ignore (Zustandscode, nicht für Nutzer)
    const grund: Grund | null = !synced ? null : !base ? "Ordner fehlt" : eigener === "Ordner fehlt" ? null : eigener;
    if (grund) {
      report(`lokal nicht sicher (${grund}), online abgelegt`); // i18n-ignore (Protokoll)
      if (project && !project.graph?.extra?.folderId) requestCloudFolder(project.id);
      rescanListed(rootId);
      return;
    }
    // Neue Ordner online zuerst (#346): Microsoft 365 legt den Projektordner samt Vorlagenordnern an, OneDrive bringt
    // sie herunter – nie lokal vorab (sonst zwei neue gleichnamige Ordner, „Ordner-PCNAME“)
    if (synced && ordnerOnlineZuerst(rootId, s)) {
      erwarteVonOnline(rootId);
      report("online zuerst, kommt über OneDrive"); // i18n-ignore (Protokoll)
      rescanListed(rootId);
      return;
    }
    void enqueue("mkdir", () =>
      // i18n-ignore-start (Protokolltexte)
      files!.mkdirp(path, base).then(
        async () => {
          report(eigen ? (gewaehlt ? "vorhanden (selbst gewählt)" : "vorhanden") : `angelegt bzw. vorhanden (${base ? "Hauptablage da" : "ohne Hauptablage"}${synced ? ", OneDrive lädt hoch" : ""})`);
          // Wurzel und Ordner in einer Änderung (neues Projekt aus Vorlage): die Ordner im selben Schritt anlegen – nach
          // der Prüfung der Hauptablage, vor dem Einlesen. Bis 0.1.35 plante die Änderung für eine neue Wurzel nichts,
          // das Anlegen hing am Einlesen danach (Rückmeldung 26.11.2026)
          if (!tally) await writeNewFolders(rootId, path);
          if (missing.delete(rootId)) ordnerGeaendert();
          void import("./hinweise").then((h) => h.behoben(`ordner:anlegen:${rootId}`));
        },
        (error: unknown) => {
          if (eigen && /base-missing/.test(String(error))) {
            report(gewaehlt ? "fehlt (selbst gewählt), nicht neu angelegt" : "gab es schon, fehlt jetzt, nicht neu angelegt");
            // meldet „Ordner fehlt“ mit dem Grund
            void scan(rootId, null, 1);
            return;
          }
          // bis 0.1.35 still verschluckt – ohne Zeile ließ sich „Ordner fehlt“ im Büro nicht klären (26.11.2026)
          report(`nicht angelegt: ${fehlerArt(error)}`);
          // i18n-ignore-end
          missing.add(rootId);
          ordnerGeaendert();
          if (base && /base-missing/.test(String(error))) {
            // Schreibschutz (#334): Elternordner fehlt – der Projektordner entsteht in Microsoft 365
            if (synced && project && !project.graph?.extra?.folderId) {
              appLog("warn", "ablage", `lokal nicht sicher (Ordner fehlt), online abgelegt – Projektordner ${kurz(rootId)}`); // i18n-ignore (Protokoll)
              requestCloudFolder(project.id);
            }
            if (warnedBases.has(base)) return;
            warnedBases.add(base);
            appLog("warn", "ablage", `Hauptablage fehlt auf der Platte, Projektordner nicht angelegt`); // i18n-ignore (Protokoll)
            toast(t("platform.mainFolderMissing", { path: base }));
            return;
          }
          // nie still: sichtbar mit „Erneut versuchen“
          // Protokoll nur mit Kurz-ID und Fehlerart (der Fehlertext nennt den Pfad)
          void import("./hinweise").then((h) => h.melde({ key: `ordner:anlegen:${rootId}`, bereich: "dateien", was: t("vo.hw.notCreated", { name: root.label }), protokoll: t("vo.hw.notCreated", { name: kurz(rootId) }), warum: t("vo.hw.notCreatedWhy"), wer: "du", detail: fehlerArt(error), erneut: () => attach(rootId) }));
        },
      ),
    );
  }
  rescanListed(rootId);
}

const listedOf = (rootId: ID) => {
  let set = listed.get(rootId);
  if (!set) listed.set(rootId, (set = new Set([""])));
  return set;
};

/** Relativer Pfad eines lebenden Ordners ("" = Wurzel), null wenn er nicht (mehr) im Zustand steht */
function relOf(rootId: ID, folderId: ID | ""): string | null {
  if (!folderId) return "";
  const s = getState();
  const node = s.files.find((f) => f.id === folderId);
  if (!node || node.rootId !== rootId || node.kind !== "folder" || node.trashedAt) return null;
  return relSegments(s, node).join("/");
}

/**
 * Alle gezeigten Ordner einer Wurzel neu einlesen (je eine Ebene). Nicht, solange der Schreibschutz den Ordner als
 * fehlend festgeschrieben hat (#338): dieses Einlesen nebenbei kam bis 0.1.78 aus dem Index (alter Stand) und hob das
 * „fehlt“ wieder auf; ob er zurück ist, prüfen Ordner-Ereignisse, der Abgleich (`recheckMissing`) und „Neu einlesen“
 */
function rescanListed(rootId: ID) {
  if (fehltBeimSchreiben.has(rootId)) return;
  for (const id of [...listedOf(rootId)]) {
    const rel = relOf(rootId, id);
    if (rel === null) listedOf(rootId).delete(id);
    else scan(rootId, rel, 1);
  }
}

// ---------------------------------------------------------------- Zustand → Platte

function touched(plan: PlannedOp[]): ID[] {
  return plan.map((o) => o.id);
}

function markBusy(ids: ID[], delta: 1 | -1) {
  for (const id of ids) {
    const n = (busy.get(id) ?? 0) + delta;
    if (n > 0) busy.set(id, n);
    else busy.delete(id);
  }
}

/** Kopie aus einer online geführten Ablage, deren Datei hier nie geladen war: Bytes aus Microsoft 365, sonst Fehler – nie leer */
async function ausOriginal(von: NonNullable<FileNode["kopieVon"]>): Promise<Uint8Array> {
  const sync = (await import("../graph/boot")).graphSync();
  const res = await sync?.transport.request<string>({ method: "GET", path: `/drives/${von.driveId}/items/${von.itemId}/content`, responseType: "base64" });
  if (res?.status !== 200 || typeof res.body !== "string") throw new Error(`HTTP ${res?.status ?? 0}`);
  // nie still einen späteren Stand (#426)
  const meta = await sync!.transport.request<{ eTag?: string; cTag?: string }>({ method: "GET", path: `/drives/${von.driveId}/items/${von.itemId}?$select=id,eTag,cTag` });
  if (meta.status !== 200) throw new Error(`HTTP ${meta.status}`);
  // i18n-ignore (Protokoll, ohne Namen und Pfade)
  if (originalGeaendert(von, meta.body)) throw new Error("Original seit dem Kopieren geändert");
  return (await import("../graph/http")).base64ToBytes(res.body);
}
async function contentOf(node: FileNode): Promise<Uint8Array> {
  const c = node.content;
  if (!c) return node.kopieVon ? ausOriginal(node.kopieVon) : new Uint8Array();
  if (c.type === "text") return new TextEncoder().encode(c.text);
  if (c.type === "blob") {
    const blob = await getBlob(c.key);
    return new Uint8Array(blob ? await blob.arrayBuffer() : new ArrayBuffer(0));
  }
  // Generierte Beispielinhalte (Demo) als echte Datei (PDF, PNG, XLSX …)
  const { fileBlob } = await import("../features/files/download");
  const { blob } = await fileBlob(node);
  return new Uint8Array(await blob.arrayBuffer());
}

/** „Plan.pdf“ → „Plan (2).pdf“ (Ordner ohne Endung bleiben ohne) */
export function numberedFileName(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/**
 * Neu anlegen ohne zu überschreiben: belegt → „Name (2)“, „Name (3)“ … Liefert den tatsächlichen Namen, falls anders.
 * `again`: Knoten aus einem nach Absturz wiederholten Automationslauf (domain/resume.ts) – liegt unter dem Namen schon
 * genau dieser Inhalt (der erste Versuch hat ihn geschrieben), wird die Datei übernommen statt „Name (2)“ angelegt.
 */
/**
 * Änderungszeit der Quelle für das erste Schreiben: Hineingezogenes behält sie wie beim Kopieren im Explorer (#296: vom
 * Feldrechner gezogene Dateien standen sonst mit „Heute“ in der Ablage). Nur wenn der Knoten eine ältere Zeit trägt als
 * sein Anlegen – selbst Angelegtes bekommt wie bisher die Zeit des Schreibens.
 */
export function sourceModified(node: Pick<FileNode, "createdAt" | "modifiedAt">): number | undefined {
  const modified = Date.parse(node.modifiedAt);
  const created = Date.parse(node.createdAt);
  return Number.isFinite(modified) && Number.isFinite(created) && modified < created - 2000 ? modified : undefined;
}

async function writeNew(path: string, data: Uint8Array, again?: { rootId: ID }, modifiedMs?: number): Promise<{ stamp: Stamp; name: string | null }> {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dir = path.slice(0, cut + 1);
  const name = path.slice(cut + 1);
  for (let n = 1; n <= 50; n += 1) {
    const candidate = n === 1 ? name : numberedFileName(name, n);
    try {
      return { stamp: await files!.write(dir + candidate, data, { createNew: true, ...(modifiedMs !== undefined ? { modifiedMs } : {}) }), name: n === 1 ? null : candidate };
    } catch (error) {
      if (!/\bexists\b/.test(String((error as Error)?.message ?? error))) throw error;
      if (n === 1 && again) {
        const there = await files!.read(path).catch(() => null);
        if (there && sameBytes(there, data)) return { stamp: (await stampOf(again.rootId, path)) ?? { size: data.length, mtimeMs: Date.now() }, name: null };
      }
    }
  }
  throw new Error(t("platform.noFreeName", { name }));
}

/** Größe und Zeitstempel einer Datei auf der Platte (Ordner ihrer Ablage einlesen) – für übernommene Dateien */
async function stampOf(rootId: ID, path: string): Promise<Stamp | null> {
  const base = roots.get(rootId);
  if (!base) return null;
  const norm = (p: string) => p.replace(/\\/g, "/");
  const rel = norm(path).slice(norm(base).replace(/\/+$/, "").length + 1);
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : null;
  const entries = await files!.scan(base, dir, 1).catch(() => null);
  const hit = entries?.find((e) => norm(e.rel) === rel);
  return hit ? { size: hit.size, mtimeMs: hit.mtimeMs } : null;
}

/** Liegt der Pfad auf einem Laufwerk unter „Dieser PC“ (oder einem angehefteten Ordner darauf)? Die engste Wurzel
 * zählt: der Projektordner auf C: ist kein Laufwerk, auch wenn C: unter „Dieser PC“ steht. */
function onDrive(path: string): FileRoot | undefined {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const p = norm(path);
  let best: [ID, number] | undefined;
  for (const [id, base] of roots) {
    const b = norm(base);
    if (!(p === b || p.startsWith(`${b}/`) || p.startsWith(`${b}\\`))) continue;
    if (!best || b.length > best[1]) best = [id, b.length];
  }
  const r = best && getState().fileRoots.find((x) => x.id === best![0]);
  return r?.drive ? r : undefined;
}

/** Kopieren/Verschieben von oder auf ein Laufwerk: Fortschritt in der Übertragungsliste (platform/copy-progress.ts) */
async function withCopyProgress<T>(ops: PlannedOp[], run: () => Promise<T>): Promise<T> {
  const moving = ops.filter((o): o is Extract<PlannedOp, { op: "copy" | "move" }> => (o.op === "copy" || o.op === "move") && !!(onDrive(o.to) || onDrive(o.from)));
  if (!moving.length || !files?.copyProgress) return run();
  const { tracked } = await import("./copy-progress");
  return tracked(moving, onDrive(moving[0]!.to), files, run);
}

// ---------------------------------------------------------------- Fortschritt beim Kopieren/Verschieben

/** Dauert spürbar: Kopie bzw. Verschieben auf ein anderes Laufwerk (dort Kopieren und Löschen statt Umbenennen) */
const isHeavy = (op: PlannedOp): op is Extract<PlannedOp, { op: "copy" | "move" }> => op.op === "copy" || (op.op === "move" && volumeOf(op.from) !== volumeOf(op.to));

/** Platte rundet Änderungszeiten (FAT 2 s) */
const PLATTE_TOLERANZ_MS = 2_000;

/**
 * Rückgängig eines Ablegens (#407, Beleg aus domain/ablage-schutz.ts): unmittelbar vor dem Papierkorb nachsehen, ob die
 * eigene Datei auf der Platte noch so ist wie beim Strg Z. Eben in Excel & Co. gespeichert, aber noch nicht eingelesen:
 * sie bleibt (samt ihrem Ordner; die übrigen abgelegten Dateien darin gehen einzeln), das nächste Einlesen bringt sie
 * wieder in die Ablage. Ohne Beleg bzw. ohne bekannte eigene Fassung wie bisher.
 */
async function ablageSchonen(ops: PlannedOp[], rescan: Set<ID>): Promise<PlannedOp[]> {
  if (!ops.some((o) => o.op === "trash")) return ops;
  const out: PlannedOp[] = [];
  for (const op of ops) {
    if (op.op !== "trash") {
      out.push(op);
      continue;
    }
    const pfad = (b: { rootId: ID; rel: string }) => {
      const base = roots.get(b.rootId);
      return base ? `${base.replace(/[\\/]+$/, "")}${sep()}${b.rel.split("\\").join(sep())}` : null;
    };
    const geprueft = await Promise.all(
      [op.id, ...op.members].map(async (id) => {
        const b = ablageEntfernt(id);
        const p = b?.platte && b.kind === "file" ? pfad(b) : null;
        if (!b || !p) return { id, b, p, anders: false };
        const st = await stampOf(b.rootId, p).catch(() => null);
        const anders = !!st && (st.size !== b.platte!.size || Math.abs(st.mtimeMs - b.platte!.mtimeMs) > PLATTE_TOLERANZ_MS);
        return { id, b, p, anders };
      }),
    );
    const anders = geprueft.filter((g) => g.anders);
    if (!anders.length) {
      out.push(op);
      continue;
    }
    // i18n-ignore (Protokoll, ohne Namen und Pfade)
    appLog("warn", "ablage", `Rückgängig: ${anders.length} abgelegte Datei(en) auf der Platte inzwischen geändert, bleiben (${anders.map((g) => kurz(g.id)).join(", ")})`);
    rescan.add(anders[0]!.b!.rootId);
    // Ordner bleibt: die unveränderten abgelegten Dateien darin einzeln (nur mit Beleg)
    for (const g of geprueft) if (g.id !== op.id && !g.anders && g.b?.kind === "file" && g.p) out.push({ op: "trash", id: g.id, path: g.p, members: [] });
  }
  return out;
}

async function execute(plan: { ops: PlannedOp[]; adopt: ID[]; skipped: ID[] }, rescan: Set<ID>, source = "Änderung" /* i18n-ignore (Protokoll) */): Promise<Set<ID>> {
  // Rückgängig eines Ablegens: auf der Platte inzwischen Geändertes bleibt (#407)
  plan = { ...plan, ops: await ablageSchonen(plan.ops, rescan) };
  // Schreibschutz (#334): nur in vorhandene, richtig synchronisierte Ordner; Neues sonst online
  const sperre = schreibSperre(plan.ops, getState());
  if (sperre.online.size || sperre.liegen.size) {
    plan = { ...plan, ops: sperre.ops };
    // beim Einlesen Nachgeholtes (lag nie auf der Platte) ist keine neue Ablage: nicht massenhaft hochladen
    if (/^Einlesen/.test(source)) {
      for (const [rootId, e] of sperre.online) {
        const l = sperre.liegen.get(rootId) ?? { grund: e.grund, ops: new Map<string, number>() };
        l.ops.set("anlegen", (l.ops.get("anlegen") ?? 0) + e.ids.length);
        sperre.liegen.set(rootId, l);
      }
      sperre.online.clear();
    }
    onlineAblegen(sperre.online, sperre.liegen, source);
    if (sperre.behalten.length) untrash(sperre.behalten);
  }
  /** Rust fand den Ordner der Ablage nicht (`bergwork:root-missing`): diese Vorgänge gehen online */
  const rootGone: PlannedOp[] = [];
  /** neu auf der Platte (für „Bergwork hat hier angelegt“) */
  const madeHere: PlannedOp[] = [];
  // Wurzel je Vorgang, bevor Knoten aus dem Zustand verschwinden (Protokoll am Ende)
  const opRoots = new Map<ID, ID>();
  if (plan.ops.length) {
    const want = new Set(plan.ops.map((o) => o.id));
    for (const f of getState().files) if (want.has(f.id)) opRoots.set(f.id, f.rootId);
  }
  const known = getKnown();
  const ok = new Set<ID>();
  const stamps = new Map<ID, Stamp>();
  const errors: string[] = [];
  /** Fehler beim Umbenennen/Verschieben/Löschen (Index in `errors`): Windows meldet dort „Zugriff verweigert“, wenn
   * etwas darin in einem anderen Programm offen ist (hinweis-melden.ts) */
  const moveErrors = new Map<number, "rename" | "move" | "trash">();
  /** Gesperrt (Datei darin offen; Rust hat schon wiederholt) samt sperrendem Programm, Index in `errors` (#173) */
  const lockedBy = new Map<number, string[]>();
  /** Gescheiterte Umbenennungen/Verschiebungen/Löschungen für „Erneut versuchen“ */
  const retry: PlannedOp[] = [];
  /** Abgebrochene Kopien/Verschiebungen: Knoten aus dem Zustand nehmen, sonst plante der Abgleich sie erneut */
  const canceled: ID[] = [];
  // Laufwerke (USB-Stick, „Dieser PC“) zählen die Bytes in Rust mit (withCopyProgress); alle anderen Kopien und
  // Verschiebungen (nicht Umbenennen) stehen als ein Eintrag in den Aktivitäten (#296): was dauert (Kopie, anderes
  // Laufwerk), wird einzeln ausgeführt und zählt die Bytes, Verschieben auf demselben Laufwerk zählt je Element
  const byBytes = (op: PlannedOp) => !!files?.copyProgress && (op.op === "copy" || op.op === "move") && !!(onDrive(op.to) || onDrive(op.from));
  const shown = plan.ops.filter((op): op is Extract<PlannedOp, { op: "copy" | "move" }> => (op.op === "copy" || (op.op === "move" && parentOf(op.from) !== parentOf(op.to))) && !byBytes(op));
  const perItem = new Set<PlannedOp>(shown.filter(isHeavy));
  const cancelCopies = files?.copyCancel;
  const progress = shown.length ? (await import("./copy-progress")).perItem(shown, cancelCopies ? () => void cancelCopies().catch(() => undefined) : undefined, perItem) : null;
  const heavyErrors: string[] = [];
  /** Ausgang je gezeigtem Vorgang (für Verschieben im Stapel: Fortschritt erst nach dem Stapel) */
  const outcome = new Map<ID, boolean>();
  const notTrashed: ID[] = [];
  const gone: ID[] = [];
  let batch: { op: PlannedOp; disk: DiskOp }[] = [];
  const flushBatch = async () => {
    if (!batch.length) return;
    const current = batch;
    batch = [];
    const results = await withCopyProgress(current.map((b) => b.op), () => files!.apply(current.map((b) => b.disk)));
    results.forEach((r, i) => {
      const { op } = current[i]!;
      if (!r.ok && isRootMissing(r.error)) {
        rootGone.push(op);
        return;
      }
      if (!r.ok && isCancelError(r.error)) {
        // abgebrochen (Hinweis: copy-progress.ts): Rust hat entfernt, was diese Kopie angelegt hat; neu einlesen
        canceled.push(op.id);
        for (const root of roots.keys()) rescan.add(root);
        return;
      }
      if (!r.ok) {
        errors.push(r.error ?? t("platform.unknownError"));
        if (progress?.has(op.id) && !perItem.has(op)) heavyErrors.push(errors[errors.length - 1]!);
        if (op.op === "trash") moveErrors.set(errors.length - 1, "trash");
        if (op.op === "move") moveErrors.set(errors.length - 1, parentOf(op.from) === parentOf(op.to) ? "rename" : "move");
        if (r.locked) lockedBy.set(errors.length - 1, r.lockedBy ?? []);
        if (op.op === "move" || op.op === "trash") retry.push(op);
        if (op.op === "trash") {
          notTrashed.push(op.id);
          // auf der Platte nicht leer (z. B. versteckte Dateien): beim nächsten Löschen fragen
          if (!deleteConfirmed(op.id)) markNotEmpty(op.id);
        }
        return;
      }
      ok.add(op.id);
      outcome.set(op.id, true);
      if (r.stamp) stamps.set(op.id, r.stamp);
      if (op.op === "mkdir" || op.op === "copy") {
        if (!known.has(op.id)) madeHere.push(op);
        known.add(op.id);
      }
      if (op.op === "trash") {
        known.delete(op.id);
        for (const m of op.members) known.delete(m);
        // kein Papierkorb (USB-Stick, Netzlaufwerk), „Endgültig löschen“ bestätigt: weg, nicht im Papierkorb der App
        if (r.purged) gone.push(op.id, ...op.members);
        else trashed.set(op.id, op.members);
      }
      if (op.op === "restore") {
        known.add(op.id);
        for (const m of trashed.get(op.id) ?? []) known.add(m);
        trashed.delete(op.id);
      }
      if (op.op === "purge") trashed.delete(op.id);
    });
  };
  const renamed: { id: ID; from: string; to: string }[] = [];
  for (const op of plan.ops) {
    if (op.op === "create" || op.op === "write") {
      await flushBatch();
      // Hineingezogenes, dessen Übertragung abgebrochen wurde (platform/write-watch.ts): nicht mehr schreiben
      if (op.op === "create" && writeCanceled(op.id)) {
        canceled.push(op.id);
        continue;
      }
      try {
        // Erstes Schreiben (Datei für berg:work noch nicht auf der Platte, z. B. abgelegter Mailanhang, Hineingezogenes):
        // nie eine vorhandene Datei gleichen Namens überschreiben, die z. B. ein Kollege über OneDrive abgelegt hat
        const data = await contentOf(op.node);
        const fresh = !known.has(op.id);
        const { stamp, name } = !fresh ? { stamp: await files!.write(op.path, data), name: null } : await writeNew(op.path, data, isResumed(op.id) ? { rootId: op.node.rootId } : undefined, sourceModified(op.node));
        if (fresh) madeHere.push(op);
        stamps.set(op.id, stamp);
        ok.add(op.id);
        known.add(op.id);
        if (name) renamed.push({ id: op.id, from: op.node.name, to: name });
        wrote(op.id, data.length);
      } catch (error) {
        if (isRootMissing(String(error))) {
          rootGone.push(op);
          continue;
        }
        errors.push(String(error));
        writeFailed(op.id, String(error));
        // Kopie ohne Bytes: kein leerer Eintrag, sonst versuchte es jedes Einlesen wieder
        if (op.node.kopieVon && !op.node.content && !getState().files.find((f) => f.id === op.id)?.content) canceled.push(op.id);
      }
      continue;
    }
    const disk: DiskOp =
      op.op === "mkdir" ? { op: "mkdir", path: op.path }
      : op.op === "copy" ? { op: "copy", from: op.from, to: op.to }
      : op.op === "move" ? { op: "move", from: op.from, to: op.to }
      : op.op === "trash" ? { op: "trash", id: op.id, path: op.path, members: op.members, confirmed: deleteConfirmed(op.id), ...(permanentConfirmed(op.id) ? { permanent: true } : {}) }
      : op.op === "restore" ? { op: "restore", id: op.id, to: op.to }
      : { op: "purge", id: op.id, confirmed: deleteConfirmed(op.id) };
    if (progress && perItem.has(op)) {
      // abgebrochen: die übrigen nicht mehr kopieren, sie verschwinden wie die laufende aus dem Zustand
      if (progress.canceled) {
        canceled.push(op.id);
        continue;
      }
      // einzeln ausführen, damit die Übertragungsliste weiterzählt; Rust zählt die geschriebenen Bytes mit
      await flushBatch();
      const before = errors.length;
      batch.push({ op, disk });
      const stop = progress.watch(op.id, files?.copyProgress);
      await flushBatch().finally(stop);
      if (errors.length > before) heavyErrors.push(errors[errors.length - 1]!);
      progress.step(op.id);
      continue;
    }
    batch.push({ op, disk });
  }
  await flushBatch();
  if (rootGone.length) ordnerFehlteBeimSchreiben(rootGone, source);
  if (madeHere.length) merkeHier(madeHere, source);
  // Verschieben im Stapel (dasselbe Laufwerk): je gelungenem Element weiterzählen
  if (progress) for (const op of shown) if (!perItem.has(op) && outcome.get(op.id)) progress.step(op.id);
  progress?.end(heavyErrors);
  setKnown(known);
  // Zustand wie die Platte: die Kopie gibt es nicht; beim Verschieben liegt die Quelle noch am alten Ort und kommt mit
  // dem Neueinlesen zurück
  if (canceled.length) applyExternal((d) => void (d.files = without(d, canceled).files));
  if (renamed.length) {
    applyExternal((d) => {
      for (const r of renamed) {
        const f = d.files.find((x) => x.id === r.id);
        if (f) f.name = r.to;
      }
    });
    toast(t("platform.savedUnderOtherName", { name: renamed[0]!.from, other: renamed[0]!.to }));
  }
  const adopt = plan.adopt.filter((id) => ok.has(id));
  if (adopt.length) applyExternal((d) => adoptLocal(d, adopt, stamps));
  // liegt noch auf der Platte: wieder zeigen statt im Papierkorb der App
  if (notTrashed.length) untrash(notTrashed);
  if (gone.length) {
    const ids = new Set(gone);
    applyExternal((d) => void (d.files = d.files.filter((f) => !ids.has(f.id))));
  }
  if (errors.length) {
    const blocked = lockedBy.get(0) ?? [...lockedBy.values()].find((names) => names.length);
    const again = retry.length ? () => retryOps(retry) : undefined;
    void import("./hinweis-melden").then((m) => m.meldeDateivorgaenge(errors.map(ohnePfade), moveErrors.get(0), { locked: lockedBy.has(0), lockedBy: blocked, erneut: again }));
    for (const r of roots.keys()) rescan.add(r);
  }
  for (const id of plan.skipped) {
    const root = getState().files.find((f) => f.id === id)?.rootId;
    if (root) rescan.add(root);
  }
  logDiskRound(source, plan, opRoots, ok, canceled);
  for (const r of rescan) rescanListed(r);
  return ok;
}

/**
 * „Erneut versuchen“ am Hinweis (#173): die gescheiterten Umbenennungen/Verschiebungen/Löschungen noch einmal auf der
 * Platte, danach alles neu einlesen (der Zustand zeigt nach dem Fehler wieder die Platte). Wieder in den Papierkorb
 * Gelegtes verschwindet wie beim ersten Mal in den Papierkorb der App. Scheitert es erneut, meldet `execute` wieder.
 */
function retryOps(ops: PlannedOp[]): Promise<void> {
  return enqueue("retry", async () => {
    const ok = await execute({ ops, adopt: [], skipped: [] }, new Set(roots.keys()));
    const trashedNow = ops.filter((o) => o.op === "trash" && ok.has(o.id)).map((o) => o.id);
    if (trashedNow.length) {
      const at = new Date().toISOString();
      applyExternal((d) => {
        for (const f of d.files) if (trashedNow.includes(f.id) && !f.trashedAt) f.trashedAt = at;
      });
    }
    if (ok.size === ops.length) void import("./hinweis-melden").then((m) => m.dateivorgaengeBehoben());
  });
}

// i18n-ignore-start (Protokolltexte)
/** Je Planungsrunde: Anzahl je Vorgangsart und Wurzel, Fehler je Art – ohne Namen und Pfade */
function logDiskRound(source: string, plan: { ops: PlannedOp[]; skipped: ID[] }, opRoots: Map<ID, ID>, ok: Set<ID>, canceled: ID[]) {
  if (!plan.ops.length && !plan.skipped.length) return;
  const per = new Map<string, Map<string, number>>();
  const failed = new Map<string, number>();
  const stopped = new Set(canceled);
  for (const o of plan.ops) {
    const root = kurz(opRoots.get(o.id) ?? "?");
    const counts = per.get(root) ?? new Map<string, number>();
    counts.set(o.op, (counts.get(o.op) ?? 0) + 1);
    per.set(root, counts);
    if (!ok.has(o.id) && !stopped.has(o.id)) failed.set(o.op, (failed.get(o.op) ?? 0) + 1);
  }
  const shown = [...per].slice(0, 10).map(([root, c]) => `${root} ${[...c].map(([k, n]) => `${k} ${n}`).join(", ")}`);
  const more = per.size > 10 ? `; ${per.size - 10} weitere Wurzeln` : "";
  const nFailed = [...failed.values()].reduce((a, b) => a + b, 0);
  const tail = [nFailed ? `${nFailed} Fehler (${[...failed].map(([k, n]) => `${k} ${n}`).join(", ")})` : "", stopped.size ? `${stopped.size} abgebrochen` : "", plan.skipped.length ? `${plan.skipped.length} übersprungen` : ""].filter(Boolean).join(", ");
  // i18n-ignore (Protokoll)
  appLog(nFailed ? "warn" : "info", "platte", `${source}: ${shown.join("; ") || "keine Vorgänge"}${more}${tail ? ` – ${tail}` : ""}`);
}
// i18n-ignore-end

// Geänderte Dateien planen (über alle Knoten, bei großen Ablagen einige 10 ms) erst, wenn die Oberfläche ruht: Sie
// zeigt die Änderung sofort, die Plattenoperationen laufen ohnehin danach (Reihenfolge bleibt erhalten; spätestens
// nach einer halben Sekunde, `settled()` sofort).
type PlanSource = "mutate" | "undo" | "redo";
let pending: { prev: State; next: State; source: PlanSource }[] = [];
let planTimer: (() => void) | undefined;
function planSoon() {
  if (planTimer) return;
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(planPending, { timeout: 500 });
    planTimer = () => cancelIdleCallback(id);
  } else {
    const id = setTimeout(planPending, 0);
    planTimer = () => clearTimeout(id);
  }
}
function planPending() {
  planTimer?.();
  planTimer = undefined;
  const batch = pending;
  pending = [];
  for (const c of batch) planChange(c.prev, c.next, c.source);
}

function onChange(prev: State, next: State, source: ChangeSource) {
  if (next.devices !== prev.devices || next.fileRoots !== prev.fileRoots || next.me !== prev.me || next.projects !== prev.projects) {
    for (const id of rootsChanged(next)) attach(id);
  }
  // von außen neu in eine lokale Ablage gekommen, ohne Microsoft-365-Verknüpfung (Vorlagenordner lokal nachgeholt,
  // graph/exec.ts `project.templateFolders`): einlesen – was fehlt, legt der Abgleich dann auf der Platte an
  if ((source === "external" || source === "remote") && prev.files !== next.files && next.files.length > prev.files.length && roots.size) {
    const had = new Set(prev.files.map((f) => f.id));
    const fresh = new Set(next.files.filter((f) => !had.has(f.id) && !f.graph && !f.trashedAt && roots.has(f.rootId) && !f.parentId && f.kind === "folder").map((f) => f.rootId));
    for (const id of fresh) rescanListed(id);
  }
  // Anhänge nie still verlieren (#339): auch nach Änderungen des Abgleichs (gebündelt, ein Durchlauf je Sekunde)
  if (prev.files !== next.files && roots.size) anhaengeNachholenBald();
  if (source === "external" || source === "reset" || source === "remote" || prev.files === next.files || !roots.size) return;
  pending.push({ prev, next, source });
  planSoon();
}

/** Knoten wieder aus dem Papierkorb der App holen (Löschen auf der Platte fand nicht statt) */
function untrash(ids: ID[]) {
  applyExternal((d) => {
    for (const id of ids) {
      const f = d.files.find((x) => x.id === id);
      if (f?.trashedAt) f.trashedAt = undefined;
    }
  });
}

/**
 * Lösch-Bremse (domain/delete-guard): Ordner mit Inhalt und Massen nur nach Rückfrage. Zurückgehaltenes bleibt auf der
 * Platte und erscheint nach dem Neueinlesen wieder.
 */
function holdDeletes(plan: { ops: PlannedOp[] }, prev: State, next: State) {
  // eigener neuer Ordner bzw. eingelesener Ordner, der nach dieser Änderung leer ist (auch samt geleerter Unterordner,
  // z. B. Quelle nach dem Zusammenführen): unbestätigt an die Platte, von unten nach oben, Rust prüft je Ordner „leer?“
  const empty = new Set<ID>();
  plan.ops = plan.ops.flatMap((o) => {
    if (o.op !== "trash" || deleteConfirmed(o.id)) return [o];
    const tree = emptyFolderTree(o, prev, next);
    if (!tree) return [o];
    for (const x of tree) empty.add(x.id);
    return tree;
  });
  const doomed = plan.ops.flatMap((o) => {
    if (o.op === "purge") return [{ id: o.id, count: 1 + (trashed.get(o.id)?.length ?? 0), folder: false }];
    if (o.op !== "trash") return [];
    const node = prev.files.find((f) => f.id === o.id);
    const folder = node?.kind !== "file" && !empty.has(o.id);
    return [{ id: o.id, count: 1 + o.members.length, folder }];
  });
  if (!doomed.length) return;
  const held = heldBack(doomed);
  if (!held.size) return;
  const count = doomed.filter((x) => held.has(x.id)).reduce((n, x) => n + x.count, 0);
  appLog("warn", "ablage", `Löschen ohne Rückfrage zurückgehalten: ${held.size} Vorgänge, ${count} Einträge`); // i18n-ignore
  const rootsOf = new Set(prev.files.filter((f) => held.has(f.id)).map((f) => f.rootId));
  plan.ops = plan.ops.filter((o) => !((o.op === "trash" || o.op === "purge") && held.has(o.id)));
  untrash([...held]);
  toast(t("platform.deleteHeld", { count }));
  for (const r of rootsOf) rescanListed(r);
}

/**
 * Löschen eines Ordners, der samt allen mitgelöschten Unterordnern nach der Änderung sicher leer ist (Inhalt eingelesen
 * bzw. selbst angelegt, keine Datei, nichts anderes darin): je Ordner ein eigenes unbestätigtes Löschen, die tiefsten
 * zuerst – so prüft Rust jeden einzeln auf „leer?“ und lässt ihn mit allem stehen, was die App nicht kannte. Sonst null.
 */
function emptyFolderTree(o: Extract<PlannedOp, { op: "trash" }>, prev: State, next: State): Extract<PlannedOp, { op: "trash" }>[] | null {
  const ids = [o.id, ...o.members];
  const set = new Set(ids);
  const byId = (id: ID) => next.files.find((f) => f.id === id) ?? prev.files.find((f) => f.id === id);
  const rest = { ...next, files: next.files.filter((f) => !set.has(f.id)) };
  for (const id of ids) {
    const node = byId(id);
    if (!node || node.kind !== "folder") return null;
    if (!knownEmptyFolder(rest, node, appCreated.has(id) || isLocalListed(node.rootId, id))) return null;
  }
  if (!o.members.length) return [o];
  // Pfad und Tiefe unter dem obersten Ordner (Namen wie auf der Platte, d. h. vor der Änderung)
  const segs = (id: ID): string[] => {
    const out: string[] = [];
    for (let cur = prev.files.find((f) => f.id === id); cur && cur.id !== o.id; cur = prev.files.find((f) => f.id === cur!.parentId)) {
      if (!set.has(cur.id)) return [];
      out.unshift(cur.name);
    }
    return out;
  };
  const members = o.members.map((id) => ({ id, segs: segs(id) }));
  if (members.some((m) => !m.segs.length)) return null;
  members.sort((a, b) => b.segs.length - a.segs.length);
  return [...members.map((m) => ({ op: "trash" as const, id: m.id, path: [o.path, ...m.segs].join(sep()), members: [] })), { ...o, members: [] }];
}

function planChange(prev: State, next: State, source: PlanSource) {
  if (!roots.size) return;
  // Wurzeln, deren Ordner sich gerade ändert, werden neu eingelesen statt verschoben
  const device = platform.info.deviceId;
  const before = hereRoots(prev, device);
  const stable = new Map([...roots].filter(([id, path]) => before.get(id) === path));
  // nie eine Ablage löschen, auch keine neue („Als Projekt“), keine Rolle (Downloads) und keinen Sync-Ordner
  const protect = [...roots.values(), ...extraRoots.values(), ...allRootPaths(prev, device), ...allRootPaths(next, device), ...syncPaths];
  const plan = planOps(prev, next, { roots: stable, sep: sep(), trashed, source, appCreated, protect });
  holdDeletes(plan, prev, next);
  for (const o of plan.ops) if (o.op === "mkdir" || o.op === "create" || o.op === "copy") appCreated.add(o.id);
  if (!plan.ops.length && !plan.skipped.length) return;
  const ids = touched(plan.ops);
  markBusy(ids, 1);
  const rescan = new Set<ID>(source === "mutate" ? [] : plan.ops.map((o) => next.files.find((f) => f.id === o.id)?.rootId ?? "").filter(Boolean));
  // nicht gelöscht, obwohl hier weg (`planOps`): am alten Ort wieder zeigen
  for (const f of prev.files) if (plan.skipped.includes(f.id) && roots.has(f.rootId)) rescan.add(f.rootId);
  // i18n-ignore (Protokoll)
  void enqueue("disk-ops", () => execute(plan, rescan, source === "mutate" ? "Änderung" : source === "undo" ? "Rückgängig" : "Wiederholen").then(() => undefined).finally(() => markBusy(ids, -1)));
}

// ---------------------------------------------------------------- Platte → Zustand

/** Ordner einlesen: `rel` null = ganze Wurzel; `depth` 1 = nur direkte Einträge (Normalfall) */
function scan(rootId: ID, rel: string | null, depth?: number): Promise<void> {
  // im Bereich einer inneren Ablage: dort einlesen (ein Knoten je Ort)
  const mount = mountUnder(rootId, rel ?? "");
  if (mount && roots.has(mount.inner)) return scan(mount.inner, rel === null && !mount.rest ? null : mount.rest, depth);
  const key = `${rootId}|${rel ?? "*"}|${depth ?? "*"}`;
  if (pendingScans.has(key) || pendingScans.has(`${rootId}|*|*`)) return queue;
  pendingScans.add(key);
  let merged: Promise<void> | undefined;
  return enqueue("scan", async (at) => {
    pendingScans.delete(key);
    const path = roots.get(rootId);
    if (!path) return;
    at.step = rel ? "read-folder" : "read-top";
    let entries: ScanEntry[] | null;
    try {
      entries = await files!.scan(path, rel || null, depth);
    } catch (error) {
      if (!isAccessDenied(error)) throw error;
      // geschützter Ordner (Rechte): dort „Kein Zugriff“, kein Hinweis für die ganze App, der Abgleich läuft weiter
      if (setDenied(rootId, rel ?? "", true)) appLog("warn", "ablage", `folder without access (${fehlerArt(error)}): ${kurz(rootId)} ${browsing.has(rootId) ? "drive" : "storage"} ${rel ? `level ${rel.split("/").length}` : "top"}`); // i18n-ignore (Protokoll, ohne Pfad)
      if (!rel && !browsing.has(rootId)) setzeGrund(rootId, "zugriff"); // i18n-ignore (Zustandscode)
      return;
    }
    if (entries) {
      setDenied(rootId, rel ?? "", false);
      // gesperrte Unterordner (Rust prüft versteckte/System-Ordner vorab): gleich als „Kein Zugriff“ zeigen
      for (const e of entries) if (e.denied) setDenied(rootId, e.rel, true);
    }
    at.step = "merge";
    if (!entries) {
      // Laufwerk abgezogen bzw. kein Zugriff (#398): nicht gelöscht – kein Warten auf OneDrive, eigener Grund
      const grund = grundAus(await ordnerStandVon(path));
      const neuerGrund = setzeGrund(rootId, grund);
      if (hauptablage && innerhalb(path, hauptablage.pfad, caseless())) void pruefeHauptablage();
      if (grund) {
        if (neuerGrund && missing.delete(rootId)) ordnerGeaendert();
        fehltMelden(rootId, grund === "laufwerk" ? "Laufwerk nicht da" : "kein Zugriff"); // i18n-ignore (Protokoll)
        return;
      }
      // #355: Sync-Ordner umgehängt? Nicht bis zum Takt warten
      if (!rel && cloudManaged(getState(), rootId)) syncEintraegeBald("Ordner fehlt"); // i18n-ignore (Protokoll)
      const wasAway = missing.has(rootId) || awaitingSync.has(rootId);
      const wait = missing.has(rootId) ? null : waitForSync(rootId);
      if (!wasAway && !rel && !vonOnlineErwartet.has(rootId)) localRound().gone.add(rootId);
      if (wait?.wait) return;
      fehltMelden(rootId, wait?.log, wait?.warum);
      return;
    }
    if (fehltBeimSchreiben.delete(rootId)) ordnerGeaendert();
    if (!rel) setzeGrund(rootId, undefined);
    if (hauptablage?.fehlt && innerhalb(path, hauptablage.pfad, caseless())) void pruefeHauptablage();
    // online angelegter Projektordner ist angekommen (#346): ab jetzt ein gewöhnlicher, lokal zuerst für Dateien
    const gebracht = vonOnlineErwartet.has(rootId) && !rel;
    if (gebracht) {
      vonOnlineErwartet.delete(rootId);
      // i18n-ignore (Protokoll)
      if (awaitingSync.get(rootId)?.neu) appLog("info", "ablage", `Projektordner ${kurz(rootId)}: von OneDrive gebracht`);
    }
    // wieder da – auch nach aufgegebenem Warten (gemeldet), bis 0.1.75 dann ohne Zeile (#327)
    const waited = stopWaiting(rootId) && !gebracht;
    const reported = missing.delete(rootId);
    cloudMissing.delete(rootId);
    if (!rel) localRound().present.add(rootId);
    // lokal leer: in Microsoft 365 auch? (#334, „Inhalte fehlen in berg:work“)
    if (!rel && !entries.some((e) => !e.rel.startsWith("."))) {
      // i18n-ignore (Zustandscode, nicht für Nutzer)
      verdacht(rootId, "leer");
      // plötzlich leer, aber bisher mit Inhalt (#355: alter Ordner steht leer da, OneDrive führt ihn nicht mehr)
      if (cloudManaged(getState(), rootId) && liveIds(getState(), rootId).length) syncEintraegeBald("Ordner leer"); // i18n-ignore (Protokoll)
    }
    if (waited || reported) {
      localRound().back.add(rootId);
      rootLine("info", `Ablage-Ordner ${kurz(rootId)} wieder da`); // i18n-ignore (Protokoll, ohne Pfad)
    }
    if (reported) {
      ordnerGeaendert();
      void import("./hinweis-melden").then((m) => m.ordnerBehoben(rootId));
    }
    merged = queueMerge({ rootId, rel, depth, entries });
  }).then(() => merged);
}

/**
 * Fehlender Projektordner, den Microsoft 365 kennt: still auf den nächsten Abgleich warten (`wait`) statt gleich melden.
 * Gemeldet wird, sobald ein Abgleich danach ihn nicht gebracht hat, die Umbenennung (#281) nach höchstens
 * MISSING_WAIT_SYNCS Abgleichen bzw. MISSING_WAIT_MS noch hängt, oder MISSING_WAIT_MS lang kein Abgleich gelang
 * (Grund: keine Verbindung bzw. Anmeldung) – `warum` für den Hinweis, `log` fürs Protokoll.
 */
function waitForSync(rootId: ID): { wait: boolean; warum?: string; log?: string } {
  const s = getState();
  const now = Date.now();
  const w = awaitingSync.get(rootId);
  // online zuerst angelegter Projektordner (#346): still, solange er in Microsoft 365 noch entsteht (auch offline) bzw.
  // OneDrive ihn noch bringt; danach wie jeder fehlende Ordner melden
  const neu = vonOnlineErwartet.get(rootId);
  if (neu !== undefined) {
    const root = s.fileRoots.find((r) => r.id === rootId);
    const project = root?.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
    const angelegt = !!project?.graph?.extra?.folderId;
    if (angelegt && now - Math.max(neu, w?.since ?? 0) >= MISSING_WAIT_MS) {
      vonOnlineErwartet.delete(rootId);
      stopWaiting(rootId);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      return { wait: false, log: `online angelegt, nach ${Math.round((now - neu) / 60_000)} min nicht von OneDrive gebracht` };
    }
    if (!w) {
      const entry: { since: number; syncs: number; path?: string; timer?: ReturnType<typeof setTimeout>; neu: true } = { since: angelegt ? now : neu, syncs: 0, path: roots.get(rootId), neu: true };
      const tick = () => {
        entry.timer = planen(() => {
          if (awaitingSync.get(rootId) !== entry) return;
          void scan(rootId, null, 1);
          tick();
        }, MISSING_RECHECK_MS);
      };
      tick();
      awaitingSync.set(rootId, entry);
      ordnerGeaendert();
    } else if (!angelegt) w.since = now;
    return { wait: true };
  }
  if (w) {
    // neuer Name kam (Ablage zeigt woanders hin bzw. #281 wartet noch auf den neuen Ordner), OneDrive hat ihn nicht gebracht
    const r = renaming.get(rootId);
    const umbenannt = !!r || roots.get(rootId) !== w.path;
    const seit = Math.max(w.since, r?.since ?? 0);
    // i18n-ignore-start (Protokoll, nicht für Nutzer)
    if (umbenannt) return now - seit >= MISSING_WAIT_MS || w.syncs >= MISSING_WAIT_SYNCS ? { wait: false, warum: t("hw.warum.renameStuck"), log: `Umbenennen hängt (${w.syncs} Abgleiche, ${Math.round((now - seit) / 60_000)} min)` } : { wait: true };
    if (w.syncs > 0) return { wait: false, log: "auch nach dem Abgleich" };
    if (now - w.since >= MISSING_WAIT_MS) {
      const anmeldung = /401|sign.?in|token|anmeld|auth/i.test(s.graph?.error ?? "");
      return { wait: false, warum: t(anmeldung ? "hw.warum.signin" : "hw.warum.offline"), log: `${Math.round((now - w.since) / 60_000)} min kein erfolgreicher Abgleich (${anmeldung ? "Anmeldung" : "keine Verbindung"})` };
    }
    // i18n-ignore-end
    return { wait: true };
  }
  const root = s.fileRoots.find((r) => r.id === rootId);
  const project = root?.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
  if (root?.kind !== "project" || root.linked || !project?.graph?.extra?.folderId || !cloudManaged(s, rootId)) return { wait: false };
  const entry: { since: number; syncs: number; path?: string; timer?: ReturnType<typeof setTimeout> } = { since: now, syncs: 0, path: roots.get(rootId) };
  // geplant, nicht offen: hängt nicht an der Kette (`settled()`), hält den Prozess nicht fest
  const tick = () => {
    entry.timer = planen(() => {
      if (awaitingSync.get(rootId) !== entry) return;
      void scan(rootId, null, 1);
      tick();
    }, MISSING_RECHECK_MS);
  };
  tick();
  awaitingSync.set(rootId, entry);
  ordnerGeaendert();
  cloudMissing.add(rootId);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  rootLine("info", `Ablage-Ordner fehlt: ${kurz(rootId)} – in Microsoft 365 vorhanden (umbenannt oder verschoben?), wartet auf den nächsten Abgleich`);
  return { wait: true };
}

/** Nach einem Abgleich: wartende fehlende Projektordner neu einlesen (neuer Name bekannt → anderer Pfad, sonst melden) */
function afterSync(prev: State, next: State) {
  if ((!awaitingSync.size && !missing.size) || prev.graph?.lastSync === next.graph?.lastSync) return;
  const at = Date.parse(next.graph?.lastSync ?? "");
  // nur ein Abgleich, der nach dem Fehlen begann, kann den neuen Namen gebracht haben
  for (const w of awaitingSync.values()) if (at > w.since) w.syncs += 1;
  // auch schon gemeldete: kommt der Ordner doch noch (OneDrive nach der Grenze), verschwindet der Hinweis von selbst
  recheckMissing();
}

/** Fehlende Wurzeln (wartend oder gemeldet) neu einlesen: je Wurzel ein Blick auf die Platte */
function recheckMissing() {
  for (const id of new Set([...awaitingSync.keys(), ...missing])) if (roots.has(id)) void scan(id, null, 1);
}

/** Ordner-Ereignis irgendwo in den Ablagen: fehlende Wurzeln kurz danach neu prüfen (ein Projektordner kann erscheinen) */
let missingRecheckTimer: ReturnType<typeof setTimeout> | undefined;
function recheckMissingSoon() {
  if (!missing.size && !awaitingSync.size) return;
  abbrechen(missingRecheckTimer);
  missingRecheckTimer = planen(recheckMissing, 1500);
}

/** Wurzel weg (Projekt gelöscht, archiviert, anderes Gerät): ihr „Ordner fehlt“ gilt nicht mehr */
function dropGoneRoots(next: Map<ID, string>) {
  for (const id of [...vonOnlineErwartet.keys()]) if (!next.has(id)) vonOnlineErwartet.delete(id);
  for (const id of [...fehltGrund.keys()]) if (!next.has(id) && !extraRoots.has(id)) fehltGrund.delete(id);
  for (const id of [...missing, ...awaitingSync.keys()]) {
    if (next.has(id) || extraRoots.has(id)) continue;
    stopWaiting(id);
    cloudMissing.delete(id);
    if (!missing.delete(id)) continue;
    ordnerGeaendert();
    appLog("info", "ablage", `Ablage-Ordner ${kurz(id)}: Ablage gibt es nicht mehr, Hinweis erledigt`); // i18n-ignore (Protokoll, ohne Pfad)
    void import("./hinweis-melden").then((m) => m.ordnerBehoben(id));
  }
}

// Eingelesenes in den Zustand übernehmen – Ergebnisse, die hintereinander eintreffen (Start: jede Projektablage),
// gemeinsam in einer Änderung statt je Ordner (sonst je Ordner ein Durchlauf über alle Dateiknoten und ein Zeichnen)
interface Merge {
  rootId: ID;
  rel: string | null;
  depth?: number;
  entries: ScanEntry[];
}
let batch: Merge[] = [];
let batchDone: Promise<void> | null = null;

function queueMerge(m: Merge): Promise<void> {
  batch.push(m);
  batchDone ??= enqueue("merge", flushMerges);
  return batchDone;
}

/** So viele Ordner je Änderung; dazwischen kommt der Hauptthread wieder dran (kein langer Block beim Start) */
const MERGE_SLICE = 25;

async function flushMerges() {
  const items = batch;
  batch = [];
  batchDone = null;
  if (!items.length) return;
  const known = getKnown();
  const results: ReturnType<typeof mergeScan>[] = [];
  /** je Ablage: verschwunden (ID gemerkt) bzw. wieder da (ID übernommen), für eine Zeile je Schub (#333) */
  const held = new Map<ID, number>();
  const back = new Map<ID, number>();
  for (let i = 0; i < items.length; i += MERGE_SLICE) {
    if (i) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    applyExternal((d) => {
      let changed = false;
      for (const m of items.slice(i, i + MERGE_SLICE)) {
        const result = mergeScan(d, m.rootId, m.entries, { rel: m.rel || undefined, depth: m.depth, known, by: d.me, busy: new Set(busy.keys()) });
        if (result.changed) changed = true;
        if (result.held) held.set(m.rootId, (held.get(m.rootId) ?? 0) + result.held);
        if (result.restored) back.set(m.rootId, (back.get(m.rootId) ?? 0) + result.restored);
        // Ordner steht (noch) nicht im Zustand: dann braucht ihn auch niemand
        if (result.needsFull) continue;
        for (const id of result.scope) known.delete(id);
        for (const id of result.present) known.add(id);
        results.push(result);
      }
      // Abgleich ersetzt die Dateiliste ggf. durch eine eigene Kopie: flach einfrieren, sonst durchläuft Immer beim
      // Abschluss jeden Knoten nach Entwürfen (~40–60 ms je Schub bei großen Ablagen)
      freezeOwnList(d.files);
      return changed;
    });
  }
  setKnown(known);
  const sum = (m: Map<ID, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const which = (m: Map<ID, number>) => (m.size <= 3 ? ` (${[...m.keys()].map(kurz).join(", ")})` : "");
  // i18n-ignore (Protokoll, ohne Pfade und Namen)
  if (held.size) appLog("info", "ablage", `Einlesen: ${sum(held)} Einträge in ${held.size} Ablagen nicht mehr auf der Platte${which(held)} – IDs ${MISSING_KEEP_MS / 3_600_000} h gemerkt`);
  // i18n-ignore (Protokoll, ohne Pfade und Namen)
  if (back.size) appLog("info", "ablage", `Einlesen: ${sum(back)} Einträge in ${back.size} Ablagen wieder auf der Platte${which(back)} – frühere IDs übernommen`);
  for (const result of results) {
    if (!result.toCreate.length) continue;
    const s = getState();
    const plan = planOps(without(s, result.toCreate), s, { roots, sep: sep(), trashed, source: "mutate" });
    for (const o of plan.ops) appCreated.add(o.id);
    const ids = touched(plan.ops);
    markBusy(ids, 1);
    // i18n-ignore (Protokoll)
    await execute(plan, new Set(), "Einlesen (fehlte auf der Platte)").finally(() => markBusy(ids, -1));
  }
}

/** Eigene (nicht vom Entwurf verwaltete) Liste flach einfrieren; noch offene Entwürfe darin als feste Kopie */
function freezeOwnList(list: FileNode[]) {
  if (isDraft(list) || Object.isFrozen(list)) return;
  for (let i = 0; i < list.length; i += 1) if (isDraft(list[i])) list[i] = current(list[i]!);
  Object.freeze(list);
}

// ---------------------------------------------------------------- Inhalte, Öffnen

/** Lokaler Pfad einer Datei/eines Ordners in einer Ablage mit lokalem Ordner, sonst null */
export function localPathOf(node: FileNode): string | null {
  if (files) return nodePath(getState(), node, roots, sep());
  return viewer ? nodePath(getState(), node, viewerRoots(), sep()) : null;
}

/** Ordner eines Ziels auf der Platte (Herauskopieren von einem tragbaren Gerät, platform/devices.ts); null = keiner */
export function targetDirPath(rootId: ID, folderId: ID | null): string | null {
  if (!files) return null;
  // Schreibschutz (#334): lokal nicht sicher → kein Ordner auf der Platte, die Seite liest ein und legt online ab
  if (nichtSicher(rootId)) return null;
  if (!folderId) return roots.get(rootId) ?? null;
  const node = getState().files.find((f) => f.id === folderId);
  return node ? localPathOf(node) : null;
}

export function hasLocalFiles(rootId: ID): boolean {
  return !!files && roots.has(rootId);
}

/**
 * Projekt- bzw. Bereichsfenster (Abbild des Hauptfensters, platform/session.ts): kein eigener Dateiabgleich, aber die
 * echte Datei öffnen, im Explorer zeigen und „Öffnen mit“ über die Ordner dieses Geräts (Rust kennt sie vom
 * Hauptfenster). Bis 0.1.32 kam dort nur die Vorschau (Rückmeldung 25.11.2026: das neue Fenster zeigt nur die
 * Dateivorschau, Öffnen geht nicht).
 */
let viewer: FilesApi | undefined;
let viewerCache: { state: State; roots: Map<ID, string> } | null = null;
export function startFileViewer(): void {
  if (!files && platform.files && !platform.caps.mobile) viewer = platform.files;
}
function viewerRoots(): Map<ID, string> {
  const s = getState();
  if (viewerCache?.state !== s) viewerCache = { state: s, roots: hereRoots(s, platform.info.deviceId) };
  return viewerCache.roots;
}
const diskApi = (): FilesApi | undefined => files ?? viewer;
const rootPath = (rootId: ID): string | undefined => (files ? roots.get(rootId) : viewer ? viewerRoots().get(rootId) : undefined);

/** Lässt sich die echte Datei dieser Ablage hier öffnen bzw. im Explorer zeigen? (auch in Projektfenstern) */
export function opensLocally(rootId: ID): boolean {
  return rootPath(rootId) !== undefined;
}

/** Lokaler Ordner schon einmal von der Platte gelesen? (vorher kennt der Zustand seinen Inhalt nicht) */
export function isLocalListed(rootId: ID, folderId: ID): boolean {
  return listed.get(rootId)?.has(folderId) ?? false;
}

/** Mit dem Standardprogramm öffnen (true = erledigt) */
export async function openLocal(node: FileNode): Promise<boolean> {
  const path = localPathOf(node);
  if (!path) return false;
  await settled();
  // Datei nicht im Ordner (nie geschrieben, außerhalb des Sync-Umfangs, umbenannt): Windows zeigte „nicht gefunden“ und
  // meldete danach „abgebrochen“ (os error 1223, Rückmeldung 24.11.2026) – jetzt sagt die App es selbst und zeigt die eigene
  // Ansicht (Inhalt aus der App bzw. Microsoft 365)
  const entry = node.kind === "file" ? await diskEntry(node.rootId, path) : undefined;
  if (entry === null) {
    appLog("warn", "open", `nicht im Ordner: ${node.id}`); // i18n-ignore (Protokoll)
    toast(t("files.notOnDisk", { name: node.name }));
    return false;
  }
  // Fassung in Microsoft 365 neuer als die auf diesem PC (Kollege hat sie geändert, der OneDrive-Client hat sie noch
  // nicht geholt; #198): sagen und die Online-Fassung anbieten statt still die alte zu öffnen – wie Office/Explorer
  // „Online öffnen“. In den synchronisierten Ordner schreibt die App dafür nie selbst (der OneDrive-Client holt sie).
  const open = () => void diskApi()!.open(path).catch((e) => toast(userError(e, "open")));
  if (node.kind === "file") {
    const cloud = cloudVersionOf(getState(), node);
    if (cloudNewer(cloud, entry?.mtimeMs) && cloud.webUrl) {
      appLog("info", "open", `neuere Fassung in Microsoft 365, lokal älter: ${node.id}`); // i18n-ignore (Protokoll)
      const webUrl = cloud.webUrl;
      toast(t(cloud.by ? "files.newerOnline.by" : "files.newerOnline", { name: node.name, by: cloud.by ?? "", time: shortTime(cloud.modifiedAt) }), { label: t("files.openOnline"), run: () => void openAppLink(webUrl) }, { label: t("files.openLocalCopy"), run: open });
      return true;
    }
  }
  open();
  return true;
}

/** „heute 14:05“ bzw. Datum + Uhrzeit, kurz */
function shortTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const normSlash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** Angemeldete Wurzeln mit Ort auf diesem Gerät (Explorer-Aufrufe, features/shell/paths.ts) */
export const localRootMap = (): ReadonlyMap<ID, string> => roots;
/** Eine Ebene von der Platte einlesen (features/shell/paths.ts) */
export const scanLevel = (rootId: ID, rel: string): Promise<void> => scan(rootId, rel, 1);

/** Angemeldete Ablage, in der der Pfad liegt (nur dort darf Rust lesen und verschieben) */
function baseFor(path: string): string | undefined {
  const p = normSlash(path).toLowerCase();
  let best: string | undefined;
  for (const r of roots.values()) {
    const b = normSlash(r).toLowerCase();
    if (p.startsWith(`${b}/`) && (!best || r.length > best.length)) best = r;
  }
  return best;
}

/**
 * „Verschieben“ im Hinweis zu falsch angelegten Projektordnern (platform/sync-scopes.ts `reportMisplaced`): alles aus
 * dem falschen in den richtigen Ordner, gleichnamige Einträge bleiben liegen (nie überschreiben), nichts wird gelöscht.
 */
async function moveMisplaced(list: { wrong: string; right: string }[]) {
  if (!files) return;
  const listed: Parameters<typeof planMisplacedMoves>[0] = [];
  for (const m of list) {
    const base = baseFor(m.wrong);
    if (!base) continue;
    const rel = (p: string) => normSlash(p).slice(normSlash(base).length + 1);
    const [from, to] = await Promise.all([files.scan(base, rel(m.wrong), 1).catch(() => null), baseFor(m.right) === base ? files.scan(base, rel(m.right), 1).catch(() => null) : Promise.resolve(null)]);
    listed.push({ ...m, base, from, to });
  }
  const scoping = await import("./sync-scopes");
  // Schreibschutz (#334): nur in einen richtigen Ordner einer sicheren Ablage verschieben
  for (let i = listed.length - 1; i >= 0; i -= 1) {
    const rootId = rootOfPath(listed[i]!.right);
    // i18n-ignore (Zustandscode, nicht für Nutzer)
    const grund = rootId ? nichtSicher(rootId, listed[i]!.right) : "außerhalb der Ablage";
    if (!grund) {
      // neue Ordner online zuerst (#346): fehlt der richtige Ordner auf der Platte, nicht lokal anlegen – OneDrive bringt ihn
      if (listed[i]!.to || !rootId || !ordnerOnlineZuerst(rootId)) continue;
      appLog("info", "ablage", `falsch angelegte Projektordner: richtiger Ordner noch nicht auf der Platte (online zuerst), nicht verschoben`); // i18n-ignore (Protokoll, ohne Pfade)
      listed.splice(i, 1);
      continue;
    }
    appLog("warn", "ablage", `falsch angelegte Projektordner: lokal nicht sicher (${grund}), nicht verschoben`); // i18n-ignore (Protokoll, ohne Pfade)
    listed.splice(i, 1);
  }
  const { ops, kept } = scoping.planMisplacedMoves(listed, sep());
  if (!ops.length && !kept) return;
  if (ops.length) for (const m of list) await files.mkdirp(m.right).catch(() => undefined);
  const results = ops.length ? await files.apply(ops) : [];
  const failed = results.filter((r) => !r.ok);
  const errors = failed.map((r) => r.error ?? "");
  const moved = results.length - errors.length;
  // i18n-ignore (Protokoll, ohne Pfade)
  appLog("info", "ablage", `falsch angelegte Projektordner: ${moved} verschoben, ${kept} gleichnamig belassen, ${errors.length} Fehler`);
  if (errors.length) void import("./hinweis-melden").then((h) => h.meldeDateivorgaenge(errors.map(ohnePfade), "move", { locked: !!failed[0]?.locked, lockedBy: failed.find((r) => r.lockedBy?.length)?.lockedBy }));
  toast(scoping.movedText(moved, kept));
  for (const id of roots.keys()) rescanListed(id);
}

/** Eintrag der Datei auf der Platte (Größe, Änderungszeit); null = nicht im Ordner, undefined = nicht feststellbar */
async function diskEntry(rootId: ID, path: string): Promise<ScanEntry | null | undefined> {
  const base = rootPath(rootId);
  const api = diskApi();
  if (!base || !api) return undefined;
  const norm = (p: string) => p.replace(/\\/g, "/");
  const b = norm(base).replace(/\/+$/, "");
  if (!norm(path).toLowerCase().startsWith(`${b.toLowerCase()}/`)) return undefined;
  const rel = norm(path).slice(b.length + 1);
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : null;
  const entries = await api.scan(base, dir, 1).catch(() => null);
  if (!entries) return undefined;
  return entries.find((e) => norm(e.rel).toLowerCase() === rel.toLowerCase()) ?? null;
}

/** Im Explorer/Dateimanager zeigen (true = erledigt) */
export async function revealLocal(node: FileNode): Promise<boolean> {
  const path = localPathOf(node);
  if (!path) return false;
  await settled();
  await diskApi()!.reveal(path).catch((e) => toast(userError(e, "open")));
  return true;
}

/** Ordner für eine Ablage wählen (Systemdialog) */
export function pickFolder(title?: string, defaultPath?: string): Promise<string | null> {
  // auch ohne laufenden Dateiabgleich (Microsoft-Modus): direkt über die Plattform
  const api = files ?? platform.files;
  return api ? api.pickFolder(title, defaultPath) : Promise.resolve(null);
}

async function readLocal(key: string, download = false): Promise<Blob | undefined> {
  const id = parseLocalKey(key);
  const node = id ? getState().files.find((f) => f.id === id) : undefined;
  const path = node && localPathOf(node);
  if (!node || !path) return undefined;
  // Nur online: Lesen würde die Datei herunterladen – nur auf ausdrücklichen Wunsch
  if (node.cloud === "online" && !download) return undefined;
  await settled();
  // still: nicht lesbar: der Aufrufer zeigt „konnte nicht öffnen/herunterladen“
  const bytes = await files!.read(path, { download }).catch(() => undefined);
  return bytes ? new Blob([bytes as BlobPart], { type: node.mime ?? "application/octet-stream" }) : undefined;
}

/** Bytes einer Datei auf der Platte zum Hochladen einer Kopie, die der Nutzer angelegt hat: OneDrive darf sie dafür laden */
export const ladeLokal = (key: string): Promise<Blob | undefined> => readLocal(key, true);

/**
 * Fortschritt, während OneDrive eine Datei „nur online“ auf dieses Gerät lädt: Windows meldet den schon belegten
 * Platz (src-tauri/src/transfers.rs `presence`), das ist die Rückmeldung, die es gibt. Mit `untilPresent` endet die
 * Übertragung, sobald die Datei ganz da ist (Öffnen im Programm), sonst beendet der Aufrufer sie. Liefert „stopp“.
 */
function watchCloud(path: string, handle: TransferHandle, size: number | undefined, untilPresent = false): () => void {
  let alive = true;
  const started = Date.now();
  const tick = async () => {
    if (!alive) return;
    // still: Fortschritt beim Herunterladen: nur Anzeige
    const p = await files?.presence?.(path).catch(() => null);
    if (!alive) return;
    if (p) {
      handle.progress(p.onDisk, p.size || size);
      if (untilPresent && !p.remote) {
        alive = false;
        return handle.done();
      }
    }
    if (untilPresent && Date.now() - started > CLOUD_WAIT_MS) {
      alive = false;
      return handle.fail(t("transfers.noAnswerFromOnedrive"));
    }
    setTimeout(() => void tick(), 500);
  };
  void tick();
  return () => {
    alive = false;
  };
}

/** So lange wartet die Anzeige beim Öffnen auf OneDrive, dann „keine Rückmeldung“ */
const CLOUD_WAIT_MS = 20 * 60_000;

/**
 * Nur-online-Datei ausdrücklich herunterladen (der OneDrive-Client holt sie) und den Inhalt liefern. Der Fortschritt
 * erscheint an der Datei und in der Übertragungsliste; mit `handle` meldet ein Aufrufer (Herunterladen, ZIP) ihn selbst.
 */
export async function downloadLocal(node: FileNode, handle?: TransferHandle): Promise<Blob | undefined> {
  if (node.content?.type !== "blob") return undefined;
  const path = localPathOf(node);
  if (!path || !files) return undefined;
  const cloud = node.cloud === "online";
  const own = !handle && cloud ? startTransfer({ name: node.name, kind: "cloud", total: node.size, nodeId: node.id }) : undefined;
  const report = handle ?? own;
  const stop = report && cloud ? watchCloud(path, report, node.size) : undefined;
  await settled();
  let blob: Blob | undefined;
  try {
    const bytes = await files.read(path, { download: true });
    blob = new Blob([bytes as BlobPart], { type: node.mime ?? "application/octet-stream" });
    own?.done();
  } catch (error) {
    own?.fail(error);
    if (handle) throw error;
  } finally {
    stop?.();
  }
  const parent = node.parentId;
  const rel = parent ? relOf(node.rootId, parent) : "";
  if (rel !== null) scan(node.rootId, rel, 1);
  return blob;
}

/**
 * Datei „nur online“ wird im Programm geöffnet: Windows lässt OneDrive sie dabei herunterladen. Ehrlich anzeigen
 * („OneDrive lädt …“ mit dem Fortschritt, den Windows meldet), bis sie ganz auf dem Gerät liegt.
 */
export function trackCloudOpen(node: FileNode): void {
  const path = localPathOf(node);
  if (node.cloud !== "online" || !path || !files?.presence) return;
  const handle = startTransfer({ name: node.name, kind: "cloud", total: node.size, nodeId: node.id });
  watchCloud(path, handle, node.size, true);
}

/** Download-Ordner: Android liefert eine Kennung, Desktop den Pfad, Browser null. */
export async function saveToDownloads(blob: Blob, name: string, canceled?: () => boolean): Promise<string | null> {
  if (platform.downloads) return platform.downloads.save(name, blob, canceled);
  const api = files ?? platform.files;
  if (!api?.saveDownload) return null;
  return api.saveDownload(name, new Uint8Array(await blob.arrayBuffer()));
}

/** Browser-Weg: Download über einen Link (Web-Vorschau) */
function browserSave(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Inhalt als Datei speichern und in der Übertragungsliste zeigen: am Desktop im Download-Ordner (danach „Öffnen“,
 * „Im Ordner zeigen“), sonst über den Browser. Mit `handle` schließt es eine laufende Übertragung ab.
 */
export async function saveDownload(blob: Blob, given: string, handle?: TransferHandle): Promise<void> {
  // ohne Endung öffnet Windows die Datei nicht (#189: Teams-Bilder) – Endung aus dem Inhaltstyp
  const name = withExtension(given, blob.type);
  const report = handle ?? startTransfer({ name, kind: "download", total: blob.size });
  try {
    const path = await saveToDownloads(blob, name, () => report.canceled);
    if (!path) browserSave(blob, name);
    report.progress(blob.size, blob.size);
    report.done(path ? { path, name: path.split(/[\\/]/).pop() } : undefined);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "download", `gespeichert: ${Math.round(blob.size / 1024)} kB, ${path ? "Download-Ordner" : "über den Browser"}, Liste ${report.id}`);
  } catch (error) {
    report.fail(error);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "download", `nicht gespeichert (${error instanceof Error ? error.name : typeof error}), Liste ${report.id}`);
  }
}

/** Datei aus der Übertragungsliste öffnen bzw. im Explorer zeigen */
export function openDownloaded(path: string, reveal = false): Promise<void> {
  if (platform.downloads) return platform.downloads.open(path, reveal);
  const api = files ?? platform.files;
  return api?.openDownload ? api.openDownload(path, reveal) : Promise.resolve();
}

// ---------------------------------------------------------------- Nur zeigen, was gebraucht wird

/**
 * Ordner wird gezeigt (geöffnet oder im Baum aufgeklappt): seine direkten Einträge in den Zustand holen und ab jetzt
 * bei Änderungen nachführen. Sehr große Ordner nicht (die Ansicht liest sie seitenweise aus dem Index).
 * Liefert die Anzahl Einträge laut Index (falls bekannt) und ob der Ordner zu groß zum Spiegeln ist.
 */
export async function ensureListed(rootId: ID, folderId: ID | null): Promise<{ total: number | null; big: boolean; denied?: boolean }> {
  if (!files || !roots.has(rootId)) return { total: null, big: false };
  // Ordner, der eine andere Ablage ist (Projektordner in der Unternehmensablage): deren oberste Ebene, einmal
  const inner = mountedRoot(getState(), rootId, folderId);
  if (inner && inner !== rootId) return ensureListed(inner, null);
  const rel = relOf(rootId, folderId ?? "");
  if (rel === null) return { total: null, big: false };
  // still: Index nicht bereit: Rückfall auf den Zustand
  const page = await files.index?.list(rootId, rel, { limit: 0 }).catch(() => null);
  const total = page?.total ?? null;
  if (total !== null && total > BIG_FOLDER) return { total, big: true };
  const set = listedOf(rootId);
  const fresh = !set.has(folderId ?? "");
  set.add(folderId ?? "");
  // Laufwerk ohne Wächter: bei jedem Zeigen frisch lesen und solange es gezeigt wird nachsehen (wie der Explorer)
  if (browsing.has(rootId)) {
    watchShown(rootId, rel);
    await scan(rootId, rel, 1);
    return { total, big: false, ...(folderDenied(rootId, folderId) ? { denied: true } : {}) };
  }
  // schon gezeigt: der Watcher hält ihn aktuell; ohne Zugriff beim erneuten Zeigen noch einmal versuchen
  if (fresh || folderDenied(rootId, folderId)) await scan(rootId, rel, 1);
  return { total, big: false, ...(folderDenied(rootId, folderId) ? { denied: true } : {}) };
}

/**
 * Vor dem Kopieren/Verschieben: Ziel und – wo ein Ordner auf einen gleichnamigen trifft, der zusammengeführt wird
 * (Rückmeldung 26.11.2026) – beide Ordner Ebene für Ebene einlesen. Sonst sähe die Rückfrage vorhandene Dateien nicht, und
 * nicht Eingelesenes bliebe still im Quellordner stehen. Online geführte Ablagen kennt der Zustand ohnehin (keine
 * Wirkung). Zu große Ordner (seitenweise aus dem Index) bleiben uneingelesen: deren Rest bleibt in der Quelle.
 * Kopiert wird, was der Zustand kennt: ein Ordner wird dafür ganz eingelesen, sonst fehlte in der Kopie still alles, was
 * hier nie geöffnet war (Verschieben nimmt den Ordner auf der Platte im Ganzen mit).
 */
export async function listForTransfer(ids: ID[], target: { rootId: ID; parentId: ID | null }, mode?: "move" | "copy"): Promise<{ merged: number; big: number }> {
  let merged = 0;
  let read = 0;
  let big = 0;
  const list = async (rootId: ID, folderId: ID | null) => {
    if (!files || !roots.has(rootId)) return;
    if (folderId && isLocalListed(rootId, folderId)) return;
    read += 1;
    if ((await ensureListed(rootId, folderId)).big) big += 1;
  };
  const walk = async (sources: FileNode[], into: { rootId: ID; parentId: ID | null }) => {
    await list(into.rootId, into.parentId);
    const existing = childrenOf(getState(), into.rootId, into.parentId);
    for (const src of sources) {
      if (src.kind !== "folder") continue;
      const hit = existing.find((e) => e.kind === "folder" && e.id !== src.id && e.name.toLowerCase() === src.name.toLowerCase());
      if (!hit) continue;
      merged += 1;
      await list(src.rootId, src.id);
      await walk(childrenOf(getState(), src.rootId, src.id), { rootId: hit.rootId, parentId: hit.id });
    }
  };
  const s = getState();
  await walk(ids.map((id) => s.files.find((f) => f.id === id)).filter((f): f is FileNode => !!f && !f.trashedAt), target);
  if (mode === "copy")
    for (const id of ids) {
      const f = getState().files.find((x) => x.id === id);
      if (f?.kind === "folder" && !f.trashedAt && files && roots.has(f.rootId)) await scan(f.rootId, relOf(f.rootId, f.id));
    }
  if (merged) appLog(big ? "warn" : "info", "ablage", `Zusammenführen: ${merged} gleichnamige Ordner, ${read} dafür eingelesen${big ? `, ${big} zu groß zum Einlesen (Rest bleibt in der Quelle)` : ""}`); // i18n-ignore
  return { merged, big };
}

/**
 * Wie `listForTransfer` für Hineingezogenes aus dem Explorer bzw. Entpacktes (relative Pfade, Ordner mit „/“ am Ende):
 * das Ziel und jeden vorhandenen gleichnamigen Ordner auf dem Weg einlesen, damit die Rückfrage gleichnamige Dateien
 * darin sieht.
 */
export async function listForUpload(target: { rootId: ID; parentId: ID | null }, paths: string[]): Promise<void> {
  if (!files || !roots.has(target.rootId)) return;
  const dirs = new Set<string>([""]);
  for (const p of paths) {
    const segs = p.split("/").filter(Boolean);
    const upto = p.endsWith("/") ? segs.length : segs.length - 1;
    for (let i = 1; i <= upto; i += 1) dirs.add(segs.slice(0, i).join("/"));
  }
  const ids = new Map<string, ID | null>([["", target.parentId]]);
  let read = 0;
  for (const dir of [...dirs].sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1))) {
    const idx = dir.lastIndexOf("/");
    const parentId = dir ? ids.get(idx < 0 ? "" : dir.slice(0, idx)) : target.parentId;
    if (parentId === undefined) continue;
    let id: ID | null = parentId;
    if (dir) {
      const name = (idx < 0 ? dir : dir.slice(idx + 1)).toLowerCase();
      const hit = childrenOf(getState(), target.rootId, parentId).find((e) => e.kind === "folder" && e.name.toLowerCase() === name);
      if (!hit) continue;
      id = hit.id;
    }
    ids.set(dir, id);
    if (id && isLocalListed(target.rootId, id)) continue;
    read += 1;
    await ensureListed(target.rootId, id);
  }
  if (ids.size > 1) appLog("info", "ablage", `Hineinziehen: ${ids.size - 1} gleichnamige Ordner werden zusammengeführt, ${read} dafür eingelesen`); // i18n-ignore
}

/** F5 im Dateien-Reiter (Explorer „Aktualisieren“): den gezeigten Ordner eine Ebene neu einlesen. false = keine lokale Ablage */
export async function rescanFolder(rootId: ID, folderId: ID | null): Promise<boolean> {
  if (!files || !roots.has(rootId)) return false;
  const rel = relOf(rootId, folderId ?? "");
  if (rel === null) return false;
  await scan(rootId, rel, 1);
  return true;
}

/** Gezeigter Ordner auf einem Laufwerk ohne Wächter: alle paar Sekunden eine Ebene nachlesen, solange das Fenster
 * sichtbar ist und niemand einen anderen Ordner zeigt */
let shownTimer: ReturnType<typeof setInterval> | undefined;
function watchShown(rootId: ID, rel: string) {
  clearInterval(shownTimer);
  const network = /^\\\\/.test(roots.get(rootId) ?? "") || getState().fileRoots.find((r) => r.id === rootId)?.drive?.kind === "network";
  shownTimer = setInterval(() => {
    if (!roots.has(rootId) || !browsing.has(rootId)) return clearInterval(shownTimer);
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    // ohne Zugriff: nicht alle paar Sekunden erneut anklopfen (erst beim nächsten Zeigen)
    if (denied.get(rootId)?.has(rel)) return;
    void scan(rootId, rel, 1);
  }, network ? 10_000 : 3_000);
}

/** Ordner wird nicht mehr gezeigt (Ansicht verlassen) */
export function stopWatchingShown() {
  clearInterval(shownTimer);
  shownTimer = undefined;
}

/**
 * Einträge aus dem Index (Suchtreffer, Auswahl in großen Ordnern) als Knoten in den Zustand holen, samt Elternordnern.
 * Liefert je `rel` die Knoten-ID.
 */
export async function materialize(rootId: ID, items: IndexItem[]): Promise<Map<string, ID>> {
  const out = new Map<string, ID>();
  if (!files || !roots.has(rootId) || !items.length) return out;
  // Treffer unter einem Einhängepunkt gehören der inneren Ablage (Index sucht in der Unternehmensablage)
  if (hasMounts(rootId)) {
    const split = await (await import("./filesync-places")).materializeSplit(rootId, items, materialize, (id) => roots.has(id));
    if (split) return split;
  }
  // Elternordner, die noch fehlen, mit ihren Daten aus dem Index
  const parents = new Set<string>();
  for (const it of items) {
    const segs = it.rel.split("/");
    for (let i = 1; i < segs.length; i += 1) parents.add(segs.slice(0, i).join("/"));
  }
  const stats = new Map<string, IndexItem>();
  // nur Elternordner, die noch nicht im Zustand stehen, in einem Aufruf nachschlagen
  const byId = new Map(getState().files.map((f) => [f.id, f] as const));
  const pathOf = (f: FileNode): string => {
    const parent = f.parentId ? byId.get(f.parentId) : undefined;
    return parent ? `${pathOf(parent)}/${f.name}` : f.name;
  };
  const have = new Set([...byId.values()].filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt).map((f) => pathOf(f).toLowerCase()));
  const missingParents = [...parents].filter((rel) => !have.has(rel.toLowerCase()));
  if (missingParents.length && files.index) {
    // still: Index nicht bereit: Rückfall auf den Zustand
    const found = await files.index.stats(rootId, missingParents).catch(() => []);
    found.forEach((st, i) => st && stats.set(missingParents[i]!, st));
  }
  for (const it of items) stats.set(it.rel, it);
  const known = getKnown();
  applyExternal((d) => {
    const kids = new Map<string, FileNode>();
    for (const f of d.files) if (f.rootId === rootId && !f.trashedAt) kids.set(`${f.parentId ?? ""}/${f.name.toLowerCase()}`, f);
    let changed = false;
    const ensure = (rel: string): ID | null => {
      const segs = rel.split("/");
      let parent: ID | null = null;
      for (let i = 0; i < segs.length; i += 1) {
        const name = segs[i]!;
        const sub = segs.slice(0, i + 1).join("/");
        const hit = kids.get(`${parent ?? ""}/${name.toLowerCase()}`);
        if (hit) {
          parent = hit.id;
          continue;
        }
        const st = stats.get(sub);
        const id = uid("f");
        const at = new Date(st?.mtimeMs || Date.now()).toISOString();
        const kind = st?.kind ?? (i < segs.length - 1 ? "folder" : "file");
        const node: FileNode = { id, rootId, parentId: parent, name, kind, createdAt: at, modifiedAt: at, modifiedBy: d.me };
        if (kind === "file") {
          node.mime = mimeFor(name);
          node.size = st?.size ?? 0;
          node.content = { type: "blob", key: localKey(id, st?.size ?? 0, st?.mtimeMs ?? 0) };
        }
        if (st?.cloud) node.cloud = st.cloud;
        if (st?.hidden) node.hidden = true;
        d.files.push(node);
        kids.set(`${parent ?? ""}/${name.toLowerCase()}`, node);
        known.add(id);
        changed = true;
        parent = id;
      }
      return parent;
    };
    for (const it of items) {
      const id = ensure(it.rel);
      if (id) out.set(it.rel, id);
    }
    return changed;
  });
  setKnown(known);
  return out;
}

// ---------------------------------------------------------------- Start

let started = false;

/**
 * Sync-Ordner (OneDrive) beim Start nicht lesbar: sie stehen auf der Schutzliste der Plattenvorgänge (nie löschen) –
 * also nicht still leer lassen, sondern nach 30 s erneut lesen (Rust und die Lösch-Bremse prüfen zusätzlich)
 */
function syncRootsLater(error: unknown, tries = 1) {
  appLog("warn", "ablage", `Sync-Ordner nicht lesbar (Versuch ${tries}): ${ohnePfade(String(error))}`); // i18n-ignore (Protokoll)
  if (tries > 10) return;
  planen(() => void files?.syncRoots().then((r) => void (syncPaths = r.map((x) => x.path)), (e: unknown) => syncRootsLater(e, tries + 1)), 30_000);
}

/** Startet den Abgleich (einmal, nach dem Laden des Zustands). Ohne lokale Ordner (Web, mobil) passiert nichts. */
export async function startFileSync(): Promise<void> {
  if (started || !platform.files) return;
  started = true;
  files = platform.files;
  // Hinweise zu Ablage-Ordnern („Ordner fehlt“) ohne Verzug: bis 0.1.78 lud das erste lokale Anlegen das Modul vorab
  void import("./hinweis-melden");
  setBlobSource((key) => (key.startsWith("local:") ? readLocal(key) : undefined));
  // Papierkorb-Index: ohne ihn kennt „Wiederherstellen“ nur, was diese Sitzung gelöscht hat – kein Datenverlust
  const [index, rawAtStart, scoping] = await Promise.all([files.trashIndex().catch(() => ({})), files.syncRoots().catch((error: unknown) => (syncRootsLater(error), [] as SyncRoot[])), import("./sync-scopes")]);
  trashed = new Map(Object.entries(index));
  syncPaths = rawAtStart.map((x) => x.path);
  // Welchen Ordner der Bibliothek bildet jeder Sync-Eintrag ab? Je Gerät aufgelöst, vor dem ersten Einlesen – sonst
  // zeigten Projektordner bei Unterordner-Sync bzw. Verknüpfung ins Leere (Rückmeldung 24.11.2026). Bei jedem Start neu:
  // falsche alte Einträge ersetzt `ensureDevice`.
  const dirStates = files.syncDirStates?.bind(files);
  let raw = rawAtStart;
  let syncs = await scoping.scopeRoots(raw, getState(), dirStates).catch(() => raw);
  applyExternal((d) => ensureDevice(d, platform.info, syncs));
  scopedSyncs = syncs;
  scopesReady = true;
  // frühere Sync-Orte merken (#346, Prüfung „verwaiste Ordner“); leer = nicht lesbar, kein Wechsel
  if (syncs.length) merkeSyncOrte(syncs);
  // selbst gewählte Ordner im früheren Sync-Ordner folgen dem neuen Eintrag (#355; App startet nach dem Umhängen)
  alteZuordnungenLoesen(raw.length ? syncs : []);
  const ways = {
    open: (url: string) => void openAppLink(url),
    choose: async () => {
      const path = await pickFolder(scoping.chooseTitle());
      if (path) applyExternal((d) => scoping.chooseMainFolder(d, platform.info.deviceId, path));
    },
  };
  scoping.reportMainFolder(getState(), platform.info.deviceId, ways);
  const misplaced = () => void scoping.findMisplaced(syncs, getState(), dirStates).then((list) => scoping.reportMisplaced(list.filter((m) => !!baseFor(m.wrong)), { reveal: (path) => void files!.reveal(path).catch((e) => toast(userError(e, "open"))), move: (l) => void moveMisplaced(l).then(misplaced) }), () => undefined);
  misplaced();
  // Neue Belege (erster Abgleich liest Projektordner, Hauptablage gewählt): neu zuordnen, ruhig nach einer Pause
  let rescope: Timer | undefined;
  /** seit dem letzten Neu-Zuordnen gelesene Sync-Einträge, je Lesen einer (#396) */
  let gelesen: SyncRoot[][] = [];
  const reScope = (eintraege?: SyncRoot[]) => {
    // Neue Sync-Einträge kommen nach 2 s dran, andere Änderungen schieben das nicht hinaus. Bis 0.1.100 kannte berg:work
    // einen Ort nicht, der vorher wieder wechselte, und eine Wahl darin blieb am alten Ordner hängen (#396)
    if (eintraege) gelesen.push(eintraege);
    else if (rescope && gelesen.length) return;
    abbrechen(rescope);
    rescope = planen(() => {
      rescope = undefined;
      const neu = gelesen;
      gelesen = [];
      for (const orte of neu) if (orte.length) merkeSyncOrte(orte);
      void scoping.scopeRoots(raw, getState(), dirStates).then((next) => {
        const anders = JSON.stringify(next) !== JSON.stringify(syncs);
        if (anders) {
          syncs = next;
          scopedSyncs = next;
          applyExternal((d) => ensureDevice(d, platform.info, syncs));
        }
        // auch wenn am Ende wieder derselbe Eintrag steht: die Wahl kann im Ort dazwischen liegen
        if (anders || neu.length) {
          if (next.length) merkeSyncOrte(next);
          alteZuordnungenLoesen(raw.length ? next : []);
        }
        scoping.reportMainFolder(getState(), platform.info.deviceId, ways);
        misplaced();
      });
    }, 2000);
  };
  // Sync-Einträge: Stand beim Start ins Protokoll, danach im Takt vergleichen (#333)
  const stand = scoping.syncEntriesStand(raw, getState());
  // i18n-ignore (Protokoll, ohne Pfade)
  appLog("info", "ablage", `Sync-Einträge: ${stand.text}`);
  syncEntries = {
    stand,
    changed: (next) => {
      raw = next;
      reScope(next);
    },
  };
  planSyncEntries();
  onStateChange((prev, next, source) => {
    // Neuer Zustand (Demo gestartet, angemeldet) oder anderer Benutzer: dieses Gerät (wieder) eintragen
    if (source === "reset" || (source !== "external" && next.me !== prev.me)) queueMicrotask(() => applyExternal((d) => ensureDevice(d, platform.info, syncs)));
    if (next.setup !== prev.setup || next.fileRoots !== prev.fileRoots || next.devices !== prev.devices) reScope();
    onChange(prev, next, source);
    afterSync(prev, next);
  });
  anmelden = attachWhenIdle(rootsChanged(getState()));
  // „Dieser PC“: Laufwerke einstecken/abziehen (nachgeladen, nicht im Startpfad)
  void import("./drives").then((m) => m.startDrives());
  await files.onChange((changes) => {
    if (changes.length) recheckMissingSoon();
    // je Wurzel einmal: Ordner im Zustand nach Pfad
    const folders = new Map<ID, Map<string, ID>>();
    const folderAt = (rootId: ID, rel: string) => {
      let map = folders.get(rootId);
      if (!map) {
        const s = getState();
        const byId = new Map(s.files.map((f) => [f.id, f] as const));
        const path = (f: FileNode): string => {
          const parent = f.parentId ? byId.get(f.parentId) : undefined;
          return parent ? `${path(parent)}/${f.name}` : f.name;
        };
        map = new Map(s.files.filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt).map((f) => [path(f), f.id] as const));
        folders.set(rootId, map);
      }
      return map.get(rel);
    };
    for (const c of changes) {
      if (!roots.has(c.rootId)) continue;
      // im Bereich einer inneren Ablage: die bekommt dieselbe Änderung selbst gemeldet
      const mount = mountUnder(c.rootId, c.rel ?? "");
      if (mount && roots.has(mount.inner)) continue;
      if (c.rel === null) {
        rescanListed(c.rootId);
        continue;
      }
      // nur Ordner, die im Zustand stehen (die anderen kennt der Index)
      const folder = c.rel ? folderAt(c.rootId, c.rel) : undefined;
      if (c.rel && !folder) continue;
      if (folder) listedOf(c.rootId).add(folder);
      void scan(c.rootId, c.rel, 1);
    }
  });
}

/**
 * Sync-Ordner des OneDrive-Clients mit dem Ordner der Bibliothek, den jeder abbildet (Unterordner-Sync, Verknüpfung;
 * platform/sync-scopes.ts). Vor der Zuordnung bzw. ohne Dateiabgleich: die Liste des Clients wie gelesen.
 */
export async function syncRootsHere(): Promise<SyncRoot[]> {
  if (scopedSyncs) return scopedSyncs;
  // still: Einrichtung/Suche: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  return (await platform.files?.syncRoots().catch(() => [])) ?? [];
}

// ---------------------------------------------------------------- Ablagen prüfen (#334, platform/ablage-zustand.ts)

/** Sync-Einträge dieses Geräts mit Ordner in der Bibliothek; null = noch nicht zugeordnet bzw. kein Abgleich */
export const syncEintraegeHier = (): SyncRoot[] | null => (files && scopesReady ? scopedSyncs : null);

/** Oberste Ebenen lokal (Tiefe 2); null = Ordner fehlt bzw. keine lokale Ablage */
export async function kopfLokal(rootId: ID): Promise<ScanEntry[] | null> {
  const path = roots.get(rootId);
  if (!files || !path) return null;
  return files.scan(path, null, 2).catch(() => null);
}

/** Gibt es diesen Ordner (in einem Sync-Ordner)? null = nicht prüfbar (ältere Hülle) */
export async function ordnerDa(path: string): Promise<boolean | null> {
  if (!files?.syncDirStates) return null;
  const [state] = await files.syncDirStates([path]).catch(() => [undefined]);
  return state === undefined ? null : state > 0;
}

/** Ablagen neu zuordnen („online lesen“ an/aus, Ordner neu zugeordnet): Rust bekommt die neue Liste, Neues wird eingelesen */
export function wurzelnNeu(): void {
  if (!files) return;
  for (const id of rootsChanged(getState())) attach(id);
}

/** Verdacht „Inhalte fehlen“ (#334): Vergleich lokal ↔ online anstoßen, nachgeladen, gedrosselt */
function verdacht(rootId: ID, anlass: string) {
  void import("./ablage-zustand").then((m) => m.verdacht(rootId, anlass), () => undefined);
}

/** Für Tests: lebende Knoten einer Wurzel, die zuletzt auf der Platte lagen */
export function knownLive(rootId: ID): ID[] {
  const known = getKnown();
  return liveIds(getState(), rootId).filter((id) => known.has(id));
}

/** Ordner eines Pfads (Windows- und Unix-Trenner): gleicher Ordner = Umbenennen */
function parentOf(path: string): string {
  return path.replace(/[\\/][^\\/]*[\\/]?$/, "");
}

// Für die Microsoft-Anbindung (graph/boot.ts über platform/filesync-here.ts): ab jetzt beantwortet der Abgleich die Fragen
registerHere({ onlineHere, syncedHere, plattenAnlage, localPathOf, opensLocally });
