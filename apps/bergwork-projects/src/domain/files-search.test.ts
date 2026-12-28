import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { FileNode, State } from "./types";
import { pruneSearchNodes, searchCandidates, shownFolderKey } from "./files-search";

const at = "2026-11-01T10:00:00.000Z";
function withHits(): { s: State; hit: FileNode; deep: FileNode; mid: FileNode } {
  const s = seed();
  const rootId = s.fileRoots[0]!.id;
  const mid: FileNode = { id: "mid", rootId, parentId: null, name: "Archiv", kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: s.me };
  const deep: FileNode = { id: "deep", rootId, parentId: "mid", name: "2019", kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: s.me };
  const hit: FileNode = { id: "hit", rootId, parentId: "deep", name: "Grundriss.pdf", kind: "file", createdAt: at, modifiedAt: at, modifiedBy: s.me };
  s.files.push(mid, deep, hit);
  return { s, hit, deep, mid };
}

describe("Suchtreffer aufräumen", () => {
  it("nimmt Treffer und nur für die Suche geholte Elternordner wieder heraus", () => {
    const { s, hit } = withHits();
    const shown = new Set([shownFolderKey(hit.rootId, null)]);
    // „Archiv“ liegt in der gezeigten Wurzel (der Abgleich spiegelt ihn ohnehin), „2019“ und der Treffer nicht
    const c = searchCandidates(s, ["hit"], shown);
    expect([...c].sort()).toEqual(["deep", "hit"]);
    const n = s.files.length;
    expect(pruneSearchNodes(s, c, new Set()).sort()).toEqual(["deep", "hit"]);
    expect(s.files.length).toBe(n - 2);
  });

  it("lässt Treffer in gezeigten Ordnern stehen", () => {
    const { s, hit } = withHits();
    const shown = new Set([shownFolderKey(hit.rootId, null), shownFolderKey(hit.rootId, "deep")]);
    expect(searchCandidates(s, ["hit"], shown).size).toBe(0);
  });

  it("behält Benutztes, Angeheftetes und an Aufgaben Gehängtes samt Elternordnern", () => {
    for (const mark of ["keep", "favorite", "task"] as const) {
      const { s, hit } = withHits();
      const c = searchCandidates(s, ["hit"], new Set([shownFolderKey(hit.rootId, null)]));
      if (mark === "favorite") hit.favorite = true;
      if (mark === "task") s.tasks[0]!.attachments = [{ id: "a", name: hit.name, fileId: "hit" }];
      expect(pruneSearchNodes(s, c, new Set(mark === "keep" ? ["hit"] : []))).toEqual([]);
      expect(s.files.some((f) => f.id === "mid")).toBe(true);
    }
  });

  it("hält Ordner, in denen inzwischen andere Einträge stehen", () => {
    const { s, hit } = withHits();
    const c = searchCandidates(s, ["hit"], new Set([shownFolderKey(hit.rootId, null)]));
    s.files.push({ id: "other", rootId: hit.rootId, parentId: "deep", name: "Neu.txt", kind: "file", createdAt: at, modifiedAt: at, modifiedBy: s.me });
    expect(pruneSearchNodes(s, c, new Set())).toEqual(["hit"]);
  });
});
