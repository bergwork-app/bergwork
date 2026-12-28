// Format raten, wenn die Endung nichts sagt (#182, Rückmeldung 25.11.2026: .dat ist fast immer lesbarer Text oder XML
// und braucht dann eine Vorschau). Wie `file`/libmagic und Notepad++: zuerst Signaturen (PDF,
// Bilder, ZIP), dann binär oder Text; Text nach Inhalt – Messdaten (GSI, LandXML, JobXML, Koordinatenliste), Tabelle
// (gleich viele Trennzeichen je Zeile), sonst Text (XML/JSON hebt die Textansicht am Inhalt hervor). Das Geratene steht
// sichtbar in der Leiste und lässt sich umschalten (FilePreview.tsx). Nachgeladen nur bei unbekannter Endung.

import type { PreviewKind } from "./formats";
import { sniffSurvey } from "./formats";
import { looksLikeCoordList } from "./parse/survey";
import { decodeText } from "../../domain/text-encoding";

/** Bis zu so vielen Bytes vom Anfang reichen zum Raten */
export const GUESS_BYTES = 16 * 1024;

/** Geratene Darstellung, mögliche andere (Umschalter) und erkanntes Textformat (Formatname, nicht übersetzt) */
export type Guess = { kind: PreviewKind; options: PreviewKind[]; format?: "XML" | "JSON" };

const at = (b: Uint8Array, i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);

function binary(b: Uint8Array): boolean {
  if (at(b, 0, 0xff, 0xfe) || at(b, 0, 0xfe, 0xff)) return false;
  const n = Math.min(b.length, 4096);
  let bad = 0;
  for (let i = 0; i < n; i += 1) if (b[i]! < 9 || (b[i]! > 13 && b[i]! < 32 && b[i] !== 27)) bad += 1;
  return bad > n * 0.02;
}

/** Kodierung wie überall (BOM, UTF-8 streng, sonst Windows-1252) – domain/text-encoding.ts */
const decode = (b: Uint8Array): string => decodeText(b).text;

/** Gleich viele Trennzeichen (≥ 1) in fast allen der ersten Zeilen: Tabelle */
function delimited(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  if (text.length >= GUESS_BYTES - 1) lines.pop(); // letzte Zeile ist abgeschnitten
  if (lines.length < 3) return false;
  return [";", "\t", ",", "|"].some((sep) => {
    const counts = lines.map((l) => l.replace(/"[^"]*"/g, "").split(sep).length - 1);
    const first = counts[0]!;
    return first > 0 && counts.filter((c) => c === first).length >= lines.length * 0.9;
  });
}

/** Darstellung aus dem Anfang der Datei; null = binär ohne bekannte Signatur (Rückfallkette) */
export function guessKind(head: Uint8Array): Guess | null {
  if (!head.length) return null;
  if (at(head, 0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return { kind: "pdf", options: ["pdf"] };
  if (at(head, 0, 0x89, 0x50, 0x4e, 0x47) || at(head, 0, 0xff, 0xd8, 0xff) || at(head, 0, 0x47, 0x49, 0x46, 0x38)) return { kind: "image", options: ["image"] };
  if (at(head, 0, 0x49, 0x49, 0x2a, 0x00) || at(head, 0, 0x4d, 0x4d, 0x00, 0x2a)) return { kind: "tiff", options: ["tiff"] };
  if (at(head, 0, 0x50, 0x4b, 0x03, 0x04)) return { kind: "zip", options: ["zip"] };
  if (binary(head)) return null;
  const text = decode(head);
  const trimmed = text.replace(/^\uFEFF/, "").trimStart();
  const survey = sniffSurvey(text) || looksLikeCoordList(text);
  const table = delimited(text);
  const options: PreviewKind[] = ["text", ...(table ? (["csv"] as const) : []), ...(survey ? (["survey"] as const) : [])];
  const xml = /^<(\?xml|[a-z_][\w:.-]*[\s>/])/i.test(trimmed);
  const format = xml ? ("XML" as const) : /^[{[]/.test(trimmed) && (text.length >= GUESS_BYTES - 1 || /[}\]]\s*$/.test(trimmed)) ? ("JSON" as const) : undefined;
  const kind: PreviewKind = survey ? "survey" : table && !format ? "csv" : "text";
  return { kind, options, ...(format ? { format } : {}) };
}
