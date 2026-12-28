// Gemeinsame Projektwahl öffnen (Rückmeldung 22.11.2026: eine gemeinsame Projektwahl überall einsetzen, wo man ein
// Projekt wählt). Nur der Auftrag liegt im Startpfad; die Wahl selbst (ui/projectPick.tsx) lädt beim ersten Öffnen.
// Desktop: Fenster wie Strg K (Superhuman „Move“, Linear), Handy: der Zielwähler als Blatt (TargetPicker).

import { useSyncExternalStore } from "react";
import type { ID } from "../domain/types";
import type { TaskTarget } from "../domain/dnd";

/** Vorschlag aus festen Daten; `why` steht sichtbar darunter („Warum: …“) */
export interface PickSuggestion {
  id: ID;
  why: string;
}

export interface PickExtra {
  label: string;
  run: () => void;
}

export interface ProjectPickRequest {
  title: string;
  /** welches Objekt (Betreff · Absender, Dateiname …) */
  subtitle?: string;
  /** jetziges Projekt (Haken) */
  current?: ID | null;
  /** nicht wählbar (z. B. das Projekt, aus dem verschoben wird) */
  exclude?: ID[];
  /** Kandidaten; ohne Angabe alle nicht archivierten Projekte */
  projects?: ID[];
  /**
   * Vorschlag, erst beim Öffnen berechnet. „context“: Projekt der laufenden Tätigkeit bzw. eines Termins, der jetzt
   * stattfindet; „event“: nur der Termin (ui/projectPick.tsx `contextSuggestion`); `conversation`: Vorschlag zu einer
   * Mail (`mailSuggestion`, ohne dass der Aufrufer die Projektwahl laden muss – #264)
   */
  suggestion?: (() => PickSuggestion | null) | "context" | "event" | { conversation: ID };
  onPick: (id: ID) => void;
  /** „Zuordnung lösen“ o. Ä. (oben) */
  clear?: PickExtra;
  /** „Neues Projekt aus dieser Mail“ o. Ä. (unten) */
  create?: PickExtra;
  /**
   * Aufgabe anlegen in einem Schritt (Rückmeldung 24.11.2026): Zuständige und Bucket als Chips neben dem Projekt
   * (features/tasks/TaskPickFields.tsx); Enter legt an. `onPick` gilt dann nicht.
   */
  task?: TaskPickMode;
}

export interface TaskPickMode {
  /** vorbelegte Zuständige; ohne Angabe ich */
  assignees?: ID[];
  /** legt an; gibt die neue Aufgabe zurück (null: nicht angelegt, der Aufrufer hat den Grund gemeldet) */
  onCreate: (target: TaskTarget) => ID | null;
}

/** Projektwahl zum Anlegen einer Aufgabe: Projekt, Zuständige und Bucket in einem Fenster */
export function openTaskPick(r: Omit<ProjectPickRequest, "onPick" | "task" | "clear" | "create"> & TaskPickMode): void {
  const { assignees, onCreate, ...rest } = r;
  openProjectPick({ ...rest, onPick: (projectId) => void onCreate({ projectId }), task: { assignees, onCreate } });
}

let request: ProjectPickRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openProjectPick(r: ProjectPickRequest): void {
  request = r;
  emit();
}

export function closeProjectPick(): void {
  if (!request) return;
  request = null;
  emit();
}

export function useProjectPick(): ProjectPickRequest | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => request,
    () => request,
  );
}
