// Hauptablage auf dem Netzlaufwerk einlesen: Fortschritt „n von m“ Ordner für die Aktivitätenliste (platform/activity.ts)

import { describe, expect, it, vi } from "vitest";

const tree: Record<string, string[]> = {
  "N:/Projekte": ["2025", "2026", ".git"],
  "N:/Projekte/2025": ["A", "B"],
  "N:/Projekte/2026": ["C"],
  // Windows: Netzlaufwerk als UNC-Pfad mit Backslash (abschließender Trenner wird nicht verdoppelt)
  "\\\\srv\\daten\\Projekte\\": ["2025"],
  "\\\\srv\\daten\\Projekte\\2025": ["A"],
};
vi.mock("../../platform/session", () => ({
  nativeCommand: async (_cmd: string, args: { path: string }) => (tree[args.path] ?? []).map((name) => ({ name, mtimeMs: 0 })),
}));

describe("Netzlaufwerk einlesen", () => {
  it("zählt die Gruppenordner (ohne versteckte) und meldet am Ende alle gelesen", async () => {
    const { readLocalTree } = await import("./localCandidates");
    const steps: [number | undefined, number | undefined][] = [];
    const nodes = await readLocalTree("N:/Projekte", 1, { progress: (done, total) => void steps.push([done, total]) });
    expect(nodes.map((n) => [n.name, n.children?.map((c) => c.name)])).toEqual([["2025", ["A", "B"]], ["2026", ["C"]]]);
    expect(steps[0]).toEqual([0, 2]);
    expect(steps.at(-1)).toEqual([2, 2]);
  });

  it("Windows-Netzlaufwerk (UNC, Backslash): Unterordner werden mit Backslash gelesen", async () => {
    const { readLocalTree } = await import("./localCandidates");
    const steps: [number | undefined, number | undefined][] = [];
    const nodes = await readLocalTree("\\\\srv\\daten\\Projekte\\", 1, { progress: (done, total) => void steps.push([done, total]) });
    expect(nodes).toMatchObject([{ name: "2025", children: [{ name: "A" }] }]);
    expect(steps.at(-1)).toEqual([1, 1]);
  });
});
