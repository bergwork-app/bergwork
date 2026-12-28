// Export der Zeitsegmente für externe Rechnungssoftware und Kalkulation: CSV (Excel, Nutzersprache), XLSX, JSON.

import { strToU8, zipSync, type Zippable } from "fflate";
import type { ActivityInterval, State } from "../../domain/types";
import { exportCell, exportColumns, exportRows, toCsv, toJson, type ExportRow } from "../../domain/billing";
import { dayKey } from "../../domain/dates";
import { saveBlob } from "../files/download";
import { t } from "../../i18n";
import "../../i18n/einstellungen";

export type ExportFormat = "csv" | "xlsx" | "json";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Spaltenbuchstaben A … Z, AA … */
const col = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : col(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

/** XLSX mit fetter Kopfzeile, Dezimalzahlen mit zwei Stellen, Datum als Text (YYYY-MM-DD) */
export function xlsxBlob(rows: ExportRow[], sheetName = t("insights.time")): Blob {
  const cols = exportColumns();
  const head = cols.map((c, i) => `<c r="${col(i)}1" t="inlineStr" s="1"><is><t>${esc(c.label)}</t></is></c>`).join("");
  const body = rows
    .map((r, ri) => {
      const n = ri + 2;
      const cells = cols.map((c, i) => {
        const v = exportCell(r, c.key);
        const ref = `${col(i)}${n}`;
        if (v === null || v === undefined || v === "") return "";
        if (typeof v === "number") return `<c r="${ref}" s="2"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
      }).join("");
      return `<row r="${n}">${cells}</row>`;
    })
    .join("");
  const widths = cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(10, Math.min(36, c.label.length + 4, ...rows.slice(0, 200).map((r) => String(r[c.key] ?? "").length + 2)))}" customWidth="1"/>`).join("");
  const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
  const files: Zippable = {
    "[Content_Types].xml": xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    ),
    "_rels/.rels": xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": xml(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    ),
    "xl/styles.xml": xml(
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="4" applyNumberFormat="1"/></cellXfs></styleSheet>',
    ),
    "xl/worksheets/sheet1.xml": xml(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData><row r="1">${head}</row>${body}</sheetData><autoFilter ref="A1:${col(cols.length - 1)}${rows.length + 1}"/></worksheet>`,
    ),
  };
  return new Blob([zipSync(files)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** Segmente herunterladen; liefert die Zahl der Zeilen (laufende Segmente fehlen) */
export function exportSegments(s: State, list: ActivityInterval[], format: ExportFormat, meta: { from: Date; to: Date; name: string }): number {
  const rows = exportRows(s, list);
  const base = t("insights.timeTo", { name: meta.name, dayKey: dayKey(meta.from), dayKey2: dayKey(new Date(meta.to.getTime() - 1)) }).replace(/[\\/:*?"<>|]+/g, " ");
  if (format === "csv") saveBlob(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }), `${base}.csv`);
  else if (format === "xlsx") saveBlob(xlsxBlob(rows), `${base}.xlsx`);
  else saveBlob(new Blob([toJson(s, rows, { from: meta.from.toISOString(), to: meta.to.toISOString(), filter: meta.name })], { type: "application/json" }), `${base}.json`);
  return rows.length;
}
