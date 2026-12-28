import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { seed } from "./seed";
import type { State } from "./types";
import {
  COMPANY_ROOT, canTransfer, childrenOf, createFile, createFolder, duplicateNodes, emptyTrash, findConflicts, folderStats, fullPath, personalRootId,
  projectRootId, purgeNodes, renameMany, renameNode, resolvePath, restoreNodes, rootsFor, saveText, searchFiles, sortNodes, transferNodes, trashNodes, trashOf,
  typeLabel, uniqueName, validateName, zipEntries,
} from "./files";
import { deleteBlobs, getBlob, putBlob } from "./blobs";

const P = projectRootId("p-sonnenhain");
const folder = (s: State, rootId: string, name: string, parentId: string | null = null) => childrenOf(s, rootId, parentId).find((f) => f.name === name)!;

describe("Wurzeln", () => {
  it("zeigt je Kontext die richtigen Ablagen", () => {
    const s = seed();
    expect(rootsFor(s, "personal", null).map((r) => r.id)).toEqual([personalRootId("u-alex")]);
    const company = rootsFor(s, "company", null);
    expect(company[0]!.id).toBe(COMPANY_ROOT);
    expect(company.some((r) => r.id === P)).toBe(true);
    expect(rootsFor(s, "personal", "p-sonnenhain").map((r) => r.id)).toEqual([P]);
  });

  it("legt Mailordner mit Anhängen in 01_Eingang ab", () => {
    const s = seed();
    const inbox = folder(s, P, "01_Eingang");
    const mailFolders = childrenOf(s, P, inbox.id);
    expect(mailFolders.length).toBeGreaterThan(0);
    expect(mailFolders[0]!.name).toMatch(/^\d{4}-\d{2}-\d{2} - /);
    expect(mailFolders[0]!.sourceMailId).toBeTruthy();
  });
});

describe("Anlegen und Umbenennen", () => {
  it("vergibt freie Namen wie der Explorer", () => {
    const s = seed();
    const a = createFolder(s, P, null);
    const b = createFolder(s, P, null);
    expect(a.name).toBe("Neuer Ordner");
    expect(b.name).toBe("Neuer Ordner (2)");
    createFile(s, { rootId: P, parentId: a.id, name: "Notiz.txt", content: { type: "text", text: "x" } });
    expect(uniqueName(s, P, a.id, "Notiz.txt")).toBe("Notiz (2).txt");
    expect(uniqueName(s, P, a.id, "Notiz.txt", { copy: true })).toBe("Notiz - Kopie.txt");
  });

  it("prüft Namen beim Umbenennen", () => {
    const s = seed();
    const a = createFolder(s, P, null, "A");
    createFolder(s, P, null, "B");
    expect(validateName("a:b")).toBeTruthy();
    expect(renameNode(s, a.id, "b")).toMatch(/existiert/);
    expect(renameNode(s, a.id, "C")).toBeNull();
    expect(a.name).toBe("C");
  });

  it("mehrere umbenennen wie der Explorer: Name (1), (2) …, eigene Endung, belegte Nummern übersprungen, nie überschrieben", () => {
    const s = seed();
    const dir = createFolder(s, P, null, "Fotos");
    const a = createFile(s, { rootId: P, parentId: dir.id, name: "IMG_1.jpg", content: { type: "text", text: "a" } });
    const b = createFile(s, { rootId: P, parentId: dir.id, name: "IMG_2.JPG", content: { type: "text", text: "b" } });
    const c = createFile(s, { rootId: P, parentId: dir.id, name: "Notiz.txt", content: { type: "text", text: "c" } });
    const sub = createFolder(s, P, dir.id, "Alt");
    // „Baustelle (2).jpg“ gibt es schon und wird nicht umbenannt: diese Nummer bleibt frei
    const keep = createFile(s, { rootId: P, parentId: dir.id, name: "Baustelle (2).jpg", content: { type: "text", text: "k" } });
    const r = renameMany(s, [a.id, b.id, c.id, sub.id], "Baustelle.jpg");
    expect("names" in r).toBe(true);
    expect([a, b, c, sub].map((n) => n.name)).toEqual(["Baustelle (1).jpg", "Baustelle (3).JPG", "Baustelle (4).txt", "Baustelle (5)"]);
    expect(keep.name).toBe("Baustelle (2).jpg");
    expect(new Set(childrenOf(s, P, dir.id).map((n) => n.name.toLowerCase())).size).toBe(5);
    // ungültiger Name: nichts geändert
    const before = [a, b].map((n) => n.name);
    expect(renameMany(s, [a.id, b.id], "a:b")).toHaveProperty("error");
    expect([a, b].map((n) => n.name)).toEqual(before);
    // getauschte Namen innerhalb der Auswahl sind kein Konflikt
    expect(renameMany(s, [b.id, a.id], "Baustelle.jpg")).toHaveProperty("names");
    expect([b.name, a.name]).toEqual(["Baustelle (1).JPG", "Baustelle (3).jpg"]);
  });

  it("speichert Text mit Größe", () => {
    const s = seed();
    const f = createFile(s, { rootId: P, parentId: null, name: "a.txt", content: { type: "text", text: "" } });
    saveText(s, f.id, "Höhe");
    expect(f.size).toBe(5);
    expect(f.content).toEqual({ type: "text", text: "Höhe" });
  });
});

describe("Papierkorb", () => {
  it("löscht, stellt wieder her und leert", () => {
    const s = seed();
    const pics = folder(s, P, "07_Bilder");
    const count = childrenOf(s, P, null).length;
    trashNodes(s, [pics.id]);
    expect(childrenOf(s, P, null).length).toBe(count - 1);
    expect(trashOf(s, [P]).map((f) => f.id)).toEqual([pics.id]);
    expect(searchFiles(s, [P], null, "IMG_4471")).toHaveLength(0);
    restoreNodes(s, [pics.id]);
    expect(childrenOf(s, P, null).length).toBe(count);
    trashNodes(s, [pics.id]);
    const before = s.files.length;
    emptyTrash(s, [P]);
    expect(s.files.length).toBe(before - 4);
  });

  it("stellt bei gelöschtem Elternordner in der Wurzel wieder her", () => {
    const s = seed();
    const parent = createFolder(s, P, null, "X");
    const child = createFile(s, { rootId: P, parentId: parent.id, name: "a.txt", content: { type: "text", text: "a" } });
    trashNodes(s, [child.id]);
    trashNodes(s, [parent.id]);
    restoreNodes(s, [child.id]);
    expect(child.parentId).toBeNull();
  });

  it("meldet nicht mehr verwendete Blob-Schlüssel", () => {
    const s = seed();
    const a = createFile(s, { rootId: P, parentId: null, name: "a.pdf", content: { type: "blob", key: "k1" }, size: 10 });
    const [copy] = duplicateNodes(s, [a.id]);
    expect(purgeNodes(s, [a.id])).toEqual([]);
    expect(purgeNodes(s, [copy!])).toEqual(["k1"]);
  });
});

describe("Kopieren und Verschieben", () => {
  it("verschiebt Ordner samt Inhalt in eine andere Ablage", () => {
    const s = seed();
    const pics = folder(s, P, "07_Bilder");
    const target = { rootId: personalRootId("u-alex"), parentId: null };
    transferNodes(s, [pics.id], target, "move");
    expect(pics.rootId).toBe(target.rootId);
    expect(childrenOf(s, target.rootId, pics.id).every((f) => f.rootId === target.rootId)).toBe(true);
    expect(childrenOf(s, P, null).some((f) => f.id === pics.id)).toBe(false);
  });

  it("verhindert Verschieben in sich selbst", () => {
    const s = seed();
    const plan = folder(s, P, "04_Planung");
    const sub = folder(s, P, "Lageplan", plan.id);
    expect(canTransfer(s, [plan.id], { rootId: P, parentId: sub.id }, "move")).toBe(false);
    transferNodes(s, [plan.id], { rootId: P, parentId: sub.id }, "move");
    expect(plan.parentId).toBeNull();
  });

  it("löst Kollisionen auf", () => {
    const s = seed();
    const a = createFolder(s, P, null, "A");
    const b = createFolder(s, P, null, "B");
    const fa = createFile(s, { rootId: P, parentId: a.id, name: "x.txt", content: { type: "text", text: "neu" } });
    const fb = createFile(s, { rootId: P, parentId: b.id, name: "x.txt", content: { type: "text", text: "alt" } });
    const target = { rootId: P, parentId: b.id };
    expect(findConflicts(s, [fa.id], target)).toHaveLength(1);

    transferNodes(s, [fa.id], target, "copy", "skip");
    expect(childrenOf(s, P, b.id)).toHaveLength(1);

    transferNodes(s, [fa.id], target, "copy", "keep-both");
    expect(childrenOf(s, P, b.id).map((f) => f.name).sort()).toEqual(["x (2).txt", "x.txt"]);

    transferNodes(s, [fa.id], target, "move", "replace");
    expect(fb.trashedAt).toBeTruthy();
    expect(fa.parentId).toBe(b.id);
  });

  it("führt Ordner beim Ersetzen zusammen", () => {
    const s = seed();
    const src = createFolder(s, P, null, "Quelle");
    const inner = createFolder(s, P, src.id, "Fotos");
    createFile(s, { rootId: P, parentId: inner.id, name: "1.txt", content: { type: "text", text: "1" } });
    const dst = createFolder(s, P, null, "Ziel");
    const dstInner = createFolder(s, P, dst.id, "Fotos");
    createFile(s, { rootId: P, parentId: dstInner.id, name: "2.txt", content: { type: "text", text: "2" } });
    transferNodes(s, [inner.id], { rootId: P, parentId: dst.id }, "move", "replace");
    expect(childrenOf(s, P, dstInner.id).map((f) => f.name).sort()).toEqual(["1.txt", "2.txt"]);
    // leerer Quellordner in den Papierkorb (nicht endgültig gelöscht: Lösch-Bremse für nicht Eingelesenes)
    expect(s.files.find((f) => f.id === inner.id)?.trashedAt).toBeTruthy();
  });

  it("gleichnamiger Ordner: keine Rückfrage, zusammenführen; gefragt wird nur bei gleichnamigen Dateien darin (Rückmeldung 26.11.)", () => {
    const s = seed();
    const src = createFolder(s, P, null, "Quelle");
    const inner = createFolder(s, P, src.id, "Fotos");
    createFile(s, { rootId: P, parentId: inner.id, name: "1.jpg", content: { type: "text", text: "1" } });
    const dst = createFolder(s, P, null, "Ziel");
    const dstInner = createFolder(s, P, dst.id, "fotos");
    createFile(s, { rootId: P, parentId: dstInner.id, name: "2.jpg", content: { type: "text", text: "2" } });
    const target = { rootId: P, parentId: dst.id };
    expect(findConflicts(s, [inner.id], target)).toHaveLength(0);
    // ohne Rückfrage läuft die Standardentscheidung „beide behalten“ – trotzdem zusammengeführt, kein „Fotos (2)“
    transferNodes(s, [inner.id], target, "copy", "keep-both");
    expect(childrenOf(s, P, dst.id).map((f) => f.name)).toEqual(["fotos"]);
    expect(childrenOf(s, P, dstInner.id).map((f) => f.name).sort()).toEqual(["1.jpg", "2.jpg"]);
    // gleichnamige Dateien darin sind die Kollisionen (1.jpg liegt seit dem Kopieren auch im Ziel), nicht der Ordner
    createFile(s, { rootId: P, parentId: inner.id, name: "2.jpg", content: { type: "text", text: "neu" } });
    expect(findConflicts(s, [inner.id], target).map((c) => c.source.name).sort()).toEqual(["1.jpg", "2.jpg"]);
  });

  it("Verschieben mit „auslassen“: ausgelassene Datei bleibt im Quellordner, der bleibt stehen", () => {
    const s = seed();
    const src = createFolder(s, P, null, "Quelle");
    const inner = createFolder(s, P, src.id, "Pläne");
    createFile(s, { rootId: P, parentId: inner.id, name: "a.pdf", content: { type: "text", text: "neu" } });
    createFile(s, { rootId: P, parentId: inner.id, name: "b.pdf", content: { type: "text", text: "b" } });
    const dst = createFolder(s, P, null, "Ziel");
    const dstInner = createFolder(s, P, dst.id, "Pläne");
    createFile(s, { rootId: P, parentId: dstInner.id, name: "a.pdf", content: { type: "text", text: "alt" } });
    transferNodes(s, [inner.id], { rootId: P, parentId: dst.id }, "move", "skip");
    expect(childrenOf(s, P, dstInner.id).map((f) => f.name).sort()).toEqual(["a.pdf", "b.pdf"]);
    expect(childrenOf(s, P, inner.id).map((f) => f.name)).toEqual(["a.pdf"]);
    expect(s.files.find((f) => f.id === inner.id)?.trashedAt).toBeFalsy();
  });

  it("dupliziert mit „- Kopie“ und kopiert in denselben Ordner", () => {
    const s = seed();
    const f = createFile(s, { rootId: P, parentId: null, name: "Plan.pdf", content: { type: "generated", preview: "plan", seed: 1 } });
    const [dup] = duplicateNodes(s, [f.id]);
    expect(s.files.find((x) => x.id === dup)!.name).toBe("Plan - Kopie.pdf");
    const [copy] = transferNodes(s, [f.id], { rootId: P, parentId: null }, "copy");
    expect(s.files.find((x) => x.id === copy)!.name).toBe("Plan - Kopie (2).pdf");
  });
});

describe("Suche, Pfade, Sortierung", () => {
  it("sucht in Unterordnern und im Textinhalt", () => {
    const s = seed();
    expect(searchFiles(s, [P], null, "bestand csv").map((f) => f.name)).toContain("Sonnenhain_Bestand.csv");
    expect(searchFiles(s, [P], null, "Kanaldeckel").map((f) => f.name)).toContain("Notizen Ortstermin.txt");
    // Dateien-Ansicht: nur Namen (Inhalte im eigenen Abschnitt)
    expect(searchFiles(s, [P], null, "Kanaldeckel", { names: true })).toHaveLength(0);
    expect(searchFiles(s, [P], null, "bestand csv", { names: true }).map((f) => f.name)).toContain("Sonnenhain_Bestand.csv");
    const pics = folder(s, P, "07_Bilder");
    expect(searchFiles(s, [P], pics.id, "lageplan")).toHaveLength(0);
  });

  it("löst Pfade der Adresszeile auf", () => {
    const s = seed();
    const roots = rootsFor(s, "company", null);
    const plan = folder(s, P, "04_Planung");
    const label = s.projects.find((p) => p.id === "p-sonnenhain")!;
    expect(resolvePath(s, roots, null, `${label.name}\\04_Planung`)).toEqual({ rootId: P, parentId: plan.id });
    expect(resolvePath(s, roots, P, "04_planung/lageplan")?.parentId).toBe(folder(s, P, "Lageplan", plan.id).id);
    expect(resolvePath(s, roots, P, "gibt es nicht")).toBeNull();
    const file = searchFiles(s, [P], null, "Notizen Ortstermin")[0]!;
    expect(fullPath(s, file)).toMatch(/11_Dokumente\\Notizen Ortstermin\.txt$/);
  });

  it("sortiert Ordner zuerst und Zahlen natürlich", () => {
    const s = seed();
    const root = createFolder(s, P, null, "Sort");
    for (const n of ["Datei 10.txt", "Datei 2.txt"]) createFile(s, { rootId: P, parentId: root.id, name: n, content: { type: "text", text: "" } });
    createFolder(s, P, root.id, "Z");
    expect(sortNodes(s, childrenOf(s, P, root.id), "name", 1).map((f) => f.name)).toEqual(["Z", "Datei 2.txt", "Datei 10.txt"]);
    expect(typeLabel({ kind: "file", name: "a.dwg" })).toBe("AutoCAD-Zeichnung");
  });

  it("zählt Ordnerinhalt und baut ZIP-Pfade", () => {
    const s = seed();
    const pics = folder(s, P, "07_Bilder");
    expect(folderStats(s, pics.id).files).toBe(3);
    expect(zipEntries(s, [pics]).map((e) => e.path)).toContain("07_Bilder/IMG_4471.jpg");
  });
});

describe("Blobs", () => {
  it("speichert und löscht Inhalte in IndexedDB", async () => {
    const key = await putBlob(new Blob(["hallo"], { type: "text/plain" }));
    const blob = await getBlob(key);
    expect(await blob!.text()).toBe("hallo");
    expect(blob!.type).toBe("text/plain");
    await deleteBlobs([key]);
    expect(await getBlob(key)).toBeUndefined();
  });
});
