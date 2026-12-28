// #407: Schutz beim Rückgängigmachen eines Ablegens – was bleibt, was geht (reine Funktion)
import { describe, expect, it } from "vitest";
import { ablageSchutz, bearbeitetSeit } from "./ablage-schutz";
import type { Patch } from "../store/patches";
import type { FileNode, State } from "./types";

const T = "2026-12-23T10:00:00.000Z";
const plus = (ms: number) => new Date(Date.parse(T) + ms).toISOString();
const node = (id: string, parentId: string | null, extra: Partial<FileNode> = {}): FileNode => ({ id, rootId: "root:p", parentId, name: id, kind: "file", size: 9, createdAt: T, modifiedAt: T, modifiedBy: "u-ich", ...extra });
const ordner = (id: string, parentId: string | null) => node(id, parentId, { kind: "folder", size: undefined });
const rem = (id: string): Patch => ({ op: "rem", path: ["files"], id });
const state = (files: FileNode[]) => ({ files }) as unknown as State;

describe("bearbeitetSeit", () => {
  const damals = node("a", "o");
  it("unverändert bzw. nur vom Abgleich nachgezogen: nein", () => {
    expect(bearbeitetSeit(damals, { ...damals })).toBe(false);
    // echte Größe nach dem Schreiben (Outlook meldet ungefähre), Inhalt jetzt auf der Platte
    expect(bearbeitetSeit(damals, { ...damals, size: 7, content: { type: "blob", key: "x" } })).toBe(false);
    // Platte rundet
    expect(bearbeitetSeit(damals, { ...damals, modifiedAt: plus(1500) })).toBe(false);
    // hochgeladen und eingelesen: Serverzeiten, Microsoft 365 zieht kurz nach
    expect(bearbeitetSeit(damals, { ...damals, graph: { id: "g", etag: "e2" }, createdAt: plus(60_000), modifiedAt: plus(90_000) })).toBe(false);
  });
  it("bearbeitet: ja", () => {
    expect(bearbeitetSeit(damals, { ...damals, modifiedAt: plus(5 * 60_000) })).toBe(true);
    expect(bearbeitetSeit(damals, { ...damals, modifiedBy: "u-kollege" })).toBe(true);
    expect(bearbeitetSeit(damals, { ...damals, name: "Angebot final.pdf" })).toBe(true);
    expect(bearbeitetSeit(damals, { ...damals, parentId: "anders" })).toBe(true);
    expect(bearbeitetSeit(damals, { ...damals, graph: { id: "g" }, createdAt: plus(60_000), modifiedAt: plus(60_000 + 10 * 60_000) })).toBe(true);
    // hochgeladen, aber noch nicht eingelesen, und hier bearbeitet
    expect(bearbeitetSeit(damals, { ...damals, graph: { id: "g" }, modifiedAt: plus(10 * 60_000) })).toBe(true);
  });
});

describe("ablageSchutz", () => {
  // abgelegt: Ordner o (unter dem vorhandenen Eingang e) mit a und b
  const angelegt = [ordner("o", "e"), node("a", "o"), node("b", "o")];
  const alle = [rem("b"), rem("a"), rem("o"), { op: "del", path: ["mails", { id: "m" }, "archivedFolderId"] } as Patch];
  const bleibt = (files: FileNode[]) => {
    const out = ablageSchutz(angelegt)(state(files), alle);
    return alle.filter((p) => !out.includes(p)).map((p) => (p.op === "rem" ? p.id : p.op));
  };

  it("nichts geändert: alles geht", () => {
    expect(bleibt([ordner("e", null), ...angelegt])).toEqual([]);
  });
  it("bearbeitete Datei bleibt samt Ordner, die andere geht", () => {
    expect(bleibt([ordner("e", null), angelegt[0]!, { ...angelegt[1]!, modifiedBy: "u-kollege" }, angelegt[2]!])).toEqual(["a", "o"]);
  });
  it("Fremdes im abgelegten Ordner (auch im Papierkorb): der Ordner bleibt, die abgelegten Dateien gehen", () => {
    expect(bleibt([ordner("e", null), ...angelegt, node("x", "o", { trashedAt: T })])).toEqual(["o"]);
  });
  it("in einen Unterordner verschoben, der bleibt: auch dessen Ordner bleiben", () => {
    const tief = [ordner("o", "e"), ordner("u", "o"), node("a", "u")];
    const patches = [rem("a"), rem("u"), rem("o")];
    const out = ablageSchutz(tief)(state([ordner("e", null), ...tief, node("y", "u")]), patches);
    expect(out).toEqual([rem("a")]);
  });
  it("liest `angelegt` erst beim Rückgängigmachen (spätere Läufe am selben Schritt zählen mit)", () => {
    const liste: FileNode[] = [ordner("o", "e")];
    const schutz = ablageSchutz(liste);
    liste.push(node("a", "o"));
    expect(schutz(state([ordner("e", null), ...liste]), [rem("a"), rem("o")])).toEqual([rem("a"), rem("o")]);
  });
});
