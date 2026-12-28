// Gliederung des Verlaufs für die klassische Darstellung (verlauf/klassisch.tsx) nachladen: der Zerleger liegt nicht im
// Startpfad. Bis er da ist (bzw. falls das Laden scheitert), zeigt die Konversation alles wie bisher.

import { useEffect, useSyncExternalStore } from "react";

type Modul = typeof import("./verlauf/klassisch");

let modul: Modul | null = null;
let laden: Promise<Modul> | null = null;
const hoerer = new Set<() => void>();

export function ladeGliederung(): Promise<Modul> {
  laden ??= import("./verlauf/klassisch").then((m) => {
    modul = m;
    for (const h of hoerer) h();
    return m;
  });
  return laden;
}

/** Modul der Gliederung, sobald geladen (sonst null); stößt das Laden an */
export function useGliederung(): Modul | null {
  const m = useSyncExternalStore(
    (h) => (hoerer.add(h), () => void hoerer.delete(h)),
    () => modul,
    () => null,
  );
  useEffect(() => {
    if (!modul) void ladeGliederung().catch(() => (laden = null));
  }, []);
  return m;
}
