// Projekt umbenennen auf einem Gerät mit synchronisierter Bibliothek (#281, Rückmeldung 30.11.2026: Umbenennen eines
// Projekts lässt den alten Ordner stehen). Bis 0.1.59 zeigte die Ablage sofort auf den
// neuen Namen; das erste Schreiben danach legte ihn leer an, OneDrive konnte den alten nicht mehr umbenennen. Jetzt:
// Liegt der Ordner in Microsoft 365, benennt nur Microsoft 365 um (graph/projekt-umbenennen-team.contract.test.ts) und
// die Ablage bleibt beim bisherigen Ordner, bis OneDrive ihn umbenannt hat; sonst benennt die Platte um. Danach gibt es
// genau einen Ordner mit allen Dateien; zwei Ordner werden gemeldet, nie wird einer gelöscht.
// Platte und OneDrive simuliert, Namen erfunden.

import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: DiskOp[] = [];
let clock = 1_700_000_000_000;
/** nächstes Umbenennen auf der Platte scheitert (wie Windows: Datei in einem anderen Programm offen) */
let failMove = false;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
/** wie der OneDrive-Client bzw. Rust `move_path`: Ordner samt Inhalt an den neuen Ort */
function moveDir(from: string, to: string) {
  for (const [k, v] of [...disk]) {
    if (!under(k, from)) continue;
    disk.delete(k);
    disk.set(to + k.slice(from.length), v);
  }
}
const keysUnder = (dir: string) => [...disk.keys()].filter((k) => under(k, dir)).map((k) => k.slice(dir.length)).sort();

/** Sync-Ordner der ganzen Bibliothek */
const MOUNT = "/platte/Firma - Dokumente";
let libUrl = "";

const files: FilesApi = {
  async setRoots() {},
  async scan(root, rel, maxDepth) {
    if (disk.get(root)?.kind !== "folder") return null;
    const start = rel ? `${root}/${rel}` : root;
    const out: ScanEntry[] = [];
    for (const [k, v] of disk) {
      if (k === start || !under(k, start)) continue;
      if (maxDepth !== undefined && k.slice(start.length + 1).split("/").length > maxDepth) continue;
      out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
    }
    return out;
  },
  async apply(ops: DiskOp[]) {
    applied.push(...ops);
    return ops.map((op): OpResult => {
      if (op.op === "mkdir") mkdirp(op.path);
      else if (op.op === "move") {
        if (failMove) return { ok: false, error: `${op.from}: Der Prozess kann nicht auf die Datei zugreifen (os error 32)`, locked: true };
        if (disk.has(op.to)) return { ok: false, error: "existiert" };
        mkdirp(parent(op.to));
        moveDir(op.from, op.to);
      } else if (op.op === "trash") return { ok: false, error: "im Test nicht erwartet" };
      return { ok: true };
    });
  },
  async write(path) {
    mkdirp(parent(path));
    disk.set(path, { kind: "file", mtimeMs: (clock += 1000) });
    return { size: 0, mtimeMs: clock };
  },
  async read() {
    return new Uint8Array();
  },
  async trashIndex() {
    return {};
  },
  async syncRoots() {
    return [{ kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl }];
  },
  async syncDirStates(paths) {
    return paths.map((p) => ([...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path) {
    mkdirp(path);
  },
  async open() {},
  async reveal() {},
  async pickFolder() {
    return null;
  },
  async onChange() {
    return () => undefined;
  },
};

const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
  info: { deviceId: "pc-buero", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  files,
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

const store = await import("../store/store");
const sync = await import("./filesync");
const { seed } = await import("../domain/seed");
const { instantiate } = await import("../domain/templates");
const { projectRootId, createFile } = await import("../domain/files");
const { renameProject } = await import("../domain/naming");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}
/** wie der Takt, der alle paar Sekunden nachsieht */
async function check() {
  await drain();
  await sync.checkRenamedFolders();
  await drain();
}

const P = "p-umbenennen";
const ROOT = projectRootId(P);
let mainDir = "";
const dirOf = (name: string) => `${mainDir}/${name}`;
const rename = (name: string) => store.mutate("Bezeichnung", (d) => expect(renameProject(d, P, name)).toBeNull());
const moves = () => applied.filter((o): o is Extract<DiskOp, { op: "move" }> => o.op === "move");

describe("Projekt umbenennen auf einem Gerät mit synchronisierter Bibliothek (#281)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    mainDir = [MOUNT, ...s.setup!.projectsStorage.path.split("/").filter(Boolean)].join("/");
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp(mainDir);
    store.startReal(s);
    await sync.startFileSync();
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P, templateId: "tpl-verm", name: "Feldweg", number: "26-070", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    // neue Ordner online zuerst (#346): Projekt- und Vorlagenordner kommen über OneDrive auf die Platte
    const s1 = store.getState();
    const rel = (id: string | null): string => {
      const f = s1.files.find((x) => x.id === id)!;
      return f.parentId ? `${rel(f.parentId)}/${f.name}` : f.name;
    };
    mkdirp(dirOf("Feldweg"));
    for (const f of s1.files.filter((x) => x.rootId === ROOT && x.kind === "folder")) mkdirp(`${dirOf("Feldweg")}/${rel(f.id)}`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    // eine Datei, die schon im Ordner liegt (z. B. von Hand hineinkopiert)
    disk.set(`${dirOf("Feldweg")}/Lageplan.pdf`, { kind: "file", mtimeMs: (clock += 1000) });
  });

  it("noch nicht in Microsoft 365 (lokal angelegt, OneDrive lädt hoch): die Platte benennt um – ein Ordner, alle Dateien", async () => {
    const before = keysUnder(dirOf("Feldweg"));
    expect(before).toContain("/Lageplan.pdf");
    expect(before.length).toBeGreaterThan(5);
    rename("Feldweg Nord");
    await check();
    expect(moves()).toEqual([{ op: "move", from: dirOf("Feldweg"), to: dirOf("Feldweg Nord") }]);
    expect(keysUnder(dirOf("Feldweg"))).toEqual([]);
    expect(keysUnder(dirOf("Feldweg Nord"))).toEqual(before);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Nord"));
    expect(log).toContainEqual(`info [ablage] Projektordner ${kurz(ROOT)}: auf der Platte umbenannt (noch nicht in Microsoft 365, OneDrive lädt hoch)`);
    expect(getHinweise().filter((h) => h.key.endsWith(ROOT))).toEqual([]);
  });

  it("in Microsoft 365: bleibt beim bisherigen Ordner, bis OneDrive umbenannt hat – dazwischen Geschriebenes landet dort, kein zweiter Ordner", async () => {
    // Microsoft 365 kennt den Ordner (hochgeladen und übernommen): umbenannt wird nur dort (graph/exec.ts)
    store.applyExternal((d) => void (d.projects.find((p) => p.id === P)!.graph = { id: "", extra: { folderId: "item-feldweg", driveId: "d-1" } }));
    const before = keysUnder(dirOf("Feldweg Nord"));
    const moved = moves().length;
    rename("Feldweg Süd");
    await check();
    expect(moves().length, "die Platte benennt nicht auch noch um").toBe(moved);
    expect(disk.has(dirOf("Feldweg Süd"))).toBe(false);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Nord"));
    expect(log).toContainEqual(`info [ablage] Projektordner ${kurz(ROOT)}: neue Bezeichnung, Ablage bleibt beim bisherigen Ordner, bis der neue auf der Platte liegt`);
    // bis 0.1.59 legte genau das den neuen Ordner leer an (Mailanhang, neue Datei; neue Ordner gehen seit #346 online)
    store.mutate("Datei", (d) => void createFile(d, { rootId: ROOT, parentId: null, name: "20_Post.txt", content: { type: "text", text: "Eingang" } }));
    await check();
    expect(disk.has(dirOf("Feldweg Süd"))).toBe(false);
    expect(disk.get(`${dirOf("Feldweg Nord")}/20_Post.txt`)?.kind).toBe("file");
    // OneDrive bringt die Umbenennung aus Microsoft 365 auf die Platte
    moveDir(dirOf("Feldweg Nord"), dirOf("Feldweg Süd"));
    await check();
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Süd"));
    expect(keysUnder(dirOf("Feldweg Nord"))).toEqual([]);
    expect(keysUnder(dirOf("Feldweg Süd"))).toEqual([...before, "/20_Post.txt"].sort());
    expect(log.some((l) => l.startsWith(`info [ablage] Projektordner ${kurz(ROOT)}: neuer Ordner auf der Platte nach `))).toBe(true);
    // danach wie gewohnt in den neuen Ordner
    store.mutate("Datei", (d) => void createFile(d, { rootId: ROOT, parentId: null, name: "21_Danach.txt", content: { type: "text", text: "Danach" } }));
    await drain();
    expect(disk.get(`${dirOf("Feldweg Süd")}/21_Danach.txt`)?.kind).toBe("file");
    expect(getHinweise().filter((h) => h.key.endsWith(ROOT))).toEqual([]);
  });

  it("zurückbenannt, bevor OneDrive umbenannt hat: bleibt einfach beim bisherigen Ordner", async () => {
    rename("Feldweg West");
    await check();
    rename("Feldweg Süd");
    await check();
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Süd"));
    expect(disk.has(dirOf("Feldweg West"))).toBe(false);
  });

  it("zwei Ordner (der neue entstand anders): nichts gelöscht, sichtbar gemeldet, die Ablage zeigt den neuen", async () => {
    const old = keysUnder(dirOf("Feldweg Süd"));
    rename("Feldweg Ost");
    await drain();
    mkdirp(dirOf("Feldweg Ost"));
    disk.set(`${dirOf("Feldweg Ost")}/Notiz.txt`, { kind: "file", mtimeMs: (clock += 1000) });
    await check();
    expect(keysUnder(dirOf("Feldweg Süd")), "alter Ordner mit Inhalt bleibt").toEqual(old);
    expect(applied.filter((o) => o.op === "trash")).toEqual([]);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Ost"));
    const hint = getHinweise().find((h) => h.key === `ordner:doppelt:${ROOT}`);
    expect(hint?.was).toBe("Projektordner doppelt: „Feldweg Süd“ und „Feldweg Ost“");
    expect(log).toContainEqual(`warn [ablage] Projektordner ${kurz(ROOT)}: bisheriger (mit Inhalt) und neuer Ordner beide auf der Platte nach 0 s – nichts gelöscht, gemeldet`);
  });

  it("Umbenennen auf der Platte scheitert: Ablage bleibt beim bisherigen Ordner, Hinweis mit „Erneut versuchen“", async () => {
    store.applyExternal((d) => void delete d.projects.find((p) => p.id === P)!.graph);
    const old = keysUnder(dirOf("Feldweg Ost"));
    failMove = true;
    rename("Feldweg Mitte");
    await check();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Ost"));
    expect(disk.has(dirOf("Feldweg Mitte"))).toBe(false);
    const hint = getHinweise().find((h) => h.key === `ordner:umbenennen:${ROOT}`)!;
    expect(hint.was).toBe("Projektordner nicht umbenannt: Feldweg Mitte");
    expect(log).toContainEqual(`warn [ablage] Projektordner ${kurz(ROOT)}: auf der Platte nicht umbenannt (os error 32) – Ablage bleibt beim bisherigen Ordner`);
    failMove = false;
    await hint.erneut!();
    await check();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Mitte"));
    expect(keysUnder(dirOf("Feldweg Mitte"))).toEqual(old);
    expect(getHinweise().filter((h) => h.key === `ordner:umbenennen:${ROOT}`)).toEqual([]);
  });

  it("Protokoll: nur Kurz-IDs, keine Namen oder Pfade", () => {
    const names = ["Feldweg", MOUNT, "/platte", "Lageplan", "20_Post", "21_Danach", "Notiz"];
    for (const l of log) for (const n of names) expect(l, l).not.toContain(n);
  });
});
