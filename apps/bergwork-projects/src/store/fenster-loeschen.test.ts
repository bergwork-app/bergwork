// Löschen in einem Projekt- bzw. Bereichsfenster (Sicherheitsprüfung 0.1.20): Die Rückfrage kommt im Fenster, gelöscht
// wird im Hauptfenster (nur dort läuft der Abgleich). Ohne die mitgeschickte Bestätigung hielt die Lösch-Bremse dort
// jedes bestätigte Löschen eines Ordners zurück.

import { describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, fn: (e: { payload: unknown }) => void) => {
    handlers.set(name, fn);
    return () => handlers.delete(name);
  }),
  emit: vi.fn(async () => undefined),
  emitTo: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: async () => () => undefined, listen: async () => () => undefined, close: async () => undefined }) }));

import { allowDelete, deleteConfirmed, forwardConfirmations, permanentConfirmed, resetDeleteGuard } from "../domain/delete-guard";
import { listenForWindows } from "./fenster-leiter";
import { getState, startDemo } from "./store";

describe("Bestätigtes Löschen aus einem eigenen Fenster", () => {
  it("das Fenster gibt seine Bestätigungen einmal mit der nächsten Änderung ab", () => {
    resetDeleteGuard();
    allowDelete(["vorher"]);
    const take = forwardConfirmations();
    expect(take()).toEqual({ allow: [], permanent: [] });
    allowDelete(["ordner-1", "ordner-2"]);
    allowDelete(["stick-1"], true);
    expect(take()).toEqual({ allow: ["ordner-1", "ordner-2", "stick-1"], permanent: ["stick-1"] });
    expect(take()).toEqual({ allow: [], permanent: [] });
    expect(deleteConfirmed("ordner-1")).toBe(true);
    expect(permanentConfirmed("ordner-1")).toBe(false);
    expect(permanentConfirmed("stick-1")).toBe(true);
  });

  it("das Hauptfenster übernimmt sie vor der Änderung", async () => {
    resetDeleteGuard();
    await startDemo();
    await listenForWindows();
    handlers.get("bw-fenster:hallo")!({ payload: { label: "projekt-1" } });
    await new Promise((r) => setTimeout(r, 0));
    const folder = getState().files.find((f) => f.kind === "folder")!;
    expect(deleteConfirmed(folder.id)).toBe(false);
    handlers.get("bw-fenster:aenderung")!({ payload: { label: "projekt-1", id: 1, kind: "mutate", name: "In den Papierkorb", patches: [{ op: "set", path: ["files", { id: folder.id }, "trashedAt"], value: "2026-11-23T10:00:00Z" }], undoable: true, allow: [folder.id], permanent: [folder.id] } });
    expect(deleteConfirmed(folder.id)).toBe(true);
    expect(permanentConfirmed(folder.id)).toBe(true);
    expect(getState().files.find((f) => f.id === folder.id)!.trashedAt).toBe("2026-11-23T10:00:00Z");
    // unbekanntes Fenster: nichts übernommen
    const other = getState().files.filter((f) => f.kind === "folder")[1]!;
    handlers.get("bw-fenster:aenderung")!({ payload: { label: "fremd", id: 1, kind: "mutate", name: "x", patches: [], undoable: false, allow: [other.id] } });
    expect(deleteConfirmed(other.id)).toBe(false);
  });
});
