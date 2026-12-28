// Kopie eines Termins ohne seine Projektzuordnung fürs Team (domain/event-links.ts). Eigenes Modul, weil Kalender und
// Zwischenablage im Startpfad liegen, die Zuordnungslogik aber erst mit dem Abgleich gebraucht wird.

import type { CalendarEvent } from "./types";

/** Kopie eines Termins (Duplizieren, Einfügen, Vorkommen lösen): eigene Besprechung, Schlüssel kommt von Outlook */
export function unlinkCopy(e: CalendarEvent): CalendarEvent {
  delete e.linkKey;
  delete e.ownProject;
  delete e.linked;
  delete e.projectConflict;
  delete e.linkError;
  return e;
}
