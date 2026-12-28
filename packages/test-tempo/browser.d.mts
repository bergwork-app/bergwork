import type { Anteile } from "./fremdlast.mjs";
import type { Messwert, Urteil } from "./tempo.mjs";
export const FREI: number;
export const SPIEL_BROWSER: number;
export function urteileImBrowser(wert: Pick<Messwert, "ms" | "vor" | "nach" | "ruhe">, anteile: Anteile | null, grenze: number): Urteil;
