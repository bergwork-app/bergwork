// Team-Daten des Überblicks (#343): Berichte der Geräte im Team, wie der Abgleich sie übernommen hat (#340,
// graph/geraete-sync.ts: Bibliothek „berg:work-Daten“ aus #344, `geraete/<Gerät>.json`, höchstens alle 15 min gelesen).
// Ohne Bibliothek gibt es keine Berichte – die Liste ist leer und der Überblick blendet den Bereich Team aus.
//
// Die Typen hier sind der Teil von `domain/geraete-bericht.ts` `GeraeteBericht`, den der Überblick liest. `konflikte`
// (Dateikonflikte je Gerät) und `konto` (OneDrive-Konto bei „anderes Konto“) liefert #340 nicht: Dateinamen gehören
// nicht in den Bericht, und #334 kennt das fremde Konto nicht. Fehlen sie, zeigt der Überblick „—“ bzw. nur die Lage.

import { getState, subscribe } from "../../store/store";

/** Zustandsklasse des lokalen Orts (#334 `SyncArt` mit „vorhanden“ und „passt“), wie #340 */
export type LokalKlasse = "sync" | "verknüpfung" | "keiner" | "anderes Konto" | "fehlt" | "passt nicht" | "gewählt";

export interface BerichtAblage {
  /** Kennung der Ablage, im Team gleich: „main“, Ablage-ID */
  id: string;
  art: "main" | "company" | "project" | "other";
  /** null = Gerät ohne lokale Ablagen (Web, Handy) */
  lokal: LokalKlasse | null;
  liest: "lokal" | "online" | "keiner";
  vergleich?: { lokal: number | null; online: number; gross: boolean };
}

/** Dateikonflikt (Annahme, s. o.): eine Datei, zwei Stände */
export interface BerichtKonflikt {
  datei: string;
  ablage?: string;
  /** wer wann (Anzeigename, ISO) */
  staende?: { name: string; at: string }[];
}

export interface GeraeteBericht {
  /** zufällige Gerätekennung */
  geraet: string;
  person: { aad: string; name?: string };
  /** Gerätename */
  name?: string;
  app?: string;
  /** windows, darwin, web, ios, android */
  plattform?: string;
  /** zuletzt gesehen (ISO) */
  seen: string;
  drossel: boolean;
  /** Online-Ausweichablagen der letzten 24 h (#340) */
  ausweich24h?: number;
  ablagen: BerichtAblage[];
  konflikte?: BerichtKonflikt[];
  /** Konto des OneDrive-Clients bei „anderes Konto“ (nur Anzeige im Detail) */
  konto?: string;
}

let letzte: unknown;
let liste: readonly GeraeteBericht[] = [];

/** Berichte der anderen Geräte im Team (auch eigene weitere Geräte, ohne dieses); leer = keine Team-Daten */
export function leseBerichte(): readonly GeraeteBericht[] {
  const g = getState().graph?.geraete;
  if (g !== letzte) {
    letzte = g;
    liste = Object.values(g?.berichte ?? {}).filter((b) => b.geraet !== g?.selbst);
  }
  return liste;
}

export const berichteAbo = {
  subscribe: (l: () => void) => subscribe(l),
  stand: leseBerichte,
};
