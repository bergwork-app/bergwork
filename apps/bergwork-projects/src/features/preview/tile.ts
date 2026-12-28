// Kachelbilder der Dateiliste aus der Vorschau (Rest aus 0.1.17: „Kacheln nutzen die neuen Vorschauen noch nicht“).
// Nur die günstigen Stufen, nie die ganze Darstellung:
//  1. Vorschaubild in der Datei – DWG (Bildbereich) und Office/OpenDocument/iWork (Bild im ZIP) über wenige
//     Ausschnitte statt der ganzen Datei (Desktop: `readRange`); ohne Ausschnitt-Lesen nur bis TILE_READ_MAX.
//  2. Windows-Vorschaubild (installierte Handler im Hilfsprozess) für lokale Dateien unter Windows.
//  3. Microsoft-365-Vorschaubild nur für Dateien ohne lokalen Inhalt („nur online“, Web) – nie ein Herunterladen.
// Ergebnisse je Datei und Stand auf der Platte gemerkt (platform/diskcache, wie die Vorschau); „nichts“ wird nicht
// gemerkt. Geladen wird nur für gezeigte Kacheln (die Liste ist gefenstert), höchstens TILE_PARALLEL zugleich, und
// erst nach TILE_DELAY_MS – beim schnellen Scrollen startet nichts. Eigenes Modul, erst mit der ersten Kachel geladen.

import { inflateSync } from "fflate";
import type { FileNode } from "../../domain/types";
import { platform } from "../../platform";
import { onDisk } from "./cache";
import { dwgBmp, dwgImageEntries, dwgThumbnail, zipThumbnail, ZIP_THUMBS, type EmbeddedImage } from "./embedded";
import { extOfName } from "./formats";
import { graphThumbUrl } from "./graph";
import { nodeSource, type PreviewSource } from "./source";

/** Ohne Ausschnitt-Lesen (Web, Inhalt im Speicher) liest eine Kachel höchstens so viel */
export const TILE_READ_MAX = 16_000_000;
/** Größtes Bild in der Datei, das eine Kachel annimmt (Office legt 256 px ab, DWG wenige kB) */
export const TILE_IMAGE_MAX = 4_000_000;
/** Windows-Vorschaubild: Kantenlänge (Kachel ~180 px, doppelte Dichte) */
export const TILE_SHELL_SIZE = 384;
export const TILE_PARALLEL = 2;
export const TILE_DELAY_MS = 120;

/** Endungen mit Vorschaubild im ZIP (Office mit „Vorschaubild speichern“, PowerPoint immer, OpenDocument, iWork) */
const ZIP_EXT = new Set("docx docm dotx dotm xlsx xlsm xltx xltm pptx pptm ppsx ppsm potx potm odt ods odp odg ott ots otp pages numbers key".split(" "));

export type TileImage = { blob: Blob } | { url: string };
type Range = (offset: number, length: number) => Promise<Uint8Array | null>;

const u16 = (b: Uint8Array, p: number) => b[p]! | (b[p + 1]! << 8);
const u32 = (b: Uint8Array, p: number) => (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;

/** DWG-Vorschaubild über drei kleine Ausschnitte (Kopf, Bildbereich, Bild) – gleiches Ergebnis wie `dwgThumbnail` */
export async function dwgThumbByRange(read: Range): Promise<EmbeddedImage | null> {
  const head = await read(0, 0x20);
  if (!head || head.length < 0x20 || head[0] !== 0x41 || head[1] !== 0x43) return null;
  const seek = u32(head, 0x0d);
  if (!seek) return null;
  const top = await read(seek, 21);
  if (!top || top.length < 21) return null;
  const area = await read(seek, 21 + 9 * top[20]!);
  if (!area) return null;
  const entries = dwgImageEntries(area).filter((e) => e.size > 0 && e.size <= TILE_IMAGE_MAX);
  const pick = entries.find((e) => e.code === 6) ?? entries.find((e) => e.code === 2);
  if (!pick) return null;
  const data = await read(pick.start, pick.size);
  if (!data || data.length !== pick.size) return null;
  return pick.code === 6 ? { mime: "image/png", data, from: "dwg" } : dwgBmp(data);
}

/** Vorschaubild im ZIP über Ausschnitte: Verzeichnis am Ende, dann nur der eine Eintrag (gespeichert oder Deflate) */
export async function zipThumbByRange(read: Range, size: number): Promise<EmbeddedImage | null> {
  if (!(size > 22)) return null;
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await read(size - tailLen, tailLen);
  if (!tail) return null;
  let eocd = -1;
  for (let p = tail.length - 22; p >= 0; p -= 1) {
    if (tail[p] === 0x50 && tail[p + 1] === 0x4b && tail[p + 2] === 0x05 && tail[p + 3] === 0x06) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) return null;
  const cdSize = u32(tail, eocd + 12);
  const cdOffset = u32(tail, eocd + 16);
  // ZIP64 (0xFFFFFFFF) und unplausible Verzeichnisse: kein Kachelbild
  if (cdOffset === 0xffffffff || cdSize > 4_000_000 || cdOffset + cdSize > size) return null;
  const cd = await read(cdOffset, cdSize);
  if (!cd) return null;
  const found = new Map<string, { method: number; comp: number; plain: number; local: number }>();
  for (let p = 0; p + 46 <= cd.length && u32(cd, p) === 0x02014b50; ) {
    const nameLen = u16(cd, p + 28);
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen)); // kodierung-ok: nur mit ASCII-Namen der Vorschaubilder verglichen
    if (ZIP_THUMBS.some(([re]) => re.test(name))) found.set(name, { method: u16(cd, p + 10), comp: u32(cd, p + 20), plain: u32(cd, p + 24), local: u32(cd, p + 42) });
    p += 46 + nameLen + u16(cd, p + 30) + u16(cd, p + 32);
  }
  for (const [re, from] of ZIP_THUMBS) {
    const name = [...found.keys()].find((n) => re.test(n));
    const e = name ? found.get(name)! : null;
    if (!e || !e.comp || e.plain > TILE_IMAGE_MAX || e.comp > TILE_IMAGE_MAX || (e.method !== 0 && e.method !== 8)) continue;
    const local = await read(e.local, 30);
    if (!local || u32(local, 0) !== 0x04034b50) continue;
    const raw = await read(e.local + 30 + u16(local, 26) + u16(local, 28), e.comp);
    if (!raw || raw.length !== e.comp) continue;
    let data: Uint8Array;
    try {
      data = e.method === 0 ? raw : inflateSync(raw, { out: new Uint8Array(e.plain) });
    } catch {
      continue;
    }
    if (data.length) return { mime: /png$/i.test(name!) ? "image/png" : "image/jpeg", data, from };
  }
  return null;
}

/** Kann die Datei ein Vorschaubild enthalten, das sich günstig lesen lässt? */
function embeddable(src: PreviewSource): boolean {
  const ext = extOfName(src.name);
  if (src.onlineOnly || (ext !== "dwg" && !ZIP_EXT.has(ext))) return false;
  return !!(src.range && src.size) || (!!src.size && src.size <= TILE_READ_MAX);
}

/** Stufe 1: Vorschaubild in der Datei */
export async function embeddedTile(src: PreviewSource): Promise<EmbeddedImage | null> {
  if (!embeddable(src)) return null;
  const dwg = extOfName(src.name) === "dwg";
  if (src.range && src.size) return dwg ? dwgThumbByRange(src.range) : zipThumbByRange(src.range, src.size);
  const bytes = await src.bytes();
  if (!bytes) return null;
  return dwg ? dwgThumbnail(bytes) : zipThumbnail(bytes);
}

const asBlob = (img: EmbeddedImage | null) => (img && img.mime !== "image/tiff" && img.mime !== "image/x-rgba" ? new Blob([img.data as BlobPart], { type: img.mime }) : null);

/** Kachelbild einer Datei; null = keins (Symbol bleibt) */
export async function tileImage(node: FileNode, signal?: AbortSignal): Promise<TileImage | null> {
  if (node.kind !== "file" || node.trashedAt) return null;
  const src = nodeSource(node);
  const live = () => !signal?.aborted;
  if (embeddable(src)) {
    // still: Kachelbild: Rückfall auf das Symbol
    const embedded = await onDisk<Blob>("tile-embedded", src.key, async () => asBlob(await embeddedTile(src).catch(() => null)));
    if (embedded) return { blob: embedded };
  }
  const api = platform.files?.preview;
  if (live() && api && src.localPath && !src.onlineOnly && platform.info.platform === "win32") {
    const path = src.localPath;
    const shell = await onDisk<Blob>("tile-shell", src.key, async () => {
      // still: Kachelbild: Rückfall auf das Symbol
      const png = await api.shellImage(path, TILE_SHELL_SIZE).catch(() => null);
      return png ? new Blob([png as BlobPart], { type: "image/png" }) : null;
    });
    if (shell) return { blob: shell };
  }
  if (live() && src.webUrl && (src.onlineOnly || !src.localPath)) {
    const url = await graphThumbUrl(src);
    if (url) return { url };
  }
  return null;
}

// ---------------------------------------------------------------- Warteschlange

type Job = { node: FileNode; signal: AbortSignal; resolve: (v: TileImage | null) => void };
const waiting: Job[] = [];
let running = 0;

function pump() {
  while (running < TILE_PARALLEL && waiting.length) {
    // zuletzt angefragte zuerst: das ist, was gerade im Bild steht
    const job = waiting.pop()!;
    if (job.signal.aborted) {
      job.resolve(null);
      continue;
    }
    running += 1;
    tileImage(job.node, job.signal)
      // still: Kachelbild: Rückfall auf das Symbol
      .catch(() => null)
      .then((v) => job.resolve(job.signal.aborted ? null : v))
      .finally(() => {
        running -= 1;
        pump();
      });
  }
}

/** Kachelbild anfragen: startet nach TILE_DELAY_MS, wenn bis dahin nicht abgebrochen (weggescrollt) */
export function requestTile(node: FileNode, signal: AbortSignal): Promise<TileImage | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal.aborted) return resolve(null);
      waiting.push({ node, signal, resolve });
      pump();
    }, TILE_DELAY_MS);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      const i = waiting.findIndex((j) => j.signal === signal);
      if (i >= 0) waiting.splice(i, 1)[0]!.resolve(null);
      else resolve(null);
    });
  });
}

/** Nur für Tests */
export function tileQueueState() {
  return { running, waiting: waiting.length };
}
