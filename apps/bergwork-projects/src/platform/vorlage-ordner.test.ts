// Ordner neuer Projekte auf einem Gerät, das die Bibliothek der Hauptablage mit OneDrive synchronisiert (Rückmeldung 26.11.2026:
// Projekt aus Vorlage, Ordner nur in berg:work). Bis 0.1.78 „lokal zuerst“: Platte legte an, OneDrive lud hoch, nach 10 min
// „In Microsoft 365 anlegen“. Seit #346 neue Ordner online zuerst (Notiz `lokal-zuerst-345.md`): Microsoft 365 legt
// Projekt- und Vorlagenordner an (graph/vorlage-ordner.contract.test.ts), OneDrive bringt sie herunter, auf der Platte
// entsteht nichts vorab – auch offline nicht. Dateien darin gehen bis dahin online hoch. Ordner, deren Sync-Eintrag nicht
// feststellbar ist, legt weiter die Platte an; scheitert das, Hinweis statt still. Platte und OneDrive simuliert, Firma
// anonymisiert.

import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: DiskOp[] = [];
const mkdirps: string[] = [];
/** nächstes Anlegen scheitert (wie Windows „Zugriff verweigert“) */
let failMkdir = "";
/** nächste Plattenvorgänge scheitern mit einem Fehlertext samt Pfad */
let failApply = false;
let changeListener: ((c: { rootId: string; rel: string | null }[]) => void) | null = null;
/** Selbst gewählter Ordner außerhalb von OneDrive: dort legt die Platte weiter an */
const EIGEN = "/disk/Eigene/Gesperrt";
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}

/** Sync-Ordner der ganzen Bibliothek (wie „Firma - Dokumente“ im Explorer) */
const MOUNT = "/disk/Kerbler - Dokumente";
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
      // wie Windows/Rust: der Fehlertext nennt den ganzen Pfad
      if (failApply && op.op === "mkdir") return { ok: false, error: `${op.path}: Zugriff verweigert (os error 5)` };
      if (op.op === "mkdir") mkdirp(op.path);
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
    return [{ kind: "sharepoint", label: "Kerbler - Dokumente", path: MOUNT, url: libUrl }];
  },
  async syncDirStates(paths) {
    return paths.map((p) => ([...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path) {
    mkdirps.push(path);
    if (failMkdir) throw new Error(`Zugriff verweigert ${path} (${failMkdir})`);
    mkdirp(path);
  },
  async open() {},
  async reveal() {},
  async pickFolder() {
    return null;
  },
  async onChange(listener) {
    changeListener = listener;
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
const { projectRootId } = await import("../domain/files");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}

const P = "p-neu-buero";
const NAME = "Neubau Uferweg";
let projectDir = "";
const pathOf = (s: { files: { id: string; parentId: string | null; name: string }[] }, id: string | null): string => {
  const f = s.files.find((x) => x.id === id)!;
  return f.parentId ? `${pathOf(s, f.parentId)}/${f.name}` : f.name;
};

describe("Neues Projekt auf einem Gerät mit synchronisierter Bibliothek", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    const main = s.setup!.projectsStorage.path.split("/").filter(Boolean);
    // Bestand auf der Platte: alle Projektordner der Hauptablage (Belege für „ganze Bibliothek“)
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp([MOUNT, ...main].join("/"));
    projectDir = [MOUNT, ...main, NAME].join("/");
    store.startReal(s);
    await sync.startFileSync();
    await drain();
    // Verbinden beim Start läuft in Leerlaufphasen (je zehn Ablagen)
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
  });

  it("Projekt aus Vorlage auf einem synchronisierten Gerät: Ordner werden online angelegt, lokal entsteht nichts vorab (#346)", async () => {
    const before = applied.length;
    mkdirps.length = 0;
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P, templateId: "tpl-verm", name: NAME, number: "26-050", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    await new Promise((r) => setTimeout(r, 0));
    await drain();
    const s = store.getState();
    const root = projectRootId(P);
    expect(sync.hasLocalFiles(root)).toBe(true);
    expect(sync.cloudManaged(s, root)).toBe(true);
    // der OneDrive-Client führt die Ablage nachweislich: neue Ordner online zuerst, die Platte legt nichts an – dieselbe
    // Einstufung bekommt der Abgleich (graph/boot.ts `localSync`), Microsoft 365 legt an (graph/vorlage-ordner.contract.test.ts)
    expect(sync.ordnerOnlineZuerst(root)).toBe(true);
    expect(sync.plattenAnlage(s)?.has(root)).toBe(false);
    const folders = s.files.filter((f) => f.rootId === root && f.kind === "folder");
    expect(folders.length).toBeGreaterThan(10);
    expect(folders.every((f) => f.viaCloud)).toBe(true);
    expect(mkdirps).toEqual([]);
    expect(applied.slice(before).filter((o) => o.op === "mkdir")).toEqual([]);
    expect([...disk.keys()].filter((k) => under(k, projectDir))).toEqual([]);
    // still: kein „Ordner fehlt“, kein Hinweis, solange Microsoft 365 anlegt und OneDrive bringt
    expect(getHinweise().filter((h) => h.key.endsWith(root))).toEqual([]);
    expect(log).toContainEqual(`info [ablage] Wurzel ${kurz(root)} (project): lokal (Sync-Eintrag, OneDrive-Sync)`);
    expect(log).toContainEqual(`info [ablage] Projektordner ${kurz(root)}: online zuerst, kommt über OneDrive`);
    expect(log.some((l) => l.includes(`Ablage-Ordner fehlt: ${kurz(root)}`))).toBe(false);
  });

  it("Datei in den neuen Projektordner, bevor OneDrive ihn bringt: geht online hoch, nichts auf der Platte", async () => {
    const root = projectRootId(P);
    const { createFile } = await import("../domain/files");
    const messung = store.getState().files.find((f) => f.rootId === root && f.name === "03_Messung")!;
    const before = applied.length;
    let id = "";
    store.mutate("Neue Datei", (d) => void (id = createFile(d, { rootId: root, parentId: messung.id, name: "Feldbuch.txt", content: { type: "text", text: "Punkt 1" } }).id));
    await drain();
    expect(applied.slice(before)).toEqual([]);
    expect(store.getState().files.find((f) => f.id === id)).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
    expect(log).toContainEqual(`info [ablage] neuer Ordner online zuerst, online abgelegt – ${kurz(root)}: 1 von 1 Einträgen (Änderung)`);
  });

  it("Offline angelegt, dann online: OneDrive bringt die Ordner – dieselben Knoten, genau ein Ordner je Knoten, Marke weg", async () => {
    const root = projectRootId(P);
    const s0 = store.getState();
    const nodes = s0.files.filter((f) => f.rootId === root && !f.trashedAt);
    const before = applied.length;
    // bis hierher nichts lokal (offline bzw. Microsoft 365 legt noch an): ein späteres Einlesen legt auch nichts nach
    changeListener!([{ rootId: root, rel: null }]);
    await drain();
    expect(applied.slice(before)).toEqual([]);
    // Microsoft 365 hat angelegt, OneDrive bringt Projekt- und Vorlagenordner samt Datei herunter
    for (const n of nodes) {
      const at = `${projectDir}/${pathOf(s0, n.id)}`;
      if (n.kind === "folder") mkdirp(at);
      else disk.set(at, { kind: "file", mtimeMs: (clock += 1000) });
    }
    changeListener!([{ rootId: root, rel: null }]);
    await drain();
    const depth = (id: string | null): number => (id ? 1 + depth(s0.files.find((x) => x.id === id)!.parentId) : 0);
    for (const n of [...nodes].filter((f) => f.kind === "folder").sort((a, b) => depth(a.id) - depth(b.id))) {
      await sync.ensureListed(root, n.id);
      await drain();
    }
    const s = store.getState();
    const after = s.files.filter((f) => f.rootId === root && !f.trashedAt);
    expect(after.map((f) => f.id).sort()).toEqual(nodes.map((f) => f.id).sort());
    expect(after.filter((f) => f.viaCloud || f.cloudFirst)).toEqual([]);
    expect(new Set(after.map((f) => `${f.parentId}/${f.name.toLowerCase()}`)).size).toBe(after.length);
    expect(applied.slice(before).filter((o) => o.op === "mkdir")).toEqual([]);
    expect(sync.ordnerFehlt(root)).toBe(false);
    expect(getHinweise().filter((h) => h.key.endsWith(root))).toEqual([]);
    expect(log).toContainEqual(`info [ablage] Projektordner ${kurz(root)}: von OneDrive gebracht`);
  });

  it("danach: Datei in einen vorhandenen Ordner bleibt lokal zuerst, ein neuer Ordner geht online", async () => {
    const root = projectRootId(P);
    const { createFile, createFolder } = await import("../domain/files");
    const messung = store.getState().files.find((f) => f.rootId === root && f.name === "03_Messung")!;
    const before = applied.length;
    let dir = "";
    store.mutate("Neue Datei", (d) => void createFile(d, { rootId: root, parentId: messung.id, name: "Skizze.txt", content: { type: "text", text: "Grenze" } }));
    store.mutate("Ordner", (d) => void (dir = createFolder(d, root, null, "10_Eigenes").id));
    await drain();
    expect(disk.get(`${projectDir}/03_Messung/Skizze.txt`)?.kind).toBe("file");
    expect(disk.has(`${projectDir}/10_Eigenes`)).toBe(false);
    expect(applied.slice(before).filter((o) => o.op === "mkdir")).toEqual([]);
    expect(store.getState().files.find((f) => f.id === dir)).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
  });

  it("Ordner selbst gewählt (außerhalb von OneDrive), Projektordner lässt sich nicht anlegen: nie still – Protokoll und Hinweis mit „Erneut versuchen“", async () => {
    failMkdir = "os error 5";
    const P2 = "p-gesperrt";
    store.mutate("Neues Projekt", (d) => {
      instantiate(d, { id: P2, templateId: "tpl-verm", name: "Gesperrt", number: "26-051", ownerId: d.me, memberIds: [], roleContacts: {} });
      d.fileRoots.find((r) => r.id === projectRootId(P2))!.localPaths = { "pc-buero": EIGEN };
    });
    await drain();
    await new Promise((r) => setTimeout(r, 0));
    failMkdir = "";
    const root = projectRootId(P2);
    expect(sync.ordnerOnlineZuerst(root)).toBe(false);
    expect(mkdirps).toContain(EIGEN);
    expect(log).toContainEqual(`warn [ablage] Projektordner ${kurz(root)}: nicht angelegt: os error 5`);
    const hint = getHinweise().find((h) => h.key === `ordner:anlegen:${root}`);
    expect(hint?.was).toBe("Projektordner nicht angelegt: Gesperrt");
    expect(log).toContainEqual(`warn [hinweis] dateien/ordner:anlegen:${root}: Projektordner nicht angelegt: ${kurz(root)} – Ließ sich auf diesem PC nicht anlegen. [du] | os error 5`);
  });

  it("Ordner einer Ablage fehlt auf der Platte: Protokoll mit Kurz-ID statt Pfad", async () => {
    const s = store.getState();
    const other = s.fileRoots.find((r) => r.kind === "project" && r.storage?.url === libUrl && r.id !== projectRootId(P) && sync.hasLocalFiles(r.id))!;
    const dir = [MOUNT, ...other.storage!.path.split("/").filter(Boolean)].join("/");
    for (const k of [...disk.keys()]) if (k === dir || k.startsWith(`${dir}/`)) disk.delete(k);
    changeListener!([{ rootId: other.id, rel: null }]);
    await drain();
    expect(log).toContainEqual(`warn [ablage] Ablage-Ordner fehlt: ${kurz(other.id)}`);
  });

  it("Plattenvorgang scheitert (Fehlertext mit Pfad): Hinweis und Protokoll nennen nur die Kurz-ID der Ablage", async () => {
    const root = projectRootId("p-gesperrt");
    const { createFolder } = await import("../domain/files");
    mkdirp(EIGEN);
    await sync.rescanFolder(root, null);
    await drain();
    failApply = true;
    store.mutate("Ordner", (d) => void createFolder(d, root, null, "11_Gesperrt"));
    await drain();
    await new Promise((r) => setTimeout(r, 0));
    failApply = false;
    expect(log).toContainEqual(`warn [platte] Änderung: ${kurz(root)} mkdir 1 – 1 Fehler (mkdir 1)`);
    const line = log.filter((l) => l.includes("[hinweis] dateien/dateien:vorgang:")).pop()!;
    expect(line).toContain(`[ablage ${kurz(root)}]: Zugriff verweigert (os error 5)`);
    expect(sync.ohnePfade(`${EIGEN}/11_Gesperrt: Zugriff verweigert (os error 5)`)).toBe(`[ablage ${kurz(root)}]: Zugriff verweigert (os error 5)`);
  });

  it("Start: eine Summe statt je Ablage; nirgends Namen oder Pfade im Protokoll", () => {
    expect(log.some((l) => /\[ablage\] Wurzeln: \d+ lokal \(davon \d+ über OneDrive\), \d+ online, \d+ ohne Ordner/.test(l))).toBe(true);
    expect(log.some((l) => /\[ablage\] Projektordner beim Start: /.test(l))).toBe(true);
    const names = [NAME, "Gesperrt", "10_Eigenes", "11_Gesperrt", "03_Messung", MOUNT, "/disk", "Kerbler"];
    // auch die Protokollzeilen der Hinweise (die Oberfläche nennt das Projekt, das Protokoll nur die Kurz-ID)
    expect(log.some((l) => l.includes("[hinweis]") && l.includes("ordner:anlegen:"))).toBe(true);
    for (const l of log) for (const n of names) expect(l, l).not.toContain(n);
  });
});
