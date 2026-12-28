// #296: Spalten der Detailansicht passen in die Liste. Bis dahin kam „Geändert“ ab 470 px dazu, Name (≥ 200), Geändert,
// Größe, „…“ und Rand brauchen aber rund 500 – die Zeilen liefen samt „…“ unter das Vorschaufeld rechts.
import { describe, expect, it } from "vitest";
import { pickColumns, required } from "./columns";

const opts = { showLocation: false, inTrash: false, colWidths: {}, dateWidth: "148px" };

describe("Spalten der Detailansicht (#296)", () => {
  for (const w of [420, 470, 478, 500, 560, 720, 760, 940, 1000, 1400]) {
    it(`${w} px: alle Spalten passen`, () => {
      const cols = pickColumns(w, opts);
      expect(cols[0]!.key).toBe("name");
      expect(cols.at(-1)!.key).toBe("size");
      expect(required(cols)).toBeLessThanOrEqual(w);
    });
  }

  it("Reihenfolge des Zukommens: Geändert, dann Typ, dann Geändert von; breit alle", () => {
    expect(pickColumns(478, opts).map((c) => c.key)).toEqual(["name", "size"]);
    expect(pickColumns(560, opts).map((c) => c.key)).toEqual(["name", "modified", "size"]);
    expect(pickColumns(760, opts).map((c) => c.key)).toEqual(["name", "modified", "type", "size"]);
    expect(pickColumns(1400, opts).map((c) => c.key)).toEqual(["name", "modified", "by", "type", "size"]);
  });

  it("selbst gezogene Breiten zählen beim Einpassen", () => {
    const wide = pickColumns(760, { ...opts, colWidths: { modified: 320 } });
    expect(required(wide)).toBeLessThanOrEqual(760);
    expect(wide.find((c) => c.key === "modified")?.width).toBe("320px");
  });

  it("Papierkorb und Suche: Pflichtspalten bleiben", () => {
    expect(pickColumns(420, { ...opts, inTrash: true }).map((c) => c.key)).toEqual(["name", "size"]);
    expect(pickColumns(1400, { ...opts, inTrash: true }).map((c) => c.key)).toEqual(["name", "trashed", "type", "size"]);
    expect(pickColumns(560, { ...opts, showLocation: true }).map((c) => c.key)).toEqual(["name", "location", "size"]);
  });
});
