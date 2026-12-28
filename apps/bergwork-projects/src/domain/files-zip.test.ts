import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { seed } from "./seed";
import { createFile, createFolder, projectRootId } from "./files";
import { extractFolderName, singleTopFolder, zipBuild, zipChildren, zipExtract, zipListing, zipNameFor, zipStats } from "./files-zip";
import { clashingNames, defaultDropFolder, folderOptions, projectDropTarget, targetLabel } from "./files-drop";

const sample = () =>
  zipSync({
    "Plan.pdf": strToU8("%PDF-1.4 Plan"),
    "Fotos/IMG_1.jpg": strToU8("jpeg1"),
    "Fotos/Nord/IMG_2.jpg": strToU8("jpeg2"),
    "Leer/": new Uint8Array(),
    "__MACOSX/._Plan.pdf": strToU8("junk"),
    ".DS_Store": strToU8("junk"),
  });

describe("ZIP lesen", () => {
  it("listet Einträge mit Größe, ergänzt Zwischenordner und blendet Systemmüll aus", () => {
    const entries = zipListing(sample());
    expect(entries.map((e) => e.path)).toEqual(["Fotos/", "Fotos/IMG_1.jpg", "Fotos/Nord/", "Fotos/Nord/IMG_2.jpg", "Leer/", "Plan.pdf"]);
    expect(entries.find((e) => e.path === "Plan.pdf")!.size).toBe(13);
    expect(entries.find((e) => e.path === "Fotos/Nord/")!.folder).toBe(true);
  });

  it("zeigt Ordnerebenen wie im Explorer", () => {
    const entries = zipListing(sample());
    expect(zipChildren(entries, "").map((e) => e.name)).toEqual(["Fotos", "Leer", "Plan.pdf"]);
    expect(zipChildren(entries, "Fotos/").map((e) => e.name)).toEqual(["IMG_1.jpg", "Nord"]);
    expect(zipStats(entries)).toMatchObject({ files: 3, folders: 3, size: 13 + 5 + 5 });
    expect(zipStats(entries, "Fotos/").files).toBe(2);
  });

  it("ignoriert Pfade, die aus dem Ziel ausbrechen", () => {
    const evil = zipSync({ "../boese.txt": strToU8("x"), "ok.txt": strToU8("y") });
    expect(zipListing(evil).map((e) => e.path)).toEqual(["ok.txt"]);
    expect(zipExtract(evil).map((e) => e.path)).toEqual(["ok.txt"]);
  });
});

describe("ZIP entpacken und erstellen", () => {
  it("entpackt alles inklusive leerer Ordner", () => {
    const out = zipExtract(sample());
    expect(out.map((e) => e.path)).toEqual(["Fotos/IMG_1.jpg", "Fotos/Nord/IMG_2.jpg", "Leer/", "Plan.pdf"]);
    expect(new TextDecoder().decode(out.find((e) => e.path === "Plan.pdf")!.data)).toBe("%PDF-1.4 Plan");
  });

  it("extrahiert einzelne Dateien und Ordner, Präfix abgeschnitten", () => {
    expect(zipExtract(sample(), ["Fotos/Nord/IMG_2.jpg"], "Fotos/Nord/").map((e) => e.path)).toEqual(["IMG_2.jpg"]);
    expect(zipExtract(sample(), ["Fotos/"], "").map((e) => e.path)).toEqual(["Fotos/IMG_1.jpg", "Fotos/Nord/IMG_2.jpg"]);
  });

  it("baut ein Archiv, das sich wieder genauso lesen lässt", () => {
    const bytes = zipBuild([
      { path: "a.txt", data: strToU8("A") },
      { path: "Ordner/b.txt", data: strToU8("BB") },
      { path: "Leer/", data: new Uint8Array() },
    ]);
    expect(zipListing(bytes).map((e) => `${e.path}:${e.size}`)).toEqual(["a.txt:1", "Leer/:0", "Ordner/:0", "Ordner/b.txt:2"]);
  });

  it("erkennt einen einzigen obersten Ordner (kein doppeltes Verschachteln)", () => {
    expect(singleTopFolder(zipListing(zipSync({ "Plan/a.txt": strToU8("a"), "Plan/b.txt": strToU8("b") })))).toBe("Plan/");
    expect(singleTopFolder(zipListing(sample()))).toBeNull();
  });

  it("wählt freie Namen für Archiv und Zielordner", () => {
    const s = seed();
    const rootId = projectRootId("p-sonnenhain");
    const folder = createFolder(s, rootId, null, "Test");
    expect(zipNameFor(s, rootId, folder.id, [{ name: "Lageplan.pdf", folder: false }], "Test")).toBe("Lageplan.zip");
    expect(zipNameFor(s, rootId, folder.id, [{ name: "Fotos", folder: true }], "Test")).toBe("Fotos.zip");
    expect(zipNameFor(s, rootId, folder.id, [{ name: "a", folder: false }, { name: "b", folder: false }], "Test")).toBe("Test.zip");
    createFile(s, { rootId, parentId: folder.id, name: "Test.zip", content: { type: "text", text: "" } });
    expect(zipNameFor(s, rootId, folder.id, [{ name: "a", folder: false }, { name: "b", folder: false }], "Test")).toBe("Test (2).zip");
    expect(extractFolderName(s, rootId, folder.id, "Daten.zip")).toBe("Daten");
    createFolder(s, rootId, folder.id, "Daten");
    expect(extractFolderName(s, rootId, folder.id, "Daten.zip")).toBe("Daten (2)");
  });
});

describe("Ablegen auf ein Projekt", () => {
  it("schlägt den Eingangsordner (Muster des Unternehmens) vor, sonst die Wurzel", () => {
    const s = seed();
    const target = projectDropTarget(s, "p-sonnenhain")!;
    expect(s.files.find((f) => f.id === target.parentId)?.name).toBe("01_Eingang");
    const rootId = projectRootId("p-sonnenhain");
    // umbenannt, passt nicht mehr zu `*Eingang*` → Wurzel
    s.files.find((f) => f.id === target.parentId)!.name = "Anderes";
    expect(defaultDropFolder(s, rootId)).toBeNull();
    expect(projectDropTarget(s, "gibt-es-nicht")).toBeNull();
  });

  it("listet Ordner eingerückt, Wurzel zuerst, ohne ausgeschlossene", () => {
    const s = seed();
    const rootId = projectRootId("p-sonnenhain");
    const opts = folderOptions(s, rootId, "Sonnenhain");
    expect(opts[0]).toMatchObject({ id: null, name: "Sonnenhain", depth: 0 });
    expect(opts.some((o) => o.name === "01_Eingang" && o.depth === 1)).toBe(true);
    const eingang = opts.find((o) => o.name === "01_Eingang")!.id!;
    expect(folderOptions(s, rootId, "Sonnenhain", 3, new Set([eingang])).some((o) => o.id === eingang)).toBe(false);
  });

  it("findet Namenskonflikte unabhängig von Groß-/Kleinschreibung und zeigt den Zielpfad", () => {
    const s = seed();
    const target = projectDropTarget(s, "p-sonnenhain")!;
    createFile(s, { rootId: target.rootId, parentId: target.parentId, name: "Vertrag.pdf", content: { type: "text", text: "" } });
    expect(clashingNames(s, target, ["vertrag.PDF", "Neu.pdf"])).toEqual(["vertrag.PDF"]);
    expect(targetLabel(s, target, "Sonnenhain")).toBe("Sonnenhain › 01_Eingang");
  });
});
