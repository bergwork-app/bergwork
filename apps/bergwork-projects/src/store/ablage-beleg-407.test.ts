// #407: Beleg „vom Rückgängigmachen eines Ablegens entfernt“ (domain/ablage-schutz.ts) – gesetzt, wo der Schutz greift,
// und wieder weg, sobald der Knoten zurück ist: über Strg Y ebenso wie über `undoThis` eines tieferen Schritts (dort
// kommt er per `mutate` statt `replay` zurück).
import { describe, expect, it } from "vitest";
import type { FileNode } from "../domain/types";
import { ablageEntfernt, ablageSchutz } from "../domain/ablage-schutz";
import { getState, mutate, mutateSplit, redo, revertSteps, startDemo, undo, undoThis } from "./store";

function ablegen(id: string) {
  const root = getState().fileRoots[0]!.id;
  const at = new Date().toISOString();
  const node: FileNode = { id, rootId: root, parentId: null, name: `${id}.pdf`, kind: "file", createdAt: at, modifiedAt: at, modifiedBy: getState().me };
  const angelegt = [node];
  const patches = mutateSplit("Ablegen", (d) => void d.files.push(structuredClone(node)), () => undefined, { schutz: ablageSchutz(angelegt) });
  return { angelegt, patches };
}
const da = (id: string) => getState().files.some((f) => f.id === id);

describe("Beleg des Rückgängigmachens (#407)", () => {
  it("Strg Z belegt, Strg Y nimmt den Beleg wieder weg", async () => {
    await startDemo();
    ablegen("f-beleg-1");
    undo();
    expect(da("f-beleg-1")).toBe(false);
    expect(ablageEntfernt("f-beleg-1")).toBeTruthy();
    redo();
    expect(da("f-beleg-1")).toBe(true);
    expect(ablageEntfernt("f-beleg-1")).toBeUndefined();
  });

  it("„Lauf rückgängig“ belegt; über `undoThis` eines tieferen Schritts zurückgeholt: Beleg weg", async () => {
    await startDemo();
    const { angelegt, patches } = ablegen("f-beleg-2");
    // „Lauf rückgängig“ (engine.ts `undoRun`): eigener Schritt mit Schutz
    revertSteps("Lauf rückgängig", [patches], ablageSchutz(angelegt));
    expect(da("f-beleg-2")).toBe(false);
    expect(ablageEntfernt("f-beleg-2")).toBeTruthy();
    const laufZurueck = undoThis();
    // danach etwas anderes: der Schritt liegt nicht mehr oben, `undoThis` holt per `mutate` zurück
    mutate("Anderes", (d) => void (d.projects[0]!.name = `${d.projects[0]!.name} (neu)`));
    laufZurueck();
    expect(da("f-beleg-2")).toBe(true);
    expect(ablageEntfernt("f-beleg-2")).toBeUndefined();
  });
});
