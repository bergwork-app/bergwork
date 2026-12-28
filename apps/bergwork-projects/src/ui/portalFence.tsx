// Inhalte in Portalen (Menü, Popover, Center Peek, Fenster) hängen im DOM an <body>, im React-Baum aber an der
// Stelle, die sie geöffnet hat. React meldet ihre Klicks deshalb an die Vorfahren im React-Baum weiter: Ein Klick auf
// „Zuweisen › Jana“ im Kontextmenü einer Aufgabenkarte erreichte die Karte und öffnete die Aufgabe (#298). Die
// Zeiger- und Klickereignisse enden an der Portalwurzel; Tastatur, Fokus und Eingabe laufen weiter (Esc-Stapel,
// „geändert“-Merker der Fenster). Capture-Handler der Vorfahren (Popover „Klick in eigenen Inhalt“) bleiben unberührt.

import type { ReactNode, SyntheticEvent } from "react";

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** Auf die Wurzel eines Portals legen: `<div {...portalFence} …>` */
export const portalFence = {
  onClick: stop,
  onDoubleClick: stop,
  onAuxClick: stop,
  onMouseDown: stop,
  onMouseUp: stop,
  onPointerDown: stop,
  onPointerUp: stop,
  onContextMenu: stop,
} as const;

/** Für Portale, deren Wurzel eine fremde Komponente zeichnet (Schliff-`Menu`): Zaun im React-Baum davor, ohne Box */
export function PortalFence({ children }: { children: ReactNode }) {
  return (
    <span style={{ display: "contents" }} {...portalFence}>
      {children}
    </span>
  );
}
