// Text in Dateien lesen und schreiben, ohne die Kodierung zu verändern. Konfigurationsdateien unter Windows sind oft
// UTF-8 mit BOM, UTF-16 (LE) oder Windows-1252; ein Programm, das seine Datei so erwartet, darf sie nach einer
// Automation nicht plötzlich als UTF-8 bekommen. Lesen erkennt die Kodierung, Schreiben nimmt dieselbe wieder.

import type { TextFormat } from "./stored-content";

export const TEXT_ENCODINGS = ["utf-8", "utf-16le", "utf-16be", "windows-1252"] as const;
export type TextEncodingName = (typeof TEXT_ENCODINGS)[number];

export interface DecodedText {
  text: string;
  encoding: TextEncodingName;
  /** Datei begann mit einer Byte-Reihenfolge-Marke (BOM) */
  bom: boolean;
}

function bomOf(bytes: Uint8Array): { encoding: TextEncodingName; length: number } | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: "utf-8", length: 3 };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: "utf-16le", length: 2 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: "utf-16be", length: 2 };
  return null;
}

/** Bytes → Text. Ohne Vorgabe: BOM, sonst UTF-8, wenn gültig, sonst Windows-1252. */
export function decodeText(bytes: Uint8Array, encoding?: TextEncodingName): DecodedText {
  const bom = bomOf(bytes);
  const enc = encoding ?? bom?.encoding;
  const body = bom && (!encoding || encoding === bom.encoding) ? bytes.subarray(bom.length) : bytes;
  if (enc) return { text: new TextDecoder(enc).decode(body), encoding: enc, bom: !!bom && enc === bom.encoding };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding: "utf-8", bom: false };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(body), encoding: "windows-1252", bom: false };
  }
}

let cp1252: Map<number, number> | null = null;

/** Text → Bytes in der gewünschten Kodierung (Zeichen, die Windows-1252 nicht kennt, werden „?“) */
export function encodeText(text: string, encoding: TextEncodingName = "utf-8", bom = false): Uint8Array {
  let body: Uint8Array;
  if (encoding === "utf-8") body = new TextEncoder().encode(text);
  else if (encoding === "utf-16le" || encoding === "utf-16be") {
    body = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      const [a, b] = encoding === "utf-16le" ? [c & 0xff, c >> 8] : [c >> 8, c & 0xff];
      body[i * 2] = a;
      body[i * 2 + 1] = b;
    }
  } else {
    if (!cp1252) {
      cp1252 = new Map();
      const all = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, i) => i));
      for (let i = 0; i < 256; i++) cp1252.set(all.charCodeAt(i), i);
    }
    const chars = Array.from(text);
    body = new Uint8Array(chars.length);
    chars.forEach((ch, i) => (body[i] = cp1252!.get(ch.charCodeAt(0)) ?? 0x3f));
  }
  if (!bom) return body;
  const mark = encoding === "utf-8" ? [0xef, 0xbb, 0xbf] : encoding === "utf-16le" ? [0xff, 0xfe] : encoding === "utf-16be" ? [0xfe, 0xff] : [];
  const out = new Uint8Array(mark.length + body.length);
  out.set(mark);
  out.set(body, mark.length);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- bewusst bearbeiten (Editor, Vorschau, Import)
// Lesen erkennt Kodierung, BOM und Zeilenenden; Zurückschreiben nimmt alle drei wieder. Unverändert gespeichert wird nie
// über diesen Weg – nur, was der Nutzer im Editor geändert hat (docs/KODIERUNG.md). Nachgeladen, nicht im Startpfad.

/** Zeilenenden wie in der Ursprungsdatei (Textfelder normalisieren CRLF zu LF) */
export const withLineEnds = (text: string, crlf: boolean) => (crlf ? text.replace(/\r?\n/g, "\r\n") : text);

export interface EditableText {
  text: string;
  format: TextFormat;
}

/** Bytes → bearbeitbarer Text samt Format (BOM, sonst UTF-8 wenn gültig, sonst Windows-1252) */
export function readEditable(bytes: Uint8Array): EditableText {
  const { text, encoding, bom } = decodeText(bytes);
  return { text, format: { encoding, bom, crlf: text.includes("\r\n") } };
}

/** Bearbeiteter Text → Bytes im ursprünglichen Format */
export function editedBytes(text: string, format: TextFormat): Uint8Array {
  return encodeText(withLineEnds(text, format.crlf), format.encoding, format.bom);
}

/** Nur lesen (Vorschau, vCard/iCalendar-Import): Text mit erkannter Kodierung statt `blob.text()` (immer UTF-8) */
export async function blobText(blob: Blob): Promise<string> {
  return readEditable(new Uint8Array(await blob.arrayBuffer())).text;
}
