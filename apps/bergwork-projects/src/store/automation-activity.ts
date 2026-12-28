// Live-Stand der Automationen für die Titelleiste (Rückmeldung 21.11.2026: oben rechts zeigen, wenn gerade eine
// Automation läuft, wie bei den Downloads). Klein und ohne Abhängigkeiten, damit das
// ⚡-Symbol im Startpfad bleibt; die Engine (features/automations/engine.ts, nachgeladen) schreibt hinein.

import { useSyncExternalStore } from "react";

export interface LiveRun {
  /** Lauf-ID (bzw. Cursor-Schlüssel beim Nachholen) */
  id: string;
  automationId: string;
  name: string;
  /** worum es geht (Projekt, Mail …) bzw. „Nachholen“ */
  subject?: string;
  startedAt: number;
  /** zuletzt getan („Mail verschoben“): Details beim Aufklappen (shell/ActivityDetails.tsx) */
  step?: string;
  /** Nachholen: erledigt/gesamt */
  progress?: { done: number; total: number };
  kind: "run" | "catchup";
}

export interface AutomationActivity {
  running: LiveRun[];
  /** Automationen mit Hinweis (fehlende Rechte, Freigabe, Fehler, wartende Rückfrage) */
  problems: number;
}

let state: AutomationActivity = { running: [], problems: 0 };
const listeners = new Set<() => void>();

export const getActivity = () => state;

export function setActivity(patch: Partial<AutomationActivity>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function startLive(run: LiveRun) {
  setActivity({ running: [...state.running.filter((r) => r.id !== run.id), run] });
}

export function updateLive(id: string, patch: Partial<LiveRun>) {
  if (!state.running.some((r) => r.id === id)) return;
  setActivity({ running: state.running.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}

export function endLive(id: string) {
  if (state.running.some((r) => r.id === id)) setActivity({ running: state.running.filter((r) => r.id !== id) });
}

/** Änderungen beobachten (Tests, Dienste) */
export function onActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useActivity(): AutomationActivity {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}
