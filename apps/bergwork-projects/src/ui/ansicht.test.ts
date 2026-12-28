// Ansichtszustand je Ansichtsfläche (ui/ansicht.ts, Rückmeldung 24.11.2026: eine geänderte Sortierung in einem Fenster
// ändert auch das andere Fenster). Zwei Fenster = zwei frisch geladene Module auf
// demselben gemerkten Stand (localStorage bzw. Konto).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewBackend } from "./ansicht";

type Mod = typeof import("./ansicht");
const shared = new Map<string, unknown>();
const backend: ViewBackend = { read: (k) => shared.get(k), write: (k, v) => void shared.set(k, v) };

async function newWindow(): Promise<Mod> {
  vi.resetModules();
  return import("./ansicht");
}

beforeEach(() => shared.clear());

describe("Ansicht je Fenster", () => {
  it("Ändern in Fenster A lässt Fenster B, wie es ist; gemerkt wird der Stand von A", async () => {
    shared.set("files:prefs", { sort: "name" });
    const a = await newWindow();
    const b = await newWindow();
    expect(a.readView(a.MAIN_VIEW, "files:prefs", backend)).toEqual({ sort: "name" });
    expect(b.readView(b.MAIN_VIEW, "files:prefs", backend)).toEqual({ sort: "name" });
    a.writeView(a.MAIN_VIEW, "files:prefs", { sort: "modified" }, backend);
    expect(a.readView(a.MAIN_VIEW, "files:prefs", backend)).toEqual({ sort: "modified" });
    // B zeigt weiter seinen Stand – auch wenn der gemerkte Stand inzwischen der von A ist
    expect(b.readView(b.MAIN_VIEW, "files:prefs", backend)).toEqual({ sort: "name" });
    expect(shared.get("files:prefs")).toEqual({ sort: "modified" });
    // ein neues Fenster (bzw. der nächste Start) bekommt den zuletzt geänderten Stand
    const c = await newWindow();
    expect(c.readView(c.MAIN_VIEW, "files:prefs", backend)).toEqual({ sort: "modified" });
  });

  it("auch nie gesetzte Werte (Vorgabe) übernimmt B nicht nachträglich von A", async () => {
    const a = await newWindow();
    const b = await newWindow();
    expect(b.readView(b.MAIN_VIEW, "tasks:mode:project", backend)).toBeUndefined();
    a.writeView(a.MAIN_VIEW, "tasks:mode:project", "table", backend);
    expect(b.readView(b.MAIN_VIEW, "tasks:mode:project", backend)).toBeUndefined();
    // Änderung in B gilt dann für B und wird gemerkt (zuletzt geändert gewinnt)
    b.writeView(b.MAIN_VIEW, "tasks:mode:project", "board", backend);
    expect(a.readView(a.MAIN_VIEW, "tasks:mode:project", backend)).toBe("table");
    expect(shared.get("tasks:mode:project")).toBe("board");
  });

  it("Tab rechts: übernimmt beim Öffnen die öffnende Fläche, danach unabhängig in beide Richtungen", async () => {
    const w = await newWindow();
    w.writeView(w.MAIN_VIEW, "files:prefs", { view: "tiles" }, backend);
    w.openViewSurface("tab-1");
    expect(w.readView("tab-1", "files:prefs", backend)).toEqual({ view: "tiles" });
    w.writeView("tab-1", "files:prefs", { view: "details" }, backend);
    expect(w.readView(w.MAIN_VIEW, "files:prefs", backend)).toEqual({ view: "tiles" });
    w.writeView(w.MAIN_VIEW, "files:prefs", { view: "list" }, backend);
    expect(w.readView("tab-1", "files:prefs", backend)).toEqual({ view: "details" });
    // ein zweiter Tab aus dem ersten geöffnet: dessen Stand
    w.openViewSurface("tab-2", "tab-1");
    expect(w.readView("tab-2", "files:prefs", backend)).toEqual({ view: "details" });
    // geschlossen und neu: vom gemerkten Stand (zuletzt geändert: Hauptansicht)
    w.closeViewSurface("tab-1");
    expect(w.readView("tab-1", "files:prefs", backend)).toEqual({ view: "list" });
  });

  it("derselbe Stand liefert dasselbe Objekt; Zuhörer hören nur Änderungen der eigenen Flächen", async () => {
    const a = await newWindow();
    const b = await newWindow();
    shared.set("files:colwidths", { name: 300 });
    expect(a.readView(a.MAIN_VIEW, "files:colwidths", backend)).toBe(a.readView(a.MAIN_VIEW, "files:colwidths", backend));
    const heardA = vi.fn();
    const heardB = vi.fn();
    a.subscribeView(heardA);
    b.subscribeView(heardB);
    a.writeView(a.MAIN_VIEW, "files:colwidths", { name: 320 }, backend);
    expect(heardA).toHaveBeenCalledTimes(1);
    expect(heardB).not.toHaveBeenCalled();
    // leise (Scrollstellen): niemand zeichnet neu
    a.setViewValue(a.MAIN_VIEW, "scroll:x", 40, true);
    expect(heardA).toHaveBeenCalledTimes(1);
  });
});
