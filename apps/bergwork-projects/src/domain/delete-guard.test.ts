// Lösch-Bremse (23.11.2026): jede Regel einzeln, „Als Projekt“ und Downloads-Ordner gleich neu wählen.

import { beforeEach, describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { FileNode, State } from "./types";
import { DELETE_ASK, allowDelete, deleteWithoutAsking, heldBack, markNotEmpty, resetDeleteGuard } from "./delete-guard";
import { createFile, createFolder, trashNodes } from "./files";
import { adoptFolder } from "./folder-projects";
import { setDownloadsFolder } from "./downloads-edit";
import { allRootPaths, containsRoot, planOps, type PlanContext } from "../platform/localfs";
import { heldFileDeletes, type GraphOp } from "../graph/ops";

const DEV = "dev-1";
const NETZ = "root:netz";

/** Ablage auf einem Netzlaufwerk (Pfad aus dem Speicherort) mit dem Ordner „26168-Proj“ samt Inhalt */
function withFolder(): { s: State; folder: FileNode } {
  const s = seed();
  s.devices = [{ id: DEV, userId: s.me, name: "PC", platform: "windows", syncs: [], lastSeen: "" }];
  s.fileRoots = [{ id: NETZ, kind: "company", label: "Netz", storage: { kind: "network", site: "", library: "", path: "", url: "N:\\Ablage" } }];
  s.files = [];
  const folder = createFolder(s, NETZ, null, "26168-Proj");
  const plan = createFolder(s, NETZ, folder.id, "Plan");
  createFile(s, { rootId: NETZ, parentId: plan.id, name: "lageplan.pdf", content: { type: "blob", key: "local:x@1-1" } });
  createFile(s, { rootId: NETZ, parentId: folder.id, name: "notiz.txt", content: { type: "blob", key: "local:y@1-1" } });
  return { s, folder };
}

const ctx = (s: State, over: Partial<PlanContext> = {}): PlanContext => ({
  roots: new Map([[NETZ, "N:\\Ablage"]]),
  sep: "\\",
  trashed: new Map(),
  source: "mutate",
  ...over,
  protect: [...allRootPaths(s, DEV), ...(over.protect ?? [])],
});

beforeEach(() => resetDeleteGuard());

describe("„Als Projekt“ auf einem Ordner", () => {
  it("Projekt aus Ordner übernehmen lässt Inhalt unberührt (kein Papierkorb, kein Verschieben)", () => {
    const { s: prev, folder } = withFolder();
    const next = structuredClone(prev);
    next.projects.push({ ...structuredClone(next.projects[0]!), id: "p-adopt", name: "26168-Proj" });
    expect(adoptFolder(next, "p-adopt", folder.id)).toBeTruthy();
    // wie filesync: Wurzeln aus vorher und nachher geschützt; die neue Wurzel gilt noch nicht als stabil
    const { ops } = planOps(prev, next, { ...ctx(prev), protect: [...allRootPaths(prev, DEV), ...allRootPaths(next, DEV)] });
    expect(ops).toEqual([]);
    expect(allRootPaths(next, DEV)).toContain("N:\\Ablage\\26168-Proj");
  });

  it("auch wenn die neue Wurzel schon als stabil gilt", () => {
    const { s: prev, folder } = withFolder();
    const next = structuredClone(prev);
    next.projects.push({ ...structuredClone(next.projects[0]!), id: "p-adopt", name: "26168-Proj" });
    const rootId = adoptFolder(next, "p-adopt", folder.id)!;
    const { ops } = planOps(prev, next, { ...ctx(next), roots: new Map([[NETZ, "N:\\Ablage"], [rootId, "N:\\Ablage\\26168-Proj"]]) });
    expect(ops.filter((o) => o.op === "trash")).toEqual([]);
  });
});

describe("nie eine Ablage löschen", () => {
  it("weder die Ablage selbst noch einen Ordner, der eine enthält (Groß-/Kleinschreibung unter Windows egal)", () => {
    const { s: prev, folder } = withFolder();
    const next = structuredClone(prev);
    trashNodes(next, [folder.id]);
    expect(planOps(prev, next, ctx(prev)).ops.map((o) => o.op)).toEqual(["trash"]);
    // Projektordner in diesem Ordner, Sync-Ordner = dieser Ordner, Rolle (Downloads) darin
    for (const p of ["n:\\ablage\\26168-proj\\Unterprojekt", "N:\\Ablage\\26168-Proj\\", "N:/Ablage/26168-Proj/Downloads"]) {
      expect(planOps(prev, next, ctx(prev, { protect: [p] })).ops).toEqual([]);
    }
  });

  it("containsRoot: gleich oder darunter, nicht nur gleicher Anfang", () => {
    expect(containsRoot("C:\\A", "C:\\A", "\\")).toBe(true);
    expect(containsRoot("C:\\A", "c:\\a\\b", "\\")).toBe(true);
    expect(containsRoot("C:\\A", "C:\\AB", "\\")).toBe(false);
    expect(containsRoot("C:\\A\\B", "C:\\A", "\\")).toBe(false);
    expect(containsRoot("/a", "/A/b", "/")).toBe(false);
  });
});

describe("Rückfrage bei Ordnern mit Inhalt und Massen", () => {
  const file = (i: number) => ({ id: `f${i}`, count: 1, folder: false });

  it("Ordner mit Inhalt ohne Rückfrage: zurückgehalten", () => {
    expect([...heldBack([{ id: "d", count: 3, folder: true }, file(1)])]).toEqual(["d"]);
  });

  it(`bis ${DELETE_ASK} Dateien ohne Rückfrage, darüber keine`, () => {
    expect(heldBack(Array.from({ length: DELETE_ASK }, (_, i) => file(i))).size).toBe(0);
    expect(heldBack(Array.from({ length: DELETE_ASK + 1 }, (_, i) => file(i))).size).toBe(DELETE_ASK + 1);
  });

  it("nach Rückfrage geht beides; Unbestätigtes zählt weiter für sich", () => {
    allowDelete(["d", ...Array.from({ length: 30 }, (_, i) => `f${i}`)]);
    expect(heldBack([{ id: "d", count: 500, folder: true }, ...Array.from({ length: 30 }, (_, i) => file(i))]).size).toBe(0);
    expect([...heldBack([{ id: "x", count: 1, folder: true }])]).toEqual(["x"]);
  });

  it("Microsoft 365 ohne lokalen Ordner: gleiche Regeln für file.delete", () => {
    const { s } = withFolder();
    const [folder, , pdf] = s.files;
    const del = (ref: string): GraphOp => ({ key: `file.delete:${ref}`, kind: "file.delete", ref, data: {} });
    expect([...heldFileDeletes([del(folder!.id), del(pdf!.id), { cancel: "x" }], s)]).toEqual([folder!.id]);
    allowDelete([folder!.id]);
    expect(heldFileDeletes([del(folder!.id)], s).size).toBe(0);
  });
});

describe("Downloads-Ordner", () => {
  it("denselben Ordner noch einmal wählen lässt die gezeigten Downloads stehen", () => {
    const s = seed();
    const root = setDownloadsFolder(s, { path: "C:\\Users\\alex\\Downloads", deviceId: DEV, label: "Downloads", auto: true });
    createFile(s, { rootId: root, parentId: null, name: "Angebot.pdf", content: { type: "blob", key: "local:a@1-1" } });
    setDownloadsFolder(s, { path: "c:\\users\\alex\\Downloads\\", deviceId: DEV, label: "Downloads", auto: false });
    expect(s.files.filter((f) => f.rootId === root)).toHaveLength(1);
    expect(s.fileRoots.find((r) => r.id === root)!.extra!.auto).toBeUndefined();
    // anderer Ordner: Knoten des alten Orts gehen (der Abgleich liest den neuen ein; alte Wurzel nicht stabil)
    setDownloadsFolder(s, { path: "D:\\Downloads", deviceId: DEV, label: "Downloads", auto: false });
    expect(s.files.filter((f) => f.rootId === root)).toHaveLength(0);
  });
});

describe("Leerer Ordner wie im Explorer", () => {
  const known = () => true;

  it("leerer Ordner und einzelne Dateien ohne Rückfrage, Ordner mit Inhalt und mehr als 20 Einträge mit", () => {
    const { s, folder } = withFolder();
    const leer = createFolder(s, NETZ, null, "Leer");
    const datei = s.files.find((f) => f.name === "notiz.txt")!;
    expect(deleteWithoutAsking(s, [leer], known)).toBe(true);
    expect(deleteWithoutAsking(s, [leer, datei], known)).toBe(true);
    expect(deleteWithoutAsking(s, [folder], known)).toBe(false);
    const viele = Array.from({ length: DELETE_ASK + 1 }, (_, i) => createFile(s, { rootId: NETZ, parentId: leer.id, name: `f${i}.txt`, content: { type: "text", text: "x" } }));
    expect(deleteWithoutAsking(s, viele, known)).toBe(false);
    expect(deleteWithoutAsking(s, viele.slice(0, DELETE_ASK), known)).toBe(true);
  });

  it("„leerer“ Ordner mit versteckter Datei oder mit Inhalt im Papierkorb der App gilt als nicht leer", () => {
    const { s } = withFolder();
    const versteckt = createFolder(s, NETZ, null, "Versteckt");
    createFile(s, { rootId: NETZ, parentId: versteckt.id, name: ".config", content: { type: "text", text: "x" } }).hidden = true;
    expect(deleteWithoutAsking(s, [versteckt], known)).toBe(false);
    const geleert = createFolder(s, NETZ, null, "Geleert");
    const alt = createFile(s, { rootId: NETZ, parentId: geleert.id, name: "alt.txt", content: { type: "text", text: "x" } });
    trashNodes(s, [alt.id]);
    expect(deleteWithoutAsking(s, [geleert], known)).toBe(false);
  });

  it("Inhalt nicht eingelesen oder von der Platte als nicht leer gemeldet: Rückfrage", () => {
    const { s } = withFolder();
    const leer = createFolder(s, NETZ, null, "Leer");
    expect(deleteWithoutAsking(s, [leer], () => false)).toBe(false);
    markNotEmpty(leer.id);
    expect(deleteWithoutAsking(s, [leer], known)).toBe(false);
  });
});
