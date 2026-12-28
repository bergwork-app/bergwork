// Darstellung der Mail-Ansicht (Rückmeldung 27.11.2026, 10:15: die Chat-Ansicht wird Standard): Verlauf ist Standard,
// Klassisch bleibt im „…“-Menü wählbar. Die Wahl gilt je Fenster (ui/ansicht.ts) mit einem Startwert je Gerät.

export type Darstellung = "classic" | "verlauf";

/** Startwert der Darstellung auf diesem Gerät (zuletzt gewählt); Specs der klassischen Darstellung setzen ihn ausdrücklich */
export const LAYOUT_START = "mail:layoutStart";
export const STANDARD_DARSTELLUNG: Darstellung = "verlauf";
