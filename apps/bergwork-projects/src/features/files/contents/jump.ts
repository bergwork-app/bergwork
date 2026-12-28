// Sprung zur Fundstelle im eingebauten PDF-Betrachter: die Fundstellen-Leiste setzt die Seite, der Betrachter
// (LocalContent.tsx `PdfFrame`) hängt `#page=N` an. Ein kleines Signal statt Durchreichen durch alle Vorschau-Arten.

import { useSyncExternalStore } from "react";

let current: { nodeId: string; page: number } | null = null;
const listeners = new Set<() => void>();

export function setPdfPage(nodeId: string, page: number | null) {
  current = page ? { nodeId, page } : null;
  for (const l of listeners) l();
}

export function usePdfPage(nodeId: string): number | null {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  return v?.nodeId === nodeId ? v.page : null;
}

// Treffer aus Strg K an der Fundstelle öffnen (#246): die Suche merkt ihn hier, der Dateien-Reiter übernimmt ihn
// beim Zeigen der Datei (große Vorschau mit Fundstellen-Leiste, PDF auf der Seite) – ohne die Suche in den Reiter zu laden.
let pendingHit: { nodeId: string; hit: import("./engine").ContentHit; spot: number } | null = null;
const hitListeners = new Set<() => void>();

export function requestOpenHit(v: { nodeId: string; hit: import("./engine").ContentHit; spot: number }) {
  pendingHit = v;
  for (const l of hitListeners) l();
}

/** Liefert den gemerkten Treffer einmal (danach ist er weg) */
export function takeOpenHit(): { nodeId: string; hit: import("./engine").ContentHit; spot: number } | null {
  const v = pendingHit;
  pendingHit = null;
  return v;
}

export function useOpenHitSignal(): number {
  return useSyncExternalStore(
    (l) => {
      hitListeners.add(l);
      return () => hitListeners.delete(l);
    },
    () => (pendingHit ? 1 : 0),
  );
}

