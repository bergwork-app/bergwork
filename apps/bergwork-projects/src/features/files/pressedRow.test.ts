// #273: Klick während die Liste nachrückt – gilt der gedrückten Zeile, höchstens einmal je Griff, mit Protokollzeile
import { describe, expect, it } from "vitest";
import { PRESSED_MAX_MS, PRESSED_MAX_PX, pressedLogText, takePressed, type Pressed } from "./pressedRow";

const down = (): { current: Pressed | null } => ({ current: { id: "f-1", at: 1000, x: 100, y: 200 } });
const click = (o: Partial<{ x: number; y: number; now: number; onRow: boolean; button: number }> = {}) => ({ x: 102, y: 201, now: 1180, onRow: false, button: 0, ...o });

describe("takePressed (#273)", () => {
  it("Klick auf der Liste im selben Griff: gedrückte Zeile, Abstand und Dauer", () => {
    expect(takePressed(down(), click())).toEqual({ id: "f-1", px: 2, ms: 180 });
  });

  it("höchstens einmal je Griff: der Merker ist danach leer", () => {
    const ref = down();
    expect(takePressed(ref, click())).not.toBeNull();
    expect(ref.current).toBeNull();
    expect(takePressed(ref, click())).toBeNull();
  });

  it("nicht bei Klick auf eine Zeile, anderer Taste, Ziehen oder zu langem Drücken (Merker trotzdem leer)", () => {
    for (const c of [click({ onRow: true }), click({ button: 2 }), click({ x: 100 + PRESSED_MAX_PX + 1 }), click({ now: 1000 + PRESSED_MAX_MS + 1 })]) {
      const ref = down();
      expect(takePressed(ref, c)).toBeNull();
      expect(ref.current).toBeNull();
    }
    expect(takePressed({ current: null }, click())).toBeNull();
  });

  it("Protokollzeile ohne Namen, mit Abstand und Dauer", () => {
    expect(pressedLogText({ px: 2, ms: 180 })).toBe("Klick: Liste rückte während des Klicks, gedrückte Zeile übernommen (2 px, 180 ms)");
  });
});
