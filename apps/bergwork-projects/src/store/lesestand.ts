// Lesestand der aktuellen Sitzung. Ein Projektordner hat schon vor der ersten Dateiliste eine Graph-ID.
// Erst die Übernahme seiner eigenen Liste beendet das Warten, auch wenn der Hauptabgleich schon fertig ist.
import { useSyncExternalStore } from "react";

type Problem = { grund: string; erneut: () => void };
type Ablage = "pending" | "gelesen" | Problem;
const ablagen = new Map<string, Ablage>();
let fehler: ReadonlyMap<string, Problem> = new Map();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}

export function leseFehler(neu: ReadonlyMap<string, Problem>) {
  fehler = neu;
  notify();
}

export function lesestandLeeren() {
  ablagen.clear();
  leseFehler(new Map());
}

/** Ein Durchgang kann Tausende Ablagen abdecken. Gemeinsam melden, die Nachlese einzeln. */
export function ablagenStand(roots: { rootId: string }[], stand: (id: string) => Ablage) {
  let changed = false;
  for (const { rootId } of roots) {
    const next = stand(rootId);
    if (ablagen.get(rootId) === next) continue;
    ablagen.set(rootId, next);
    changed = true;
  }
  if (changed) notify();
}

export function ablagenOffen(roots: { rootId: string }[]) {
  ablagenStand(roots, () => "pending");
}

export function ablageFertig(rootId: string, problem?: Problem) {
  ablagenStand([{ rootId }], () => problem ?? "gelesen");
}

export const leseAblage = (id: string) => ablagen.get(id);
export const useAblage = (id?: string) => useSyncExternalStore(subscribe, () => id ? leseAblage(id) : undefined, () => undefined);
export const useLesefehler = (bereich?: string) => useSyncExternalStore(subscribe, () => (bereich && fehler.get(bereich)) || fehler.get("*"), () => undefined);
