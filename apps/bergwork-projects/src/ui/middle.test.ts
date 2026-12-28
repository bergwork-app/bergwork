// #237: Toast-Text in Anfang und Ende teilen (Mitte gekürzt per CSS)
import { describe, expect, it } from "vitest";
import { splitMiddle } from "./middle";

describe("splitMiddle", () => {
  it("kurzer Text bleibt ganz", () => {
    expect(splitMiddle("Nach „Pläne“ verschoben")).toEqual(["Nach „Pläne“ verschoben", ""]);
  });

  it("langer Text: Ende ab einem Wortanfang, zusammen wieder der ganze Text", () => {
    const name = "Bestandsunterlagen und Vermessungsergebnisse Bauabschnitt 3b Teil 2 von 3 Verlängerung bis Ende 2027";
    const text = `Nach „${name}“ verschoben`;
    const [head, tail] = splitMiddle(text);
    expect(head + tail).toBe(text);
    expect(tail.endsWith("“ verschoben")).toBe(true);
    expect(tail.startsWith(" ")).toBe(true);
    expect(Array.from(tail).length).toBeLessThanOrEqual(24);
  });

  it("ohne Leerzeichen am Ende (Pfad, langer Name): genau die letzten Zeichen, keine halben Zeichen", () => {
    const text = `Nach „${"X".repeat(40)}_Ærø-測量🏗️_Ende“`;
    const [head, tail] = splitMiddle(text, 12);
    expect(head + tail).toBe(text);
    expect(Array.from(tail).length).toBe(12);
  });
});
