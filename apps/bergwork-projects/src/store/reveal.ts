// Projektleiste: „zeig dieses Projekt“ (Ort → Kontext, domain/locate.ts). Ein kleines Signal, das jede Projektleiste
// abonnieren kann: Überordner und Gruppenkette aufklappen, Projekt markieren und hinscrollen. Die Auswahl selbst
// kommt über die Navigation (nav.projectId); dies hier sagt nur „jetzt sichtbar machen“ – auch wenn das Projekt
// schon ausgewählt war oder (container) gar kein Projekt gemeint ist.

import { useSyncExternalStore } from "react";
import type { ID } from "../domain/types";

export interface RevealRequest {
  projectId: ID | null;
  /** Überordner (domain/project-bases.ts) und Gruppen von außen nach innen – aufklappen */
  baseId: ID | null;
  groupIds: ID[];
  /** zählt hoch, damit dieselbe Anfrage zweimal wirkt */
  seq: number;
}

let current: RevealRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();

/** Projekt (bzw. Überordner/Gruppe ohne Projekt) in der Projektleiste sichtbar machen */
export function revealProject(projectId: ID | null, where: { baseId?: ID | null; groupIds?: ID[] } = {}) {
  current = { projectId, baseId: where.baseId ?? null, groupIds: where.groupIds ?? [], seq: (seq += 1) };
  for (const l of listeners) l();
}

export const revealState = () => current;

export function useReveal(): RevealRequest | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}
