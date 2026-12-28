// ZIP-Archive wie im Windows-Explorer: Inhalt lesen (ohne alles zu entpacken), wie einen Ordner durchblättern,
// ganz oder einzeln entpacken und Auswahl/Ordner komprimieren. Reine Funktionen über Bytes (fflate).

import { unzipSync, zipSync, type Zippable } from "fflate";
import type { ID, State } from "./types";
import { splitName, uniqueName } from "./files";
import { archiveFolder } from "../i18n";

export interface ZipEntry {
  /** Pfad im Archiv mit „/“, Ordner enden auf „/“ */
  path: string;
  name: string;
  folder: boolean;
  /** entpackte Größe */
  size: number;
  /** gepackte Größe */
  packed: number;
}

const clean = (p: string) => p.replace(/\\/g, "/").replace(/^\/+/, "");
/** Systemmüll aus macOS/Windows-Archiven nicht anzeigen */
const junk = (p: string) => p.startsWith("__MACOSX/") || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(p);
/** Pfade, die aus dem Ziel ausbrechen würden („../“), nie übernehmen */
const unsafe = (p: string) => p.split("/").some((part) => part === "..");

/** Inhaltsverzeichnis des Archivs; fehlende Zwischenordner werden ergänzt */
export function zipListing(bytes: Uint8Array): ZipEntry[] {
  const out = new Map<string, ZipEntry>();
  unzipSync(bytes, {
    filter: (f) => {
      const path = clean(f.name);
      if (!path || junk(path) || unsafe(path)) return false;
      const folder = path.endsWith("/");
      const name = path.replace(/\/$/, "").split("/").pop()!;
      out.set(path, { path, name, folder, size: folder ? 0 : f.originalSize, packed: folder ? 0 : f.size });
      return false;
    },
  });
  for (const e of [...out.values()]) {
    const parts = e.path.replace(/\/$/, "").split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const dir = `${parts.slice(0, i).join("/")}/`;
      if (!out.has(dir)) out.set(dir, { path: dir, name: parts[i - 1]!, folder: true, size: 0, packed: 0 });
    }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path, "de", { numeric: true }));
}

/** Direkte Kinder eines Ordners im Archiv (`dir` = "" für die oberste Ebene, sonst mit „/“ am Ende) */
export function zipChildren(entries: ZipEntry[], dir: string): ZipEntry[] {
  return entries.filter((e) => {
    if (!e.path.startsWith(dir) || e.path === dir) return false;
    const rest = e.path.slice(dir.length).replace(/\/$/, "");
    return !rest.includes("/");
  });
}

/** Größe und Anzahl unter einem Ordner (oder dem ganzen Archiv) */
export function zipStats(entries: ZipEntry[], dir = ""): { files: number; folders: number; size: number; packed: number } {
  const inside = entries.filter((e) => e.path.startsWith(dir) && e.path !== dir);
  const files = inside.filter((e) => !e.folder);
  return { files: files.length, folders: inside.length - files.length, size: files.reduce((s, e) => s + e.size, 0), packed: files.reduce((s, e) => s + e.packed, 0) };
}

/**
 * Entpacken: alle Einträge oder nur die unter `paths` (Dateien bzw. Ordner mit „/“). `strip` entfernt einen
 * gemeinsamen Ordnerpräfix (Einzeldatei aus einem Unterordner landet direkt im Ziel).
 */
export function zipExtract(bytes: Uint8Array, paths?: string[], strip = ""): { path: string; data: Uint8Array }[] {
  const want = (p: string) => !paths || paths.some((x) => (x.endsWith("/") ? p.startsWith(x) : p === x));
  const files = unzipSync(bytes, {
    filter: (f) => {
      const p = clean(f.name);
      return !!p && !p.endsWith("/") && !junk(p) && !unsafe(p) && want(p);
    },
  });
  const out: { path: string; data: Uint8Array }[] = [];
  for (const [name, data] of Object.entries(files)) {
    const p = clean(name);
    out.push({ path: strip && p.startsWith(strip) ? p.slice(strip.length) : p, data });
  }
  // leere Ordner erhalten
  for (const e of zipListing(bytes)) {
    if (!e.folder || !want(e.path)) continue;
    const p = strip && e.path.startsWith(strip) ? e.path.slice(strip.length) : e.path;
    if (p && !out.some((o) => o.path.startsWith(p))) out.push({ path: p, data: new Uint8Array() });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Archiv aus Pfad → Bytes (Ordner als „…/“ mit leerem Inhalt) */
export function zipBuild(files: { path: string; data: Uint8Array }[]): Uint8Array {
  const z: Zippable = {};
  for (const f of files) z[f.path] = f.path.endsWith("/") ? new Uint8Array() : [f.data, { level: 6 }];
  return zipSync(z);
}

/** Name des neuen Archivs: ein Element → dessen Name (Dateien ohne Endung), mehrere → Name des Ordners, sonst „Archiv“ */
export function zipNameFor(s: State, rootId: ID, parentId: ID | null, items: { name: string; folder: boolean }[], folderName: string | null): string {
  const one = items.length === 1 ? items[0]! : null;
  const base = one ? (one.folder ? one.name : splitName(one.name)[0] || one.name) : folderName || archiveFolder();
  return uniqueName(s, rootId, parentId, `${base}.zip`);
}

/** Ordnername fürs Entpacken nach „Name\“: ZIP-Name ohne Endung, eindeutig im Ziel */
export function extractFolderName(s: State, rootId: ID, parentId: ID | null, zipName: string): string {
  return uniqueName(s, rootId, parentId, splitName(zipName)[0] || zipName, { folder: true });
}

/** Hat das Archiv genau einen obersten Ordner? Dann entpackt „Hier entpacken“ nicht zusätzlich verschachtelt */
export function singleTopFolder(entries: ZipEntry[]): string | null {
  const tops = zipChildren(entries, "");
  return tops.length === 1 && tops[0]!.folder ? tops[0]!.path : null;
}
