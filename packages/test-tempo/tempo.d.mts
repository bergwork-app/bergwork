export type Urteil = "gruen" | "rot" | "nicht-gemessen";
export interface Messwert {
  ms: number;
  /** Eichaufgabe direkt davor und danach, Ruhewert dieser Maschine (ms) */
  vor: number;
  nach: number;
  ruhe: number | null;
  /** Load (1 min) je Thread */
  load: number;
}
export interface Eintrag {
  host: string;
  zeit: string;
  wert_ms: number;
  grenze_ms: number;
  eich_vor_ms: number;
  eich_nach_ms: number;
  eich_ruhe_ms: number | null;
  load_je_thread: number;
}
export const RUHIG: number;
export const VOLL: number;
export const SPIEL: number;
/** Meldung mit Eichbefehl für eine Maschine ohne Ruhewert */
export const UNGEEICHT: string;
export function uhr(): () => number;
export function eiche(): { cpu: number; wand: number };
export function ruhewert(): { cpu: number; wand: number } | null;
export function starte(art?: "cpu" | "wand"): () => Messwert;
export function schnellster(fn: () => unknown, n?: number): Messwert;
export function faktorVon(wert: Pick<Messwert, "vor" | "nach" | "ruhe">): number | null;
export function urteile(wert: Pick<Messwert, "ms" | "vor" | "nach" | "ruhe">, grenze: number): Urteil;
export function alsEintrag(wert: Messwert, grenze: number): Eintrag;
export function alsText(name: string, wert: Messwert, grenze: number): string;
