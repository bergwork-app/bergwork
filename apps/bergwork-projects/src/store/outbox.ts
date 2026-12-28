// Spiegel der Ausgangs-Warteschlange für die Ansichten (nur im Speicher, nie gespeichert): graph/sync.ts meldet jede
// Änderung der Warteschlange, Objekte zeigen daraus selbst „wird übertragen“ bzw. „wartet“ (graph/object-sync.ts).

import { useSyncExternalStore } from "react";
import type { ID, State } from "../domain/types";
import type { QueuedOp } from "../graph/queue";
import { objectSync, type ObjectSync } from "../graph/object-sync";

let ops: readonly QueuedOp[] = [];
const listeners = new Set<() => void>();

/** Warteschlange hat sich geändert (graph/sync.ts); flache Kopie, damit Ansichten die Änderung bemerken */
export function publishOutbox(next: readonly QueuedOp[]) {
  ops = next.map((o) => ({ ...o }));
  for (const l of listeners) l();
}

export const getOutbox = (): readonly QueuedOp[] => ops;

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Übertragung dieses Objekts bzw. eines dieser Objekte (null = nichts aussteht); ein Abo, auch für mehrere */
export function useObjectSync(collection: keyof State, id: ID | readonly ID[] | undefined, s?: Pick<State, "tasks" | "buckets">): ObjectSync | null {
  const list = useSyncExternalStore(subscribe, getOutbox, getOutbox);
  return id && (typeof id === "string" || id.length) ? objectSync(list, collection, id, s) : null;
}
