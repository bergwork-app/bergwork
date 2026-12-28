// #253: Die Microsoft-Anbindung fragt über filesync-here.ts, ohne den Dateiabgleich in den Startpfad zu ziehen
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { FileNode, State } from "../domain/types";
import { localPathOf, onlineHere, opensLocally, registerHere, syncedHere } from "./filesync-here";

describe("filesync-here (#253)", () => {
  const s = {} as State;

  it("vor dem Dateiabgleich: nichts bekannt (wie dort vor dem Start)", () => {
    expect([...onlineHere(s)]).toEqual([]);
    expect(syncedHere(s)).toBeNull();
    // #264: Mail-Ansicht, Vorschau, „Öffnen mit“ fragen ebenso hier
    expect(localPathOf({ id: "f" } as FileNode)).toBeNull();
    expect(opensLocally("r1")).toBe(false);
  });

  it("nach dem Eintragen antwortet der Abgleich", () => {
    registerHere({ onlineHere: () => new Set(["r1"]), syncedHere: () => new Set(["r2"]), localPathOf: () => "C:\\a.txt", opensLocally: () => true });
    expect([...onlineHere(s)]).toEqual(["r1"]);
    expect([...(syncedHere(s) ?? [])]).toEqual(["r2"]);
    expect(localPathOf({ id: "f" } as FileNode)).toBe("C:\\a.txt");
    expect(opensLocally("r1")).toBe(true);
  });

  it("der Dateiabgleich trägt sich beim Laden selbst ein", async () => {
    registerHere({ onlineHere: () => new Set(["alt"]), syncedHere: () => null, localPathOf: () => "alt", opensLocally: () => true });
    await import("./filesync");
    // nicht gestartet: der echte Abgleich meldet wieder „nichts bekannt“ statt der alten Antwort
    expect([...onlineHere(s)]).toEqual([]);
    expect(opensLocally("r1")).toBe(false);
  });
});
