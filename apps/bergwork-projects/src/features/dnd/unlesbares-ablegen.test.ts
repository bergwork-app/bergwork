// #303 (Wache 23:40, FUND 110): „Der Rest kommt an“ gilt auch außerhalb des Dateien-Reiters. Ablegen auf ein Projekt
// in der Seitenleiste (ProjectDrop → importIncoming) und auf eine Aufgabe (taskDrop → storeAndAttach → importIncoming)
// mit einem Ordner, in dem eine Datei nicht lesbar ist (Pfad über 260 Zeichen unter Windows): Das Lesbare wird angelegt
// bzw. angehängt, das Unlesbare steht beim Namen in einem Hinweis. Bis dahin brach importIncoming beim ersten
// gescheiterten Teil ab, und auf der Aufgabe blieb der Fehler still.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { fromDataTransfer, importIncoming } from "../files/upload";
import { projectDropTarget } from "../../domain/files-drop";
import { getHinweise, resetHinweise } from "../../platform/hinweise";
import { getState, startDemo } from "../../store/store";
import { taskDrop, toTasks } from "./targets";
import { getTransfers, resetTransfers } from "../../platform/transfers";
import type { DragPayload } from "../../ui/dnd";

type Node = { name: string; file?: string; kids?: Node[]; kaputt?: boolean };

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

const TIEF: Node = { name: "Tief", kids: [{ name: "kurz.dxf", file: "0\nSECTION" }, { name: "01 lang", kids: [{ name: "Datei mit langem Pfad.dxf", kaputt: true }] }] };
const dataOf = (...roots: Node[]) => ({ items: roots.map((r) => ({ kind: "file", webkitGetAsEntry: () => entry(r) })), files: [], types: ["Files"] }) as unknown as DataTransfer;
const gemeldet = (name: string) => getHinweise().some((h) => JSON.stringify(h).includes(name));
const live = (name: string) => getState().files.filter((f) => f.name === name && !f.trashedAt);

describe("Unlesbares beim Ablegen außerhalb des Dateien-Reiters (#303)", () => {
  beforeEach(() => {
    startDemo();
    resetHinweise();
    resetTransfers();
  });

  it("Seitenleiste (Ablegen auf ein Projekt): kurz.dxf wird angelegt, die unlesbare Datei beim Namen gemeldet", async () => {
    const project = getState().projects.find((p) => projectDropTarget(getState(), p.id))!;
    const target = projectDropTarget(getState(), project.id)!;
    // wie ProjectDrop.tsx: Einsammeln aus dem Drop, dann importIncoming
    const incoming = await fromDataTransfer(dataOf(TIEF));
    const { count } = await importIncoming(incoming, target, "keep-both", "In Projekt abgelegt");
    expect(count).toBe(1);
    expect(live("kurz.dxf").some((f) => f.rootId === target.rootId)).toBe(true);
    expect(gemeldet("Datei mit langem Pfad.dxf")).toBe(true);
  });

  it("Aufgabe (Ablegen aus dem Explorer): der Ordner hängt an der Aufgabe, kurz.dxf liegt darin, die unlesbare Datei ist gemeldet", async () => {
    const task = getState().tasks.find((t) => !t.deleted && t.projectId && projectDropTarget(getState(), t.projectId))!;
    const p: DragPayload = { kind: "os", items: [{ kind: "os", id: "os", title: "Dateien" }], data: dataOf(TIEF) };
    const action = taskDrop(task.id, p)!;
    expect(action).toBeTruthy();
    action.run!(p);
    // angehängt wird, was oben abgelegt wurde (wie bisher): der Ordner „Tief“ mit dem Lesbaren darin
    const angehaengt = () => getState().tasks.find((t) => t.id === task.id)?.attachments?.find((a) => a.name === "Tief");
    for (let i = 0; i < 200 && !angehaengt(); i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(angehaengt()).toBeTruthy();
    expect(live("kurz.dxf").some((f) => f.parentId === angehaengt()!.fileId)).toBe(true);
    expect(gemeldet("Datei mit langem Pfad.dxf")).toBe(true);
  });

  it("neue Aufgabe aus abgelegtem Ordner mit Unlesbarem (Spalte): Aufgabe mit dem Ordner, Unterordner des Unlesbaren angelegt, Meldung", async () => {
    const project = getState().projects.find((p) => projectDropTarget(getState(), p.id))!;
    const vorher = getState().tasks.length;
    const p: DragPayload = { kind: "os", items: [{ kind: "os", id: "os", title: "Dateien" }], data: dataOf(TIEF) };
    toTasks(p, { projectId: project.id });
    const neu = () => getState().tasks.slice(vorher).find((t) => t.attachments?.some((a) => a.name === "Tief"));
    for (let i = 0; i < 200 && !neu(); i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(neu()).toBeTruthy();
    // Ordner, in dem nur Unlesbares lag, wird angelegt (gewollt, Wache 00:40)
    expect(live("01 lang").length).toBe(1);
    expect(gemeldet("Datei mit langem Pfad.dxf")).toBe(true);
  });

  it("Spalte: scheitert das Einsammeln ganz, wird es gemeldet statt still", async () => {
    const project = getState().projects.find((p) => projectDropTarget(getState(), p.id))!;
    const kaputt = { get items(): never { throw Object.assign(new Error("Daten des Ziehens nicht mehr lesbar"), { name: "InvalidStateError" }); }, files: [], types: ["Files"] } as unknown as DataTransfer;
    toTasks({ kind: "os", items: [{ kind: "os", id: "os", title: "Dateien" }], data: kaputt }, { projectId: project.id });
    for (let i = 0; i < 200 && !getHinweise().length; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(getHinweise().length).toBeGreaterThan(0);
  });

  it("gar nichts lesbar: genau eine Meldung – der Fehler in der Liste mit dem Dateinamen, kein zusätzlicher Hinweis", async () => {
    const project = getState().projects.find((p) => projectDropTarget(getState(), p.id))!;
    const target = projectDropTarget(getState(), project.id)!;
    const incoming = await fromDataTransfer(dataOf({ name: "Nur lang.dxf", kaputt: true }));
    const { count } = await importIncoming(incoming, target, "keep-both");
    expect(count).toBe(0);
    for (let i = 0; i < 50 && getTransfers()[0]?.state === "running"; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(getTransfers()[0]).toMatchObject({ state: "error" });
    expect(getTransfers()[0]!.error).toContain("Nur lang.dxf");
    expect(gemeldet("Nur lang.dxf")).toBe(false);
  });
});
