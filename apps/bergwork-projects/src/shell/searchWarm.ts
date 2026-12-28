// Suchtexte für Strg K im Leerlauf vorbauen (Rückmeldung 22.11.2026: die gemeinsame Suchform darf Strg K nicht spürbar
// langsamer machen). Nach dem Start (alle Bereiche geparst, App.tsx) und nach jeder Änderung – kurz gewartet, damit
// Tipp- und Ziehfolgen nicht jedes Mal anstoßen. Nachgezogen werden nur geänderte Einträge und Listen
// (domain/search.ts `warmSearch`). Nachgeladen, nicht im Startpfad.

import { warmSearch } from "../domain/search";
import { getState, subscribe } from "../store/store";

/** Ruhe nach einer Änderung, bevor nachgezogen wird */
const SETTLE_MS = 1500;

let started = false;

export function startSearchWarm(): void {
  if (started) return;
  started = true;
  let running = false;
  let again = false;
  let version = 0;
  const run = async () => {
    if (running) return void (again = true);
    running = true;
    do {
      again = false;
      const mine = version;
      await warmSearch(getState(), { isStale: () => mine !== version });
    } while (again);
    running = false;
  };
  let timer = 0;
  subscribe(() => {
    version += 1;
    clearTimeout(timer);
    timer = window.setTimeout(() => void run(), SETTLE_MS);
  });
  void run();
}
