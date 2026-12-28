// Zahlen sprachabhängig (Website-Abnahme 18.11.2026: Englisch zeigte „2,1 MB“): Dateigrößen in der Oberflächensprache,
// Zahlen in generierten Beispieldokumenten in der Sprache der Beispieldaten; englische Pläne ohne deutsche Orte.
import { afterEach, describe, expect, it } from "vitest";
import { fmtBytes, fmtNumber } from "./format";
import { setLangPref } from "./index";
import { fmtSize } from "../ui/primitives";
import { demoProfile } from "../demo/profiles";

afterEach(async () => {
  await setLangPref("de");
});

describe("Dateigrößen", () => {
  it("Deutsch mit Komma", () => {
    expect(fmtBytes(2_202_009)).toBe("2,1 MB");
    expect(fmtBytes(3_221_225_472)).toBe("3,00 GB");
    expect(fmtBytes(18_220)).toBe("18 KB");
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(undefined)).toBe("");
    expect(fmtSize(1_842_331)).toBe("1,8 MB");
  });
  it("Englisch mit Punkt", async () => {
    await setLangPref("en");
    expect(fmtBytes(2_202_009)).toBe("2.1 MB");
    expect(fmtBytes(3_221_225_472)).toBe("3.00 GB");
    expect(fmtSize(1_842_331)).toBe("1.8 MB");
    expect(fmtNumber(1234.5)).toMatch(/^1,234\.5$/);
  });
});

describe("Beispieldokumente", () => {
  const german = /[äöüß]|Oberried|Talheim|Grünau|Kirchberg|Mühlhausen|Lindach|Lindau|Seefelden|straße|weg\b|platz\b/i;
  for (const flavor of ["standard", "allgemein"] as const) {
    it(`${flavor}: englischer Plan ohne deutsche Orte und Straßen`, () => {
      const p = demoProfile(flavor, "en");
      for (const name of [...p.plan.areas, ...p.plan.streets, p.plan.areaLabel, p.plan.title]) expect(name).not.toMatch(german);
    });
  }
  it("Koordinatenliste mit dem Dezimalzeichen der Beispielsprache", () => {
    const de = demoProfile("standard", "de").docTable.row(1, 1);
    const en = demoProfile("standard", "en").docTable.row(1, 1);
    expect(de[1]).toBe("32888,524");
    expect(en[1]).toBe("32888.524");
    expect(de[3]).toBe("512,13");
    expect(en[3]).toBe("512.13");
  });
});
