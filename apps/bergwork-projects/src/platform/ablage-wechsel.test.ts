import { describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { seed } from "../domain/seed";
import { createFile } from "../domain/files";
import { nurKopieren } from "./ablage-wechsel";

describe("Verschieben zwischen Ablagen", () => {
  const s = structuredClone(seed()) as State;
  s.graph = { pending: 0, account: { userId: "u" } } as never;
  const [a, b, c] = s.fileRoots as [State["fileRoots"][number], State["fileRoots"][number], State["fileRoots"][number]];
  a.graph = { id: "ra", extra: { driveId: "d1" } };
  b.graph = { id: "rb", extra: { driveId: "d1" } };
  c.graph = { id: "rc", extra: { driveId: "d2" } };
  const f = createFile(s, { rootId: a.id, parentId: null, name: "Plan 423.txt", content: { type: "text", text: "x" } }).id;
  const geht = (ziel: ID, hier: ID[]) => !nurKopieren(s, [f], { rootId: ziel }, new Set(hier));
  it("online nur im selben Laufwerk, auf der Platte überall, dazwischen nie", () => {
    expect(geht(a.id, [a.id])).toBe(true);
    expect(geht(b.id, [a.id, b.id])).toBe(true);
    expect(geht(c.id, [a.id, c.id])).toBe(false);
    expect(geht(c.id, [])).toBe(true);
    expect(geht(b.id, [b.id])).toBe(false);
    expect(geht(b.id, [a.id])).toBe(false);
  });
  it("Mehrfachauswahl: geht es für eine Datei nicht, dann für keine – nichts halb verschoben", () => {
    const g = createFile(s, { rootId: c.id, parentId: null, name: "Zweite 423.txt", content: { type: "text", text: "x" } }).id;
    expect(nurKopieren(s, [f], { rootId: b.id }, new Set([a.id, b.id, c.id]))).toBe(false);
    expect(nurKopieren(s, [f, g], { rootId: b.id }, new Set([a.id, b.id, c.id]))).toBe(true);
  });
  it("ohne Microsoft-Konto wie bisher", () => {
    expect(nurKopieren({ ...s, graph: undefined }, [f], { rootId: c.id }, new Set([a.id, c.id]))).toBe(false);
  });
});
