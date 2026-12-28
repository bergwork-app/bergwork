// Quelle einer Vorschau: dieselbe Darstellung für Dateien der Ablage, Mail-Anhänge, Teams-Anlagen, Einträge in
// Archiven und Anhänge in .msg/.eml (verschachtelt). Die Vorschau liest nur – sie legt nie Inhalte im Zustand ab
// (Kodierungsregel, domain/stored-content.ts).

import type { Attachment, FileContent, FileNode } from "../../domain/types";
import { getBlob } from "../../domain/blobs";
import { getState } from "../../store/store";
import { rootById } from "../../domain/files";
import { fileWebUrl } from "../../domain/m365";
import { platform } from "../../platform";
import { localPathOf } from "../../platform/filesync-here";

export type PreviewOrigin = "file" | "attachment" | "chat" | "archive" | "nested";

export interface PreviewSource {
  /** Schlüssel für Zwischenspeicher: Inhalt + Stand (ändert sich mit jeder neuen Fassung) */
  key: string;
  name: string;
  mime?: string;
  size?: number;
  origin: PreviewOrigin;
  /** ganze Datei; null = nicht verfügbar (offline, gelöscht, nur online ohne Erlaubnis) */
  bytes(): Promise<Uint8Array | null>;
  /** Ausschnitt (große lokale Dateien: Anfang/Ende, Kopf); fehlt = nur `bytes` */
  range?(offset: number, length: number): Promise<Uint8Array | null>;
  /** Pfad auf diesem Gerät – Rust liest große Dateien (Punktwolken, DWG) direkt von der Platte */
  localPath?: string | null;
  /** OneDrive „nur online“: nie automatisch lesen (das lädt herunter) – nur Microsoft-Bild bzw. kleine Teile über Graph */
  onlineOnly?: boolean;
  /** OneDrive-Platzhalter auf der Platte (Inhalt nur online): Lesen lässt OneDrive die Datei holen – nur auf Wunsch (#366) */
  cloudPath?: string | null;
  /** Adresse in Microsoft 365 (für `/shares`: Vorschaubild, Microsoft-Ansicht, Inhalt ohne Herunterladen) */
  webUrl?: string | null;
  /** Datei der Ablage (Öffnen mit, Herunterladen, Vorschaubild aus Graph über die Ablage) */
  node?: FileNode;
  /** Begleitdatei gleichen Namens im selben Ordner (Shape: .dbf/.prj/.cpg) */
  sibling?(ext: string): Promise<Uint8Array | null>;
}

const bytesOf = async (blob: Blob | undefined | null) => (blob ? new Uint8Array(await blob.arrayBuffer()) : null);

function contentBytes(content: FileContent | undefined): Promise<Uint8Array | null> {
  // still: Vorschau: ohne Bytes zeigt sie „nicht verfügbar“
  if (content?.type === "blob") return getBlob(content.key).then(bytesOf).catch(() => null);
  if (content?.type === "text") return Promise.resolve(new TextEncoder().encode(content.text));
  return Promise.resolve(null);
}

/** Datei der Ablage (auch Desktop: lokal im Sync-Ordner, `local:`-Schlüssel) */
export function nodeSource(node: FileNode): PreviewSource {
  const c = node.content;
  const path = platform.caps.localFiles ? localPathOf(node) : null;
  const files = platform.files;
  const placeholder = node.cloud === "online";
  // nur online: OneDrive-Platzhalter bzw. Datei aus Microsoft 365 ohne Inhalt auf diesem Gerät (Ablage ohne lokalen
  // Ordner, #366) – nie automatisch lesen
  const online = placeholder || !c;
  let webUrl: string | null = null;
  const s = getState();
  const root = rootById(s, node.rootId);
  if (node.graph?.webUrl) webUrl = node.graph.webUrl;
  else if (root) webUrl = fileWebUrl(s, root, node);
  return {
    key: `${c?.type === "blob" ? c.key : node.id}@${node.graph?.etag ?? `${node.modifiedAt}:${node.size ?? 0}`}`,
    name: node.name,
    mime: node.mime,
    size: node.size,
    origin: node.id.startsWith("@") ? "archive" : "file",
    bytes: () => (online ? Promise.resolve(null) : contentBytes(c)),
    // still: Vorschau: ohne Bytes zeigt sie „nicht verfügbar“
    range: path && files?.readRange && !online ? (offset, length) => files.readRange!(path, offset, length).catch(() => null) : undefined,
    localPath: online ? null : path,
    onlineOnly: online,
    // auch ohne laufenden Abgleich in diesem Fenster (Projektfenster): der Pfad, den der Abgleich kennt
    cloudPath: placeholder ? path ?? localPathOf(node) : null,
    webUrl,
    node,
    sibling: (ext) => {
      const base = node.name.replace(/\.[^.]+$/, "").toLowerCase();
      const sib = getState().files.find((f) => f.parentId === node.parentId && f.rootId === node.rootId && !f.trashedAt && f.cloud !== "online" && f.name.toLowerCase() === `${base}.${ext}`);
      return sib ? contentBytes(sib.content) : Promise.resolve(null);
    },
  };
}

/** Anhang einer Mail bzw. Anlage einer Teams-Nachricht (Inhalt schon geladen oder `content`) */
export function attachmentSource(att: Attachment, content: FileContent | undefined, origin: "attachment" | "chat" = "attachment"): PreviewSource {
  const share = att.graph?.extra?.share && att.graph.webUrl ? att.graph.webUrl : null;
  return {
    key: `${content?.type === "blob" ? content.key : att.id}@${att.size}`,
    name: att.name,
    mime: att.mime,
    size: att.size || undefined,
    origin,
    bytes: () => contentBytes(content),
    webUrl: share,
  };
}

/** Bytes im Speicher (Anhang in einer .msg/.eml, Eintrag eines Archivs) */
export function bytesSource(name: string, data: Uint8Array, opts: { mime?: string; parentKey?: string } = {}): PreviewSource {
  return {
    key: `${opts.parentKey ?? "mem"}/${name}@${data.length}`,
    name,
    mime: opts.mime,
    size: data.length,
    origin: "nested",
    bytes: () => Promise.resolve(data),
    range: (offset, length) => Promise.resolve(data.subarray(offset, offset + length)),
  };
}

/** Datei auf der Platte ohne Knoten in der Ablage (Zwischenkopie einer Datei von einem tragbaren Gerät, #263) */
export function localFileSource(path: string, name: string, opts: { size?: number; mime?: string; key: string }): PreviewSource {
  const read = platform.files?.readRange;
  return {
    key: opts.key,
    name,
    mime: opts.mime,
    size: opts.size,
    origin: "file",
    // still: Vorschau: ohne Bytes zeigt sie „nicht verfügbar“
    bytes: () => (read ? read(path, 0, opts.size ?? 64 * 1024 * 1024).catch(() => null) : Promise.resolve(null)),
    // still: Vorschau: ohne Bytes zeigt sie „nicht verfügbar“
    range: read ? (offset, length) => read(path, offset, length).catch(() => null) : undefined,
    localPath: path,
  };
}

/** Anfang der Datei (Erkennen am Inhalt, eingebettete Bilder im Kopf) ohne alles zu lesen, wo es geht */
export async function headOf(src: PreviewSource, length: number): Promise<Uint8Array | null> {
  if (src.range) return src.range(0, length);
  const all = await src.bytes();
  return all ? all.subarray(0, length) : null;
}
