// Prüfung „Doppelte und verwaiste Ordner“ (#346, Notiz `lokal-zuerst-345.md` 4.4). Nur zeigen, nichts automatisch
// löschen; jede Aktion auf Klick.
//  - Doppelt in Microsoft 365: Geschwister, deren Name sich nur durch ein angehängtes „-<Gerät>“ (OneDrive-Client,
//    „Ordner-PCNAME“) bzw. „ (n)“ unterscheidet. Aus dem vorhandenen Bestand (Zustand: Ordner der Ablagen,
//    Projektordner der Hauptablage), ohne Anfrage und ohne Vollscan (#327/#332).
//  - Nur auf diesem PC, nicht synchronisiert: Ordner der Ablagen an früheren Sync-Orten dieses Geräts
//    (platform/fruehere-orte.ts), die der OneDrive-Client nicht mehr führt – die verwaisten Ordner vom 17.12.2026.
// Ohne geteilte Datei; Pfade bleiben auf dem Gerät, das Protokoll nennt nur Anzahlen.

import type { FileNode, FileRoot, ID, State } from "../domain/types";
import { localPathIn } from "../domain/sync-scope";
import { innerhalb } from "./ablage-sicher";
import { appLog } from "./applog";
import type { FilesApi, ScanEntry, SyncRoot } from "./types";
import type { SyncOrt } from "./fruehere-orte";

/** „doppelt in Microsoft 365“ bzw. „nur auf diesem PC, nicht synchronisiert“ */
// i18n-ignore (Zustandscodes, Texte in i18n/ordner-pruefung.ts)
export type PruefZustand = "doppelt" | "verwaist";
/** Woran das Doppel erkannt wurde: angehängter Gerätename bzw. Nummer */
// i18n-ignore (Zustandscodes)
export type DoppelArt = "gerät" | "nummer";

export interface PruefFund {
  /** stabil je Fund (Liste, Aktionen) */
  id: string;
  zustand: PruefZustand;
  art?: DoppelArt;
  ablageId: ID;
  /** Name des Doppels bzw. des verwaisten Ordners */
  name: string;
  /** Doppel: der Ordner ohne Anhang (Ziel beim Zusammenführen) */
  original?: { name: string; knotenId: ID | null; ablageId: ID };
  /** Doppel: Knoten im Zustand (`null` = Projektordner selbst, Ablage `ablageId`) */
  knotenId?: ID | null;
  /** Ort auf diesem PC (verwaist; Doppel, wenn die Ablage hier lokal ist) */
  pfad?: string;
  webUrl?: string;
  /** verwaist: Einträge (bis Tiefe 3), die es am jetzigen Ort der Ablage nicht gibt */
  eintraege?: number;
}

export interface PruefErgebnis {
  at: number;
  funde: PruefFund[];
  doppelt: { geraet: number; nummer: number };
  verwaist: number;
}

// ---------------------------------------------------------------- Doppelte (rein, ohne Platte und Netz)

/** Windows-Rechnername (NetBIOS: bis 15 Zeichen, Großbuchstaben, Ziffern, Bindestrich) */
const RECHNERNAME = /^[A-Z0-9][A-Z0-9-]{0,14}$/;
// nur „ (n)“: „Name 2“ ist meist ein eigenes Projekt (Bauabschnitt 2), kein Doppel
const NUMMER = /^(.*?) \((\d{1,3})\)$/;

/** Gerätenamen der Kollegen (`.bergwork/personen.json`) und dieses Kontos */
export function geraeteNamen(s: State): string[] {
  const out = new Set<string>();
  for (const d of s.devices ?? []) if (d.name) out.add(d.name.toLowerCase());
  for (const p of Object.values(s.graph?.personen?.people ?? {})) for (const d of Object.values(p.devices ?? {})) if (d.name) out.add(d.name.toLowerCase());
  return [...out];
}

/**
 * Ist `name` ein Doppel von `orig` (gleicher Name plus Anhang)? Gerät: „orig-PCNAME“ (bekannter Gerätename oder
 * Rechnername in Großbuchstaben); Nummer: „orig (2)“
 */
export function doppelArt(name: string, orig: string, geraete: readonly string[]): DoppelArt | null {
  if (name.length <= orig.length || name.slice(0, orig.length).toLowerCase() !== orig.toLowerCase()) return null;
  const rest = name.slice(orig.length);
  if (rest.startsWith("-")) {
    const geraet = rest.slice(1);
    // i18n-ignore (Zustandscode)
    if (geraete.includes(geraet.toLowerCase()) || RECHNERNAME.test(geraet)) return "gerät";
  }
  const m = NUMMER.exec(name);
  if (m && m[1]!.toLowerCase() === orig.toLowerCase()) return "nummer";
  return null;
}

interface Geschwister {
  ablageId: ID;
  name: string;
  knotenId: ID | null;
  webUrl?: string;
}

function paare(gruppe: Geschwister[], geraete: readonly string[], out: PruefFund[]) {
  if (gruppe.length < 2) return;
  for (const g of gruppe) {
    // engstes Original: der längste Name, von dem g ein Doppel ist („A-PC1“ zu „A“, nicht zu einem kürzeren)
    let best: { o: Geschwister; art: DoppelArt } | null = null;
    for (const o of gruppe) {
      if (o === g) continue;
      const art = doppelArt(g.name, o.name, geraete);
      if (art && (!best || o.name.length > best.o.name.length)) best = { o, art };
    }
    if (!best) continue;
    out.push({
      id: `doppelt:${g.ablageId}:${g.knotenId ?? "wurzel"}`,
      zustand: "doppelt",
      art: best.art,
      ablageId: g.ablageId,
      name: g.name,
      knotenId: g.knotenId,
      original: { name: best.o.name, knotenId: best.o.knotenId, ablageId: best.o.ablageId },
      ...(g.webUrl ? { webUrl: g.webUrl } : {}),
    });
  }
}

/** Ablage in Microsoft 365 (nicht Netzlaufwerk, Laufwerk, verbundener Ordner) */
const inM365 = (r: FileRoot | undefined) => !!r?.storage && r.storage.kind !== "network" && !!r.storage.url && !r.drive && !r.extra;

/** Doppelte Ordner aus dem Zustand: Ordner je Elternordner, Projektordner je Ordner der Hauptablage */
export function findeDoppelte(s: State, geraete: readonly string[] = geraeteNamen(s)): PruefFund[] {
  const out: PruefFund[] = [];
  const roots = new Map(s.fileRoots.map((r) => [r.id, r] as const));
  // Ordner in den Ablagen
  const gruppen = new Map<string, Geschwister[]>();
  for (const f of s.files) {
    if (f.kind !== "folder" || f.trashedAt || !inM365(roots.get(f.rootId))) continue;
    const key = `${f.rootId}|${f.parentId ?? ""}`;
    const list = gruppen.get(key) ?? [];
    list.push({ ablageId: f.rootId, name: f.name, knotenId: f.id, webUrl: f.graph?.webUrl });
    gruppen.set(key, list);
  }
  for (const g of gruppen.values()) paare(g, geraete, out);
  // Projektordner nebeneinander (Hauptablage bzw. derselbe Ordner einer Bibliothek)
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  const ordner = new Map<string, Geschwister[]>();
  for (const r of s.fileRoots) {
    if (r.kind !== "project" || r.linked || !inM365(r) || (r.projectId && archived.has(r.projectId))) continue;
    const segs = r.storage!.path.split("/").filter(Boolean);
    const name = segs.pop();
    if (!name) continue;
    const key = `${r.storage!.url.toLowerCase()}|${segs.join("/").toLowerCase()}`;
    const list = ordner.get(key) ?? [];
    const p = r.projectId ? s.projects.find((x) => x.id === r.projectId) : undefined;
    list.push({ ablageId: r.id, name, knotenId: null, webUrl: p?.graph?.webUrl ?? r.graph?.webUrl });
    ordner.set(key, list);
  }
  for (const g of ordner.values()) paare(g, geraete, out);
  return out;
}

// ---------------------------------------------------------------- Verwaiste Ordner (Platte, nur dieses Gerät)

export interface VerwaistUmgebung {
  /** Ordner einlesen (null = nicht da) */
  scan: FilesApi["scan"];
  sep: string;
  /** Sync-Einträge, die der OneDrive-Client jetzt führt */
  aktuell: readonly SyncRoot[];
  /** frühere Sync-Orte dieses Geräts */
  frueher: readonly SyncOrt[];
  /** lokaler Ordner jeder Ablage auf diesem Gerät (jetzt) */
  jetzt: ReadonlyMap<ID, string>;
  caseless: boolean;
}

/**
 * Ordner der Ablagen an früheren Sync-Orten, die heute in keinem Sync-Ordner liegen und noch auf der Platte stehen. Je
 * Ablage ein Blick auf genau ihren früheren Ort (eine Ebene), keine Suche über die Platte.
 */
/** So tief vergleicht die Prüfung alten und jetzigen Ort (Projektordner, Ordner je Mail, Datei) */
export const VERWAIST_TIEFE = 3;

async function lesen(env: VerwaistUmgebung, pfad: string): Promise<ScanEntry[] | null> {
  try {
    const list = await env.scan(pfad, null, VERWAIST_TIEFE);
    return list ? list.filter((e) => !e.rel.split("/").some((x) => x.startsWith("."))) : null;
  } catch {
    return null;
  }
}

export async function findeVerwaiste(s: State, env: VerwaistUmgebung): Promise<PruefFund[]> {
  const out: PruefFund[] = [];
  if (!env.frueher.length) return out;
  const gesehen = new Set<string>();
  const norm = (p: string) => (env.caseless ? p.toLowerCase() : p).replace(/[\\/]+$/, "");
  for (const r of s.fileRoots) {
    if (r.linked || !inM365(r)) continue;
    for (const o of env.frueher) {
      const pfad = localPathIn([{ url: o.url, localPath: o.localPath, ...(o.scope !== undefined ? { scope: o.scope } : {}) }], r.storage!, env.sep);
      if (!pfad || gesehen.has(norm(pfad))) continue;
      gesehen.add(norm(pfad));
      // heute synchronisiert (anderer Eintrag deckt den Ort) bzw. der jetzige Ordner der Ablage: nicht verwaist
      if (env.aktuell.some((a) => innerhalb(pfad, a.path, env.caseless))) continue;
      const jetzt = env.jetzt.get(r.id);
      if (jetzt && norm(jetzt) === norm(pfad)) continue;
      const alt = await lesen(env, pfad);
      if (!alt) continue;
      // nach „Synchronisierung beenden“ bleibt der ganze alte Ordner stehen (Microsoft): nur melden, was es am jetzigen
      // Ort der Ablage nicht gibt – das liegt nur auf diesem PC
      const da = jetzt ? await lesen(env, jetzt) : null;
      const dort = new Set((da ?? []).map((e) => e.rel.toLowerCase()));
      const nurHier = alt.filter((e) => !dort.has(e.rel.toLowerCase()));
      if (!nurHier.length) continue;
      const name = pfad.split(/[\\/]/).filter(Boolean).pop() ?? r.label;
      out.push({ id: `verwaist:${r.id}:${norm(pfad)}`, zustand: "verwaist", ablageId: r.id, name, pfad, eintraege: nurHier.length });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Ablauf, Protokoll

let letzte: PruefErgebnis | null = null;
const hoerer = new Set<() => void>();
export const letztePruefung = () => letzte;
export function onPruefung(l: () => void): () => void {
  hoerer.add(l);
  return () => void hoerer.delete(l);
}

/** Protokollzeile ohne Namen und Pfade */
export const pruefZeile = (e: Pick<PruefErgebnis, "doppelt" | "verwaist">) =>
  // i18n-ignore (Protokoll)
  `Prüfung: ${e.doppelt.geraet + e.doppelt.nummer} mögliche Doppel (${e.doppelt.geraet} Gerätename, ${e.doppelt.nummer} Nummer), ${e.verwaist} verwaiste Orte auf diesem Gerät`;

/** Prüfen (auf Klick in „Ablagen“): Bestand und frühere Orte dieses Geräts, ohne Anfrage an Microsoft 365 */
export async function pruefen(s: State, env: VerwaistUmgebung | null, now = Date.now()): Promise<PruefErgebnis> {
  const doppelt = findeDoppelte(s);
  const verwaist = env ? await findeVerwaiste(s, env) : [];
  // Ort auf diesem PC zu Doppeln in lokal geführten Ablagen
  const funde = [...verwaist, ...doppelt];
  const e: PruefErgebnis = { at: now, funde, doppelt: { geraet: doppelt.filter((f) => f.art === "gerät").length, nummer: doppelt.filter((f) => f.art === "nummer").length }, verwaist: verwaist.length };
  appLog(e.doppelt.geraet + e.doppelt.nummer + e.verwaist ? "warn" : "info", "ablage", pruefZeile(e));
  letzte = e;
  for (const l of [...hoerer]) l();
  return e;
}

// ---------------------------------------------------------------- Aktionen (nur auf Klick)

/** Kinder eines Doppels bzw. eines Projektordners (Wurzel) */
function kinder(s: State, ablageId: ID, knotenId: ID | null): FileNode[] {
  return s.files.filter((f) => f.rootId === ablageId && f.parentId === knotenId && !f.trashedAt);
}

/**
 * „Zusammenführen …“: den Inhalt des Doppels in das Original verschieben, über das vorhandene Zusammenführen
 * (domain/files.ts `transferNodes`, interne Notiz ordner-zusammenfuehren): gleichnamige Ordner werden
 * zusammengeführt, bei gleichnamigen Dateien fragt die Oberfläche (`konflikte`). Der geleerte Ordner bleibt stehen –
 * gelöscht wird nichts.
 */
export async function zusammenfuehren(fund: PruefFund, resolution?: "keep-both" | "replace" | "skip"): Promise<{ konflikte: string[] } | { verschoben: number; gesperrt?: true }> {
  if (fund.zustand !== "doppelt" || !fund.original || fund.knotenId === undefined) return { verschoben: 0 };
  const { getState, mutate } = await import("../store/store");
  const { findConflicts, transferNodes } = await import("../domain/files");
  const ziel = { rootId: fund.original.ablageId, parentId: fund.original.knotenId };
  const ids = () => kinder(getState(), fund.ablageId, fund.knotenId!).map((f) => f.id);
  // eine der beiden Seiten führt dieses Gerät online, die andere auf der Platte bzw. anderes Laufwerk: nichts halb verschieben
  if ((await import("./ablage-wechsel")).nurKopieren(getState(), ids(), ziel)) return { verschoben: 0, gesperrt: true };
  // lokal: Doppel, Ziel und gleichnamige Ordner vorher einlesen (sonst sähe die Rückfrage gleichnamige Dateien nicht)
  const sync = await import("./filesync");
  await sync.rescanFolder(fund.ablageId, fund.knotenId).catch(() => false);
  await sync.settled();
  await sync.listForTransfer(ids(), ziel).catch(() => undefined);
  const konflikte = [...new Set(findConflicts(getState(), ids(), ziel).map((c) => c.source.name))];
  if (konflikte.length && !resolution) return { konflikte };
  let n = 0;
  // i18n-ignore (Name des Schritts kommt aus der Oberfläche)
  mutate(fund.name, (d) => void (n = transferNodes(d, ids(), ziel, "move", resolution ?? "keep-both").length));
  // i18n-ignore (Protokoll)
  appLog("info", "ablage", `Prüfung: Doppel zusammengeführt, ${n} Einträge verschoben, Ordner bleibt`);
  return { verschoben: n };
}

/** „Im Browser öffnen“: Ordner in Microsoft 365 (Doppel) */
export async function imBrowser(fund: PruefFund): Promise<boolean> {
  if (!fund.webUrl) return false;
  const { openAppLink } = await import("./external-link");
  return openAppLink(fund.webUrl);
}

/** „Im Explorer zeigen“: verwaister Ordner bzw. Doppel in einer Ablage, die hier lokal liegt */
export async function imExplorer(fund: PruefFund): Promise<boolean> {
  const { platform } = await import("./index");
  const files = platform.files;
  if (!files) return false;
  let pfad = fund.pfad;
  if (!pfad && fund.zustand === "doppelt") {
    const sync = await import("./filesync");
    const { getState } = await import("../store/store");
    const node = fund.knotenId ? getState().files.find((f) => f.id === fund.knotenId) : undefined;
    pfad = (node ? sync.localPathOf(node) : sync.localRootMap().get(fund.ablageId)) ?? undefined;
  }
  if (!pfad) return false;
  await files.reveal(pfad);
  return true;
}

/** Höchstens so viel lädt „Verwaisten Ordner hochladen …“ auf einmal (Dateien, Bytes) */
export const HOCHLADEN_MAX = { dateien: 500, bytes: 500 * 1024 * 1024 };

/**
 * „Verwaisten Ordner hochladen …“: Dateien des verwaisten Ordners in den richtigen Ordner der Ablage, zuerst in Microsoft
 * 365 (`cloudFirst`, `onlineAbgelegt`: über den Pfad, Ordner mit `fail` + 409). Vorhandene Ordner werden genutzt,
 * gleichnamige Dateien bekommen „Name (2)“. Das Original auf der Platte bleibt unangetastet.
 */
export async function verwaistHochladen(fund: PruefFund): Promise<{ dateien: number; ausgelassen: number }> {
  if (fund.zustand !== "verwaist" || !fund.pfad) return { dateien: 0, ausgelassen: 0 };
  const { platform } = await import("./index");
  const files = platform.files;
  if (!files) return { dateien: 0, ausgelassen: 0 };
  const entries = (await files.scan(fund.pfad, null)) ?? [];
  const liste = entries.filter((e) => e.kind === "file" && !e.rel.split("/").some((x) => x.startsWith(".")));
  let bytes = 0;
  const nehmen = liste.filter((e) => (bytes += e.size) <= HOCHLADEN_MAX.bytes).slice(0, HOCHLADEN_MAX.dateien);
  const { putBlob } = await import("../domain/blobs");
  const { mimeFor } = await import("../domain/files");
  const { numberedFileName } = await import("./filesync");
  const sep = platform.info.sep || "/";
  const inhalte: { rel: string; key: string; size: number; mime: string; modified: string }[] = [];
  for (const e of nehmen) {
    const data = await files.read(`${fund.pfad.replace(/[\\/]+$/, "")}${sep}${e.rel.split("/").join(sep)}`);
    const name = e.rel.split("/").pop()!;
    const mime = mimeFor(name);
    inhalte.push({ rel: e.rel, key: await putBlob(new Blob([data as BlobPart], { type: mime })), size: data.length, mime, modified: new Date(e.mtimeMs || Date.now()).toISOString() });
  }
  const { mutate } = await import("../store/store");
  const { createFolder, createFile } = await import("../domain/files");
  let n = 0;
  // i18n-ignore (Name des Schritts kommt aus der Oberfläche)
  mutate(fund.name, (d) => {
    const ordner = new Map<string, ID | null>([["", null]]);
    const markiere = (id: ID) => Object.assign(d.files.find((f) => f.id === id)!, { cloudFirst: true, onlineAbgelegt: true });
    const ordnerVon = (rel: string): ID | null => {
      if (ordner.has(rel)) return ordner.get(rel)!;
      const cut = rel.lastIndexOf("/");
      const parent = ordnerVon(cut < 0 ? "" : rel.slice(0, cut));
      const name = rel.slice(cut + 1);
      const da = d.files.find((f) => f.rootId === fund.ablageId && f.parentId === parent && f.kind === "folder" && !f.trashedAt && f.name.toLowerCase() === name.toLowerCase());
      const id = da?.id ?? createFolder(d, fund.ablageId, parent, name).id;
      if (!da) markiere(id);
      ordner.set(rel, id);
      return id;
    };
    for (const x of inhalte) {
      const cut = x.rel.lastIndexOf("/");
      const parent = ordnerVon(cut < 0 ? "" : x.rel.slice(0, cut));
      const base = x.rel.slice(cut + 1);
      const belegt = (name: string) => d.files.some((f) => f.rootId === fund.ablageId && f.parentId === parent && !f.trashedAt && f.name.toLowerCase() === name.toLowerCase());
      let name = base;
      for (let i = 2; belegt(name) && i < 100; i += 1) name = numberedFileName(base, i);
      const f = createFile(d, { rootId: fund.ablageId, parentId: parent, name, content: { type: "blob", key: x.key }, size: x.size, mime: x.mime, modifiedAt: x.modified });
      markiere(f.id);
      n += 1;
    }
  });
  // i18n-ignore (Protokoll)
  appLog("info", "ablage", `Prüfung: verwaister Ordner hochgeladen, ${n} Dateien online abgelegt, ${liste.length - n} ausgelassen, Original bleibt`);
  return { dateien: n, ausgelassen: liste.length - n };
}

/** Umgebung des Desktops (Dateiabgleich gestartet); null = keine lokalen Ablagen (Web, Handy) */
export async function umgebungHier(): Promise<VerwaistUmgebung | null> {
  const { platform } = await import("./index");
  const files = platform.files;
  if (!files || platform.caps.mobile) return null;
  const sync = await import("./filesync");
  const aktuell = sync.syncEintraegeHier();
  if (!aktuell) return null;
  const { fruehereOrte } = await import("./fruehere-orte");
  const { getState } = await import("../store/store");
  const sep = platform.info.sep || "/";
  const caseless = sep === "\\" || platform.info.platform === "darwin";
  // dazu Einträge, die das Gerät noch kennt, der OneDrive-Client aber nicht mehr führt (andere Bibliotheken bleiben in
  // `Device.syncs`, #333/#334) – so auch Orte von vor dieser Fassung
  const geraet = getState().devices?.find((d) => d.id === platform.info.deviceId);
  const fuehrt = (p: string) => aktuell.some((a) => innerhalb(p, a.path, caseless));
  const alt = (geraet?.syncs ?? []).filter((x) => !x.manual && x.localPath && !fuehrt(x.localPath)).map((x) => ({ url: x.url, localPath: x.localPath, ...(x.scope !== undefined ? { scope: x.scope } : {}) }));
  return { scan: files.scan.bind(files), sep, aktuell, frueher: [...fruehereOrte(), ...alt], jetzt: sync.localRootMap(), caseless };
}
