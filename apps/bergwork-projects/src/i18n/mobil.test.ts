import { describe, expect, it } from "vitest";
import { mobilDe, mobilEn } from "./mobil";
import { mobil3De, mobil3En } from "./mobil3";
import { einrichtungDe, einrichtungEn } from "./einrichtung";

describe("Texte der Handy-Ansichten", () => {
  it("Englisch hat dieselben Schlüssel und Platzhalter", () => {
    const de = mobilDe as Record<string, unknown>;
    const en = mobilEn as Record<string, unknown>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    const holes = (v: unknown) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(de)) expect(holes(en[k]), k).toEqual(holes(de[k]));
  });

  it("Etappe 3: Englisch hat dieselben Schlüssel und Platzhalter, kein Gendern", () => {
    const de = mobil3De as Record<string, unknown>;
    const en = mobil3En as Record<string, unknown>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    const holes = (v: unknown) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(de)) expect(holes(en[k]), k).toEqual(holes(de[k]));
    for (const [k, v] of Object.entries(mobil3De)) expect(JSON.stringify(v), k).not.toMatch(/:innen|\*innen|_innen|Innen\b/);
  });

  it("Android-App: Englisch hat dieselben Schlüssel und Platzhalter, kein Gendern", () => {
    const de = Object.fromEntries(Object.entries(einrichtungDe).filter(([k]) => k.startsWith("android."))) as Record<string, unknown>;
    const en = Object.fromEntries(Object.entries(einrichtungEn).filter(([k]) => k.startsWith("android."))) as Record<string, unknown>;
    expect(Object.keys(de).length).toBeGreaterThan(5);
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    const holes = (v: unknown) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(de)) expect(holes(en[k]), k).toEqual(holes(de[k]));
    for (const [k, v] of Object.entries(de)) expect(JSON.stringify(v), k).not.toMatch(/:innen|\*innen|_innen|Innen\b/);
  });

  it("kein Gendern (generisches Maskulinum)", () => {
    for (const [k, v] of Object.entries(mobilDe)) expect(JSON.stringify(v), k).not.toMatch(/:innen|\*innen|_innen|Innen\b/);
  });
});
