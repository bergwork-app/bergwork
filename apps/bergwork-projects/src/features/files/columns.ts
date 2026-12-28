// Spalten der Detailansicht (Explorer): welche bei welcher Breite der Liste. Wie bisher ab festen Breiten (Geändert
// 470, Typ 720, Geändert von 940), aber nur, wenn alle zusammen mit ihrer Mindestbreite hineinpassen (#296: ab 470 px
// kam „Geändert“, die Zeilen liefen samt „…“ unter das Vorschaufeld rechts).

import type { Column } from "./FileList";
import { t as tr } from "../../i18n";

/** „…“-Spalte, Rand der Liste (2 × 8 px) und Platz für eine Bildlaufleiste */
const EXTRA = 36 + 16 + 17;

/** Mindestbreite einer Spaltenangabe („minmax(200px, 1fr)“, „148px“) */
const minOf = (width: string): number => Number(/(\d+(?:\.\d+)?)px/.exec(width)?.[1] ?? 0);

/** Platz, den diese Spalten mindestens brauchen */
export const required = (cols: Pick<Column, "width">[]): number => cols.reduce((n, c) => n + minOf(c.width), EXTRA);

export function pickColumns(w: number, o: { showLocation: boolean; inTrash: boolean; colWidths: Partial<Record<Column["key"], number>>; dateWidth: string }): Column[] {
  const sized = (c: Column): Column => (o.colWidths[c.key] ? { ...c, width: `${o.colWidths[c.key]}px` } : c);
  const name = sized({ key: "name", label: tr("common.name"), width: "minmax(200px, 1fr)" });
  const location = o.showLocation ? sized({ key: "location", label: o.inTrash ? tr("files.originalLocation") : tr("common.location"), width: "minmax(120px, 0.7fr)" }) : null;
  const trashed = o.inTrash ? sized({ key: "trashed", label: tr("files.dateDeleted"), width: o.dateWidth }) : null;
  const size = sized({ key: "size", label: tr("files.size"), width: "96px", align: "end" });
  // ab welcher Breite eine Spalte frühestens dazukommt (wie bisher, der Name behält Luft); dazu muss sie passen
  const from: Partial<Record<Column["key"], number>> = { modified: 470, type: 720, by: 940 };
  const optional: Column[] = [
    ...(o.inTrash ? [] : [sized({ key: "modified", label: tr("files.modified"), width: o.dateWidth })]),
    sized({ key: "type", label: tr("common.type2"), width: "150px" }),
    ...(o.inTrash ? [] : [sized({ key: "by", label: tr("files.modifiedBy"), width: "150px" })]),
  ].filter((c) => w > (from[c.key] ?? 0));
  // Pflicht: Name, Ort (Suche, Papierkorb), Datum des Löschens (Papierkorb – bis hierhin wie bisher immer), Größe
  const chosen = new Set<Column["key"]>();
  const base = [name, location, size].filter((c): c is Column => !!c);
  let need = required(base);
  if (trashed && need + minOf(trashed.width) <= w) {
    chosen.add("trashed");
    need += minOf(trashed.width);
  }
  for (const c of optional) {
    if (need + minOf(c.width) > w) break;
    chosen.add(c.key);
    need += minOf(c.width);
  }
  // Reihenfolge der Spalten wie im Explorer
  const order: (Column | null)[] = [name, location, trashed, ...optional.filter((c) => c.key === "modified"), ...optional.filter((c) => c.key === "by"), ...optional.filter((c) => c.key === "type"), size];
  return order.filter((c): c is Column => !!c && (c.key === "name" || c.key === "size" || c.key === "location" || chosen.has(c.key)));
}
