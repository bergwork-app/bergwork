// #182 Format raten bei unbekannter Endung (.dat mal Text, mal XML)
import { describe, expect, it } from "vitest";
import { guessKind } from "./guess";
import { previewKindOf } from "./formats";
import { stagesFor } from "./FilePreview";
import { bytesSource } from "./source";

const enc = (s: string) => new TextEncoder().encode(s);

describe("#182 Format am Inhalt", () => {
  it(".dat-Endung hat keine eigene Darstellung – darum wird geraten", () => {
    expect(previewKindOf("Messung.dat")).toBeNull();
  });

  it("XML, JSON und Text: Textansicht, Format sichtbar", () => {
    expect(guessKind(enc('<?xml version="1.0"?>\n<Projekt><Name>A</Name></Projekt>'))).toEqual({ kind: "text", options: ["text"], format: "XML" });
    expect(guessKind(enc('{"a": 1, "b": [1, 2]}'))).toEqual({ kind: "text", options: ["text"], format: "JSON" });
    expect(guessKind(enc("Protokoll vom Montag\nalles in Ordnung\n"))).toEqual({ kind: "text", options: ["text"] });
    // Windows-1252 (Umlaute aus alten Programmen) bleibt Text
    expect(guessKind(new Uint8Array([0x48, 0xf6, 0x68, 0x65, 0x20, 0x31, 0x32, 0x0d, 0x0a, 0x53, 0xfc, 0x64]))?.kind).toBe("text");
  });

  it("Tabelle und Messdaten: umschaltbar zwischen Text, Tabelle und Punkten", () => {
    expect(guessKind(enc("Datum;Wert;Einheit\n2026-11-25;12,5;mm\n2026-11-26;13,1;mm\n2026-11-27;12,9;mm\n"))).toEqual({ kind: "csv", options: ["text", "csv"] });
    const koo = "1001 4512345.12 5412345.67 312.40\n1002 4512350.01 5412349.99 312.55\n1003 4512360.00 5412355.10 312.61\n";
    expect(guessKind(enc(koo))).toEqual({ kind: "survey", options: ["text", "survey"] });
    expect(guessKind(enc(koo.replace(/ /g, ";")))).toEqual({ kind: "survey", options: ["text", "csv", "survey"] });
    expect(guessKind(enc("110001+0000000000001001 81..10+0000000032512345 82..10+0000000005321000\n"))?.kind).toBe("survey");
    expect(guessKind(enc('<?xml version="1.0"?><LandXML version="1.2"><CgPoints/></LandXML>'))).toEqual({ kind: "survey", options: ["text", "survey"], format: "XML" });
  });

  it("Signaturen und Binäres", () => {
    expect(guessKind(enc("%PDF-1.7\n%âãÏÓ"))?.kind).toBe("pdf");
    expect(guessKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.kind).toBe("image");
    expect(guessKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))?.kind).toBe("zip");
    expect(guessKind(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x00, 0x00, 0x10, 0x00, 0x05, 0x06]))).toBeNull();
    expect(guessKind(new Uint8Array())).toBeNull();
  });

  it("geratene Art bekommt die eigene Stufe", () => {
    const src = bytesSource("Messung.dat", enc("a"));
    const env = { graph: false, windows: false, native: false };
    expect(stagesFor(src, null, env)).toEqual(["none"]);
    expect(stagesFor(src, "text", env)).toEqual(["own", "none"]);
  });
});
