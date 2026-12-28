// Geräteberichte im Speicher (#340): dieselbe Schnittstelle wie die Bibliothek „berg:work-Daten“ (graph/geraete-berichte.ts,
// #344), von mehreren Geräten geteilt – für Tests und Vorschau. Zählt Schreiben und Lesen.

import type { GeraeteBericht, GeraeteBerichtSpeicher } from "./geraete-berichte";

export function speicherImSpeicher(): GeraeteBerichtSpeicher & { eintraege: Map<string, unknown>; geschrieben: number; gelesen: number } {
  const s = {
    eintraege: new Map<string, unknown>(),
    geschrieben: 0,
    gelesen: 0,
    async schreibeBericht(deviceId: string, bericht: Record<string, unknown>) {
      s.eintraege.set(deviceId, JSON.parse(JSON.stringify({ format: 1, deviceId, ...bericht })));
      s.geschrieben += 1;
      return true;
    },
    async leseBerichte(): Promise<GeraeteBericht[]> {
      s.gelesen += 1;
      return [...s.eintraege].map(([deviceId, x]) => ({ deviceId, bericht: JSON.parse(JSON.stringify(x)) as Record<string, unknown> }));
    },
  };
  return s;
}
