import { describe, expect, it } from "vitest";
import { fold, foldTerms, matcher } from "./fold";

describe("fold (eine Suchform für alle Suchen)", () => {
  it("Umlaute in beiden Schreibweisen und ohne Punkte", () => {
    for (const q of ["muhlenhof", "muehlenhof", "Mühlenhof", "MÜHLENHOF"]) expect(matcher(q)("Wohnanlage Mühlenhof"), q).toBe(true);
    expect(matcher("müller")("Mueller GmbH")).toBe(true);
    expect(matcher("koeln")("Köln")).toBe(true);
    expect(matcher("baer")("Bär")).toBe(true);
  });
  it("ß = ss", () => {
    expect(matcher("strasse")("Hauptstraße 4")).toBe(true);
    expect(matcher("straße")("Hauptstrasse 4")).toBe(true);
  });
  it("Trennzeichen zählen nicht", () => {
    expect(matcher("26014")("26-014 Mühlenhof")).toBe(true);
    expect(matcher("26-014")("26014")).toBe(true);
    expect(matcher("2026_03")("2026-03 Plan.pdf")).toBe(true);
    expect(matcher("lageplanpdf")("Lageplan.pdf")).toBe(true);
  });
  it("Akzente und Groß/klein", () => {
    expect(fold("Café ÉLAN")).toBe("cafe elan");
    expect(matcher("cafe")("Café")).toBe(true);
  });
  it("mehrere Wörter in beliebiger Reihenfolge, Trennzeichen allein fallen weg", () => {
    expect(matcher("hof 26014")("26-014 Mühlenhof")).toBe(true);
    expect(matcher("hof 99")("26-014 Mühlenhof")).toBe(false);
    expect(foldTerms("  -  Riedweg ")).toEqual(["riedweg"]);
  });
  it("Steuerzeichen der Suchtexte bleiben (domain/search.ts trennt damit Einträge)", () => {
    expect(fold("a\u0000b\u0001c")).toBe("a\u0000b\u0001c");
  });
});
