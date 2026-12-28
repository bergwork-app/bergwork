// Menüs für Mail, Kontakte und Chat. Mobil klappen Untermenüs nicht seitlich aus (passt nicht auf
// schmale Bildschirme), sondern öffnen sich an derselben Stelle als eigenes Menü – das macht `useMenu` selbst
// (mit Pfad, damit Einträge-Funktionen und Mehrfachauswahl auch im Untermenü live bleiben).

import { useMenu } from "../../ui/menu";

export const useTouchMenu = useMenu;
