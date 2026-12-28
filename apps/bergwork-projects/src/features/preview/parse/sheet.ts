// Tabellen (XLSX/XLSM/XLSB/XLS/ODS) mit SheetJS 0.20.3 (Apache-2.0; die npm-Fassung 0.18.5 hat CVE-2023-30533 und
// CVE-2024-22363 – deshalb die Fassung vom SheetJS-Server). Läuft im Worker; liefert formatierte Zellwerte wie in
// Excel angezeigt, je Blatt höchstens ROWS × COLS.

import { read, utils, type WorkBook } from "xlsx";

export const SHEET_ROWS = 2000;
export const SHEET_COLS = 120;

export interface SheetData {
  name: string;
  hidden: boolean;
  rows: string[][];
  /** Zahlenspalten rechtsbündig: je Zeile/Spalte Typ „n“ */
  numeric: boolean[][];
  merges: { r: number; c: number; rs: number; cs: number }[];
  widths: (number | null)[];
  /** tatsächliche Größe des Blatts (kann größer sein als gezeigt) */
  totalRows: number;
  totalCols: number;
}

export interface WorkbookData {
  sheets: SheetData[];
  truncated: boolean;
}

export function sheetData(bytes: Uint8Array): WorkbookData {
  const wb: WorkBook = read(bytes, { type: "array", sheetRows: SHEET_ROWS + 1, cellDates: true, cellNF: true, cellStyles: false, dense: false });
  let truncated = false;
  const sheets = wb.SheetNames.map((name, i): SheetData => {
    const ws = wb.Sheets[name]!;
    const ref = ws["!fullref"] ?? ws["!ref"];
    const range = ref ? utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };
    const shown = ws["!ref"] ? utils.decode_range(ws["!ref"]) : range;
    const totalRows = range.e.r + 1;
    const totalCols = range.e.c + 1;
    const lastRow = Math.min(shown.e.r, SHEET_ROWS - 1);
    const lastCol = Math.min(shown.e.c, SHEET_COLS - 1);
    if (totalRows > SHEET_ROWS || totalCols > SHEET_COLS) truncated = true;
    const rows: string[][] = [];
    const numeric: boolean[][] = [];
    for (let r = 0; r <= lastRow; r += 1) {
      const row: string[] = [];
      const num: boolean[] = [];
      for (let c = 0; c <= lastCol; c += 1) {
        const cell = ws[utils.encode_cell({ r, c })];
        row.push(cell ? (cell.w ?? (cell.v === undefined || cell.v === null ? "" : String(cell.v))) : "");
        num.push(cell?.t === "n");
      }
      rows.push(row);
      numeric.push(num);
    }
    // leere Zeilen/Spalten am Ende abschneiden
    while (rows.length && rows[rows.length - 1]!.every((v) => v === "")) rows.pop(), numeric.pop();
    const merges = (ws["!merges"] ?? []).filter((m) => m.s.r <= lastRow && m.s.c <= lastCol).map((m) => ({ r: m.s.r, c: m.s.c, rs: m.e.r - m.s.r + 1, cs: m.e.c - m.s.c + 1 }));
    const widths = Array.from({ length: lastCol + 1 }, (_, c) => {
      const w = ws["!cols"]?.[c];
      return w?.hidden ? 0 : (w?.wpx ?? (w?.wch ? Math.round(w.wch * 7 + 5) : null));
    });
    const hidden = !!wb.Workbook?.Sheets?.[i]?.Hidden;
    return { name, hidden, rows, numeric, merges, widths, totalRows, totalCols };
  });
  return { sheets, truncated };
}
