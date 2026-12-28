// Laden die Bereiche gerade ihren Stand aus Microsoft 365 (#291, Rückmeldung 30.11.2026: fast nirgends steht ein
// Ladezeichen)? Zwei Anlässe: der erste Abgleich dieser Sitzung (`start`) und „Neu aus Microsoft 365 laden“ (`rebuild`,
// graph/sync.ts). Solange einer läuft, zeigt jeder Bereich die Ladeleiste (ui/Ladeleiste.tsx), und Leer-Zustände
// („Keine Aufgaben“) warten als Platzhalterzeilen (ui/primitives.tsx `Empty` mit `laden`), bis feststeht, dass es leer ist.
// Klein und ohne Abhängigkeiten (Startpfad).

import { useSyncExternalStore } from "react";

export type LadeAnlass = "start" | "rebuild";

let laufend: ReadonlySet<LadeAnlass> = new Set();
const listeners = new Set<() => void>();

function setze(next: Set<LadeAnlass>) {
  laufend = next;
  for (const l of listeners) l();
}

export function ladenBeginnt(anlass: LadeAnlass): void {
  if (laufend.has(anlass)) return;
  setze(new Set([...laufend, anlass]));
}

export function ladenEndet(anlass: LadeAnlass): void {
  if (!laufend.has(anlass)) return;
  setze(new Set([...laufend].filter((x) => x !== anlass)));
}

/** Neuladen vor dem ersten Abgleich (der längere, ausdrücklich angestoßene Vorgang); `null` = nichts lädt */
export const getLaden = (): LadeAnlass | null => (laufend.has("rebuild") ? "rebuild" : laufend.has("start") ? "start" : null);

/** Serverseitig gerendert (Tests mit renderToString, Vorschau): es lädt nichts */
const nichts = (): LadeAnlass | null => null;

export function useLaden(): LadeAnlass | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getLaden,
    nichts,
  );
}
