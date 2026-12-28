// Zeilen des Listenrasters mit Gruppenköpfen (FileList): Grundlage des Zeilenfensters, das bei langen Listen nur den
// sichtbaren Ausschnitt zeichnet. Ohne React, damit es sich allein prüfen lässt (listRows.test.ts).

/**
 * Gruppe der Liste (nach Datum, domain/files-groups.ts): `count` Einträge ab dem Ende der vorigen Gruppe in `items`.
 * Zugeklappt: nur der Kopf, die Einträge bleiben in `items`, werden aber nicht gezeichnet.
 */
export interface ListGroup {
  key: string;
  label: string;
  count: number;
  collapsed: boolean;
}

/** Zeile des Rasters: Gruppenkopf (`group`) oder Einträge `from`..`to` (eine Rasterzeile), mit Lage in px */
export interface Row {
  group?: number;
  from: number;
  to: number;
  y: number;
  h: number;
}

export function layoutRows(count: number, groups: ListGroup[] | undefined, cols: number, rowH: number, headH: number) {
  const rows: Row[] = [];
  let y = 0;
  let at = 0;
  const all = groups ?? [{ key: "", label: "", count, collapsed: false }];
  all.forEach((g, i) => {
    if (groups) {
      rows.push({ group: i, from: at, to: at, y, h: headH });
      y += headH;
    }
    if (!g.collapsed)
      for (let k = 0; k < g.count; k += cols) {
        rows.push({ from: at + k, to: Math.min(at + g.count, at + k + cols), y, h: rowH });
        y += rowH;
      }
    at += g.count;
  });
  return { rows, height: y };
}

/** erste Zeile, deren Unterkante unter `y` liegt */
export function rowAt(rows: Row[], y: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid]!.y + rows[mid]!.h <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
