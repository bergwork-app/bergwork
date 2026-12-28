// Gemerkte fehlende Einträge lokaler Ablagen (#333, platform/localfs `mergeScan`, `State.filesMissing`).
import type { State } from "./types";

/**
 * Microsoft 365 meldet Elemente als gelöscht (Delta, graph/map.ts): gemerkte fehlende Einträge mit dieser Graph-ID kommen
 * nicht wieder (#333). Liefert, wie viele wegfielen.
 */
export function dropMissingGone(s: State, graphIds: Iterable<string>): number {
  const gone = new Set(graphIds);
  const list = s.filesMissing ?? [];
  if (!gone.size || !list.length) return 0;
  const next = list.filter((m) => !m.node.graph?.id || !gone.has(m.node.graph.id));
  const n = list.length - next.length;
  if (!n) return 0;
  if (next.length) s.filesMissing = next;
  else delete s.filesMissing;
  return n;
}
