import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import { fullPath } from "../../domain/files";
import type { FileRoot } from "../../domain/types";
import { joinPaths, pathToCopy, rootPathToCopy } from "./copyPath";

const device = (s: ReturnType<typeof seed>, id: string) => s.devices!.find((d) => d.id === id)!;

describe("„Pfad kopieren“: echter Pfad auf diesem PC", () => {
  it("synchronisierte Bibliothek: C:\\Users\\…\\Projekte - Dokumente\\Projekt\\Ordner\\Datei", () => {
    const s = seed();
    const pc = device(s, "dev-alex-pc");
    const file = s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.kind === "file" && f.parentId && !f.trashedAt)!;
    const parent = s.files.find((f) => f.id === file.parentId)!;
    const path = pathToCopy(s, file, pc);
    expect(path.startsWith("C:\\Users\\alex.weber\\Kerbler Vermessung\\Projekte - Dokumente\\Neubau Sonnenhain\\")).toBe(true);
    expect(path.endsWith(`\\${parent.name}\\${file.name}`)).toBe(true);
    expect(path).not.toContain("/");
    expect(rootPathToCopy(s, s.fileRoots.find((r) => r.id === "root:p-sonnenhain")!, pc)).toBe("C:\\Users\\alex.weber\\Kerbler Vermessung\\Projekte - Dokumente\\Neubau Sonnenhain");
  });

  it("Netzlaufwerk (UNC) aus dem Ortsregister der Ablage", () => {
    const s = seed();
    const pc = device(s, "dev-alex-pc");
    const root = s.fileRoots.find((r) => r.id === "root:p-sonnenhain")! as FileRoot;
    root.storage = { kind: "network", site: "nas", library: "projekte", path: "2026/Neubau Sonnenhain", url: "\\\\nas\\projekte" };
    root.localPaths = undefined;
    const file = s.files.find((f) => f.rootId === root.id && f.kind === "file" && !f.parentId && !f.trashedAt) ?? s.files.find((f) => f.rootId === root.id && f.kind === "file")!;
    expect(pathToCopy(s, file, pc)).toMatch(/^\\\\nas\\projekte\\2026\\Neubau Sonnenhain\\/);
  });

  it("ohne lokalen Ordner (Handy, nicht synchronisiert) bleibt der Speicherort wie bisher", () => {
    const s = seed();
    const file = s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.kind === "file" && !f.trashedAt)!;
    expect(pathToCopy(s, file, device(s, "dev-alex-phone"))).toBe(fullPath(s, file));
    expect(pathToCopy(s, file, device(s, "dev-alex-laptop"))).toBe(fullPath(s, file));
    expect(pathToCopy(s, file, undefined)).toBe(fullPath(s, file));
  });

  it("Mehrfachauswahl: ein Pfad je Zeile (Windows CRLF)", () => {
    const s = seed();
    const pc = device(s, "dev-alex-pc");
    const files = s.files.filter((f) => f.rootId === "root:p-sonnenhain" && f.kind === "file" && !f.trashedAt).slice(0, 3);
    const text = joinPaths(files.map((f) => pathToCopy(s, f, pc)), pc);
    expect(text.split("\r\n")).toHaveLength(3);
    expect(joinPaths(["/a", "/b"], { ...pc, platform: "mac" })).toBe("/a\n/b");
  });
});
