// Hochladen: Dateiauswahl, Ordnerauswahl, Drag&Drop vom Betriebssystem (auch ganze Ordner) und Einfügen.
// Inhalte landen in IndexedDB (Text bis 1 MB direkt als bearbeitbarer Text).

import type { FileContent, FileNode, ID, State } from "../../domain/types";
import { resolveTarget, rootById, rootLabel, childrenOf, createFile, createFolder, isTextLike, mimeFor, trashNodes, type Resolution, type Target } from "../../domain/files";
import { allowDelete } from "../../domain/delete-guard";
import { recordVersion } from "../../domain/files-share";
import { getState, mutate } from "../../store/store";
import { t } from "../../i18n";
import { storedContent } from "../../domain/stored-content";
import type { Incoming } from "./incoming";
import type { ImportRun } from "./upload-progress";
import { nameKurz } from "../../platform/applog";

/** Ohne Eintrag in den Aktivitäten (Aufrufer ohne Fortschritt) */
const NO_RUN: ImportRun = { canceled: false, read() {}, async created() {}, stop() {} };

export { fromDataTransfer, fromFileList, type Incoming } from "./incoming";

/** Inhalte vorbereiten (asynchron), bevor der Zustand in einem Schritt geändert wird */
export interface Prepared {
  path: string;
  name: string;
  size: number;
  mime: string;
  modified: string;
  content: FileContent;
}

export async function prepare(incoming: Incoming[]): Promise<Prepared[]> {
  const { prepared, failed } = await prepareSome(incoming);
  if (failed.length) throw failed[0]!.error;
  return prepared;
}

/**
 * Wie `prepare`, aber eine nicht lesbare Datei hält die anderen nicht auf: Chromium meldet „NotFoundError“ für einen
 * per Strg V eingefügten Ordner (kommt als leere „Datei“), für eine inzwischen verschobene/gelöschte Datei und für zu
 * lange Pfade (Rückmeldung 24.11.2026: „Hochladen fehlgeschlagen – unerwarteter Fehler … NotFoundError“).
 */
export async function prepareSome(incoming: Incoming[], run: ImportRun = NO_RUN): Promise<{ prepared: Prepared[]; failed: { path: string; error: unknown }[] }> {
  const out: Prepared[] = [];
  const failed: { path: string; error: unknown }[] = [];
  // Ordner, in dem ein unlesbares Teil liegt, wird trotzdem angelegt (Wache 00:40: „Ordner anlegen und nicht lesbar
  // melden, so ist es gewollt“) – sonst fehlte ein Ordner, in dem nur Unlesbares lag
  const dirs = new Set<string>();
  const parentOf = (path: string) => {
    const segs = path.replace(/\/$/, "").split("/");
    if (segs.length < 2) return;
    const dir = `${segs.slice(0, -1).join("/")}/`;
    if (dirs.has(dir)) return;
    dirs.add(dir);
    out.push({ path: dir, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });
  };
  const fail = (path: string, error: unknown) => {
    failed.push({ path, error });
    parentOf(path);
  };
  for (const { path, file, error } of incoming) {
    // „Abbrechen“ in den Aktivitäten (#296): nichts mehr einlesen, nichts wird angelegt
    if (run.canceled) break;
    // schon beim Einsammeln unlesbar (incoming.ts, #303): beim Namen melden, der Rest kommt an
    if (error) {
      fail(path, error);
      continue;
    }
    if (path.endsWith("/")) {
      out.push({ path, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });
      continue;
    }
    const mime = file.type || mimeFor(file.name);
    const modified = new Date(file.lastModified || Date.now()).toISOString();
    try {
      // als Text nur verlustfrei (UTF-8 ohne BOM); windows-1252, UTF-16, BOM bleiben Byte für Byte
      const content = await storedContent(file, isTextLike(file.name, file.type));
      out.push({ path, name: file.name, size: file.size, mime, modified, content });
    } catch (error) {
      fail(path, error);
    }
    run.read(file.size);
  }
  return { prepared: out, failed };
}

/** Oberste Namen der Lieferung (für die Kollisionsprüfung) */
export function topNames(prepared: Prepared[]): string[] {
  return [...new Set(prepared.map((p) => p.path.split("/")[0]!).filter(Boolean))];
}

/**
 * Gleichnamiges im Ziel, nach dem gefragt wird: Dateien, auch in gleichnamigen Ordnern, die zusammengeführt werden (wie
 * der Explorer und domain/files `findConflicts`, Rückmeldung 26.11.2026: einen Ordner mit vorhandenem Namen beim
 * Hineinziehen zusammenführen, nicht umbenennen oder ersetzen). Datei trifft Ordner bleibt eine Kollision.
 * `paths` relativ, Ordner mit „/“ am Ende.
 */
export function uploadClashes(s: State, paths: string[], target0: Target): string[] {
  const target = resolveTarget(s, target0);
  const out = new Set<string>();
  for (const path of paths) {
    const segs = path.split("/").filter(Boolean);
    const dir = path.endsWith("/");
    let parentId = target.parentId;
    for (let i = 0; i < segs.length; i += 1) {
      const hit = childrenOf(s, target.rootId, parentId).find((e) => e.name.toLowerCase() === segs[i]!.toLowerCase());
      if (!hit) break;
      const asFolder = i < segs.length - 1 || dir;
      if (asFolder && hit.kind === "folder") {
        parentId = hit.id;
        continue;
      }
      out.add(segs[i]!);
      break;
    }
  }
  return [...out];
}

/**
 * Vorbereitete Inhalte anlegen; liefert die obersten Knoten. Gleichnamige Ordner werden auf jeder Ebene zusammengeführt;
 * die Entscheidung gilt für gleichnamige Dateien (`uploadClashes`): replace = neue Version derselben Datei (wie
 * SharePoint/OneDrive), keep-both = „(2)“, skip = auslassen.
 */
export function importPrepared(s: State, prepared: Prepared[], target0: Target, resolution: Resolution, made?: Map<ID, { top: ID; size: number }>): ID[] {
  // Projektordner in der Unternehmensablage: in die Projektablage (domain/mounts.ts)
  const target = resolveTarget(s, target0);
  const named = (parentId: ID | null, name: string) => childrenOf(s, target.rootId, parentId).find((e) => e.name.toLowerCase() === name.toLowerCase());
  /** an etwas Gleichnamigem vorbeigeführt, das kein Ordner ist („Ersetzen“ hat der Nutzer gewählt, domain/delete-guard) */
  const replaceOther = (hit: FileNode) => {
    allowDelete([hit.id]);
    trashNodes(s, [hit.id]);
  };
  /** Ordner je relativem Pfad; false = ausgelassen */
  const folders = new Map<string, ID | null | false>();
  const tops = new Set<ID>();
  const folderFor = (dir: string): ID | null | false => {
    if (!dir) return target.parentId;
    const known = folders.get(dir);
    if (known !== undefined) return known;
    const idx = dir.lastIndexOf("/");
    const parentId = folderFor(idx < 0 ? "" : dir.slice(0, idx));
    const name = idx < 0 ? dir : dir.slice(idx + 1);
    let id: ID | false = false;
    if (parentId !== false) {
      const hit = named(parentId, name);
      if (hit?.kind === "folder") id = hit.id;
      else if (!hit || resolution !== "skip") {
        if (hit && resolution === "replace") replaceOther(hit);
        id = createFolder(s, target.rootId, parentId, name).id;
      }
    }
    folders.set(dir, id);
    if (idx < 0 && id) tops.add(id);
    return id;
  };
  /** Oberstes Element (Zeile im Ziel) eines Pfads – für den Fortschritt an der Zeile (#296) */
  const topOf = (path: string, own: ID) => {
    const first = path.split("/")[0]!;
    return path.includes("/") ? (folders.get(first) || own) : own;
  };
  for (const p of prepared) {
    const dir = p.path.includes("/") ? p.path.slice(0, p.path.lastIndexOf("/")) : "";
    const parentId = folderFor(dir.replace(/\/$/, ""));
    if (parentId === false || !p.name) continue;
    const hit = named(parentId, p.name);
    if (hit && resolution === "skip") continue;
    if (hit && resolution === "replace") {
      if (hit.kind === "file") {
        recordVersion(hit);
        Object.assign(hit, { content: p.content, size: p.size, mime: p.mime, modifiedAt: new Date().toISOString(), modifiedBy: s.me });
        if (!dir) tops.add(hit.id);
        made?.set(hit.id, { top: topOf(p.path, hit.id), size: p.size });
        continue;
      }
      replaceOther(hit);
    }
    const node: FileNode = createFile(s, { rootId: target.rootId, parentId, name: p.name, content: p.content, size: p.size, mime: p.mime, modifiedAt: p.modified });
    if (!dir) tops.add(node.id);
    made?.set(node.id, { top: topOf(p.path, node.id), size: p.size });
  }
  return [...tops];
}

/**
 * Hochladen in einem Schritt (z. B. Ablegen auf ein Projekt in der Seitenleiste): Inhalte vorbereiten und über
 * dieselben Dateifunktionen anlegen wie im Dateien-Reiter – die Desktop-App spiegelt das in echte Dateien.
 */
export async function importIncoming(incoming: Incoming[], target: Target, resolution: Resolution, label?: string, after?: (d: State, tops: ID[]) => void): Promise<{ tops: ID[]; count: number }> {
  const run = await startImportFor(incoming, target);
  const { prepared, failed } = await prepareSome(incoming, run);
  if (run.canceled) {
    run.stop();
    return { tops: [], count: 0 };
  }
  // wie im Dateien-Reiter (#303): Unlesbares (z. B. Pfad über 260 Zeichen) beim Namen melden, den Rest anlegen
  // genau eine Meldung je Vorgang (Wache 00:40): nichts anzulegen → nur der Fehler in den Aktivitäten mit dem Namen;
  // sonst nur der Hinweis „nicht lesbar: …“, das Lesbare wird angelegt
  if (failed.length) {
    if (!somethingToCreate(prepared)) {
      run.stop(new Error(t("files.notReadable", { names: unreadableNames(failed) })));
      return { tops: [], count: 0 };
    }
    await meldeUnlesbar(failed);
  }
  const count = prepared.filter((p) => p.name).length;
  let tops: ID[] = [];
  const made = new Map<ID, { top: ID; size: number }>();
  mutate(label ?? (count === 1 ? t("files.uploaded") : t("files.filesUploaded2", { count })), (d) => {
    tops = importPrepared(d, prepared, target, resolution, made);
    // im selben Schritt (z. B. „zuerst in Microsoft 365“ für Aufgaben, #308), bevor die Platte davon erfährt
    after?.(d, tops);
  });
  void finishImport(run, made, target);
  return { tops, count };
}

/** Namen nicht lesbarer Teile (höchstens drei, dann „…“) */
export function unreadableNames(failed: { path: string }[]): string {
  return failed.map((x) => x.path.replace(/\/$/, "").split("/").pop() || x.path).slice(0, 3).join(", ") + (failed.length > 3 ? " …" : "");
}

/** Gibt es nach dem Einlesen etwas anzulegen (Datei oder Ordner)? */
export const somethingToCreate = (prepared: Prepared[]) => prepared.some((p) => p.name || p.path.endsWith("/"));

let uploadSeq = 0;
/** Schlüssel des Hinweises: je Vorgang ein eigener Eintrag (#305; gleicher Schlüssel zählte zu „(2)“ zusammen) */
export function uploadKey(): string {
  uploadSeq += 1;
  return `dateien:upload:${uploadSeq}`;
}

/** Nicht lesbare Teile eines Ablegens als Hinweis mit Namen */
export async function meldeUnlesbar(failed: { path: string; error: unknown }[]): Promise<void> {
  const names = unreadableNames(failed);
  const { meldeFehler } = await import("../../platform/hinweis-melden");
  meldeFehler(failed[0]!.error, { key: uploadKey(), bereich: "dateien", was: t("files.uploadFailed"), warum: t("files.notReadable", { names }), protokollWarum: t("files.notReadable", { names: failed.map((f) => nameKurz(f.path.split(/[\\/]/).pop() ?? "")).join(", ") }), wer: "du", laut: true });
}

/**
 * Eintrag in den Aktivitäten für Hineingezogenes (#296, features/files/upload-progress.ts). Ziel mit Namen wie im
 * Explorer-Dialog „Nach „Ordner“ kopieren“; geschrieben wird auf die Platte, wenn die Ablage hier einen Ordner hat.
 */
export async function startImportFor(incoming: Incoming[], target0: Target, targetName?: string): Promise<ImportRun> {
  const { startImport } = await import("./upload-progress");
  const s = getState();
  const target = resolveTarget(s, target0);
  const name = targetName ?? (target.parentId ? s.files.find((f) => f.id === target.parentId)?.name : undefined) ?? rootLabel(s, rootById(s, target.rootId));
  const { hasLocalFiles } = await import("../../platform/filesync");
  return startImport(incoming.filter((i) => !i.path.endsWith("/")).map((i) => i.file.size), name, hasLocalFiles(target.rootId));
}

/** Nach dem Anlegen: warten, bis der Dateiabgleich alles geschrieben hat (bzw. gleich fertig ohne Platte) */
export async function finishImport(run: ImportRun, made: Map<ID, { top: ID; size: number }>, target0: Target): Promise<void> {
  const { hasLocalFiles, settled } = await import("../../platform/filesync");
  const rootId = resolveTarget(getState(), target0).rootId;
  await run.created(made, hasLocalFiles(rootId), settled);
}
