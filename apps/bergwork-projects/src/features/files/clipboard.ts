// Zwischenablage des Explorers (Ausschneiden/Kopieren) – bleibt beim Wechsel zwischen Projekten erhalten.

import { useSyncExternalStore } from "react";
import type { ID } from "../../domain/types";
import { onAppClipboard } from "../../ui/clipboard";

export interface FileClipboard {
  mode: "copy" | "cut";
  ids: ID[];
}

let clip: FileClipboard | null = null;
const listeners = new Set<() => void>();

export function setClipboard(next: FileClipboard | null) {
  clip = next;
  for (const l of listeners) l();
}

export function getClipboard() {
  return clip;
}

export function useClipboard(): FileClipboard | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => clip,
    () => clip,
  );
}

// Ein gemeinsamer Zwischenspeicher: kopiert jemand anderswo etwas (Aufgabe, Termin …), ist die Dateiauswahl weg
onAppClipboard((c) => {
  if (c && c.kind !== "file" && clip) setClipboard(null);
});
