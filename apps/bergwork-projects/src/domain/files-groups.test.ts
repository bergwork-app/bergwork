import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { FileNode } from "./types";
import { sortNodes } from "./files";
import { dateBounds, dateGroupIndex, DATE_GROUPS, groupByDate } from "./files-groups";

// Dienstag, 24.11.2026 (lokale Zeit): Woche ab Montag 23.11. = gestern
const TUESDAY = new Date(2026, 10, 24, 10, 0);
const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h).toISOString();

let n = 0;
const node = (name: string, modifiedAt: string, kind: FileNode["kind"] = "file"): FileNode => ({ id: `g-${(n += 1)}`, rootId: "r", parentId: null, name, kind, createdAt: modifiedAt, modifiedAt, modifiedBy: "me" });

describe("Dateiliste nach Datum gruppiert (Downloads, Rückmeldung 24.11.)", () => {
  it("teilt wie der Explorer: Heute … Vor langer Zeit, leere Gruppen fehlen", () => {
    const list = [
      node("heute.pdf", at(2026, 11, 24, 8)),
      node("gestern.pdf", at(2026, 11, 23)),
      node("letzte-woche.pdf", at(2026, 11, 18)),
      node("monat.pdf", at(2026, 11, 3)),
      node("jahr.pdf", at(2026, 3, 1)),
      node("alt.pdf", at(2025, 12, 31)),
    ];
    const groups = groupByDate(list, TUESDAY);
    // Dienstag: „Anfang dieser Woche“ ist gestern und bleibt leer
    expect(groups.map((g) => [g.key, g.items.map((x) => x.name)])).toEqual([
      ["today", ["heute.pdf"]],
      ["yesterday", ["gestern.pdf"]],
      ["lastWeek", ["letzte-woche.pdf"]],
      ["thisMonth", ["monat.pdf"]],
      ["thisYear", ["jahr.pdf"]],
      ["older", ["alt.pdf"]],
    ]);
  });

  it("Donnerstag: Montag und Dienstag sind „Anfang dieser Woche“; Zukunft zählt als Heute", () => {
    const thursday = new Date(2026, 10, 26, 10, 0);
    const bounds = dateBounds(thursday);
    expect(DATE_GROUPS[dateGroupIndex(Date.parse(at(2026, 11, 23)), bounds)]).toBe("thisWeek");
    expect(DATE_GROUPS[dateGroupIndex(Date.parse(at(2026, 11, 22)), bounds)]).toBe("lastWeek");
    expect(DATE_GROUPS[dateGroupIndex(Date.parse(at(2026, 12, 24)), bounds)]).toBe("today");
  });

  it("Downloads nach Änderung: alte Ordner stehen nicht mehr über neuen Dateien", () => {
    const s = seed();
    const list = [node("Alter Ordner", at(2025, 6, 1), "folder"), node("neu.pdf", at(2026, 11, 24, 8)), node("Neuer Ordner", at(2026, 11, 23), "folder"), node("älter.zip", at(2026, 11, 2))];
    expect(sortNodes(s, list, "modified", -1).map((x) => x.name), "andere Ordner wie im Explorer: Ordner zuerst").toEqual(["Neuer Ordner", "Alter Ordner", "neu.pdf", "älter.zip"]);
    const mixed = sortNodes(s, list, "modified", -1, false);
    expect(mixed.map((x) => x.name)).toEqual(["neu.pdf", "Neuer Ordner", "älter.zip", "Alter Ordner"]);
    expect(groupByDate(mixed, TUESDAY).map((g) => g.key)).toEqual(["today", "yesterday", "thisMonth", "older"]);
  });

  it("gruppiert im Papierkorb nach dem Löschdatum, innerhalb der Gruppe bleibt die Sortierung", () => {
    const old = { ...node("weg.pdf", at(2024, 1, 1)), trashedAt: at(2026, 11, 24, 7) };
    const groups = groupByDate([node("b.pdf", at(2026, 11, 24, 6)), old, node("a.pdf", at(2026, 11, 24, 5))], TUESDAY);
    expect(groups.map((g) => g.items.map((x) => x.name))).toEqual([["b.pdf", "weg.pdf", "a.pdf"]]);
  });
});
