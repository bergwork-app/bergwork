export type Ergebnis = "gruen" | "rot" | "nicht-gemessen";
export interface Zeile {
  projekt?: string;
  test: string;
  /** Zeile des Tests in seiner Datei: zum Nachholen, wenn er auf der anderen Maschine anders heißt */
  zeile?: number;
  /** "entfallen": den Test gibt es nicht mehr */
  ergebnis: Ergebnis | "entfallen";
  commit?: string;
  unsauber?: boolean;
  host?: string;
  zeit?: string;
  wert_ms?: number;
  grenze_ms?: number;
  eich_vor_ms?: number | null;
  eich_nach_ms?: number | null;
  eich_ruhe_ms?: number | null;
  load_je_thread?: number;
  /** Anteil der Maschine, den fremde Prozesse im Messfenster belegt haben (fremdlast.mjs) */
  fremd?: number;
  [weitere: string]: unknown;
}
export interface Offen extends Zeile { mal: number; seit: string }
export interface Naechte { [test: string]: { naechte: number; seit: string; zuletzt: string } }
export const NICHT_GEMESSEN: "nicht-gemessen";
export const NAECHTE_LAUT: number;
export function melde(eintrag: Zeile): Zeile | null;
export function lies(dir?: string): Zeile[];
export function zeilenAus(text: string): Zeile[];
export function offene(zeilen: Zeile[], optionen?: { commit?: string; projekt?: string; enthaelt?: (alt: string, neu: string) => boolean }): Offen[];
export function istVorfahr(alt: string, neu: string): boolean;
export function zaehleNaechte(stand: Naechte, zeilen: Zeile[], datum: string): Naechte;
export function alsZeile(z: Zeile): string;
export function nachtAbschnitt(offen: Offen[], stand: Naechte): string;
