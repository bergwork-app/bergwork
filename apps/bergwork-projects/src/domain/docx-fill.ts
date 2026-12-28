// DOCX-Vorlagen füllen: f{}-Platzhalter (sprachneutral wie bei Mail-Vorlagen, domain/templates.ts) im Text von
// Hauptteil, Kopf-/Fußzeilen, Fuß- und Endnoten ersetzen. Word teilt Text beim Tippen, durch Rechtschreibprüfung oder
// Formatwechsel in viele Läufe (`<w:r><w:t>`); ein Platzhalter kann so über mehrere Läufe – und versehentlich über
// Absatzgrenzen – verteilt sein. Deshalb wird der Text aller `<w:t>` eines Teils zusammengesetzt, dort gesucht und
// der Wert in den Lauf geschrieben, in dem der Platzhalter beginnt; die übrigen Zeichen verschwinden aus den
// Folgeläufen (Formatierung des ersten Zeichens gilt). Reine Funktion über Bytes (fflate), wird nachgeladen.

import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

const PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
/** `<w:t>` mit Inhalt (nicht `<w:tab/>`, `<w:tbl>` …) */
const TEXT_EL = /<w:t(\s[^>]*)?>([^<]*)<\/w:t>/g;
/** f{…}, mit `\f{…}` als Literal; höchstens 200 Zeichen, damit ein verirrtes „f{“ nicht das halbe Dokument frisst */
const TOKEN = /(\\?)f\{([^{}]{0,200})\}/g;

const DOTX = "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

/** Wert eines Platzhalters; null = unbekannt bzw. leer (Platzhalter bleibt sichtbar stehen) */
export type TokenValue = (path: string) => string | null;

export interface FillResult {
  bytes: Uint8Array;
  /** gefundene Platzhalter (Rohtext ohne f{}), in Reihenfolge, ohne Doppelte */
  tokens: string[];
  /** nicht ersetzte Platzhalter */
  missing: string[];
}

const decode = (x: string) =>
  x.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    return String.fromCodePoint(k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });
const encode = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface Segment {
  /** Position des Inhalts im XML */
  start: number;
  end: number;
  attrs: string;
  text: string;
}

function segmentsOf(xml: string): Segment[] {
  const out: Segment[] = [];
  for (const m of xml.matchAll(TEXT_EL)) {
    const open = `<w:t${m[1] ?? ""}>`;
    const start = m.index! + open.length;
    out.push({ start, end: start + m[2]!.length, attrs: m[1] ?? "", text: decode(m[2]!) });
  }
  return out;
}

/** Platzhalter eines Teils (für Vorschau) */
function tokensOfXml(xml: string): string[] {
  const full = segmentsOf(xml).map((x) => x.text).join("");
  return [...full.matchAll(TOKEN)].filter((m) => !m[1]).map((m) => m[2]!.trim());
}

/** Text eines Teils mit ersetzten Platzhaltern */
export function fillXml(xml: string, value: TokenValue, seen: { tokens: Set<string>; missing: Set<string> }): string {
  const segs = segmentsOf(xml);
  if (!segs.length) return xml;
  const full = segs.map((x) => x.text).join("");
  if (!full.includes("f{")) return xml;
  // Zeichenposition → Segment
  const owner: number[] = [];
  segs.forEach((x, i) => {
    for (let k = 0; k < x.text.length; k++) owner.push(i);
  });
  const out = segs.map(() => "");
  let pos = 0;
  for (const m of full.matchAll(TOKEN)) {
    const at = m.index!;
    for (; pos < at; pos++) out[owner[pos]!] += full[pos]!;
    const path = m[2]!.trim();
    let text: string;
    if (m[1]) text = m[0].slice(1);
    else {
      seen.tokens.add(path);
      const v = value(path);
      if (v === null) seen.missing.add(path);
      text = v ?? m[0];
    }
    out[owner[at]!] += text;
    pos = at + m[0].length;
  }
  for (; pos < full.length; pos++) out[owner[pos]!] += full[pos]!;
  // von hinten ersetzen, damit die Positionen gültig bleiben
  let result = xml;
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i]!;
    if (out[i] === seg.text) continue;
    // Zeilenumbrüche im Wert (Anschrift) als Umbruch im selben Lauf
    const body = out[i]!.split("\n").map(encode).join(`</w:t><w:br/><w:t xml:space="preserve">`);
    const preserve = /xml:space=/.test(seg.attrs) ? seg.attrs : `${seg.attrs} xml:space="preserve"`;
    const openAt = seg.start - `<w:t${seg.attrs}>`.length;
    result = `${result.slice(0, openAt)}<w:t${preserve}>${body}${result.slice(seg.end)}`;
  }
  return result;
}

/** Platzhalter einer DOCX-/DOTX-Datei (Vorschau im Dialog) */
export function docxTokens(bytes: Uint8Array): string[] {
  const files = unzipSync(bytes, { filter: (f) => PARTS.test(f.name) });
  const out: string[] = [];
  // kodierung-ok: OOXML-Teile sind UTF-8; nur Platzhalter suchen
  for (const name of Object.keys(files).sort()) for (const t of tokensOfXml(strFromU8(files[name]!))) if (!out.includes(t)) out.push(t);
  return out;
}

/** Vorlage füllen; Dokumentvorlagen (.dotx) werden zu normalen Dokumenten (.docx) */
export function fillDocx(bytes: Uint8Array, value: TokenValue): FillResult {
  const files = unzipSync(bytes);
  const seen = { tokens: new Set<string>(), missing: new Set<string>() };
  const out: Zippable = {};
  for (const [name, data] of Object.entries(files)) {
    // kodierung-ok: neues Dokument aus einer Vorlage (OOXML-Teile UTF-8); die Vorlage selbst bleibt unverändert
    if (PARTS.test(name)) out[name] = strToU8(fillXml(strFromU8(data), value, seen));
    // kodierung-ok: Inhaltstypen des neuen Dokuments (UTF-8), Vorlage bleibt unverändert
    else if (name === "[Content_Types].xml") out[name] = strToU8(strFromU8(data).split(DOTX).join(DOCX));
    else out[name] = data;
  }
  return { bytes: zipSync(out), tokens: [...seen.tokens], missing: [...seen.missing] };
}

/** Einfache DOCX aus Absätzen (Beispielvorlagen, Tests); `runs` teilt Absätze absichtlich in mehrere Läufe */
export function buildDocx(paragraphs: (string | { runs: string[]; bold?: boolean })[]): Uint8Array {
  const run = (text: string, bold?: boolean) => `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${encode(text)}</w:t></w:r>`;
  const body = paragraphs
    .map((p) => (typeof p === "string" ? `<w:p>${run(p)}</w:p>` : `<w:p>${p.runs.map((r, i) => run(r, p.bold) + (i % 2 ? '<w:proofErr w:type="spellEnd"/>' : "")).join("")}</w:p>`))
    .join("");
  return zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${DOCX}"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  });
}

/** Klartext einer DOCX (Absätze mit Leerzeile getrennt) – für Tests und Vorschau */
export function docxText(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
  // kodierung-ok: nur lesen (Vorschau der Vorlage)
  const xml = strFromU8(files["word/document.xml"] ?? new Uint8Array());
  return xml
    .split(/<\/w:p>/)
    .map((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:br\/>/g)].map((m) => (m[0] === "<w:br/>" ? "\n" : decode(m[1]!))).join(""))
    .filter((p) => p.length)
    .join("\n");
}
