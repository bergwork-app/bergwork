// @vitest-environment happy-dom
// #413: Klicks in sehr großen Ordnern (Datei-Index, IndexList) treffen die Zeile, auf der gedrückt wurde – auch wenn
// sie beim Drücken erst ihre echte ID bekommt, noch lädt oder ihr Anker inzwischen eine neue ID hat. Die echte
// FileList zeichnet, der Index ist nachgestellt (Seiten laden auf Zuruf, Knoten entstehen im Zustand).

import { createElement, useMemo, useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileNode, ID } from "../../domain/types";
import { applyExternal, getState, startDemo, useAppState } from "../../store/store";
import { clickSelect, hasMods, modsOf, NONE, only, type Selection } from "../../ui/selection";
import { FileList, type ListHandlers } from "./FileList";
import { IndexList } from "./IndexList";

const PAGE = 20;
const ix = vi.hoisted(() => ({
  root: "",
  folder: "",
  entries: [] as { rootId: string; rel: string; name: string; kind: "file"; size: number; mtimeMs: number }[],
  loaded: new Set<number>(),
  bump: new Set<() => void>(),
  changes: new Set<(rootId: string) => void>(),
  made: 0,
}));

vi.mock("../../platform/fileindex", async () => {
  const React = await import("react");
  const store = await import("../../store/store");
  return {
    onIndexChange: (l: (rootId: string) => void) => {
      ix.changes.add(l);
      return () => ix.changes.delete(l);
    },
    useIndexPages: () => {
      const [, set] = React.useState(0);
      React.useEffect(() => {
        const f = () => set((x) => x + 1);
        ix.bump.add(f);
        return () => void ix.bump.delete(f);
      }, []);
      return {
        total: ix.entries.length,
        groups: undefined,
        item: (i: number) => (ix.loaded.has(Math.floor(i / PAGE)) ? ix.entries[i] : undefined),
        range: async (a: number, b: number) => ix.entries.slice(a, b + 1),
      };
    },
    // wie platform/filesync `materialize`: vorhandener Knoten behält seine ID, sonst entsteht ein neuer
    nodesFor: async (items: { rootId: string; rel: string }[]) => {
      await Promise.resolve();
      const out: (string | undefined)[] = [];
      const at = "2026-12-01T10:00:00.000Z";
      store.applyExternal((d) => {
        for (const it of items) {
          const name = it.rel.split("/").pop()!;
          let f = d.files.find((x) => x.rootId === it.rootId && x.parentId === ix.folder && x.name === name && !x.trashedAt);
          if (!f) {
            f = { id: `f-ix-${++ix.made}`, rootId: it.rootId, parentId: ix.folder, name, kind: "file", size: 1, createdAt: at, modifiedAt: at, modifiedBy: d.me };
            d.files.push(f);
          }
          out.push(f.id);
        }
      });
      return out;
    },
  };
});

const name = (i: number) => `Plan ${String(i).padStart(3, "0")}.pdf`;
const eintrag = (n: string) => ({ rootId: ix.root, rel: `Großer Ordner/${n}`, name: n, kind: "file" as const, size: 1, mtimeMs: 0 });

/** Pfeiltasten der Liste (#414), wie FilesView sie weiterreicht */
const keyNav: { current: ((e: KeyboardEvent) => boolean) | null } = { current: null };
const taste = async (key: string, mods: KeyboardEventInit = {}) => {
  let taken = false;
  act(() => void (taken = keyNav.current!(new KeyboardEvent("keydown", { key, ...mods }))));
  await ruhe();
  return taken;
};

/** zuletzt gezeichnete Auswahl (Zeilen außerhalb geladener Seiten zeigen sie nicht) */
let auswahl: Selection = NONE;
/** Auswahl von außen setzen (Pfeiltasten, Rahmen, Sprung: der Anker der Ansicht ändert sich ohne Klick hier) */
let setzen: (s: Selection) => void = () => undefined;
const auswahlNamen = () => auswahl.ids.map((id) => getState().files.find((f) => f.id === id)?.name);

/** Auswahl wie FilesView: Klick einzeln, mit Tasten `clickSelect` samt Reihenfolge und Anker der Liste */
function Probe() {
  const s = useAppState();
  const [sel, setSel] = useState<Selection>(NONE);
  auswahl = sel;
  setzen = (x) => setSel(x);
  const selected = useMemo(() => new Set(sel.ids), [sel.ids]);
  const nichts = () => undefined;
  const h: ListHandlers = {
    onClick: (e, node, order, anchor) => {
      const mods = modsOf(e);
      setSel((cur) => (hasMods(mods) ? clickSelect(cur, node.id, order ?? [], mods, anchor) : only(node.id)));
    },
    // wie FilesView `toggleOne`: Häkchen setzt Anker und Fokus
    onToggle: (node) => setSel((cur) => ({ ids: cur.ids.includes(node.id) ? cur.ids.filter((x) => x !== node.id) : [...cur.ids, node.id], anchor: node.id, cursor: node.id })),
    onOpen: nichts,
    onContext: nichts,
    onMenuButton: nichts,
    onDragStart: nichts,
    onDropOn: nichts,
    canDrop: () => false,
    dragOverFolder: nichts,
    onRename: nichts,
  };
  return createElement(IndexList, {
    s,
    rootId: ix.root,
    rel: "Großer Ordner",
    mode: "details",
    compact: false,
    columns: [{ key: "name", label: "Name", width: "1fr" }],
    selected,
    cursor: sel.cursor,
    anchor: sel.anchor,
    folderId: ix.folder,
    keyNav,
    renaming: null,
    cut: new Set<ID>(),
    sort: { key: "name", dir: 1 },
    onSort: nichts,
    touch: false,
    h,
  });
}

const zeilen = () => [...document.querySelectorAll<HTMLElement>(".fx-item")];
const gewaehlt = () => [...document.querySelectorAll('.fx-item[aria-selected="true"] .fx-name')].map((e) => e.textContent);
const ruhe = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const laden = (...pages: number[]) =>
  act(() => {
    for (const p of pages) ix.loaded.add(p);
    for (const f of ix.bump) f();
  });
/** Klick wie im Browser: gedrückt, losgelassen; ist die gedrückte Zeile inzwischen ersetzt, geht der Klick an die Liste */
async function klick(row: HTMLElement, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) {
  fireEvent.pointerDown(row, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
  await ruhe();
  fireEvent.click(row.isConnected ? row : document.querySelector(".fx-details")!, { button: 0, clientX: 10, clientY: 10, detail: 1, ...mods });
  await ruhe();
}

beforeAll(async () => {
  await startDemo();
});

beforeEach(() => {
  const s = getState();
  ix.root = s.fileRoots[0]!.id;
  ix.folder = "f-ix-ordner";
  ix.made = 0;
  ix.loaded = new Set([0, 1, 2, 3, 4, 5]);
  ix.changes.clear();
  // 120 Dateien: die Liste zeichnet ohne Fenster (erst ab 150), jede Zeile ist im DOM
  ix.entries = Array.from({ length: 120 }, (_, i) => eintrag(name(i)));
  const at = "2026-12-01T10:00:00.000Z";
  applyExternal((d) => {
    d.files = d.files.filter((f) => !/^f-(ix|alle)-/.test(f.id));
    d.files.push({ id: ix.folder, rootId: ix.root, parentId: null, name: "Großer Ordner", kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: d.me } as FileNode);
  });
});

afterEach(cleanup);

describe("Klick in sehr großen Ordnern (#413)", () => {
  it("frische Zeile: Drücken holt sie in den Zustand, die Zeile bleibt dasselbe Element, der Klick wählt sie aus", async () => {
    render(createElement(Probe));
    const row = zeilen()[5]!;
    expect(row.dataset.id).toMatch(/^@ix:/);
    await klick(row);
    expect(zeilen()[5]!.dataset.id).toMatch(/^f-ix-/);
    expect(row.isConnected).toBe(true);
    expect(gewaehlt()).toEqual([name(5)]);
  });

  it("ladende Zeile („…“): der Klick wird nachgeholt, sobald sie da ist", async () => {
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    expect(zeilen()[25]!.textContent).toContain("…");
    await klick(zeilen()[25]!);
    expect(gewaehlt()).toEqual([]);
    await laden(1);
    await ruhe();
    expect(gewaehlt()).toEqual([name(25)]);
  });

  it("ladende Zeile: verfällt bei einem anderen Klick und bei einer Index-Änderung", async () => {
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    await klick(zeilen()[25]!);
    await klick(zeilen()[3]!);
    await laden(1);
    await ruhe();
    expect(gewaehlt()).toEqual([name(3)]);

    cleanup();
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    await klick(zeilen()[45]!);
    act(() => ix.changes.forEach((l) => l(ix.root)));
    await laden(2);
    await ruhe();
    expect(gewaehlt()).toEqual([]);
  });

  it("Umschalt-Klick von einer ladenden Zeile aus: Bereich über ihre Zeilennummer", async () => {
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    await klick(zeilen()[25]!);
    await klick(zeilen()[2]!, { shiftKey: true });
    await ruhe();
    expect(auswahlNamen()).toEqual(Array.from({ length: 24 }, (_, i) => name(i + 2)));
  });

  it("Anker mit neuer ID: Umschalt-Klick wählt trotzdem den ganzen Bereich", async () => {
    render(createElement(Probe));
    await klick(zeilen()[0]!);
    const alt = zeilen()[0]!.dataset.id!;
    expect(gewaehlt()).toEqual([name(0)]);
    // Knoten verschwindet aus dem Zustand und entsteht beim nächsten Anfassen neu (andere ID)
    act(() => applyExternal((d) => void (d.files = d.files.filter((f) => f.id !== alt))));
    await ruhe();
    await klick(zeilen()[30]!, { shiftKey: true });
    await ruhe();
    expect(gewaehlt()).toEqual(Array.from({ length: 31 }, (_, i) => name(i)));
    expect(zeilen()[0]!.dataset.id).not.toBe(alt);
  });

  it("Index verschoben: Bereich beginnt beim Anker (am Pfad), nicht bei der alten Zeilennummer", async () => {
    render(createElement(Probe));
    await klick(zeilen()[10]!);
    // zwei neue Einträge vorn: alle Zeilen rücken um zwei
    act(() => {
      ix.entries.unshift(eintrag("Plan 000a.pdf"), eintrag("Plan 000b.pdf"));
      for (const f of ix.bump) f();
    });
    await klick(zeilen()[30]!, { shiftKey: true });
    await ruhe();
    // Zeile 30 ist jetzt Plan 028; vom Anker Plan 010 bis dort
    expect(gewaehlt()).toEqual(Array.from({ length: 19 }, (_, i) => name(i + 10)));
  });
});

describe("Umschalt-Bereich: Anker der Ansicht geht vor, wenn er sich ohne Klick hier geändert hat (#413)", () => {
  const haken = (i: number) => zeilen()[i]!.querySelector<HTMLElement>(".fx-check [role=checkbox]")!;

  it("Klick 3, Häkchen 10, Umschalt-Klick 100: Bereich beginnt bei 10", async () => {
    render(createElement(Probe));
    await klick(zeilen()[3]!);
    fireEvent.click(haken(10));
    await ruhe();
    expect(auswahlNamen()).toEqual([name(3), name(10)]);
    await klick(zeilen()[100]!, { shiftKey: true });
    await ruhe();
    expect(auswahlNamen()).toEqual(Array.from({ length: 91 }, (_, i) => name(i + 10)));
  });

  it("Klick 3, Pfeil runter bis 10, Umschalt-Klick 100: 3 bis 9 gehören nicht dazu", async () => {
    render(createElement(Probe));
    await klick(zeilen()[3]!);
    // Pfeiltasten wählen in FilesView Knoten aus dem Zustand: Zeile 10 ist angefasst, die Ansicht wählt sie allein
    fireEvent.pointerDown(zeilen()[10]!, { button: 0, pointerType: "mouse" });
    await ruhe();
    const zehn = zeilen()[10]!.dataset.id!;
    expect(zehn).toMatch(/^f-ix-/);
    act(() => setzen(only(zehn)));
    await ruhe();
    await klick(zeilen()[100]!, { shiftKey: true });
    await ruhe();
    expect(auswahlNamen()).toEqual(Array.from({ length: 91 }, (_, i) => name(i + 10)));
  });

  it("Anker der Ansicht unbekannt (nie in dieser Liste zu sehen): nur die angeklickte Zeile", async () => {
    render(createElement(Probe));
    await klick(zeilen()[3]!);
    act(() => setzen(only("f-anderswo")));
    await ruhe();
    await klick(zeilen()[100]!, { shiftKey: true });
    await ruhe();
    expect(auswahlNamen()).toEqual([name(100)]);
  });

  it("Bereichsabfrage läuft, Index ändert sich, Anker lud noch (nur Nummer): verworfen", async () => {
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    await klick(zeilen()[25]!);
    fireEvent.pointerDown(zeilen()[2]!, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
    await ruhe();
    // Umschalt-Klick, und noch bevor die Abfrage zurück ist, meldet der Index eine Änderung
    fireEvent.click(zeilen()[2]!, { button: 0, clientX: 10, clientY: 10, detail: 1, shiftKey: true });
    act(() => ix.changes.forEach((l) => l(ix.root)));
    await ruhe();
    expect(auswahl.ids).toEqual([]);
  });
});

describe("FileList: gedrücktes Element verschwindet vor dem Loslassen (#413)", () => {
  // Vorschau geht auf, die Spalte „Geändert“ fällt weg – genau dort lag der Zeiger. Chrome schickt dann keinen Klick.
  const at = "2026-12-01T10:00:00.000Z";
  const datei: FileNode = { id: "f-b", rootId: "r", parentId: null, name: "b.pdf", kind: "file", createdAt: at, modifiedAt: at, modifiedBy: "" };
  const breit = [{ key: "name" as const, label: "Name", width: "1fr" }, { key: "modified" as const, label: "Geändert", width: "10rem" }];
  const schmal = [breit[0]!];
  const liste = (onClick: ReturnType<typeof vi.fn>, columns: typeof breit) =>
    createElement(FileList, {
      s: getState(),
      items: [datei],
      mode: "details",
      compact: false,
      columns,
      selected: new Set<string>(),
      cursor: null,
      renaming: null,
      cut: new Set<string>(),
      sort: { key: "name", dir: 1 },
      onSort: () => undefined,
      touch: false,
      h: new Proxy({ onClick }, { get: (t, k) => (k === "onClick" ? t.onClick : () => false) }) as unknown as ListHandlers,
    });
  const zelle = () => zeilen()[0]!.querySelectorAll<HTMLElement>(".fx-cell")[1]!;

  it("kein Klick kommt: das Loslassen gilt der gedrückten Zeile", async () => {
    const onClick = vi.fn();
    const { rerender } = render(liste(onClick, breit));
    const z = zelle();
    fireEvent.pointerDown(z, { button: 0, clientX: 10, clientY: 10 });
    rerender(liste(onClick, schmal));
    expect(z.isConnected).toBe(false);
    fireEvent.pointerUp(zeilen()[0]!, { button: 0, clientX: 10, clientY: 10 });
    await ruhe();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]![1]).toBe(datei);
  });

  it("der Klick kommt doch (an die Zeile): nur einmal", async () => {
    const onClick = vi.fn();
    const { rerender } = render(liste(onClick, breit));
    fireEvent.pointerDown(zelle(), { button: 0, clientX: 10, clientY: 10 });
    rerender(liste(onClick, schmal));
    fireEvent.pointerUp(zeilen()[0]!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(zeilen()[0]!, { button: 0, clientX: 10, clientY: 10 });
    await ruhe();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("Klick kommt an einem Bedienelement an, das ihn anhält (⋯): kein Zeilenklick dazu", async () => {
    const onClick = vi.fn();
    const { rerender } = render(liste(onClick, breit));
    fireEvent.pointerDown(zelle(), { button: 0, clientX: 10, clientY: 10 });
    rerender(liste(onClick, schmal));
    fireEvent.pointerUp(zeilen()[0]!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(zeilen()[0]!.querySelector(".fx-more")!, { button: 0, clientX: 10, clientY: 10 });
    await ruhe();
    expect(onClick).toHaveBeenCalledTimes(0);
  });

  it("Element bleibt stehen: nichts extra (der Browser schickt den Klick)", async () => {
    const onClick = vi.fn();
    render(liste(onClick, breit));
    fireEvent.pointerDown(zelle(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(zelle(), { button: 0, clientX: 10, clientY: 10 });
    await ruhe();
    expect(onClick).toHaveBeenCalledTimes(0);
  });
});

describe("Knoten, die nicht über die Liste entstanden (#413)", () => {
  it("Strg A legt alle als Knoten an und wählt sie: auch nie angefasste Zeilen zeigen sich ausgewählt", async () => {
    render(createElement(Probe));
    // wie FilesView bei Strg A (platform/fileindex `allNodesIn`): Knoten im Zustand, Auswahl aller
    const at = "2026-12-01T10:00:00.000Z";
    const alle = ix.entries.map((_, i) => `f-alle-${i}`);
    act(() =>
      applyExternal((d) => {
        ix.entries.forEach((e, i) => d.files.push({ id: alle[i]!, rootId: ix.root, parentId: ix.folder, name: e.name, kind: "file", size: 1, createdAt: at, modifiedAt: at, modifiedBy: d.me }));
      }),
    );
    act(() => setzen({ ids: alle, anchor: alle[0]!, cursor: alle[0]! }));
    await ruhe();
    expect(zeilen()[50]!.dataset.id).toBe("f-alle-50");
    expect(document.querySelectorAll('.fx-item[aria-selected="true"]').length).toBe(120);
    act(() => applyExternal((d) => void (d.files = d.files.filter((f) => !f.id.startsWith("f-alle-")))));
  });
});

describe("Pfeiltasten in Index-Reihenfolge (#414)", () => {
  it("↓ wählt die nächste Zeile des Index, Umschalt+↓ erweitert, Strg/Alt tun nichts", async () => {
    render(createElement(Probe));
    await klick(zeilen()[3]!);
    expect(await taste("ArrowDown")).toBe(true);
    expect(auswahlNamen()).toEqual([name(4)]);
    expect(await taste("ArrowDown", { shiftKey: true })).toBe(true);
    expect(auswahlNamen()).toEqual([name(4), name(5)]);
    expect(await taste("ArrowUp", { ctrlKey: true })).toBe(false);
    expect(await taste("Home")).toBe(false);
    expect(auswahlNamen()).toEqual([name(4), name(5)]);
  });

  it("nur eine Zeile, die da ist: ladende Zeile („…“) als Ziel wählt nichts", async () => {
    ix.loaded = new Set([0]);
    render(createElement(Probe));
    await klick(zeilen()[19]!);
    expect(await taste("ArrowDown")).toBe(true);
    expect(auswahlNamen()).toEqual([name(19)]);
  });
});

describe("Häkchen: sein Symbol verschwindet vor dem Loslassen (#413)", () => {
  it("zwei gewählt, Häkchen an der dritten: drei gewählt, nicht eine", async () => {
    render(createElement(Probe));
    await klick(zeilen()[1]!);
    await klick(zeilen()[2]!, { ctrlKey: true });
    expect(auswahlNamen()).toEqual([name(1), name(2)]);
    const haken = zeilen()[3]!.querySelector<HTMLElement>(".fx-check [role=checkbox]")!;
    // gedrückt auf das Symbol im Häkchen, das vor dem Loslassen ersetzt wird
    const symbol = haken.appendChild(document.createElement("span"));
    fireEvent.pointerDown(symbol, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
    await ruhe();
    symbol.remove();
    fireEvent.pointerUp(haken, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(haken, { button: 0, clientX: 10, clientY: 10, detail: 1 });
    await ruhe();
    expect(auswahlNamen()).toEqual([name(1), name(2), name(3)]);
  });
});

describe("FileList: gedrückte Zeile am Schlüssel (#413)", () => {
  it("Klick landet auf der Liste, die gedrückte Zeile hat inzwischen ihre echte ID: gilt ihr", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const vorschau: FileNode = { id: "@ix:r:Ordner/a.pdf", rootId: "r", parentId: null, name: "a.pdf", kind: "file", createdAt: at, modifiedAt: at, modifiedBy: "" };
    const echt: FileNode = { ...vorschau, id: "f-a" };
    const onClick = vi.fn();
    const h = new Proxy({ onClick }, { get: (t, k) => (k === "onClick" ? t.onClick : () => false) }) as unknown as ListHandlers;
    const props = (items: FileNode[]) =>
      createElement(FileList, {
        s: getState(),
        items,
        mode: "details",
        compact: false,
        columns: [{ key: "name", label: "Name", width: "1fr" }],
        selected: new Set<string>(),
        cursor: null,
        renaming: null,
        cut: new Set<string>(),
        sort: { key: "name", dir: 1 },
        onSort: () => undefined,
        touch: false,
        h,
        rowKey: (n: FileNode) => (n.id === "f-a" ? vorschau.id : n.id),
      });
    const { rerender } = render(props([vorschau]));
    fireEvent.pointerDown(zeilen()[0]!, { button: 0, clientX: 10, clientY: 10 });
    rerender(props([echt]));
    fireEvent.click(document.querySelector(".fx-details")!, { button: 0, clientX: 10, clientY: 10 });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]![1]).toBe(echt);
  });
});
