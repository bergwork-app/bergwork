// Projekte N Ebenen tiefer (Rückmeldung 20.11.2026): Ebenen darüber sind Gruppen der Projektleiste. Reine Aufteilung und
// Vorschlag, Abgleich (Gruppen aus echten Ordnern, Verschieben/Umbenennen im Explorer, Tiefe ändern), lokale Ablage,
// und gegen den Graph-Mock: App verschiebt/benennt um → Ordner in Microsoft 365, Vorschau-Leser.

import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { State, StorageLocation } from "../domain/types";
import { groupPath, leafGroups, moveProjectToGroup, renameGroup, setProjectDepth, splitByDepth, suggestDepth, type FolderNode } from "../domain/project-depth";
import { applyLocalTree } from "../domain/storage-pick";
import { addTask } from "../domain/tasks";
import { harness } from "./testing";
import { drivePath } from "./mock/store";
import { readDriveTree } from "./folder-tree";

import { projektordnerPruefen } from "./projektordner-pruefen";
import type { GraphTransport } from "./types";

/** Leseanfrage auf die Ordner-ID (graph/projektordner-pruefen.ts): `status` für jeden Ordner */
const ordnerAntwort = (status: number) => ({ request: async () => ({ status, headers: {}, body: status === 200 ? { id: "x" } : null }) }) as unknown as GraphTransport;
const pruefen = (s: State, status: number) => projektordnerPruefen(ordnerAntwort(status), s, (fn) => fn(s));

const n = (name: string, children?: FolderNode[], hasFiles = false): FolderNode => ({ id: name, name, children, hasFiles });
const TREE = [
  n("2025", [n("25-014 Neubau Meier", [n("01_Eingang"), n("02_Ausgang")]), n("25-020 Halle Süd", [n("01_Eingang"), n("02_Ausgang")])]),
  n("2026", [n("26-001 Brücke", [n("01_Eingang"), n("02_Ausgang")]), n("26-002 Ärztehaus", [n("01_Eingang")])]),
];

describe("Aufteilung und Vorschlag (Vorschau in der Einrichtung)", () => {
  it("Tiefe 0: alles Projekte; Tiefe 1: Jahre sind Gruppen; Tiefe 2: Eingang/Ausgang wären Projekte", () => {
    expect(splitByDepth(TREE, 0).projects.map((p) => p.node.name)).toEqual(["2025", "2026"]);
    const one = splitByDepth(TREE, 1);
    expect(one.groups.map((g) => g.path.join(" › "))).toEqual(["2025", "2026"]);
    expect(one.projects.map((p) => [...p.path, p.node.name].join(" › "))).toEqual(["2025 › 25-014 Neubau Meier", "2025 › 25-020 Halle Süd", "2026 › 26-001 Brücke", "2026 › 26-002 Ärztehaus"]);
    expect(splitByDepth(TREE, 2).projects.map((p) => p.node.name)).toContain("01_Eingang");
  });

  it("Vorschlag: eine Ebene tiefer bei Jahresordnern, nicht bei gleichnamigen Projekt-Unterordnern; Dateien oben → direkt", () => {
    expect(suggestDepth(TREE)).toEqual({ depth: 1, example: ["2025", "25-014 Neubau Meier"] });
    expect(suggestDepth(TREE[0]!.children!)).toEqual({ depth: 0 });
    expect(suggestDepth([n("A", [n("x"), n("y")], true), n("B", [n("z")], true)])).toEqual({ depth: 0 });
    expect(suggestDepth([])).toEqual({ depth: 0 });
  });
});

// ---------------------------------------------------------------- Abgleich (Microsoft 365)

type Item = { id: string; name: string; parent?: string };
const snap = (groups: Item[], folders: Item[], metas: Record<string, unknown> = {}): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: {
      driveId: "drv",
      folderId: "root",
      groups: groups.map((g) => ({ id: g.id, name: g.name, folder: {}, parentReference: { id: g.parent ?? "root" } })),
      folders: folders.map((f) => ({ id: f.id, name: f.name, folder: {}, webUrl: `https://x/${f.id}`, parentReference: { id: f.parent ?? "root" } })),
      metas,
    },
  }) as unknown as GraphSnapshot;

const G = [{ id: "g25", name: "2025" }, { id: "g26", name: "2026" }];
const F = [{ id: "f1", name: "25-014 Neubau Meier", parent: "g25" }, { id: "f2", name: "26-001 Brücke", parent: "g26" }];
const pid = (f: string) => localId("pf", f);

describe("Abgleich mit Gruppen", () => {
  it("Gruppen aus den echten Ordnern, Projekte gehören zum Elternordner, Ablagepfad mit Gruppe", () => {
    const s = emptyState();
    applySnapshot(s, snap(G, F));
    expect(s.projectGroups?.map((g) => g.name)).toEqual(["2025", "2026"]);
    const p = s.projects.find((x) => x.id === pid("f1"))!;
    expect(groupPath(s, p.groupId)).toEqual(["2025"]);
    expect(s.fileRoots.find((r) => r.projectId === p.id)!.storage!.path.split("/").slice(-2)).toEqual(["2025", "25-014 Neubau Meier"]);
    // gleicher Stand noch einmal: gleiche IDs, keine Doppelten
    const ids = s.projectGroups!.map((g) => g.id);
    applySnapshot(s, snap(G, F));
    expect(s.projectGroups!.map((g) => g.id)).toEqual(ids);
    expect(s.projects).toHaveLength(2);
  });

  it("im Explorer verschoben bzw. Gruppe umbenannt: Projekt wechselt die Gruppe (gleiche ID), Gruppe heißt neu", () => {
    const s = emptyState();
    applySnapshot(s, snap(G, F));
    const g25 = s.projectGroups!.find((g) => g.name === "2025")!.id;
    applySnapshot(s, snap([{ id: "g25", name: "2025 abgeschlossen" }, G[1]!], [{ ...F[0]!, parent: "g26" }, F[1]!]));
    const p = s.projects.find((x) => x.id === pid("f1"))!;
    expect(groupPath(s, p.groupId)).toEqual(["2026"]);
    expect(s.projectGroups!.find((g) => g.id === g25)!.name).toBe("2025 abgeschlossen");
    expect(s.fileRoots.find((r) => r.projectId === p.id)!.storage!.path.split("/").slice(-2)).toEqual(["2026", "25-014 Neubau Meier"]);
  });

  it("Gruppenordner diesmal nicht lesbar: seine Projekte bleiben, werden weder archiviert noch entfernt", async () => {
    const s = emptyState();
    applySnapshot(s, snap(G, F));
    addTask(s, { projectId: pid("f2"), title: "Aufmaß" });
    const partial = snap(G, [F[0]!]);
    partial.projectsDrive!.unread = ["g26"];
    applySnapshot(s, partial);
    expect(s.projects.find((p) => p.id === pid("f2"))?.archived).toBeFalsy();
    expect(s.projects.find((p) => p.id === pid("f2"))?.vanishedAt).toBeUndefined();
    // ohne Markierung (wirklich weg): verschwunden; nicht still archiviert, die Leseanfrage auf den Ordner entscheidet (#357)
    applySnapshot(s, snap(G, [F[0]!]));
    const p = s.projects.find((x) => x.id === pid("f2"))!;
    expect([p.archived, !!p.vanishedAt]).toEqual([false, true]);
    await pruefen(s, 404);
    expect([p.archived, !!p.ordnerGeloeschtAt]).toEqual([false, true]);
  });

  it("Tiefe verkleinert: frühere Gruppen werden Projekte, unberührte tiefe Projekte verschwinden, bearbeitete werden archiviert", async () => {
    const s = emptyState();
    applySnapshot(s, snap(G, F));
    addTask(s, { projectId: pid("f2"), title: "Aufmaß" });
    applySnapshot(s, snap([], G));
    // Ordner liegt noch da (nur nicht mehr auf Projektebene): die Leseanfrage findet ihn → archiviert, nicht „gelöscht“ (#357)
    expect(await pruefen(s, 200)).toEqual({ geloescht: [], woanders: [pid("f2")] });
    expect(s.projects.find((p) => p.id === pid("f2"))!.ordnerGeloeschtAt).toBeUndefined();
    expect(s.projects.filter((p) => !p.archived).map((p) => p.name).sort()).toEqual(["2025", "2026"]);
    expect(s.projects.some((p) => p.id === pid("f1"))).toBe(false);
    expect(s.projects.find((p) => p.id === pid("f2"))!.archived).toBe(true);
    expect(s.projectGroups).toBeUndefined();
  });

  it("Verschieben/Umbenennen in der App: nur in Gruppen der Projektebene, Pfade ziehen mit", () => {
    const s = emptyState();
    setProjectDepth(s, 1);
    applySnapshot(s, snap(G, F));
    expect(leafGroups(s).map((g) => g.name)).toEqual(["2025", "2026"]);
    const g26 = s.projectGroups!.find((g) => g.name === "2026")!.id;
    expect(moveProjectToGroup(s, pid("f1"), g26)).toBeNull();
    expect(s.fileRoots.find((r) => r.projectId === pid("f1"))!.storage!.path.split("/").slice(-2)).toEqual(["2026", "25-014 Neubau Meier"]);
    expect(renameGroup(s, g26, "2026/27")).not.toBeNull();
    expect(renameGroup(s, g26, "2025")).not.toBeNull();
    expect(renameGroup(s, g26, "Laufend")).toBeNull();
    expect(s.fileRoots.find((r) => r.projectId === pid("f2"))!.storage!.path.split("/").slice(-2)).toEqual(["Laufend", "26-001 Brücke"]);
  });
});

// ---------------------------------------------------------------- Lokal/Netzlaufwerk

describe("Lokale Hauptablage mit Gruppen", () => {
  const base: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\daten\\Projekte" };
  it("Gruppen aus Unterordnern, Projekte darin; Verschieben im Explorer = alter weg, neuer da; App-Verschieben → Hinweis", () => {
    const s = emptyState() as State;
    expect(applyLocalTree(s, base, TREE, 1)).toBe(4);
    expect(s.projectGroups!.map((g) => g.name)).toEqual(["2025", "2026"]);
    const meier = s.projects.find((p) => p.name === "25-014 Neubau Meier")!;
    expect(groupPath(s, meier.groupId)).toEqual(["2025"]);
    expect(applyLocalTree(s, base, TREE, 1)).toBe(0);
    const moved = [n("2025", [TREE[0]!.children![1]!]), n("2026", [...TREE[1]!.children!, TREE[0]!.children![0]!])];
    applyLocalTree(s, base, moved, 1);
    const again = s.projects.filter((p) => p.name === "25-014 Neubau Meier");
    expect(again).toHaveLength(1);
    expect(groupPath(s, again[0]!.groupId)).toEqual(["2026"]);
    const g25 = s.projectGroups!.find((g) => g.name === "2025")!.id;
    expect(moveProjectToGroup(s, again[0]!.id, g25)).not.toBeNull();
  });
});

// ---------------------------------------------------------------- Graph-Mock

describe("Gruppen in Microsoft 365", () => {
  it("Tiefe 1: Jahresordner werden Gruppen; App verschiebt Projekt und benennt Gruppe um; Vorschau-Leser schlägt Tiefe 1 vor", async () => {
    const h = await harness();
    await h.pull();
    const any = h.store.getState().projects.find((p) => p.graph?.extra?.folderId && p.graph.extra.driveId)!;
    const drive = h.mock.tenant.drives.get(any.graph!.extra!.driveId!)!;
    const main = any.graph!.extra!.parentId!;
    // vorhandene Projektordner in „2025“ verschieben, dazu „2026“ mit einem neuen Ordner
    const y25 = drivePath(drive, main, "2025", true)!;
    for (const item of [...drive.items.values()]) if (item.parentId === main && item.folder && item.id !== y25.id && !item.name.startsWith(".")) item.parentId = y25.id;
    drivePath(drive, main, "2026/26-050 Neu im Explorer", true);
    await h.change((d) => setProjectDepth(d, 1));
    await h.sync.flush();
    await h.pull();
    const s = h.store.getState();
    expect(s.projectGroups!.map((g) => g.name)).toEqual(["2025", "2026"]);
    const neu = s.projects.find((p) => p.name === "26-050 Neu im Explorer")!;
    expect(groupPath(s, neu.groupId)).toEqual(["2026"]);
    expect(s.projects.some((p) => p.name === "2025" || p.name === "2026")).toBe(false);
    // App: Projekt nach 2026 verschieben, Gruppe 2025 umbenennen
    const moving = s.projects.find((p) => p.groupId === s.projectGroups!.find((g) => g.name === "2025")!.id && p.graph?.extra?.folderId)!;
    const g26 = s.projectGroups!.find((g) => g.name === "2026")!.id;
    const g25 = s.projectGroups!.find((g) => g.name === "2025")!.id;
    h.mock.clearRequests();
    await h.change((d) => {
      expect(moveProjectToGroup(d, moving.id, g26)).toBeNull();
      expect(renameGroup(d, g25, "2025 fertig")).toBeNull();
    });
    for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect(drive.items.get(moving.graph!.extra!.folderId!)!.parentId).toBe(s.projectGroups!.find((g) => g.id === g26)!.graph!.id);
    expect(y25.name).toBe("2025 fertig");
    await h.pull();
    const after = h.store.getState();
    expect(groupPath(after, after.projects.find((p) => p.id === moving.id)!.groupId)).toEqual(["2026"]);
    expect(after.projectGroups!.find((g) => g.id === g25)!.name).toBe("2025 fertig");
    // Vorschau in der Einrichtung: echter Baum, Vorschlag eine Ebene tiefer
    const tree = await readDriveTree(h.sync.transport, { driveId: drive.id, itemId: main });
    expect(tree.map((x) => x.name).sort()).toEqual(["2025 fertig", "2026"]);
    expect(suggestDepth(tree).depth).toBe(1);
  });
});
