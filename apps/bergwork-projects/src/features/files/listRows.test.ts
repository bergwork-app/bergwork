import { describe, expect, it } from "vitest";
import { layoutRows, rowAt, type ListGroup } from "./listRows";

const g = (key: string, count: number, collapsed = false): ListGroup => ({ key, label: key, count, collapsed });

describe("Zeilen des Listenrasters mit Gruppenköpfen", () => {
  it("ohne Gruppen: eine Rasterzeile je `cols` Einträge, wie bisher", () => {
    const { rows, height } = layoutRows(7, undefined, 3, 30, 36);
    expect(rows.map((r) => [r.from, r.to])).toEqual([[0, 3], [3, 6], [6, 7]]);
    expect(height).toBe(90);
  });

  it("jede Gruppe beginnt mit ihrem Kopf in einer neuen Zeile; zugeklappte zeigen nur den Kopf", () => {
    const { rows, height } = layoutRows(9, [g("today", 4), g("yesterday", 3, true), g("older", 2)], 3, 30, 36);
    expect(rows.map((r) => (r.group !== undefined ? `kopf ${r.group}` : `${r.from}-${r.to}`))).toEqual(["kopf 0", "0-3", "3-4", "kopf 1", "kopf 2", "7-9"]);
    expect(height).toBe(36 * 3 + 30 * 3);
    // Lage für das Zeilenfenster: Zeile, die bei y = 100 sichtbar ist (Kopf 0: 0–36, 0-3: 36–66, 3-4: 66–96, Kopf 1: 96–132)
    expect(rowAt(rows, 100)).toBe(3);
    expect(rowAt(rows, 0)).toBe(0);
    expect(rowAt(rows, 10_000)).toBe(rows.length);
  });
});
