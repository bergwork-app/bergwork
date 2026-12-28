import { describe, expect, it } from "vitest";
import { decodeText, encodeText, fromBase64, toBase64 } from "./text-encoding";
import { losslessText } from "./stored-content";

describe("Textkodierung", () => {
  const text = "Projekt „Süd“ – Größe 5 €";
  it("UTF-8 mit und ohne BOM, UTF-16, Windows-1252 hin und zurück", () => {
    for (const encoding of ["utf-8", "utf-16le", "utf-16be", "windows-1252"] as const) {
      for (const bom of encoding === "windows-1252" ? [false] : [false, true]) {
        const bytes = encodeText(text, encoding, bom);
        const back = decodeText(bytes, bom || encoding !== "utf-16be" ? undefined : encoding);
        if (encoding === "utf-16le" && !bom) continue; // ohne BOM nicht erkennbar (wie jeder Editor)
        expect(back).toEqual({ text, encoding, bom });
      }
    }
  });

  it("erkennt Windows-1252 an ungültigem UTF-8", () => {
    const bytes = encodeText("Grüße", "windows-1252");
    expect(decodeText(bytes)).toEqual({ text: "Grüße", encoding: "windows-1252", bom: false });
    expect(encodeText("€ und 漢", "windows-1252")).toEqual(Uint8Array.from([0x80, 0x20, 0x75, 0x6e, 0x64, 0x20, 0x3f]));
  });

  it("Base64", () => {
    const bytes = encodeText(text);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
  });

  it("Text nur verlustfrei: UTF-8 ja; windows-1252, BOM, UTF-16 bleiben Rohdaten (Windows-Nachweis 21.11.)", () => {
    expect(losslessText(new TextEncoder().encode("Grüße"))).toBe("Grüße");
    expect(losslessText(Uint8Array.from([0x47, 0x72, 0xfc, 0xdf, 0x65]))).toBeNull(); // „Grüße“ in windows-1252
    expect(losslessText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41]))).toBeNull();
    expect(losslessText(Uint8Array.from([0xff, 0xfe, 0x41, 0x00]))).toBeNull();
  });
});
