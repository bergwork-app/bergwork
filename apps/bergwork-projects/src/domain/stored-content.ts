// Die eine Stelle, an der Datei-Bytes zu einem Inhalt im Zustand werden (Hochladen, Ziehen aus Explorer/Mail, ZIP,
// Schnittstelle, Speichern im Editor). Bytes bleiben Bytes: als Text nur, wenn er sie verlustfrei wiedergibt
// (losslessText), sonst unverändert als Blob. Windows-Nachweis 21.11.2026 (EF BF BD statt Umlauten).
//
// Liegt im Startpfad (Hochladen), deshalb klein und ohne Kodierungstabellen: Erkennen/Zurückschreiben fremder
// Kodierungen steckt in text-encoding.ts und wird nur beim Bearbeiten nachgeladen. Ein Modul statt zwei (Startpfad-Budget:
// jeder Chunk kostet gzip-Überhang).

import type { FileContent } from "./types";
import { putBlob } from "./blobs";

// Grundregel (docs/KODIERUNG.md): `{ type: "text" }` im Zustand heißt immer „diese Bytes sind genau UTF-8 ohne BOM“ –
// Abgleich, Herunterladen und Microsoft 365 schreiben den Text als UTF-8 zurück. Alles andere bleibt Rohdaten.

/** Text nur, wenn er die Bytes verlustfrei wiedergibt – gültiges UTF-8 ohne BOM; sonst null (als Rohdaten speichern) */
export function losslessText(bytes: Uint8Array): string | null {
  const [a, b, c] = bytes;
  if ((a === 0xef && b === 0xbb && c === 0xbf) || (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Bis zu dieser Größe werden Textdateien im Zustand bearbeitbar gehalten bzw. in der Vorschau gelesen */
export const TEXT_MAX = 1_000_000;

/** Wie eine bearbeitete Textdatei zurückgeschrieben wird: ursprüngliche Kodierung, BOM und Zeilenenden */
export interface TextFormat {
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
  bom: boolean;
  /** Datei hatte Windows-Zeilenenden (CRLF); ein Textfeld liefert nach dem Bearbeiten nur LF */
  crlf: boolean;
}

/** Format eines Textinhalts aus dem Zustand (immer UTF-8 ohne BOM) */
export const plainFormat = (text: string): TextFormat => ({ encoding: "utf-8", bom: false, crlf: text.includes("\r\n") });


/**
 * Inhalt für Bytes aus `source`. `textLike`: Dateityp darf als bearbeitbarer Text im Zustand stehen (isTextLike).
 * Große oder nicht verlustfrei als UTF-8 lesbare Dateien landen als Blob – Byte für Byte.
 */
export async function storedContent(source: Blob, textLike: boolean): Promise<FileContent> {
  if (textLike && source.size <= TEXT_MAX) {
    const text = losslessText(new Uint8Array(await source.arrayBuffer()));
    if (text !== null) return { type: "text", text };
  }
  return { type: "blob", key: await putBlob(source) };
}

/** Dasselbe für Bytes im Speicher (ZIP-Einträge, Schnittstelle) */
export const storedBytes = (bytes: Uint8Array, textLike: boolean, mime = "") => storedContent(new Blob([bytes as BlobPart], mime ? { type: mime } : {}), textLike);
