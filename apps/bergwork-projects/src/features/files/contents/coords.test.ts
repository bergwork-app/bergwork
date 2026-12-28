// #181: Erkennen einer eingegebenen Koordinate, Beschriftung des geratenen Systems, eindeutige Schreibweise einer Deutung
import { describe, expect, it } from "vitest";
import { explicitQuery, looksLikeCoordinate, readingLabel, systemLabel } from "./coords";

describe("Koordinatensuche (Seite)", () => {
  it("erkennt Koordinaten, nicht Namen, Daten oder Beträge", () => {
    for (const q of ["32513223.539 5403015.518", "513223 5403015", "3513304,51 5404737,60", "48.7800, 9.1800", "33U 391779 5820072", "R 3513304 H 5404737"]) expect(looksLikeCoordinate(q), q).toBe(true);
    for (const q of ["Plan 2026", "26-014 Neubau", "2026-11-25", "Rechnung 1.234,56", "48 9", "Musterstraße 12"]) expect(looksLikeCoordinate(q), q).toBe(false);
  });

  it("nennt das System und ob es geraten ist", () => {
    expect(systemLabel("utm32")).toBe("UTM 32");
    expect(systemLabel("gk3")).toBe("GK 3");
    expect(systemLabel("wgs")).toBe("WGS84");
    expect(readingLabel({ system: "utm32", lat: 48.78, lon: 9.18, x: 513223.5, y: 5403015.5, guessed: true })).toBe("UTM 32, geraten");
    expect(readingLabel({ system: "gk3", lat: 48.78, lon: 9.18, x: 3513304.5, y: 5404737.6, guessed: false })).toBe("GK 3");
  });

  it("eine andere Deutung steht danach eindeutig in der Suchzeile", () => {
    expect(explicitQuery({ system: "utm33", lat: 48.8, lon: 9.2, x: 513223.5391, y: 5403015.518, guessed: true })).toBe("33U 513223.539 5403015.518");
    expect(explicitQuery({ system: "gk5", lat: 48.8, lon: 9.2, x: 5404737.6, y: 5513304.51, guessed: true })).toBe("5404737.6 5513304.51");
    expect(explicitQuery({ system: "wgs", lat: 48.78000012, lon: 9.18, x: 9.18, y: 48.78, guessed: false })).toBe("48.78, 9.18");
  });
});
