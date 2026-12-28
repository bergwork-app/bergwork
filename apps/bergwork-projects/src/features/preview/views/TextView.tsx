// Text, Code, Konfiguration, Markdown und CSV – nur lesend (bearbeitbare Texte der Ablage zeigt weiter das Textfeld in
// files/Preview.tsx). Kodierung erkennen (UTF-8, UTF-16, Windows-1252); große Dateien: Anfang und Ende (Logs).
// Hervorhebung highlight.js (BSD-3, Sprachen einzeln nachgeladen), Markdown marked (MIT) + DOMPurify (Apache-2.0).
// CSV: Trennzeichen erkennen und anzeigen (; , Tab |); Koordinatenlisten zusätzlich als Punktskizze.

import { useMemo, useState } from "react";
import { nachladen } from "../../../ui/nachladen";
import { MapPin, PanelTop, Table2, Type } from "../../../ui/icons";
import { IconBtn, Segments } from "../../../ui/primitives";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { bytesSource } from "../source";
import { Loading, decodeText, useAsync, useFailOn } from "./common";
import { markdownHtml } from "../../../ui/markdown";
import "../../../i18n/vorschau";

/** Bis hierhin wird die Datei ganz gelesen, darüber Anfang + Ende */
const WHOLE = 4_000_000;
const HEAD = 512 * 1024;
const TAIL = 128 * 1024;
/** Hervorhebung nur bis zu dieser Länge (sonst wird es zäh) */
const HIGHLIGHT_MAX = 400_000;

interface Loaded {
  text: string;
  /** Mitte ausgelassen (Bytes) */
  skipped: number;
}

async function loadText(source: ViewProps["source"]): Promise<Loaded | null> {
  const size = source.size ?? 0;
  if (size > WHOLE && source.range) {
    const [head, tail] = await Promise.all([source.range(0, HEAD), source.range(size - TAIL, TAIL)]);
    if (!head || !tail) return null;
    const tailText = decodeText(tail);
    return { text: `${decodeText(head)}\n…\n${tailText.slice(tailText.indexOf("\n") + 1)}`, skipped: size - HEAD - TAIL };
  }
  const bytes = await source.bytes();
  if (!bytes) return null;
  if (bytes.length > WHOLE) {
    const tailText = decodeText(bytes.subarray(bytes.length - TAIL));
    return { text: `${decodeText(bytes.subarray(0, HEAD))}\n…\n${tailText.slice(tailText.indexOf("\n") + 1)}`, skipped: bytes.length - HEAD - TAIL };
  }
  if (looksBinary(bytes)) return null;
  return { text: decodeText(bytes), skipped: 0 };
}

/** Viele Nullbytes/Steuerzeichen am Anfang: keine Textdatei (z. B. .dat, .job binär) */
function looksBinary(b: Uint8Array): boolean {
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return false;
  const n = Math.min(b.length, 4096);
  let bad = 0;
  for (let i = 0; i < n; i += 1) if (b[i] === 0 || (b[i]! < 9 && b[i] !== 0)) bad += 1;
  return bad > n * 0.02;
}

export default function TextView({ source, kind, full, fail }: ViewProps) {
  const r = useAsync(source.key, () => loadText(source));
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const { text, skipped } = r.value;
  return (
    <div className={`pv-text${full ? " is-full" : ""}`} data-tip={skipped > 0 ? t("vorschau.textCut", { size: Math.round(skipped / 1024 / 1024) || 1 }) : undefined}>
      {kind === "markdown" ? <Markdown text={text} name={source.name} /> : kind === "csv" ? <Csv text={text} name={source.name} /> : <Code text={text} name={source.name} />}
    </div>
  );
}

/** Lesende Darstellung eines schon geladenen Texts (bearbeitbare Dateien der Ablage, files/Preview.tsx) */
export function TextRead({ text, name, kind }: { text: string; name: string; kind: "text" | "markdown" | "csv" }) {
  return kind === "markdown" ? <Markdown text={text} name={name} toggle={false} /> : kind === "csv" ? <Csv text={text} name={name} /> : <Code text={text} name={name} />;
}

// ---------------------------------------------------------------- Code

const LANG: Record<string, string> = {
  json: "json", jsonc: "json", json5: "json", geojson: "json", xml: "xml", xsd: "xml", xsl: "xml", xslt: "xml", html: "xml", htm: "xml", svg: "xml", gml: "xml", kml: "xml", gpx: "xml", landxml: "xml", jxl: "xml",
  yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini", properties: "properties", env: "bash", reg: "ini", css: "css", scss: "scss", less: "less",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript", py: "python", rb: "ruby", php: "php", java: "java", kt: "kotlin",
  cs: "csharp", c: "c", h: "c", cpp: "cpp", hpp: "cpp", rs: "rust", go: "go", swift: "swift", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", psm1: "powershell",
  bat: "dos", cmd: "dos", sql: "sql", r: "r", lua: "lua", pl: "perl", vb: "vbnet", vbs: "vbscript", tex: "latex", lsp: "lisp", scr: "plaintext", dockerfile: "dockerfile", makefile: "makefile",
};

const LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  json: () => import("highlight.js/lib/languages/json"), xml: () => import("highlight.js/lib/languages/xml"), yaml: () => import("highlight.js/lib/languages/yaml"),
  ini: () => import("highlight.js/lib/languages/ini"), properties: () => import("highlight.js/lib/languages/properties"), css: () => import("highlight.js/lib/languages/css"),
  scss: () => import("highlight.js/lib/languages/scss"), less: () => import("highlight.js/lib/languages/less"), javascript: () => import("highlight.js/lib/languages/javascript"),
  typescript: () => import("highlight.js/lib/languages/typescript"), python: () => import("highlight.js/lib/languages/python"), ruby: () => import("highlight.js/lib/languages/ruby"),
  php: () => import("highlight.js/lib/languages/php"), java: () => import("highlight.js/lib/languages/java"), kotlin: () => import("highlight.js/lib/languages/kotlin"),
  csharp: () => import("highlight.js/lib/languages/csharp"), c: () => import("highlight.js/lib/languages/c"), cpp: () => import("highlight.js/lib/languages/cpp"),
  rust: () => import("highlight.js/lib/languages/rust"), go: () => import("highlight.js/lib/languages/go"), swift: () => import("highlight.js/lib/languages/swift"),
  bash: () => import("highlight.js/lib/languages/bash"), powershell: () => import("highlight.js/lib/languages/powershell"), dos: () => import("highlight.js/lib/languages/dos"),
  sql: () => import("highlight.js/lib/languages/sql"), r: () => import("highlight.js/lib/languages/r"), lua: () => import("highlight.js/lib/languages/lua"),
  perl: () => import("highlight.js/lib/languages/perl"), vbnet: () => import("highlight.js/lib/languages/vbnet"), vbscript: () => import("highlight.js/lib/languages/vbscript"),
  latex: () => import("highlight.js/lib/languages/latex"), lisp: () => import("highlight.js/lib/languages/lisp"), dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  makefile: () => import("highlight.js/lib/languages/makefile"), markdown: () => import("highlight.js/lib/languages/markdown"),
};

/** HTML mit hervorgehobenem Code (highlight.js escaped den Text selbst); null = ohne Hervorhebung */
export async function highlight(text: string, name: string): Promise<string | null> {
  const ext = (name.includes(".") ? name.split(".").pop() : name)!.toLowerCase();
  const lang = LANG[ext] ?? (/^\s*[{[]/.test(text) ? "json" : /^\s*</.test(text) ? "xml" : null);
  if (!lang || lang === "plaintext" || text.length > HIGHLIGHT_MAX || !LOADERS[lang]) return null;
  const [{ default: hljs }, mod] = await Promise.all([import("highlight.js/lib/core"), LOADERS[lang]()]);
  if (!hljs.getLanguage(lang)) hljs.registerLanguage(lang, mod.default as never);
  return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
}

function Code({ text, name }: { text: string; name: string }) {
  const r = useAsync(`${name}:${text.length}:${text.slice(0, 64)}`, () => highlight(text, name));
  // highlight.js gibt nur <span class="hljs-…"> und escapten Text aus
  if (r.state === "ok" && r.value) return <pre className="pv-code hljs" dangerouslySetInnerHTML={{ __html: r.value }} />;
  return <pre className="pv-code">{text}</pre>;
}

// ---------------------------------------------------------------- Markdown

function Markdown({ text, name, toggle = true }: { text: string; name: string; toggle?: boolean }) {
  const [mode, setMode] = useState<"view" | "text">("view");
  const r = useAsync(`${name}:${text.length}:${text.slice(0, 64)}`, () => markdownHtml(text));
  return (
    <>
      {toggle && (
        <div className="fx-text-bar">
          <Segments label={t("common.display")} value={mode} onChange={setMode} options={[{ value: "view", label: t("vorschau.rendered") }, { value: "text", label: <Type size={14} />, tip: t("vorschau.source") }]} />
        </div>
      )}
      {mode === "text" ? <Code text={text} name="x.md" /> : r.state === "ok" ? <div className="pv-md" dangerouslySetInnerHTML={{ __html: r.value }} /> : <Loading />}
    </>
  );
}

// ---------------------------------------------------------------- CSV

const SEPARATORS = [";", ",", "\t", "|"] as const;

/** Trennzeichen: das in den ersten Zeilen am gleichmäßigsten vorkommende (außerhalb von Anführungszeichen) */
export function detectSeparator(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  let best: string = ";";
  let bestScore = -1;
  for (const sep of SEPARATORS) {
    const counts = lines.map((l) => l.replace(/"[^"]*"/g, "").split(sep).length - 1);
    const min = Math.min(...counts);
    const same = counts.filter((c) => c === counts[0]).length;
    const score = min > 0 ? min * 10 + same : 0;
    if (score > bestScore) (best = sep), (bestScore = score);
  }
  return best;
}

export function parseDelimited(text: string, sep: string, maxRows = 5000): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if ((cell || row.length) && rows.length < maxRows) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c !== ""));
}

/**
 * Ist die erste Zeile eine Kopfzeile? (#183, Rückmeldung 25.11.2026: in der CSV-Vorschau die erste Zeile nicht
 * ungeprüft als Kopfzeile nehmen – Messdaten haben oft keine). Wie Pythons `csv.Sniffer.has_header`: je Spalte die Art der Werte darunter
 * (Zahl bzw. gleich lange Kennung mit Ziffern) mit der ersten Zeile vergleichen; nur wenn die erste Zeile mehrheitlich abweicht. Leere
 * Spalten und reine Textspalten ohne Muster stimmen nicht ab – im Zweifel keine Kopfzeile.
 */
export function detectHeader(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const [head, ...rest] = rows;
  const sample = rest.slice(0, 50);
  const num = (c: string) => /^[-+]?(\d+([.,]\d*)?|[.,]\d+)([eE][-+]?\d+)?$/.test(c.trim().replace(/[\s']/g, ""));
  let votes = 0;
  let cols = 0;
  head!.forEach((h, i) => {
    const vals = sample.map((r) => r[i] ?? "").filter((c) => c.trim());
    if (!vals.length || !h.trim()) return;
    if (vals.every(num)) {
      cols += 1;
      votes += num(h) ? -1 : 1;
      return;
    }
    // gleich lange Kennungen mit Ziffern (Datum, Punktnummer „PT-001“); Namen gleicher Länge sind Zufall
    const len = vals[0]!.length;
    if (vals.length >= 2 && vals.every((v) => v.length === len && /\d/.test(v))) {
      cols += 1;
      votes += h.length === len ? -1 : 1;
    }
  });
  return cols > 0 && votes > 0;
}

/** Spaltenname wie in Excel ohne Kopfzeile: A, B, …, Z, AA … */
export const columnName = (i: number): string => (i >= 26 ? columnName(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

const SEP_LABEL: Record<string, string> = { ";": ";", ",": ",", "\t": "Tab", "|": "|" };
const VectorView = nachladen("vorschau-punkte", () => import("./VectorView"), { platzhalter: <Loading /> });

function Csv({ text, name }: { text: string; name: string }) {
  const detected = useMemo(() => detectSeparator(text), [text]);
  const [sep, setSep] = useState<string | null>(null);
  const use = sep ?? detected;
  const rows = useMemo(() => parseDelimited(text, use), [text, use]);
  const guessed = useMemo(() => detectHeader(rows), [rows]);
  const [headerSet, setHeader] = useState<boolean | null>(null);
  const header = headerSet ?? guessed;
  const width = useMemo(() => rows.reduce((n, r) => Math.max(n, r.length), 0), [rows]);
  const isCoords = useMemo(() => {
    const sample = rows.slice(0, 40);
    return sample.length >= 3 && sample.filter((r) => r.length >= 3 && r.slice(1, 3).every((c) => /^-?\d+([.,]\d+)?$/.test(c.trim()))).length >= sample.length * 0.8;
  }, [rows]);
  const [mode, setMode] = useState<"table" | "points">("table");
  const pointsSource = useMemo(() => (isCoords ? bytesSource(name.replace(/\.\w+$/, ".koo"), new TextEncoder().encode(rows.map((r) => r.join(";")).join("\n"))) : null), [isCoords, rows, name]);
  return (
    <>
      <div className="fx-text-bar">
        {pointsSource && (
          <Segments label={t("common.display")} value={mode} onChange={setMode} options={[{ value: "table", label: <Table2 size={14} />, tip: t("common.table") }, { value: "points", label: <MapPin size={14} />, tip: t("vorschau.pointSketch") }]} />
        )}
        <span className="app-spacer" />
        <IconBtn small label={t(guessed ? "vorschau.headerGuessed" : "vorschau.header")} icon={<PanelTop size={14} />} on={header} onClick={() => setHeader(!header)} />
        <Segments label={t("vorschau.separator")} value={use} onChange={setSep} options={SEPARATORS.map((s) => ({ value: s, label: SEP_LABEL[s]!, tip: s === detected ? t("vorschau.separatorTip") : t("vorschau.separator") }))} />
      </div>
      {mode === "points" && pointsSource ? (
        <VectorView source={pointsSource} kind="survey" fail={() => setMode("table")} />
      ) : (
        <div className="fx-csv pv-table-wrap">
          <table className="app-table">
            <thead>
              <tr>
                {header
                  ? (rows[0] ?? []).map((h, i) => <th key={i}>{h}</th>)
                  : Array.from({ length: width }, (_, i) => (
                      <th key={i} className="is-letter">
                        {columnName(i)}
                      </th>
                    ))}
              </tr>
            </thead>
            <tbody>
              {(header ? rows.slice(1) : rows).map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className={/^-?[\d.,]+$/.test(c) ? "app-num is-num" : undefined}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
