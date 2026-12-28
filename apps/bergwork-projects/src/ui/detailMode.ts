// Detail-Modus der Hülle (Handy-Etappe 1) – Zustand; klein, liegt im Startpfad. Der Knopf `DetailBack` (ui/detail.tsx)
// wird nur von den Ansichten geladen. Am Handy ersetzt ein Detail (Mail lesen, Unterhaltung, Kontakt, Termin,
// Aufgabe, Vorschau …) die Liste. Dann gibt es oben nur noch „‹ <Reiter>“ (NavBar), kein ☰ und keinen Kontext, und
// Tab- und Zeitleiste weichen. Die Ansicht meldet ihr Detail mit `<DetailBack>` an der Stelle, an der sie bisher
// ihren Zurück-Knopf hatte; am Desktop (und im gestapelten Fenster) bleibt es genau dieser Knopf.

import { useEffect, useRef, useSyncExternalStore } from "react";

export interface DetailMode {
  onBack: () => void;
  /** Titel mittig in der Kopfleiste (optional – meist steht er groß im Detail) */
  title?: string;
  /**
   * Detail liegt als Ebene über der Liste (Center Peek: Aufgabe, Termin, Vorlage). Dann baut die Hülle darunter
   * nicht um – sonst verlöre die Liste ihren Scrollstand –, die NavBar schwebt nur über der Ebene.
   */
  overlay?: boolean;
}

let stack: { id: number; mode: DetailMode }[] = [];
let seq = 0;
let top: DetailMode | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  top = stack.length ? stack[stack.length - 1]!.mode : null;
  for (const l of listeners) l();
};

/** Offenes Detail (oberstes), sonst null – für die Hülle */
export function useDetail(): DetailMode | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => top,
    () => top,
  );
}

/** Detail anmelden, solange `active` */
export function useDetailMode(active: boolean, onBack: () => void, title?: string, overlay = false): void {
  const live = useRef(onBack);
  live.current = onBack;
  useEffect(() => {
    if (!active) return;
    const id = ++seq;
    stack = [...stack, { id, mode: { onBack: () => live.current(), title, overlay } }];
    emit();
    return () => {
      stack = stack.filter((x) => x.id !== id);
      emit();
    };
  }, [active, title, overlay]);
}

