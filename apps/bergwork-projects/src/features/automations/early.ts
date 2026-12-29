// Eigene Änderungen vor dem Start der Automationen (#241-Nachfrage, Rückmeldung 27.11.2026): Die Engine hört erst am Ende
// des Starts zu (platform/session.ts `startDesktop`, nach dem Einlesen, Dateiabgleich, Schnittstelle). Wer in diesen
// Sekunden eine Mail zuordnet, ein Projekt anlegt …, bekam kein Ereignis – „Mailanhänge ablegen“ lief nie für diese Mail,
// und nichts holte es nach (das Nachholen über den Cursor sieht nur neu eingegangene Mails). Darum zeichnet dieser kleine
// Baustein ab dem ersten Bild die eigenen Änderungen auf; die Engine spielt sie beim Start einmal nach
// (features/automations/engine.ts `startAutomations`). Liegt im Startpfad, darum ohne weitere Abhängigkeiten.

import type { State } from "../../domain/types";
import { onStateChange } from "../../store/store";

export type EarlyChange = readonly [prev: State, next: State];

/** Abgeholtes: Änderungen, seit wann aufgezeichnet wurde (≈ erstes Bild) und wie viele über dem Deckel verworfen wurden */
export interface EarlyTake {
  changes: EarlyChange[];
  /** ms seit dem Beginn der Aufzeichnung; null = nie aufgezeichnet (Projektfenster, Tests) */
  sinceMs: number | null;
  dropped: number;
}

/** höchstens so viele (danach geht nichts mehr verloren, was die Engine nicht ohnehin nachholt: alles Weitere gilt als neu) */
export const EARLY_MAX = 50;
let buffer: EarlyChange[] | null = null;
let off: (() => void) | null = null;
let startedAt = 0;
let dropped = 0;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** ab jetzt eigene Änderungen an Mails, Projekten, Aufgaben, Dateien merken (Hauptfenster, vor dem Start der Engine) */
export function recordEarly(): void {
  if (buffer) return;
  buffer = [];
  startedAt = now();
  dropped = 0;
  off = onStateChange((prev, next, source) => {
    if (source !== "mutate" || !buffer) return;
    if (prev.conversations === next.conversations && prev.mails === next.mails && prev.projects === next.projects && prev.tasks === next.tasks && prev.files === next.files) return;
    // über dem Deckel: zählen (die Engine meldet es), nicht aufheben
    if (buffer.length >= EARLY_MAX) dropped += 1;
    else buffer.push([prev, next]);
  });
}

/** Aufgezeichnetes abholen und das Aufzeichnen beenden (einmal) */
export function takeEarly(): EarlyTake {
  off?.();
  off = null;
  const out: EarlyTake = { changes: buffer ?? [], sinceMs: buffer ? Math.round(now() - startedAt) : null, dropped };
  buffer = null;
  dropped = 0;
  return out;
}
