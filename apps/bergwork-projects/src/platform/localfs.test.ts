import { describe, expect, it } from "vitest";
import type { Device, FileNode, State } from "../domain/types";
import { seed } from "../domain/seed";
import { createFile, createFolder, purgeNodes, renameNode, restoreNodes, saveText, transferNodes, trashNodes } from "../domain/files";
import { ensureDevice, joinPath, liveIds, localKey, localRoots, mergeScan, parseLocalKey, planOps, rootLocalPath, without, type PlanContext, untangleMoves } from "./localfs";
import type { ScanEntry } from "./types";

const ROOT = "root:test";
const OTHER = "root:other";

function base(): State {
  const s = seed();
  s.fileRoots = [
    { id: ROOT, kind: "company", label: "Test" },
    { id: OTHER, kind: "personal", label: "Andere" },
  ];
  s.files = [];
  return s;
}

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  roots: new Map([[ROOT, "/r"], [OTHER, "/o"]]),
  sep: "/",
  trashed: new Map(),
  source: "mutate",
  ...over,
});

function step(s: State, fn: (d: State) => void): State {
  const d = structuredClone(s);
  fn(d);
  return d;
}

describe("planOps", () => {
  it("legt Ordner und Dateien an (Eltern zuerst)", () => {
    const a = base();
    let folder: FileNode;
    const b = step(a, (d) => {
      folder = createFolder(d, ROOT, null, "Plan");
      createFile(d, { rootId: ROOT, parentId: folder.id, name: "notiz.txt", content: { type: "text", text: "hallo" } });
    });
    const { ops, adopt } = planOps(a, b, ctx());
    expect(ops.map((o) => o.op)).toEqual(["mkdir", "create"]);
    expect(ops[0]).toMatchObject({ path: "/r/Plan" });
    expect(ops[1]).toMatchObject({ path: "/r/Plan/notiz.txt" });
    // auch Text: nach dem Schreiben zeigt der Knoten auf die Datei, der Inhalt verlässt den Zustand
    expect(adopt).toEqual([b.files[1]!.id]);
  });

  it("benennt um und verschiebt, Kinder folgen implizit", () => {
    const a = step(base(), (d) => {
      const f = createFolder(d, ROOT, null, "A");
      createFolder(d, ROOT, f.id, "Kind");
      createFolder(d, ROOT, null, "Ziel");
    });
    const [A, , Ziel] = a.files;
    const b = step(a, (d) => {
      renameNode(d, A!.id, "B");
    });
    expect(planOps(a, b, ctx()).ops).toEqual([{ op: "move", id: A!.id, from: "/r/A", to: "/r/B" }]);
    const c = step(b, (d) => transferNodes(d, [A!.id], { rootId: ROOT, parentId: Ziel!.id }, "move"));
    expect(planOps(b, c, ctx()).ops).toEqual([{ op: "move", id: A!.id, from: "/r/B", to: "/r/Ziel/B" }]);
    const x = step(c, (d) => transferNodes(d, [A!.id], { rootId: OTHER, parentId: null }, "move"));
    expect(planOps(c, x, ctx()).ops).toEqual([{ op: "move", id: A!.id, from: "/r/Ziel/B", to: "/o/B" }]);
  });

  it("in eine Ablage verschoben, die hier online geführt wird: die Platte löscht nichts (#423)", () => {
    const a = step(base(), (d) => {
      const o = createFolder(d, ROOT, null, "Ordner");
      createFile(d, { rootId: ROOT, parentId: o.id, name: "plan.txt", content: { type: "text", text: "x" } });
    });
    const b = step(a, (d) => transferNodes(d, [a.files.find((f) => f.name === "Ordner")!.id], { rootId: "root:online", parentId: null }, "move"));
    const plan = planOps(a, b, ctx());
    expect(plan.ops).toEqual([]);
    expect(plan.skipped).toEqual([a.files.find((f) => f.name === "Ordner")!.id]);
  });

  it("Papierkorb, Wiederherstellen und endgültig löschen", () => {
    const a = step(base(), (d) => {
      const f = createFolder(d, ROOT, null, "Alt");
      createFile(d, { rootId: ROOT, parentId: f.id, name: "x.bin", content: { type: "blob", key: "local:placeholder" } });
    });
    const [folder, file] = a.files;
    const b = step(a, (d) => trashNodes(d, [folder!.id]));
    expect(planOps(a, b, ctx()).ops).toEqual([{ op: "trash", id: folder!.id, path: "/r/Alt", members: [file!.id] }]);
    const trashed = new Map([[folder!.id, [file!.id]]]);
    const c = step(b, (d) => restoreNodes(d, [folder!.id]));
    expect(planOps(b, c, ctx({ trashed })).ops).toEqual([{ op: "restore", id: folder!.id, to: "/r/Alt" }]);
    const d2 = step(b, (d) => void purgeNodes(d, [folder!.id]));
    expect(planOps(b, d2, ctx({ trashed })).ops).toEqual([{ op: "purge", id: folder!.id }]);
  });

  it("Ersetzen: erst das Vorhandene in den Papierkorb, dann verschieben", () => {
    const a = step(base(), (d) => {
      createFile(d, { rootId: ROOT, parentId: null, name: "plan.txt", content: { type: "text", text: "alt" } });
      const f = createFolder(d, ROOT, null, "Neu");
      createFile(d, { rootId: ROOT, parentId: f.id, name: "plan.txt", content: { type: "text", text: "neu" } });
    });
    const [old, , incoming] = a.files;
    const b = step(a, (d) => transferNodes(d, [incoming!.id], { rootId: ROOT, parentId: null }, "move", "replace"));
    expect(planOps(a, b, ctx()).ops).toEqual([
      { op: "trash", id: old!.id, path: "/r/plan.txt", members: [] },
      { op: "move", id: incoming!.id, from: "/r/Neu/plan.txt", to: "/r/plan.txt" },
    ]);
  });

  it("Ordner zusammenführen: Inhalt zuerst herausbewegen, Quellordner danach entfernen", () => {
    const a = step(base(), (d) => {
      const src = createFolder(d, ROOT, null, "Fotos");
      createFile(d, { rootId: ROOT, parentId: src.id, name: "1.jpg", content: { type: "blob", key: "k1" } });
      createFolder(d, OTHER, null, "Fotos");
    });
    const [src, photo] = a.files;
    const b = step(a, (d) => transferNodes(d, [src!.id], { rootId: OTHER, parentId: null }, "move", "replace"));
    const ops = planOps(a, b, ctx()).ops;
    expect(ops.map((o) => o.op)).toEqual(["move", "trash"]);
    expect(ops[0]).toMatchObject({ id: photo!.id, from: "/r/Fotos/1.jpg", to: "/o/Fotos/1.jpg" });
    expect(ops[1]).toMatchObject({ id: src!.id, path: "/r/Fotos", members: [] });
  });

  it("Kopieren nutzt die Quelldatei auf der Platte und übernimmt den Inhalt danach als eigene Datei", () => {
    const a = step(base(), (d) => {
      const n = createFile(d, { rootId: ROOT, parentId: null, name: "a.pdf", content: { type: "blob", key: "" } });
      n.content = { type: "blob", key: localKey(n.id, 10, 1) };
    });
    const [src] = a.files;
    const b = step(a, (d) => transferNodes(d, [src!.id], { rootId: OTHER, parentId: null }, "copy"));
    const plan = planOps(a, b, ctx());
    const copy = b.files.find((f) => f.id !== src!.id)!;
    expect(plan.ops).toEqual([{ op: "copy", id: copy.id, from: "/r/a.pdf", to: "/o/a.pdf" }]);
    expect(plan.adopt).toEqual([copy.id]);
  });

  it("Text speichern schreibt die Datei; eigener local-Schlüssel schreibt nichts", () => {
    const a = step(base(), (d) => void createFile(d, { rootId: ROOT, parentId: null, name: "n.txt", content: { type: "text", text: "1" } }));
    const [n] = a.files;
    const b = step(a, (d) => saveText(d, n!.id, "2"));
    const ops = planOps(a, b, ctx()).ops;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: "write", path: "/r/n.txt" });
    const c = step(b, (d) => {
      d.files[0]!.content = { type: "blob", key: localKey(n!.id, 1, 5) };
    });
    expect(planOps(b, c, ctx()).ops).toEqual([]);
  });

  it("Rückgängig löscht keine von der Platte gelesenen Knoten", () => {
    const a = base();
    const b = step(a, (d) => void createFolder(d, ROOT, null, "Von außen"));
    const undo = planOps(b, a, ctx({ source: "undo" }));
    expect(undo.ops).toEqual([]);
    expect(undo.skipped).toHaveLength(1);
    const own = planOps(b, a, ctx({ source: "undo", appCreated: new Set([b.files[0]!.id]) }));
    expect(own.ops.map((o) => o.op)).toEqual(["trash"]);
  });

  it("Wurzeln ohne lokalen Ordner bleiben unberührt", () => {
    const a = base();
    const b = step(a, (d) => void createFolder(d, ROOT, null, "X"));
    expect(planOps(a, b, ctx({ roots: new Map() })).ops).toEqual([]);
  });

  it("without() liefert die Grundlage, um neue Knoten auf die Platte zu schreiben", () => {
    const s = step(base(), (d) => {
      const f = createFolder(d, ROOT, null, "Neu");
      createFile(d, { rootId: ROOT, parentId: f.id, name: "a.txt", content: { type: "text", text: "a" } });
    });
    const ops = planOps(without(s, [s.files[0]!.id]), s, ctx()).ops;
    expect(ops.map((o) => o.op)).toEqual(["mkdir", "create"]);
  });
});

describe("zuerst in Microsoft 365 (#308)", () => {
  const entry = (rel: string): ScanEntry => ({ rel, kind: "file", size: 3, mtimeMs: 1_700_000_000_000, birthtimeMs: 1_700_000_000_000 });

  it("Datei für eine Aufgabe (cloudFirst): nicht auf die Platte schreiben, nicht als gelöscht werten; von OneDrive gebracht → gewöhnliche Datei", () => {
    const a = base();
    const b = step(a, (d) => {
      const f = createFile(d, { rootId: ROOT, parentId: null, name: "Bild 1.png", content: { type: "blob", key: "img-x" } });
      f.cloudFirst = true;
    });
    expect(planOps(a, b, ctx()).ops).toEqual([]);
    const f = b.files.find((x) => x.name === "Bild 1.png")!;
    // Platte eingelesen, OneDrive hat sie noch nicht gebracht: bleibt, ohne Anlegen
    const s = structuredClone(b);
    const r = mergeScan(s, ROOT, [], { known: new Set([f.id]), by: s.me });
    expect(r.toCreate).toEqual([]);
    expect(s.files.some((x) => x.id === f.id)).toBe(true);
    // OneDrive hat sie heruntergeladen: dieselbe Datei, Kennzeichen weg
    mergeScan(s, ROOT, [entry("Bild 1.png")], { known: new Set(), by: s.me });
    expect(s.files.filter((x) => x.name === "Bild 1.png")).toHaveLength(1);
    expect(s.files.find((x) => x.id === f.id)!.cloudFirst).toBeUndefined();
  });
});

describe("mergeScan", () => {
  const entry = (rel: string, kind: "file" | "folder" = "file", extra: Partial<ScanEntry> = {}): ScanEntry => ({ rel, kind, size: 3, mtimeMs: 1_700_000_000_000, birthtimeMs: 1_700_000_000_000, ...extra });

  it("übernimmt neue Ordner und Dateien von der Platte", () => {
    const s = base();
    const r = mergeScan(s, ROOT, [entry("A", "folder"), entry("A/b.pdf", "file", { cloud: "online" }), entry("A/c.txt")], { known: new Set(), by: s.me });
    expect(r.changed).toBe(true);
    const a = s.files.find((f) => f.name === "A")!;
    const b = s.files.find((f) => f.name === "b.pdf")!;
    expect(b.parentId).toBe(a.id);
    expect(b.content?.type === "blob" && parseLocalKey(b.content.key)).toBe(b.id);
    expect(b.cloud).toBe("online");
    // nie Inhalte im Zustand, auch nicht für kleine Textdateien
    const c = s.files.find((f) => f.name === "c.txt")!;
    expect(c.content?.type === "blob" && parseLocalKey(c.content.key)).toBe(c.id);
  });

  it("übernimmt „versteckt/System“ (Windows-Attribut) und nimmt es zurück, wenn es auf der Platte entfällt", () => {
    const s = base();
    mergeScan(s, ROOT, [entry("geheim.txt", "file", { hidden: true }), entry("offen.txt")], { known: new Set(), by: s.me });
    expect(s.files.find((f) => f.name === "geheim.txt")!.hidden).toBe(true);
    expect(s.files.find((f) => f.name === "offen.txt")!.hidden).toBeUndefined();
    const known = new Set(s.files.map((f) => f.id));
    const r = mergeScan(s, ROOT, [entry("geheim.txt"), entry("offen.txt", "file", { hidden: true })], { known, by: s.me });
    expect(r.changed).toBe(true);
    expect(s.files.find((f) => f.name === "geheim.txt")!.hidden).toBeUndefined();
    expect(s.files.find((f) => f.name === "offen.txt")!.hidden).toBe(true);
  });

  it("Dreiwegeabgleich: bekannt + fehlt = außerhalb gelöscht, unbekannt + fehlt = anlegen", () => {
    const s = step(base(), (d) => {
      createFolder(d, ROOT, null, "Bekannt");
      createFolder(d, ROOT, null, "Neu in der App");
    });
    const [known, fresh] = s.files;
    const r = mergeScan(s, ROOT, [], { known: new Set([known!.id]), by: s.me });
    expect(s.files.map((f) => f.id)).toEqual([fresh!.id]);
    expect(r.toCreate).toEqual([fresh!.id]);
  });

  it("behält IDs bei unveränderten Pfaden, übernimmt Größe/Zeit und Groß-/Kleinschreibung", () => {
    const s = step(base(), (d) => void createFile(d, { rootId: ROOT, parentId: null, name: "plan.pdf", content: { type: "blob", key: "x" } }));
    const id = s.files[0]!.id;
    mergeScan(s, ROOT, [entry("Plan.PDF", "file", { size: 99 })], { known: new Set([id]), by: s.me });
    expect(s.files).toHaveLength(1);
    expect(s.files[0]).toMatchObject({ id, name: "Plan.PDF", size: 99 });
    expect(liveIds(s, ROOT)).toEqual([id]);
  });

  it("Unterordner einlesen ändert nur diesen Teil", () => {
    const s = step(base(), (d) => {
      const a = createFolder(d, ROOT, null, "A");
      createFolder(d, ROOT, null, "B");
      createFile(d, { rootId: ROOT, parentId: a.id, name: "alt.txt", content: { type: "text", text: "" } });
    });
    const known = new Set(s.files.map((f) => f.id));
    mergeScan(s, ROOT, [entry("A/neu.txt")], { rel: "A", known, by: s.me });
    expect(s.files.map((f) => f.name).sort()).toEqual(["A", "B", "neu.txt"]);
  });

  it("eine Ebene einlesen lässt tiefere Knoten im Zustand stehen", () => {
    const s = step(base(), (d) => {
      const a = createFolder(d, ROOT, null, "A");
      const sub = createFolder(d, ROOT, a.id, "Sub");
      createFile(d, { rootId: ROOT, parentId: sub.id, name: "tief.pdf", content: { type: "blob", key: "x" } });
    });
    const known = new Set(s.files.map((f) => f.id));
    const r = mergeScan(s, ROOT, [entry("A", "folder")], { rel: "", depth: 1, known, by: s.me });
    expect(s.files.map((f) => f.name).sort()).toEqual(["A", "Sub", "tief.pdf"]);
    expect(r.scope).toHaveLength(1);
    mergeScan(s, ROOT, [entry("A/Sub", "folder", { cloud: "online" })], { rel: "A", depth: 1, known, by: s.me });
    expect(s.files.find((f) => f.name === "Sub")!.cloud).toBe("online");
    expect(s.files.some((f) => f.name === "tief.pdf")).toBe(true);
  });
});

describe("rootLocalPath", () => {
  const device: Device = { id: "dev", userId: "u", name: "PC", platform: "windows", syncs: [{ url: "https://t.sharepoint.com/sites/Projekte/Shared%20Documents/", localPath: "C:\\Users\\a\\Firma\\Projekte - Dokumente" }], lastSeen: "" };

  it("leitet den Ordner aus der synchronisierten Bibliothek ab", () => {
    const root = { id: "r", kind: "project" as const, label: "x", storage: { kind: "sharepoint" as const, site: "Projekte", library: "Dokumente", path: "26-014 Sonnenhain", url: "https://t.sharepoint.com/sites/Projekte/Shared Documents" } };
    expect(rootLocalPath(root, device)).toBe("C:\\Users\\a\\Firma\\Projekte - Dokumente\\26-014 Sonnenhain");
  });

  it("Netzlaufwerk/lokaler Ordner als Hauptablage: Pfad aus dem Speicherort (Windows-Kurzcheck 0.1.15)", () => {
    const net = (url: string, path: string) => ({ id: "r", kind: "project" as const, label: "x", storage: { kind: "network" as const, site: "", library: "", path, url } });
    expect(rootLocalPath(net("C:/work/test", "Ablage/25-001 Alpha"), device)).toBe("C:/work/test/Ablage/25-001 Alpha");
    expect(rootLocalPath(net("\\\\nas\\daten\\", "Projekte/26-002 Halle"), device)).toBe("\\\\nas\\daten\\Projekte\\26-002 Halle");
    expect(rootLocalPath(net("", "x"), device)).toBeNull();
  });

  it("gewählter Ordner geht vor; nicht synchronisiert = null", () => {
    expect(rootLocalPath({ id: "r", kind: "company", label: "x", localPaths: { dev: "D:\\Ablage" } }, device)).toBe("D:\\Ablage");
    expect(rootLocalPath({ id: "r", kind: "company", label: "x", storage: { kind: "sharepoint", site: "", library: "", path: "", url: "https://t.sharepoint.com/sites/Anders/Shared Documents" } }, device)).toBeNull();
  });
});

describe("mergeScan mit laufenden Operationen", () => {
  it("ordnet beschäftigte Knoten zu, löscht und legt sie aber nicht an", () => {
    const s = step(base(), (d) => {
      createFolder(d, ROOT, null, "Unterwegs");
      createFolder(d, ROOT, null, "Schon da");
    });
    const [moving, there] = s.files;
    const r = mergeScan(s, ROOT, [{ rel: "Schon da", kind: "folder", size: 0, mtimeMs: 1, birthtimeMs: 1 }], { known: new Set([moving!.id]), by: s.me, busy: new Set([moving!.id, there!.id]) });
    expect(s.files).toHaveLength(2);
    expect(r.toCreate).toEqual([]);
    expect(r.present).toEqual([there!.id]);
    expect(r.scope.sort()).toEqual([moving!.id, there!.id].sort());
  });
});

describe("ensureDevice / localRoots", () => {
  it("trägt dieses Gerät mit erkannten Bibliotheken ein und findet die lokalen Wurzeln", () => {
    const s = base();
    const info = { deviceId: "dev-hier", hostName: "PC-17", platform: "win32" };
    expect(ensureDevice(s, info, [{ url: "https://t.sharepoint.com/sites/X/Shared Documents", path: "C:\\X" }, { path: "C:\\OneDrive" }])).toBe(true);
    const d = s.devices!.find((x) => x.id === "dev-hier")!;
    expect(d).toMatchObject({ name: "PC-17", platform: "windows", userId: s.me, syncs: [{ url: "https://t.sharepoint.com/sites/X/Shared Documents", localPath: "C:\\X" }] });
    expect(ensureDevice(s, info, [{ url: "https://t.sharepoint.com/sites/X/Shared%20Documents/", path: "C:\\X" }])).toBe(false);
    s.fileRoots[0]!.storage = { kind: "sharepoint", site: "X", library: "Dokumente", path: "26-001 Test", url: "https://t.sharepoint.com/sites/X/Shared%20Documents" };
    s.fileRoots[1]!.localPaths = { "dev-hier": "D:\\Eigenes" };
    expect([...localRoots(s, "dev-hier")]).toEqual([[ROOT, "C:\\X\\26-001 Test"], [OTHER, "D:\\Eigenes"]]);
  });
});

describe("joinPath", () => {
  it("UNC-Pfad behält beide führenden „\\“ (Netzlaufwerk)", () => {
    expect(joinPath("\\\\nas\\projekte\\", ["2026", "Plan.pdf"], "\\")).toBe("\\\\nas\\projekte\\2026\\Plan.pdf");
    expect(joinPath("C:\\Users\\a\\", ["x"], "\\")).toBe("C:\\Users\\a\\x");
    expect(joinPath("/", ["home", "a"], "/")).toBe("/home/a");
    expect(joinPath("", ["a"], "/")).toBe("/a");
  });
});

describe("Umbenennen im Ring", () => {
  it("Tausch und Kette laufen über Zwischennamen, nie auf ein noch belegtes Ziel", () => {
    const ops = untangleMoves([
      { op: "move", id: "a", from: "C:\\P\\A.jpg", to: "C:\\P\\B.jpg" },
      { op: "move", id: "b", from: "C:\\P\\B.jpg", to: "C:\\P\\A.jpg" },
      { op: "move", id: "c", from: "/p/x.txt", to: "/p/y.txt" },
    ]);
    expect(ops).toEqual([
      { op: "move", id: "a", from: "C:\\P\\A.jpg", to: "C:\\P\\.a.bergwork-part" },
      { op: "move", id: "b", from: "C:\\P\\B.jpg", to: "C:\\P\\A.jpg" },
      { op: "move", id: "c", from: "/p/x.txt", to: "/p/y.txt" },
      { op: "move", id: "a", from: "C:\\P\\.a.bergwork-part", to: "C:\\P\\B.jpg" },
    ]);
    // Ziel wird vorher frei (Kette in passender Reihenfolge): unverändert
    const chain: Parameters<typeof untangleMoves>[0] = [
      { op: "move", id: "b", from: "/p/b", to: "/p/c" },
      { op: "move", id: "a", from: "/p/a", to: "/p/b" },
    ];
    expect(untangleMoves(chain)).toBe(chain);
    // nur Groß-/Kleinschreibung: kein Zwischenname
    const caseOnly: Parameters<typeof untangleMoves>[0] = [{ op: "move", id: "a", from: "/p/a.txt", to: "/p/A.txt" }];
    expect(untangleMoves(caseOnly)).toBe(caseOnly);
  });
});
