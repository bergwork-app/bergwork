// Suchbereich (Rückmeldung 23.11.2026): Programm-, Cache- und Systemordner liest der Index nur beim Öffnen; einzeln
// wieder aufnehmen bzw. ausnehmen. Dieselben Fälle prüft src-tauri/src/scope.rs gegen dieselbe Regelliste.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { COMPANY_ROOT, createFile, createFolder } from "./files";
import { browseOnly, defaultExcluded, inSearch, isExecutable, searchOverrides, setInSearch } from "./search-scope";
import { setDriveSearch } from "./drives";

function library() {
  const s = seed();
  s.files = s.files.filter((f) => f.rootId !== COMPANY_ROOT);
  const dir = (parent: string | null, name: string) => createFolder(s, COMPANY_ROOT, parent, name);
  const intern = dir(null, "Intern");
  const programme = dir(intern.id, "Programme");
  const vermcad = dir(programme.id, "VermCad");
  const resource = dir(vermcad.id, "resource");
  const maps = dir(resource.id, ".maps");
  const tile = createFile(s, { rootId: COMPANY_ROOT, parentId: maps.id, name: "tile.png", content: { type: "text", text: "x" } });
  const exe = createFile(s, { rootId: COMPANY_ROOT, parentId: intern.id, name: "setup.exe", content: { type: "text", text: "x" } });
  const vorlagen = dir(intern.id, "Vorlagen");
  const brief = createFile(s, { rootId: COMPANY_ROOT, parentId: vorlagen.id, name: "Brief.docx", content: { type: "text", text: "x" } });
  const root = () => s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
  return { s, root, intern, programme, vermcad, maps, tile, exe, vorlagen, brief };
}

describe("Suchbereich", () => {
  it("Standardregeln wie Windows Search: Punkt-, versteckte, Programm-, Cache-, Systemordner", () => {
    for (const name of [".maps", ".git", "AppData", "Programme", "Program Files (x86)", "node_modules", "Temp", "$RECYCLE.BIN"]) expect(defaultExcluded(name), name).toBe(true);
    for (const name of ["Extern", "Projekte", "Programmierung", "Cache-Rechnung"]) expect(defaultExcluded(name), name).toBe(false);
    expect(defaultExcluded("Ordner", true)).toBe(true);
    expect(isExecutable("VermCad.EXE")).toBe(true);
    expect(isExecutable("Plan.pdf")).toBe(false);
  });

  it("vererbt sich nach unten; Programmdateien nie", () => {
    const { s, root, intern, programme, vermcad, tile, exe, brief } = library();
    expect(inSearch(s, root(), intern)).toBe(true);
    expect(inSearch(s, root(), programme)).toBe(false);
    expect(inSearch(s, root(), vermcad)).toBe(false);
    expect(inSearch(s, root(), tile)).toBe(false);
    expect(inSearch(s, root(), exe)).toBe(false);
    expect(inSearch(s, root(), brief)).toBe(true);
  });

  it("„In Suche aufnehmen“: einzeln aufnehmen und ausnehmen, nur nötige Einträge, für den Index weitergereicht", () => {
    const { s, root, programme, vermcad, maps, tile, vorlagen, brief } = library();
    setInSearch(s, COMPANY_ROOT, maps.id, true);
    expect(root().search).toEqual({ include: ["Intern/Programme/VermCad/resource/.maps"] });
    expect(inSearch(s, root(), maps)).toBe(true);
    expect(inSearch(s, root(), tile)).toBe(true);
    expect(inSearch(s, root(), vermcad)).toBe(false);
    setInSearch(s, COMPANY_ROOT, vorlagen.id, false);
    expect(inSearch(s, root(), brief)).toBe(false);
    expect(searchOverrides(root())).toEqual({ searchInclude: ["Intern/Programme/VermCad/resource/.maps"], searchExclude: ["Intern/Vorlagen"] });
    // aufgenommener Programmordner nimmt seinen Inhalt mit
    setInSearch(s, COMPANY_ROOT, programme.id, true);
    expect(inSearch(s, root(), vermcad)).toBe(true);
    // zurück: Einträge verschwinden, wenn sie dem Standard entsprechen
    setInSearch(s, COMPANY_ROOT, maps.id, false);
    setInSearch(s, COMPANY_ROOT, vorlagen.id, true);
    setInSearch(s, COMPANY_ROOT, programme.id, false);
    expect(root().search).toBeUndefined();
    expect(searchOverrides(root())).toEqual({});
  });

  it("ein Baustein mit „Dieser PC“: ganzes Laufwerk nur beim Öffnen, aufgenommen gelten darin dieselben Regeln", () => {
    const s = seed();
    s.fileRoots.push({ id: "root:drive:C", kind: "personal", ownerId: s.me, label: "C:", drive: { volume: "C", name: "", letter: "C:", kind: "fixed" } });
    const root = () => s.fileRoots.find((r) => r.id === "root:drive:C")!;
    const users = createFolder(s, "root:drive:C", null, "Users");
    const appData = createFolder(s, "root:drive:C", users.id, "AppData");
    const docs = createFolder(s, "root:drive:C", users.id, "Dokumente");
    expect(browseOnly(root())).toBe(true);
    expect(inSearch(s, root(), docs)).toBe(false);
    expect(inSearch(s, root(), null)).toBe(false);
    // Laufwerk aufnehmen (Menü „In Suche aufnehmen“ am Laufwerk, domain/drives.ts → derselbe Baustein)
    setDriveSearch(s, "root:drive:C", true);
    expect(root().drive!.search).toBe(true);
    expect(inSearch(s, root(), docs)).toBe(true);
    expect(inSearch(s, root(), appData)).toBe(false);
    // Ordner darin wie in jeder Ablage; Laufwerk wieder heraus
    setInSearch(s, "root:drive:C", appData.id, true);
    expect(searchOverrides(root())).toEqual({ searchInclude: ["Users/AppData"] });
    setInSearch(s, "root:drive:C", null, false);
    expect(browseOnly(root())).toBe(true);
  });
});
