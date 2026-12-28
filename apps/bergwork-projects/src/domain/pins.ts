// Angeheftete Projekte (persönlich): stehen oben in der Projektleiste, unter „Meine“ auch ohne eigene offene Arbeit.
// Liegen in den persönlichen Einstellungen (`PersonalSetup.pinnedProjects`), die über das Konto auf alle Geräte gehen
// (graph/docs.ts schreibt `setup.*` feldweise). Reihenfolge = Reihenfolge der Liste, per Ziehen oder Alt ↑/↓ änderbar.

import type { ID, State } from "./types";
import { updatePersonalSetup } from "./onboarding";

const NONE: ID[] = [];

/** Angeheftete Projekt-IDs in ihrer Reihenfolge (auch gelöschte/archivierte – die Anzeige filtert) */
export const pinnedIds = (s: State): ID[] => s.personalSetup?.[s.me]?.pinnedProjects ?? NONE;

export const isPinned = (s: State, projectId: ID): boolean => pinnedIds(s).includes(projectId);

// Leere Liste bleibt stehen (nicht löschen): einstellungen.json führt je Feld zusammen, ein fehlendes Feld käme vom
// anderen Gerät mit dem alten Stand zurück
function write(s: State, list: ID[]) {
  updatePersonalSetup(s, { pinnedProjects: list });
}

/**
 * Anheften bzw. lösen. `at` = Stelle in der Liste der sichtbaren (nicht archivierten, vorhandenen) angehefteten
 * Projekte; fehlt = ans Ende. Bereits angeheftet + `at` = verschieben.
 */
export function setPinned(s: State, projectId: ID, pinned: boolean, at?: number) {
  const rest = pinnedIds(s).filter((id) => id !== projectId && s.projects.some((p) => p.id === id));
  if (!pinned) return write(s, rest);
  const shown = rest.filter((id) => !s.projects.find((p) => p.id === id)!.archived);
  // Stelle unter den sichtbaren in eine Stelle der ganzen Liste umrechnen (archivierte bleiben, wo sie waren)
  const before = at === undefined || at >= shown.length ? null : shown[Math.max(0, at)]!;
  const i = before === null ? rest.length : rest.indexOf(before);
  write(s, [...rest.slice(0, i), projectId, ...rest.slice(i)]);
}

/** Um `delta` Stellen unter den sichtbaren angehefteten verschieben (Alt ↑/↓); false = geht nicht weiter */
export function movePinned(s: State, projectId: ID, delta: number): boolean {
  const shown = visiblePinned(s);
  const from = shown.indexOf(projectId);
  if (from < 0) return false;
  const to = Math.max(0, Math.min(shown.length - 1, from + delta));
  if (to === from) return false;
  // nach dem Herausnehmen: beim Verschieben nach unten rückt das Ziel eine Stelle nach vorn
  setPinned(s, projectId, true, to);
  return true;
}

/** Anheften bzw. verschieben vor ein anderes angeheftetes Projekt (Ziehen); `beforeId` null = ans Ende */
export function pinBefore(s: State, projectId: ID, beforeId: ID | null) {
  if (beforeId === projectId) return;
  const shown = visiblePinned(s).filter((id) => id !== projectId);
  const at = beforeId === null ? undefined : shown.indexOf(beforeId);
  setPinned(s, projectId, true, at === -1 ? undefined : at);
}

/** Angeheftete, vorhandene, nicht archivierte Projekte in ihrer Reihenfolge */
export function visiblePinned(s: State): ID[] {
  const live = new Set(s.projects.filter((p) => !p.archived).map((p) => p.id));
  return pinnedIds(s).filter((id) => live.has(id));
}
