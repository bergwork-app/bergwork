// Neuer Ordner, gleich umbenannt, auf einem Gerät, dessen OneDrive-Client die Ablage führt (#370, Rückmeldung
// 21.12.2026: nach dem Anlegen und Umbenennen eines Ordners steht zusätzlich noch ein Ordner ‚Neuer Ordner‘ da, im
// Explorer nur der neue Ordner mit altem Namen). Seit #346 entsteht der Ordner zuerst in Microsoft 365, OneDrive bringt ihn herunter. Bis 0.1.92
// ging das Umbenennen an die Platte (`move` ohne Quelle, scheitert) statt an Microsoft 365; OneDrive brachte „Neuer
// Ordner“, berg:work zeigte zusätzlich den Geist mit dem neuen Namen. Jetzt: kein Plattenvorgang, kein Hinweis, OneDrive
// bringt den Ordner unter dem neuen Namen, genau ein Eintrag. Die Microsoft-365-Seite prüft
// graph/ordner-umbenennen-370.contract.test.ts. Platte und OneDrive simuliert, Namen erfunden.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
/** wie Rust `create_dir_all`: legt fehlende Elternordner mit an (bis 0.1.78 auch die fehlende Ablage selbst) */
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
const removeDir = (dir: string) => {
  for (const k of [...disk.keys()]) if (under(k, dir)) disk.delete(k);
};

/** Sync-Ordner der ganzen Bibliothek */
const MOUNT = "/platte/Firma - Dokumente";
/** OneDrive des Kontos und darin eine Verknüpfung auf eine andere Bibliothek */
const OWN = "/platte/OneDrive - Firma";
const SHORTCUT = `${OWN}/Archiv - Dokumente`;
let libUrl = "";
const ARCHIV_URL = "https://firma.sharepoint.com/sites/Archiv/Freigegebene Dokumente";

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
    return ops.map((op): OpResult => {
      if (op.op === "mkdir") {
        applied.push(`mkdir ${op.path}`);
        mkdirp(op.path);
      } else if (op.op === "move") {
        applied.push(`move ${op.to}`);
        // wie Rust (fsops.rs `move_path_patient`): ohne Quelle scheitert es mit dem Pfad im Fehlertext
        if (!disk.has(op.from)) return { ok: false, error: `${op.from}: Das System kann die angegebene Datei nicht finden. (os error 2)` };
        for (const k of [...disk.keys()]) if (under(k, op.from)) {
          disk.set(op.to + k.slice(op.from.length), disk.get(k)!);
          disk.delete(k);
        }
      } else if (op.op === "copy" || op.op === "restore") applied.push(`${op.op} ${op.to}`);
      else if (op.op === "trash") return { ok: false, error: "im Test nicht erwartet" };
      return { ok: true };
    });
  },
  async write(path) {
    applied.push(`write ${path}`);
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
  async syncRoots(): Promise<SyncRoot[]> {
    return [
      { kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl },
      { kind: "onedrive", label: "OneDrive - Firma", path: OWN, url: "https://firma-my.sharepoint.com/personal/m_firma_de/Documents" },
      { kind: "sharepoint", label: "Archiv - Dokumente", path: SHORTCUT, url: ARCHIV_URL },
    ];
  },
  async syncDirStates(paths) {
    return paths.map((p) => ([...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path) {
    applied.push(`mkdirp ${path}`);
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
  info: { deviceId: "pc-370", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { projectRootId, createFolder, renameNode } = await import("../domain/files");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}
const dirOf = (rootId: string) => sync.localRootMap().get(rootId)!;
const ROOT = projectRootId("p-lindenweg");
const top = () => store.getState().files.filter((f) => f.rootId === ROOT && !f.parentId && f.kind === "folder" && !f.trashedAt);

describe("Neuer Ordner, gleich umbenannt – Ablage liest lokal (#370)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp([MOUNT, ...s.setup!.projectsStorage.path.split("/").filter(Boolean)].join("/"));
    mkdirp(OWN);
    mkdirp(`${SHORTCUT}/Waldterrassen`);
    store.startReal(s);
    await sync.startFileSync();
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
  });

  it("umbenannt, bevor OneDrive den Ordner bringt: nichts auf der Platte, kein Hinweis; OneDrive bringt ihn unter dem neuen Namen – ein Eintrag", async () => {
    const dir = dirOf(ROOT);
    expect(sync.ordnerOnlineZuerst(ROOT)).toBe(true);
    const vorher = new Set(top().map((f) => f.id));
    applied.length = 0;
    let id = "";
    store.mutate("Neuer Ordner", (d) => void (id = createFolder(d, ROOT, null).id));
    await drain();
    expect(store.getState().files.find((f) => f.id === id)).toMatchObject({ name: "Neuer Ordner", cloudFirst: true, onlineAbgelegt: true });
    store.mutate("Umbenennen", (d) => void expect(renameNode(d, id, "Messung Nord")).toBeNull());
    await drain();
    // die Platte kennt den Ordner noch nicht: kein `move` ins Leere, kein „konnte nicht umbenannt werden“
    expect(applied).toEqual([]);
    expect(getHinweise().filter((h) => h.key.startsWith("dateien:vorgang"))).toEqual([]);
    // Microsoft 365 hat angelegt und umbenannt (Vertragstest), OneDrive bringt „Messung Nord“
    store.applyExternal((d) => void Object.assign(d.files.find((f) => f.id === id)!, { graph: { id: "item-370", extra: { driveId: "drive-370" } } }));
    mkdirp(`${dir}/Messung Nord`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    const neu = top().filter((f) => !vorher.has(f.id));
    expect(neu.map((f) => [f.id, f.name])).toEqual([[id, "Messung Nord"]]);
    expect(neu[0]!.cloudFirst).toBeUndefined();
    expect([...disk.keys()].filter((k) => k.startsWith(`${dir}/Neuer Ordner`))).toEqual([]);
    expect(log.some((l) => l.includes("Neuer Ordner") || l.includes("Messung Nord") || l.includes(dir))).toBe(false);
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^info \\[ablage\\] neuer Ordner online zuerst, online abgelegt – ${kurz(ROOT)}: 1 von 1`)));
  });

  it("danach (auf der Platte): Umbenennen geht wie gewohnt an die Platte, OneDrive lädt es hoch", async () => {
    const dir = dirOf(ROOT);
    const f = top().find((x) => x.name === "Messung Nord")!;
    applied.length = 0;
    store.mutate("Umbenennen", (d) => void renameNode(d, f.id, "Messung Süd"));
    await drain();
    expect(applied).toEqual([`move ${dir}/Messung Süd`]);
    expect(disk.has(`${dir}/Messung Süd`)).toBe(true);
    expect(getHinweise().filter((h) => h.key.startsWith("dateien:vorgang"))).toEqual([]);
  });
});
