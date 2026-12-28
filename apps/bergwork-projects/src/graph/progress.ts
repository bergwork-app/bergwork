// Fortschritt des Abgleichs für die Verbindungsseite (shell/SignIn.tsx) und die Aktivitätenliste (shell/Transfers.tsx):
// aktueller Bereich mit Anzahl, damit man sieht, ob es läuft oder steht. Klein und ohne Abhängigkeiten (Startpfad).

import { useSyncExternalStore } from "react";
import { touchActivity } from "../platform/activity";

export type SyncStep = "account" | "mail" | "sharedMail" | "calendar" | "contacts" | "teams" | "tasks" | "notes" | "projects" | "files" | "apply" | "save";

export interface SyncProgress {
  step: SyncStep | null;
  count?: number;
  /** Bereich des Abrufs („planner“, „channels“, „calendar:…“): Details beim Aufklappen (shell/ActivityDetails.tsx) */
  area?: string;
  /** Teilfortschritt im Bereich (z. B. 3 von 12 Plänen) und woran gerade (Projekt, Kanal) */
  done?: number;
  total?: number;
  item?: string;
  /** Zeitpunkt der letzten Änderung (steht der Abgleich?) */
  at: number;
}

let progress: SyncProgress = { step: null, at: 0 };
const listeners = new Set<() => void>();
/** Teilfortschritt meldet den laufenden Abgleich höchstens so oft als „lebt“ (kein Neuzeichnen je Plan/Kanal) */
const TOUCH_MS = 1000;
let touchedAt = 0;

export function setSyncProgress(step: SyncStep | null, count?: number, area?: string): void {
  if (progress.step === step && progress.count === count && (area === undefined || progress.area === area)) return;
  progress = { step, count, area: area ?? (progress.step === step ? progress.area : undefined), at: Date.now() };
  // Fortschritt des laufenden Abgleichs (Wächter in platform/activity.ts: hängt er?)
  if (step) touchActivity("sync");
  touchedAt = Date.now();
  for (const l of listeners) l();
}

/**
 * Teilfortschritt im aktuellen Bereich: nur der Stand wird ersetzt, niemand wird benachrichtigt (die aufgeklappte
 * Aktivität liest ihn jede Sekunde); den Wächter weckt er höchstens einmal je Sekunde.
 */
export function setSyncDetail(done: number | undefined, total?: number, item?: string): void {
  progress = { ...progress, done, total, item };
  const now = Date.now();
  if (progress.step && now - touchedAt >= TOUCH_MS) {
    touchedAt = now;
    touchActivity("sync");
  }
}

export const getSyncProgress = () => progress;

export function useSyncProgress(): SyncProgress {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => progress,
    // serverseitig gerendert (Tests mit renderToString): kein Abgleich (ui/Ladeleiste.tsx liest das auch dort)
    () => IDLE,
  );
}

const IDLE: SyncProgress = { step: null, at: 0 };
