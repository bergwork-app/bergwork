// Rückmeldung 26.11.2026: einen Ordner mit vorhandenem Namen beim Hineinziehen zusammenführen, nicht umbenennen oder
// ersetzen – auch für Ordner aus dem Explorer (Hineinziehen, Hochladen, Entpacken): gleichnamige Ordner
// werden auf jeder Ebene zusammengeführt, gefragt wird nur bei gleichnamigen Dateien darin.

import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { childrenOf, createFile, createFolder, projectRootId, type Resolution } from "../../domain/files";
import { importPrepared, uploadClashes, type Prepared } from "./upload";

const P = projectRootId("p-sonnenhain");

const file = (path: string, text: string): Prepared => ({ path, name: path.split("/").pop()!, size: text.length, mime: "text/plain", modified: "2026-11-26T12:00:00.000Z", content: { type: "text", text } });
const dir = (path: string): Prepared => ({ path, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });

/** Ziel/fotos/{2.jpg, gleich.txt, unter/}; Lieferung Fotos/{1.jpg, gleich.txt, Unter/u.txt, Leer/} */
function setup() {
  const s = seed();
  const dst = createFolder(s, P, null, "Ziel");
  const fotos = createFolder(s, P, dst.id, "fotos");
  createFile(s, { rootId: P, parentId: fotos.id, name: "2.jpg", content: { type: "text", text: "zwei" } });
  createFile(s, { rootId: P, parentId: fotos.id, name: "gleich.txt", content: { type: "text", text: "alt" } });
  createFolder(s, P, fotos.id, "unter");
  const prepared = [dir("Fotos/"), file("Fotos/1.jpg", "eins"), file("Fotos/gleich.txt", "neu"), dir("Fotos/Unter/"), file("Fotos/Unter/u.txt", "u"), dir("Fotos/Leer/")];
  return { s, target: { rootId: P, parentId: dst.id }, prepared };
}

/** Ziel als Pfad → Inhalt („/“ am Ende = Ordner) */
function tree(s: State, parentId: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of childrenOf(s, P, parentId)) {
    if (f.kind === "folder") Object.assign(out, { [`${prefix}${f.name}/`]: "" }, tree(s, f.id, `${prefix}${f.name}/`));
    else out[`${prefix}${f.name}`] = f.content?.type === "text" ? f.content.text : "";
  }
  return out;
}

describe("Ordner aus dem Explorer auf gleichnamigen Ordner", () => {
  it("gefragt wird nur nach gleichnamigen Dateien (auch in Unterordnern), nicht nach dem Ordner", () => {
    const { s, target, prepared } = setup();
    expect(uploadClashes(s, prepared.map((p) => p.path), target)).toEqual(["gleich.txt"]);
    // Datei trifft Ordner bleibt eine Kollision
    expect(uploadClashes(s, ["fotos"], target)).toEqual(["fotos"]);
    expect(uploadClashes(s, ["Neu/a.txt"], target)).toEqual([]);
  });

  for (const [resolution, gleich] of [
    ["replace", { "fotos/gleich.txt": "neu" }],
    ["keep-both", { "fotos/gleich.txt": "alt", "fotos/gleich (2).txt": "neu" }],
    ["skip", { "fotos/gleich.txt": "alt" }],
  ] as [Resolution, Record<string, string>][]) {
    it(`„${resolution}“: zusammengeführt, kein „Fotos (2)“`, () => {
      const { s, target, prepared } = setup();
      const tops = importPrepared(s, prepared, target, resolution);
      expect(tree(s, target.parentId)).toEqual({
        "fotos/": "",
        "fotos/1.jpg": "eins",
        "fotos/2.jpg": "zwei",
        "fotos/Leer/": "",
        "fotos/unter/": "",
        "fotos/unter/u.txt": "u",
        ...gleich,
      });
      expect(tops).toEqual([childrenOf(s, P, target.parentId)[0]!.id]);
    });
  }

  it("„Ersetzen“ einer Datei ist eine neue Version derselben Datei (wie SharePoint), auch im Unterordner", () => {
    const { s, target, prepared } = setup();
    const before = childrenOf(s, P, childrenOf(s, P, target.parentId)[0]!.id).find((f) => f.name === "gleich.txt")!;
    importPrepared(s, prepared, target, "replace");
    const after = s.files.find((f) => f.id === before.id)!;
    expect(after.trashedAt).toBeUndefined();
    expect(after.content).toEqual({ type: "text", text: "neu" });
    expect(after.versions?.length).toBeGreaterThan(0);
  });
});
