// Anheften im Projektmenü (Projektleiste, Handy-Schublade): Anheften/Lösen, angeheftet auch nach oben/unten.
// Eigenes Modul, damit die nachgeladene Schublade nicht die ganze Seitenleiste mitlädt.

import { ArrowDown, ArrowUp, Pin, PinOff } from "../ui/icons";
import type { ID, Project, State } from "../domain/types";
import { getState, mutate } from "../store/store";
import type { MenuEntry } from "../ui/menu";
import { isPinned, movePinned, setPinned, visiblePinned } from "../domain/pins";
import { t } from "../i18n";

/** Anheften/Lösen und – angeheftet – nach oben/unten (Kontextmenü und „…“, Projektleiste und Handy-Schublade) */
export function pinEntries(s: State, p: Project): MenuEntry[] {
  if (p.archived) return [];
  if (!isPinned(s, p.id)) return [{ label: t("sidebar.pin"), icon: <Pin size={16} />, onSelect: () => togglePin(p.id, true) }];
  const order = visiblePinned(s);
  const at = order.indexOf(p.id);
  return [
    { label: t("sidebar.unpin"), icon: <PinOff size={16} />, onSelect: () => togglePin(p.id, false) },
    at > 0 ? { label: t("common.moveUp"), icon: <ArrowUp size={16} />, shortcut: "Alt ↑", onSelect: () => movePinnedRow(p.id, -1) } : null,
    at >= 0 && at < order.length - 1 ? { label: t("common.moveDown"), icon: <ArrowDown size={16} />, shortcut: "Alt ↓", onSelect: () => movePinnedRow(p.id, 1) } : null,
  ];
}

export function togglePin(projectId: ID, pinned: boolean) {
  mutate(pinned ? t("sidebar.projectPinned") : t("sidebar.projectUnpinned"), (d) => setPinned(d, projectId, pinned));
}

/** Angeheftete Zeile verschieben; der Fokus bleibt auf ihr (die Zeile wird an neuer Stelle neu gezeichnet) */
export function movePinnedRow(projectId: ID, delta: number): boolean {
  const order = visiblePinned(getState());
  const at = order.indexOf(projectId);
  if (at < 0 || at + delta < 0 || at + delta >= order.length) return false;
  mutate(t("sidebar.pinnedMoved"), (d) => void movePinned(d, projectId, delta));
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.sidebar:not(.mdrawer) [data-group="pinned"] [data-project="${CSS.escape(projectId)}"]`)?.focus());
  return true;
}
