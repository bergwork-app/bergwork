// Abbildung des Zustands aus #334 (platform/ablage-zustand.ts `ablageZustand`) auf die Ansicht „Ablagen“
// (schnittstelle.ts). Rein, ohne Oberfläche (Tests in aus334.test.ts).

import type { AblageZustand, Leseweg, LokalZustand } from "./schnittstelle";

/** Teil von #334 `AblageZustand`, den die Ansicht liest (gleiche Felder wie dort) */
export interface Z334 {
  ablage: string;
  m365: { laufwerk?: string; item?: string; pfad: string; bibliothek: string; webUrl?: string } | null;
  lokal: {
    pfad: string | null;
    vorhanden: boolean | null;
    sync: "sync" | "verknüpfung" | "keiner" | "anderes Konto" | "unbekannt";
    passt: boolean | null;
    gewaehlt: boolean;
    grund?: string;
  };
  leseweg: { weg: "lokal" | "online" | "keiner"; warum: string };
  vergleich: { at: number; lokal: { ordner: number; dateien: number; darunter: number } | null; online: { ordner: number; dateien: number; darunter: number }; gross: boolean } | null;
}

const summe = (k: { ordner: number; dateien: number; darunter: number }) => k.ordner + k.dateien + k.darunter;

/** Lokaler Zustand aus Sync-Art, „passt“, „vorhanden“ und Grund */
export function lokalZustand(z: Z334["lokal"]): LokalZustand {
  if (z.pfad && z.vorhanden === false) return "missing";
  if (z.grund === "Ordner fehlt") return "missing";
  if (!z.pfad) return "notSynced";
  if (z.sync === "anderes Konto" || z.grund === "anderes Konto") return "otherAccount";
  if (z.passt === false) return "mismatch";
  if (z.sync === "verknüpfung") return "shortcut";
  if (z.sync === "sync") return "synced";
  return "chosen";
}

/** Lokaler Teil, Leseweg und Vergleich der Ansicht aus dem Zustand von #334 */
export function aus334(z: Z334, lokal: boolean): Pick<AblageZustand, "lokal" | "liest" | "vergleich"> {
  const weg: Leseweg = z.leseweg.weg === "lokal" ? "local" : "online";
  const fest: Leseweg | undefined = z.leseweg.warum === "online gestellt" ? "online" : undefined;
  const v = z.vergleich;
  return {
    lokal: lokal ? { zustand: lokalZustand(z.lokal), ...(z.lokal.pfad ? { pfad: z.lokal.pfad } : {}), ...(z.lokal.gewaehlt ? { gewaehlt: true as const } : {}) } : null,
    liest: { weg, ...(fest ? { fest } : {}) },
    ...(v ? { vergleich: { lokal: v.lokal ? summe(v.lokal) : null, online: summe(v.online), gross: v.gross, at: v.at } } : {}),
  };
}
