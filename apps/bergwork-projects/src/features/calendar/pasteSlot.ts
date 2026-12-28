// Wohin Strg V einen Termin legt: der Zeitpunkt unter dem Mauszeiger (Zeitraster bzw. Monatstag).
// Ohne Zeiger über dem Kalender gilt der Fokustag mit der Uhrzeit des kopierten Termins.

import type { ID } from "../../domain/types";

export interface Slot {
  /** Beginn (Zeitraster: auf 15 min gerundet) */
  at: Date;
  /** Monatsansicht: nur der Tag zählt, die Uhrzeit kommt vom Termin */
  dayOnly: boolean;
  userId: ID | null;
}

let slot: Slot | null = null;

export const setPasteSlot = (next: Slot | null) => {
  slot = next;
};
export const pasteSlot = () => slot;
