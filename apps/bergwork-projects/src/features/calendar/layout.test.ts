import { describe, expect, it } from "vitest";
import { coveredAt, hourHeight, layoutDay, unionRanges, visibleHours } from "./layout";

const by = <T extends string>(placed: { item: T }[]) => Object.fromEntries(placed.map((p) => [p.item, p])) as Record<T, ReturnType<typeof layoutDay<T>>[number]>;

describe("layoutDay", () => {
  it("gibt Blöcken ohne Überschneidung die volle Breite", () => {
    const p = by(layoutDay([{ item: "a", start: 60, end: 120 }, { item: "b", start: 120, end: 180 }]));
    expect(p.a).toMatchObject({ col: 0, cols: 1, span: 1, indent: 0 });
    expect(p.b).toMatchObject({ col: 0, cols: 1, span: 1, indent: 0 });
  });

  it("stellt fast gleichzeitig beginnende Blöcke nebeneinander", () => {
    const p = by(layoutDay([{ item: "a", start: 480, end: 600 }, { item: "b", start: 495, end: 540 }]));
    expect(p.a).toMatchObject({ col: 0, cols: 2, indent: 0 });
    expect(p.b).toMatchObject({ col: 1, cols: 2, indent: 0 });
  });

  it("legt deutlich später beginnende Blöcke eingerückt darüber", () => {
    const p = by(layoutDay([{ item: "a", start: 480, end: 720 }, { item: "b", start: 600, end: 660 }]));
    expect(p.a).toMatchObject({ col: 0, cols: 1, indent: 0 });
    expect(p.b).toMatchObject({ col: 0, cols: 1, indent: 1 });
    expect(p.b.z).toBeGreaterThan(p.a.z);
  });

  it("dehnt Blöcke nach rechts aus, wenn die Nachbarspalte frei ist", () => {
    const p = by(
      layoutDay([
        { item: "a", start: 480, end: 700 },
        { item: "b", start: 485, end: 520 },
        { item: "c", start: 490, end: 700 },
        { item: "d", start: 540, end: 600 },
      ]),
    );
    expect(p.a).toMatchObject({ col: 0, span: 1, cols: 3 });
    expect(p.b).toMatchObject({ col: 1, span: 1 });
    expect(p.c).toMatchObject({ col: 2, span: 1 });
    // d beginnt deutlich nach a: eingerückt über a, Spalte 1 ist dann frei (b vorbei)
    expect(p.d).toMatchObject({ col: 0, indent: 1, span: 2 });
  });

  it("stapelt bei zu schmalen Spalten nur noch eingerückt", () => {
    const items = [
      { item: "a", start: 480, end: 600 },
      { item: "b", start: 485, end: 600 },
      { item: "c", start: 490, end: 600 },
    ];
    const wide = by(layoutDay(items, { width: 300 }));
    expect(wide.c).toMatchObject({ col: 2, cols: 3 });
    const narrow = by(layoutDay(items, { width: 100, minCol: 48, indentPx: 12 }));
    expect(narrow.a).toMatchObject({ col: 0, cols: 1, indent: 0 });
    expect(narrow.b).toMatchObject({ col: 0, cols: 1, indent: 1 });
    expect(narrow.c).toMatchObject({ col: 0, cols: 1, indent: 2 });
  });

  it("begrenzt die Einrückung auf die Mindestbreite", () => {
    const items = [
      { item: "a", start: 480, end: 720 },
      { item: "b", start: 540, end: 720 },
      { item: "c", start: 600, end: 720 },
    ];
    const p = by(layoutDay(items, { width: 90, minCol: 64, indentPx: 12 }));
    expect(p.b.indent).toBe(1);
    expect(p.c.indent).toBe(2);
    const q = by(layoutDay(items, { width: 80, minCol: 64, indentPx: 12 }));
    expect(q.c.indent).toBe(1);
  });

  it("trennt unabhängige Gruppen", () => {
    const p = by(layoutDay([{ item: "a", start: 0, end: 60 }, { item: "b", start: 10, end: 60 }, { item: "c", start: 120, end: 180 }]));
    expect(p.a.cols).toBe(2);
    expect(p.c.cols).toBe(1);
  });
});

describe("coveredAt", () => {
  it("findet den Beginn des darüberliegenden Blocks", () => {
    const placed = layoutDay([
      { item: "a", start: 480, end: 720 },
      { item: "b", start: 540, end: 600 },
      { item: "c", start: 800, end: 900 },
    ]);
    const a = placed.find((p) => p.item === "a")!;
    const b = placed.find((p) => p.item === "b")!;
    expect(coveredAt(placed, a)).toBe(540);
    expect(coveredAt(placed, b)).toBeUndefined();
  });

  it("ignoriert Blöcke in anderen Spalten", () => {
    const placed = layoutDay([
      { item: "a", start: 480, end: 720 },
      { item: "b", start: 490, end: 720 },
    ]);
    expect(coveredAt(placed, placed[0]!)).toBeUndefined();
  });
});

describe("unionRanges", () => {
  it("vereinigt überlappende Zeiträume", () => {
    expect(unionRanges([{ start: 60, end: 120 }, { start: 0, end: 30 }, { start: 100, end: 200 }])).toEqual([
      { start: 0, end: 30 },
      { start: 60, end: 200 },
    ]);
  });
});

describe("sichtbarer Stundenbereich (Rückmeldung 20.11.: 6–20 Uhr, Rest scrollen)", () => {
  it("6–20 Uhr bei üblicher Arbeitszeit, erweitert um frühe/späte Arbeitszeit", () => {
    expect(visibleHours("08:00", "17:00")).toEqual({ from: 6, to: 20 });
    expect(visibleHours("05:30", "16:00")).toEqual({ from: 4, to: 20 });
    expect(visibleHours("09:00", "21:30")).toEqual({ from: 6, to: 23 });
    expect(visibleHours("00:00", "24:00")).toEqual({ from: 0, to: 24 });
  });
  it("Stundenhöhe füllt die Höhe, nie kleiner als 38 px", () => {
    expect(hourHeight(700, { from: 6, to: 20 })).toBe(50);
    // nie kleiner, als ein 30-min-Termin mit Mindesthöhe braucht (#299)
    expect(hourHeight(300, { from: 6, to: 20 })).toBe(38);
    expect(hourHeight(0, { from: 6, to: 20 })).toBe(48);
  });
});
