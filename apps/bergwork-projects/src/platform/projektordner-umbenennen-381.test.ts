// #381 (Rückmeldung 21.12.2026: Umbenennen eines Projekts benennt den Ordner nicht um. Microsoft 365 hat umbenannt
// (`project.rename` done), OneDrive zog es 23 min nicht auf die Platte nach, die Ablage blieb beim bisherigen Ordner.
// Rückfall: Nach RENAME_SELF_MS benennt die App den lokalen Ordner selbst um – nur, wenn er nachweislich derselbe ist wie
// online (online schon mit neuem Namen, gemeinsame Einträge, Ablage synchronisiert). Gesperrt: Fehlercode ins Protokoll,
// Hinweis „geöffnet in …“, später erneut. Platte, OneDrive und Microsoft 365 simuliert, Namen erfunden.

import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: DiskOp[] = [];
let clock = 1_700_000_000_000;
/** Umbenennen auf der Platte scheitert (wie Windows: Datei darin in einem anderen Programm offen, os error 32) */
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
        if (failMove) return { ok: false, error: `${op.from}: Der Prozess kann nicht auf die Datei zugreifen (os error 32)`, locked: true, lockedBy: ["Adobe Acrobat"] };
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

const P = "p-umbenennen-381";
const ROOT = projectRootId(P);
let mainDir = "";
const dirOf = (name: string) => `${mainDir}/${name}`;
const rename = (name: string) => store.mutate("Bezeichnung", (d) => expect(renameProject(d, P, name)).toBeNull());
const moves = () => applied.filter((o): o is Extract<DiskOp, { op: "move" }> => o.op === "move");


/** Microsoft 365: Projektordner unter seiner ID (Name und Einträge); null = nicht lesbar, "drossel" = 429 */
let online: { name: string; kinder: string[] } | null | "drossel" = null;
let onlineAbfragen = 0;
sync.setOnlineOrdner(async () => {
  onlineAbfragen += 1;
  return online === "drossel" ? { gedrosselt: true } : online;
});

let now = 1_800_000_000_000;
const spaeter = (ms: number) => void (now += ms);
const MIN = 60_000;

describe("Online umbenannt, OneDrive zieht nicht nach: Rückfall (#381)", () => {
  beforeAll(async () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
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
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P, templateId: "tpl-verm", name: "Brunnenweg", number: "26-081", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    // online zuerst (#346): Projekt- und Vorlagenordner kommen über OneDrive, Microsoft 365 kennt den Ordner
    const s1 = store.getState();
    const rel = (id: string | null): string => {
      const f = s1.files.find((x) => x.id === id)!;
      return f.parentId ? `${rel(f.parentId)}/${f.name}` : f.name;
    };
    mkdirp(dirOf("Brunnenweg"));
    for (const f of s1.files.filter((x) => x.rootId === ROOT && x.kind === "folder")) mkdirp(`${dirOf("Brunnenweg")}/${rel(f.id)}`);
    store.applyExternal((d) => void (d.projects.find((p) => p.id === P)!.graph = { id: "", extra: { folderId: "item-brunnenweg", driveId: "d-1" } }));
    await sync.rescanFolder(ROOT, null);
    await drain();
    disk.set(`${dirOf("Brunnenweg")}/Lageplan.pdf`, { kind: "file", mtimeMs: (clock += 1000) });
  });

  const lokalNamen = (dir: string) => [...disk.keys()].filter((k) => parent(k) === dir).map((k) => k.slice(dir.length + 1));

  it("vor Ablauf der Wartezeit: nur warten, nichts auf der Platte, Microsoft 365 nicht gefragt", async () => {
    rename("Brunnenweg Nord");
    await check();
    online = { name: "Brunnenweg Nord", kinder: lokalNamen(dirOf("Brunnenweg")) };
    spaeter(1 * MIN);
    await check();
    expect(moves()).toEqual([]);
    expect(onlineAbfragen).toBe(0);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Brunnenweg"));
  });

  it("online noch nicht mit dem neuen Namen: nicht selbst umbenannt (Grund einmal im Protokoll)", async () => {
    online = { name: "Brunnenweg", kinder: lokalNamen(dirOf("Brunnenweg")) };
    spaeter(2 * MIN);
    await check();
    spaeter(3 * MIN);
    await check();
    expect(moves()).toEqual([]);
    expect(log.filter((l) => l.includes(`${kurz(ROOT)}: nach `) && l.endsWith("nicht selbst umbenannt (online nicht mit dem neuen Namen)"))).toHaveLength(1);
  });

  it("online gedrosselt bzw. nicht lesbar: nicht selbst umbenannt", async () => {
    online = "drossel";
    spaeter(3 * MIN);
    await check();
    online = null;
    spaeter(3 * MIN);
    await check();
    expect(moves()).toEqual([]);
    expect(log.some((l) => l.endsWith("nicht selbst umbenannt (online gedrosselt)"))).toBe(true);
    expect(log.some((l) => l.endsWith("nicht selbst umbenannt (online nicht lesbar)"))).toBe(true);
  });

  it("online umbenannt, aber kein Eintrag gemeinsam (nicht nachweislich derselbe Ordner): nicht selbst umbenannt", async () => {
    online = { name: "Brunnenweg Nord", kinder: ["Ganz anders.pdf", "Fremd"] };
    spaeter(3 * MIN);
    await check();
    expect(moves()).toEqual([]);
    expect(log.some((l) => /nicht selbst umbenannt \(nicht nachweislich derselbe Ordner: lokal \d+, online 2, gemeinsam 0\)$/.test(l))).toBe(true);
    expect(disk.has(dirOf("Brunnenweg Nord"))).toBe(false);
  });

  it("Ordner gesperrt (Datei darin offen): Fehlercode ins Protokoll, Hinweis „geöffnet in …“, später erneut – dann umbenannt", async () => {
    const before = keysUnder(dirOf("Brunnenweg"));
    // online schon neu benannt, dazu ein Eintrag, den OneDrive noch nicht gebracht hat
    online = { name: "Brunnenweg Nord", kinder: [...lokalNamen(dirOf("Brunnenweg")), "Neu online.pdf"] };
    failMove = true;
    spaeter(3 * MIN);
    await check();
    await new Promise((r) => setTimeout(r, 0));
    expect(moves()).toEqual([{ op: "move", from: dirOf("Brunnenweg"), to: dirOf("Brunnenweg Nord") }]);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Brunnenweg"));
    expect(log.some((l) => l.startsWith(`warn [ablage] Projektordner ${kurz(ROOT)}: nach `) && l.includes("selbst umbenennen gescheitert (os error 32, gesperrt, Programme genannt 1) – Ablage bleibt beim bisherigen Ordner, nächster Versuch in 2 min"))).toBe(true);
    const hint = getHinweise().find((h) => h.key === `ordner:umbenennen:${ROOT}`)!;
    expect(hint.was).toBe("Projektordner nicht umbenannt: Brunnenweg Nord");
    expect(hint.warum).toBe("geöffnet in Adobe Acrobat");
    // nicht sofort wieder (alle 3 s), erst nach der Wartezeit
    spaeter(1 * MIN);
    await check();
    expect(moves()).toHaveLength(1);
    failMove = false;
    spaeter(1 * MIN + 1000);
    await check();
    await new Promise((r) => setTimeout(r, 0));
    expect(moves()).toHaveLength(2);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Brunnenweg Nord"));
    expect(keysUnder(dirOf("Brunnenweg"))).toEqual([]);
    expect(keysUnder(dirOf("Brunnenweg Nord"))).toEqual(before);
    expect(log.some((l) => l.startsWith(`info [ablage] Projektordner ${kurz(ROOT)}: nach `) && /online schon umbenannt \(lokal \d+, online \d+, gemeinsam \d+\) – von berg:work auf der Platte umbenannt, Ablage folgt$/.test(l))).toBe(true);
    expect(getHinweise().filter((h) => h.key === `ordner:umbenennen:${ROOT}`)).toEqual([]);
  });

  it("nachweislich derselbe Ordner: nach der Wartezeit selbst umbenannt, ein Ordner, Geschriebenes danach im neuen", async () => {
    const before = keysUnder(dirOf("Brunnenweg Nord"));
    const n = moves().length;
    rename("Brunnenweg Süd");
    await check();
    online = { name: "Brunnenweg Süd", kinder: lokalNamen(dirOf("Brunnenweg Nord")) };
    spaeter(2 * MIN + 1000);
    await check();
    expect(moves().slice(n)).toEqual([{ op: "move", from: dirOf("Brunnenweg Nord"), to: dirOf("Brunnenweg Süd") }]);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Brunnenweg Süd"));
    expect(keysUnder(dirOf("Brunnenweg Süd"))).toEqual(before);
    expect(disk.has(dirOf("Brunnenweg Nord"))).toBe(false);
    store.mutate("Datei", (d) => void createFile(d, { rootId: ROOT, parentId: null, name: "30_Danach.txt", content: { type: "text", text: "x" } }));
    await drain();
    expect(disk.get(`${dirOf("Brunnenweg Süd")}/30_Danach.txt`)?.kind).toBe("file");
  });

  it("OneDrive zieht doch nach (vor bzw. nach der Wartezeit): Ablage folgt, Protokoll sagt „nicht von berg:work“", async () => {
    const n = moves().length;
    rename("Brunnenweg West");
    await check();
    spaeter(30_000);
    moveDir(dirOf("Brunnenweg Süd"), dirOf("Brunnenweg West"));
    await check();
    expect(moves().length).toBe(n);
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Brunnenweg West"));
    expect(log.some((l) => l.startsWith(`info [ablage] Projektordner ${kurz(ROOT)}: neuer Ordner auf der Platte nach `) && l.includes("(nicht von berg:work umbenannt: OneDrive bzw. von Hand)"))).toBe(true);
  });

  it("Protokoll: nur Kurz-IDs und Anzahlen, keine Namen oder Pfade", () => {
    const names = ["Brunnenweg", MOUNT, "/platte", "Lageplan", "Acrobat", "Neu online", "Ganz anders", "Fremd", "30_Danach"];
    for (const l of log) for (const n of names) expect(l, l).not.toContain(n);
  });
});
