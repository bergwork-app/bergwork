// Gemerkte Aufgabenfilter (Person, Fälligkeit, Farbe) je Gerät und Ansicht – wie Planner und Outlook, nicht übers
// Konto (Rückmeldung 23.11.2026: wer einmal irgendwo nach einer Person filtert, sah unter „Alle“ sonst auf allen Geräten
// dauerhaft weniger). Liegt im Speicher dieses Geräts (localStorage); fehlt der, gilt es nur für diese Sitzung.
// Gezeigt wird je Fenster bzw. Tab (ui/ansicht.ts, Rückmeldung 24.11.2026): Filtern in einem Fenster lässt das andere,
// wie es ist; gemerkt für den nächsten Start wird der zuletzt gesetzte Filter.
// Die früheren Kontowerte (`tasks:filter:*` in den Kontoeinstellungen, 0.1.19) bleiben unangetastet und gelten nicht mehr.

import { useSyncExternalStore } from "react";
import { MAIN_VIEW, deviceBackend, readView, subscribeView, useViewSurface, writeView } from "../../ui/ansicht";

const PREFIX = "bergwork-projects:ui:tasks-filter:";

/** Gespeicherter Filter einer Ansicht („personal“, „company“, „project“) oder undefined */
export const getTaskFilter = <T,>(view: string, surface: string = MAIN_VIEW): T | undefined => readView<T>(surface, PREFIX + view, deviceBackend);

export function setTaskFilter(view: string, value: unknown, surface: string = MAIN_VIEW) {
  writeView(surface, PREFIX + view, value, deviceBackend);
}

export function useTaskFilter<T>(view: string): T | undefined {
  const surface = useViewSurface();
  return useSyncExternalStore(subscribeView, () => getTaskFilter<T>(view, surface), () => getTaskFilter<T>(view, surface));
}
