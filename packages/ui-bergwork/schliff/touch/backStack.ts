// Zurück-Stapel (Handy-Etappe 1): Android-Zurück, Browser-Zurück und die Zurück-Geste schließen immer die oberste
// Ebene – Blatt/Menü → Detail → Liste (Material „Back“, iOS-Navigation). Jede offene Ebene (Blatt, Aktionsblatt,
// Dialog, Schublade) legt einen Verlaufseintrag mit gleicher Adresse an; Zurück nimmt ihn weg und schließt sie.
// Schließt die Ebene selbst (Knopf, Auswahl), geht sie ihren Eintrag zurück, damit Zurück nicht ins Leere läuft.
//
// Am Desktop (feiner Zeiger, breites Fenster) bleibt alles wie bisher: dort gibt es keine Zurück-Taste, und Esc
// schließt wie gehabt. Klein halten – liegt im Startpfad (scripts/bundle-budget.mjs).

import { useEffect, useRef } from "react";
import { PHONE_MEDIA } from "../breakpoints";

interface Layer {
  id: number;
  close: () => void;
  /** Adresse beim Öffnen – ersetzt die Navigation sie währenddessen (Reiter gewechselt), bleibt die neue */
  url: string;
}

const layers: Layer[] = [];
let seq = 0;
/** eigene `history.back()`, deren popstate noch aussteht */
let pending = 0;
const queue: Array<() => void> = [];

/** Ebenen nur am Handy bzw. mit dem Finger (dort gibt es eine Zurück-Taste/-Geste) */
export const touchLayout = (): boolean =>
  typeof matchMedia !== "undefined" && matchMedia(`${PHONE_MEDIA}, (pointer: coarse)`).matches;

const stateLayer = (): number => (history.state as { bwLayer?: number } | null)?.bwLayer ?? 0;

/** Verlaufseintrag-Zustand mit erhaltener Ebenen-Marke (für `replaceState` der Navigation) */
export const keepLayer = <T extends object>(state: T | null): (T & { bwLayer?: number }) | null => {
  const layer = stateLayer();
  return layer ? { ...(state ?? ({} as T)), bwLayer: layer } : state;
};

/** Schreibt in den Verlauf erst, wenn ein eigenes Zurück angekommen ist (sonst würde es den neuen Eintrag treffen) */
export function afterBack(write: () => void): void {
  if (pending) queue.push(write);
  else write();
}

/** Läuft ein eigenes Zurück noch (Schreiben der Adresse zurückgestellt, `afterBack`)? */
export const backPending = (): boolean => pending > 0;

/** Einen Eintrag zurück (eigener Schritt: schließt keine weitere Ebene) */
export function goBack(): void {
  pending += 1;
  history.back();
}

if (typeof window !== "undefined")
  window.addEventListener("popstate", () => {
    if (pending) {
      pending -= 1;
      if (!pending) for (const write of queue.splice(0)) write();
      return;
    }
    // Zurück (Taste, Geste, Browser): alle Ebenen über dem jetzigen Eintrag schließen – die oberste zuerst
    const at = stateLayer();
    while (layers.length && layers[layers.length - 1]!.id > at) layers.pop()!.close();
    // Eintrag einer Ebene, die schon zu ist (sie schloss, während die Navigation einen neuen Eintrag anlegte):
    // gleiche Adresse wie davor, also gleich noch einen Schritt weiter – sonst schiene Zurück nichts zu tun
    if (at && !layers.some((l) => l.id === at)) goBack();
  });

/** Ebene anmelden; die Rückgabe meldet sie ab, wenn sie selbst schließt */
export function pushLayer(close: () => void): () => void {
  if (!touchLayout()) return () => {};
  const layer: Layer = { id: ++seq, close, url: location.href };
  layers.push(layer);
  afterBack(() => history.pushState({ ...((history.state as object | null) ?? {}), bwLayer: layer.id }, "", location.href));
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    layers.splice(i, 1);
    if (stateLayer() !== layer.id) return;
    const url = location.href;
    const { bwLayer: _, ...state } = (history.state as { bwLayer?: number } | null) ?? {};
    goBack();
    // Adresse wurde in der Ebene ersetzt (z. B. Reiter im „Mehr“-Blatt gewählt): die neue gilt
    if (url !== layer.url) afterBack(() => history.replaceState(Object.keys(state).length ? state : null, "", url));
  };
}

/** Solange `open`, ist die Ebene im Zurück-Stapel; Zurück ruft `close` */
export function useBackLayer(open: boolean, close: () => void): void {
  const live = useRef(close);
  live.current = close;
  useEffect(() => {
    if (!open) return;
    let closedByBack = false;
    const release = pushLayer(() => {
      closedByBack = true;
      live.current();
    });
    return () => {
      if (!closedByBack) release();
    };
  }, [open]);
}
