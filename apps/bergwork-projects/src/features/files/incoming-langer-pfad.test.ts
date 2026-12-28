// #303 (Windows-Prüfung 03.12.2026, echter Explorer): Ein Ordner, in dem eine Datei einen Pfad über 260 Zeichen hat,
// kam gar nicht an – auch die lesbare Datei daneben nicht – und es gab keine Meldung. Chromium kann so eine Datei bzw.
// so einen Ordner nicht lesen (NotFoundError); der Fehler verwarf das ganze Einsammeln. Jetzt kommt alles Lesbare an,
// das Unlesbare steht beim Namen in der Liste der gescheiterten Teile.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { fromDataTransfer } from "./incoming";
import { prepareSome } from "./upload";

type Node = { name: string; file?: string; kids?: Node[]; kaputt?: boolean };

/** FileSystemEntry-Baum wie aus WebView2/Chromium; `kaputt` = Lesen scheitert wie bei einem Pfad über 260 Zeichen */
function entry(n: Node): FileSystemEntry {
  const fehler = () => Object.assign(new Error("A requested file or directory could not be found"), { name: "NotFoundError" });
  if (n.kids) {
    return {
      name: n.name,
      isFile: false,
      isDirectory: true,
      createReader: () => {
        let done = false;
        return {
          readEntries: (ok: (e: FileSystemEntry[]) => void, err: (e: Error) => void) => {
            if (n.kaputt) return err(fehler());
            const batch = done ? [] : n.kids!.map(entry);
            done = true;
            ok(batch);
          },
        };
      },
    } as unknown as FileSystemEntry;
  }
  return {
    name: n.name,
    isFile: true,
    isDirectory: false,
    file: (ok: (f: File) => void, err: (e: Error) => void) => (n.kaputt ? err(fehler()) : ok(new File([n.file ?? "x"], n.name))),
  } as unknown as FileSystemEntry;
}

function drop(...roots: Node[]): DataTransfer {
  return { items: roots.map((r) => ({ kind: "file", webkitGetAsEntry: () => entry(r) })), files: [] } as unknown as DataTransfer;
}

describe("Hineinziehen: Unlesbares hält den Rest nicht auf (#303)", () => {
  it("Datei mit zu langem Pfad im Ordner: Rest kommt an, die Datei steht beim Namen in den gescheiterten", async () => {
    const tief: Node = { name: "Tief", kids: [{ name: "kurz.dxf", file: "0\nSECTION" }, { name: "01 lang", kids: [{ name: "02 lang", kids: [{ name: "Datei mit langem Pfad.dxf", kaputt: true }] }] }] };
    const incoming = await fromDataTransfer(drop(tief));
    const { prepared, failed } = await prepareSome(incoming);
    expect(prepared.filter((p) => p.name).map((p) => p.path)).toEqual(["Tief/kurz.dxf"]);
    expect(failed.map((f) => f.path)).toEqual(["Tief/01 lang/02 lang/Datei mit langem Pfad.dxf"]);
  });

  it("Ordner, der sich nicht lesen lässt: Rest kommt an, der Ordner steht beim Namen in den gescheiterten", async () => {
    const tief: Node = { name: "Tief", kids: [{ name: "kurz.dxf" }, { name: "zu lang", kids: [], kaputt: true }] };
    const { prepared, failed } = await prepareSome(await fromDataTransfer(drop(tief)));
    expect(prepared.filter((p) => p.name).map((p) => p.path)).toEqual(["Tief/kurz.dxf"]);
    expect(failed.map((f) => f.path)).toEqual(["Tief/zu lang/"]);
  });
});
