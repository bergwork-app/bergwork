// Strg K (#246): Treffer, die in der Desktop-App der Datei-Index liefert (Koordinatensuche #181, PDF-Volltext). Die
// Web-Vorschau hat keinen Index; Tests geben sie über `globalThis.__bwTestIndex` vor (shell/paletteFiles.ts). Alle
// Dateien gibt es im Beispielmandanten (domain/seed.ts, „Neubau Sonnenhain“), Werte synthetisch.
import type { Page } from "@playwright/test";

/** Gesuchte Koordinate (WGS84) – liegt in der Box der Bestandsaufnahme */
export const COORD_QUERY = "47.80207, 9.43950";

export const SUCHE_INDEX = {
  coords: {
    readings: [{ system: "wgs", lat: 47.80207, lon: 9.4395, x: 9.4395, y: 47.80207, guessed: false }],
    chosen: 0,
    reading: { system: "wgs", lat: 47.80207, lon: 9.4395, x: 9.4395, y: 47.80207, guessed: false },
    hits: [
      { rootId: "root:p-sonnenhain", rel: "03_Messung/Bestandsaufnahme/Sonnenhain_Bestand.csv", name: "Sonnenhain_Bestand.csv", system: "gk3", distance: 0, points: 48, bounds: [47.8012, 9.4381, 47.8029, 9.4409] },
      { rootId: "root:p-sonnenhain", rel: "09_Software/VermCAD/Export/Sonnenhain_Absteckung.dxf", name: "Sonnenhain_Absteckung.dxf", system: "utm32", distance: 81, points: 12, bounds: [47.8027, 9.4404, 47.8034, 9.4416] },
      { rootId: "root:p-sonnenhain", rel: "04_Planung/Lageplan/Lageplan_Sonnenhain_Entwurf.pdf", name: "Lageplan_Sonnenhain_Entwurf.pdf", system: "gk3", distance: 420, points: 6, bounds: [47.7979, 9.4426, 47.7991, 9.4447] },
    ],
    total: 3,
    micros: 900,
  },
  contents: [
    {
      key: "root:p-sonnenhain|03_Messung/Messprotokolle/2026-11_Bestandsaufnahme_Protokoll.pdf",
      rootId: "root:p-sonnenhain",
      rel: "03_Messung/Messprotokolle/2026-11_Bestandsaufnahme_Protokoll.pdf",
      name: "2026-11_Bestandsaufnahme_Protokoll.pdf",
      source: "local",
      ocr: false,
      unit: "page",
      spots: [
        { page: 3, line: 14, parts: ["Höhenanschluss über ", "Kanaldeckel", " KD 14 (Sonnenhalde 7), Abweichung 4 mm"] },
        { page: 5, line: 2, parts: ["", "Kanaldeckel", " KD 15 nicht zugänglich, überparkt"] },
      ],
      more: 0,
    },
  ],
};

/** Vor dem ersten Laden setzen (die Suche liest sie bei jeder Eingabe) */
export async function withSucheIndex(page: Page): Promise<void> {
  await page.addInitScript((index) => void ((globalThis as { __bwTestIndex?: unknown }).__bwTestIndex = index), SUCHE_INDEX);
}
