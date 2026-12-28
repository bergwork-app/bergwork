// Tabellen (XLSX/XLSM/XLSB/XLS/ODS) in eigener Darstellung: Blätter als Reiter, Zellen so formatiert wie in Excel
// angezeigt, verbundene Zellen, Spaltenbreiten. Gelesen im Worker mit SheetJS 0.20.3. Große Blätter: erste Zeilen.

import { useMemo, useState } from "react";
import { Btn } from "../../../ui/primitives";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { inWorker } from "../run";
import { remember } from "../cache";
import type { WorkbookData, SheetData } from "../parse/sheet";
import { Loading, fmtNum, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

const STEP = 300;

export default function SheetView({ source, full, fail }: ViewProps) {
  const r = useAsync(source.key, (signal) =>
    remember(`sheet|${source.key}`, async () => {
      const bytes = await source.bytes();
      return bytes ? inWorker<WorkbookData>({ task: "sheet" }, bytes, signal) : null;
    }),
  );
  const [index, setIndex] = useState<number | null>(null);
  useFailOn(r.state === "error" || (r.state === "ok" && (!r.value || !r.value.sheets.length)), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const sheets = r.value.sheets;
  const first = sheets.findIndex((s) => !s.hidden);
  const current = index ?? (first < 0 ? 0 : first);
  const sheet = sheets[current]!;
  return (
    <div className={`pv-sheet${full ? " is-full" : ""}`}>
      <SheetTable key={current} sheet={sheet} />
      <div className="pv-sheet-tabs" role="tablist">
        {sheets.map((s, i) =>
          s.hidden ? null : (
            <button key={s.name} type="button" role="tab" aria-selected={i === current} className={`pv-sheet-tab${i === current ? " is-on" : ""}`} onClick={() => setIndex(i)}>
              {s.name}
            </button>
          ),
        )}
        <span className="app-spacer" />
        {(sheet.totalRows > sheet.rows.length || sheet.totalCols > (sheet.rows[0]?.length ?? 0)) && (
          <span className="app-muted app-num pv-sheet-size" data-tip={t("vorschau.sheetSize", { rows: fmtNum(sheet.totalRows), cols: fmtNum(sheet.totalCols) })}>
            {fmtNum(sheet.totalRows)} × {fmtNum(sheet.totalCols)}
          </span>
        )}
      </div>
    </div>
  );
}

const colName = (c: number) => {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function SheetTable({ sheet }: { sheet: SheetData }) {
  const [shown, setShown] = useState(STEP);
  const cols = Math.max(0, ...sheet.rows.slice(0, 200).map((r) => r.length));
  // verbundene Zellen: Anfang mit Spannweite, überdeckte Zellen weglassen
  const { spans, covered } = useMemo(() => {
    const spans = new Map<string, { rs: number; cs: number }>();
    const covered = new Set<string>();
    for (const m of sheet.merges) {
      spans.set(`${m.r}:${m.c}`, { rs: m.rs, cs: m.cs });
      for (let r = m.r; r < m.r + m.rs; r += 1) for (let c = m.c; c < m.c + m.cs; c += 1) if (r !== m.r || c !== m.c) covered.add(`${r}:${c}`);
    }
    return { spans, covered };
  }, [sheet]);
  if (!sheet.rows.length) return <div className="fx-noprev app-muted">{t("vorschau.emptySheet")}</div>;
  return (
    <div className="pv-table-wrap pv-sheet-grid">
      <table className="pv-grid">
        <colgroup>
          <col style={{ width: 40 }} />
          {Array.from({ length: cols }, (_, c) => (
            <col key={c} style={{ width: sheet.widths[c] === 0 ? 0 : Math.min(400, sheet.widths[c] ?? 80) }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th />
            {Array.from({ length: cols }, (_, c) => (
              <th key={c}>{colName(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.slice(0, shown).map((row, r) => (
            <tr key={r}>
              <th>{r + 1}</th>
              {Array.from({ length: cols }, (_, c) => {
                if (covered.has(`${r}:${c}`)) return null;
                const span = spans.get(`${r}:${c}`);
                return (
                  <td key={c} rowSpan={span?.rs} colSpan={span?.cs} className={sheet.numeric[r]?.[c] ? "is-num" : undefined}>
                    {row[c] ?? ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {shown < sheet.rows.length && (
        <div className="pv-more">
          <Btn variant="ghost" onClick={() => setShown(shown + STEP * 3)}>
            {t("vorschau.moreRows", { count: Math.min(STEP * 3, sheet.rows.length - shown) })}
          </Btn>
        </div>
      )}
    </div>
  );
}
