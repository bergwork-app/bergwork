// Strg K: alle Treffer erreichbar (#180, Rückmeldung 25.11.2026: die Suche (Strg+K) zeigt nicht alle Treffer und lässt
// sich nicht aufklappen oder filtern; an den besten Programmen orientieren). Muster aus
// Spotlight/Alfred („Alle zeigen“ je Gruppe), Slack/Notion/Windows-Suche (Art-Filter als Chips, Tab wechselt) und
// VS Code (Tastatur genügt): je Art die ersten 8, darunter eine Zeile „Alle … zeigen“, die auf diese Art filtert; mit
// Filter bis zu ALL_MAX Treffer und die Anzahl am Gruppenkopf. Reine Funktionen (paletteGroups.test.ts).

import type { SearchKind } from "../domain/search";

/** Treffer je Art ohne Filter (#246: 3–5 je Gruppe, darunter „Alle n“ – ruhig statt voll) */
export const PER_KIND = 5;
/** Treffer mit Art-Filter („alle“; darüber eingrenzen) */
export const ALL_MAX = 200;

/** Reihenfolge der Chips (wie die Gruppen der Liste) */
export const FILTER_KINDS: SearchKind[] = ["project", "file", "mail", "task", "event", "contact", "note", "person"];

export interface Grouped<R> {
  rows: (R | { more: SearchKind; group: string })[];
  /** Arten mit mehr Treffern als gezeigt */
  overflow: SearchKind[];
}

/**
 * Je Gruppe auf `perKind` kürzen (gezählt in der Reihenfolge der Liste) und hinter der letzten gezeigten Zeile der
 * Gruppe „Alle zeigen“ einfügen (filtert auf die Art der Gruppe). Zeilen ohne Art (Befehle, Ort) und „Zuletzt“ bleiben.
 */
export function foldGroups<R extends { id: string; kind?: SearchKind; group: string }>(results: R[], perKind = PER_KIND): Grouped<R> {
  const counted = (r: R) => !!r.kind && !isRecent(r);
  const count = new Map<string, number>();
  for (const r of results) if (counted(r)) count.set(r.group, (count.get(r.group) ?? 0) + 1);
  const shown = new Map<string, number>();
  const overflow = new Set<SearchKind>();
  const rows: Grouped<R>["rows"] = [];
  for (const r of results) {
    if (!counted(r)) {
      rows.push(r);
      continue;
    }
    const n = (shown.get(r.group) ?? 0) + 1;
    if (n > perKind) continue;
    shown.set(r.group, n);
    rows.push(r);
    if (n === perKind && count.get(r.group)! > perKind) {
      overflow.add(r.kind!);
      rows.push({ more: r.kind!, group: r.group });
    }
  }
  return { rows, overflow: [...overflow] };
}

const isRecent = (r: { id?: string }) => !!r.id?.startsWith("recent:");

/** Tab/Umschalt+Tab: nächster bzw. voriger Filter (null = alles) */
export function nextFilter(current: SearchKind | null, kinds: SearchKind[], back = false): SearchKind | null {
  const ring: (SearchKind | null)[] = [null, ...kinds];
  const i = Math.max(0, ring.indexOf(current));
  return ring[(i + (back ? ring.length - 1 : 1)) % ring.length]!;
}

/** Anzahl am Gruppenkopf mit Filter: „137“, am Deckel „200+“ */
export const countLabel = (n: number, max = ALL_MAX) => (n >= max ? `${max}+` : String(n));
