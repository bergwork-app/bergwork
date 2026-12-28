// Prüfung „Doppelte und verwaiste Ordner“ (#346): Die IT stellt die Synchronisierung um (Rückmeldung 17.12.2026), am alten Ort
// liegt danach ein Projektordner, den berg:work dort noch angelegt hatte – nur auf diesem PC. Daneben hat der
// OneDrive-Client einen Ordner gedoppelt („03_Messung-PC1“). Die Prüfung zeigt beides, Aktionen nur auf Klick, nichts
// wird gelöscht. Platte und OneDrive simuliert, Namen erfunden.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number; data?: Uint8Array }>();
const applied: string[] = [];
const revealed: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
const put = (p: string, text: string) => {
  mkdirp(parent(p));
  disk.set(p, { kind: "file", mtimeMs: (clock += 1000), data: new TextEncoder().encode(text) });
};

/** alter Sync-Ort (bis zur Umstellung) und neuer */
const ALT = "/platte/Alt/Firma - Dokumente";
const NEU = "/platte/Firma - Dokumente";
let mount = ALT;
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
      out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: v.data?.length ?? 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
    }
    return out;
  },
  async apply(ops: DiskOp[]) {
    return ops.map((op): OpResult => {
      if (op.op === "mkdir") {
        applied.push(`mkdir ${op.path}`);
        mkdirp(op.path);
      } else if (op.op === "move") {
        applied.push(`move ${op.from} -> ${op.to}`);
        for (const k of [...disk.keys()].filter((x) => under(x, op.from))) {
          disk.set(op.to + k.slice(op.from.length), disk.get(k)!);
          disk.delete(k);
        }
      } else if (op.op === "trash") applied.push(`trash ${op.path}`);
      else applied.push(`${op.op}`);
      return { ok: true };
    });
  },
  async write(path, data) {
    applied.push(`write ${path}`);
    mkdirp(parent(path));
    disk.set(path, { kind: "file", mtimeMs: (clock += 1000), data });
    return { size: data.length, mtimeMs: clock };
  },
  async read(path) {
    return disk.get(path)?.data ?? new Uint8Array();
  },
  async trashIndex() {
    return {};
  },
  async syncRoots(): Promise<SyncRoot[]> {
    return [{ kind: "sharepoint", label: "Firma - Dokumente", path: mount, url: libUrl }];
  },
  async syncDirStates(paths) {
    return paths.map((p) => ([...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path) {
    applied.push(`mkdirp ${path}`);
    mkdirp(path);
  },
  async open() {},
  async reveal(path) {
    revealed.push(path);
  },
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
  info: { deviceId: "pc-346", hostName: "PC1", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const pruefung = await import("./ordner-pruefung");
const orte = await import("./fruehere-orte");
const { seed } = await import("../domain/seed");
const { projectRootId } = await import("../domain/files");
const { onAppLog } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}

const SONNENHAIN = projectRootId("p-sonnenhain");
const LINDENWEG = projectRootId("p-lindenweg");
let rels = new Map<string, string>();
const dirIn = (base: string, rootId: string) => `${base}/${rels.get(rootId)!}`;

describe("Prüfung „Doppelte und verwaiste Ordner“ (#346)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    rels = new Map(s.fileRoots.filter((r) => r.kind === "project" && r.storage?.url === libUrl).map((r) => [r.id, r.storage!.path.split("/").filter(Boolean).join("/")] as const));
    for (const base of [ALT, NEU]) for (const rel of rels.values()) mkdirp(`${base}/${rel}`);
    orte.resetFruehereOrte();
    store.startReal(s);
    await sync.startFileSync();
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
    expect(sync.localRootMap().get(SONNENHAIN)).toBe(dirIn(ALT, SONNENHAIN));
    // vor der Umstellung schrieb die Automation am alten Ort (Rust `create_dir_all`, 17.12.)
    put(`${dirIn(ALT, SONNENHAIN)}/Korrespondenz/2026-12-17 - Muster/Anhang.pdf`, "pdf");
    // die IT stellt um: derselbe Bibliotheksordner jetzt an einem neuen Ort
    mount = NEU;
    await sync.recheckSyncEntries();
    await new Promise((resolve) => setTimeout(resolve, 2300));
    await drain();
    expect(sync.localRootMap().get(SONNENHAIN)).toBe(dirIn(NEU, SONNENHAIN));
    // OneDrive hat einen gleichnamigen neuen Ordner gedoppelt
    mkdirp(`${dirIn(NEU, LINDENWEG)}/03_Messung`);
    put(`${dirIn(NEU, LINDENWEG)}/03_Messung-PC1/Feldbuch.txt`, "Punkt 1");
    await sync.rescanFolder(LINDENWEG, null);
    await drain();
  }, 30_000);

  it("findet „03_Messung-PC1“ als doppelt und den verwaisten Projektordner am alten Sync-Ort", async () => {
    expect(orte.fruehereOrte().map((o) => o.localPath)).toEqual([ALT]);
    const env = await pruefung.umgebungHier();
    expect(env).not.toBeNull();
    const e = await pruefung.pruefen(store.getState(), env);
    const doppel = e.funde.find((f) => f.zustand === "doppelt" && f.name === "03_Messung-PC1");
    expect(doppel).toMatchObject({ art: "gerät", ablageId: LINDENWEG, original: { name: "03_Messung", ablageId: LINDENWEG } });
    const verwaist = e.funde.filter((f) => f.zustand === "verwaist");
    // nur was am jetzigen Ort fehlt: Ordner je Mail samt Anhang (die übrigen alten Projektordner sind Kopien)
    expect(verwaist.map((f) => [f.ablageId, f.pfad, f.eintraege])).toEqual([[SONNENHAIN, dirIn(ALT, SONNENHAIN), 3]]);
    // nur Projektordner, die am alten Ort wirklich noch stehen und heute nicht dort synchronisiert sind
    expect(e.verwaist).toBe(1);
    expect(log).toContainEqual(`warn [ablage] ${pruefung.pruefZeile(e)}`);
    expect(pruefung.pruefZeile(e)).toMatch(/^Prüfung: \d+ mögliche Doppel \(\d+ Gerätename, \d+ Nummer\), 1 verwaiste Orte auf diesem Gerät$/);
    expect(pruefung.letztePruefung()).toBe(e);
  });

  it("„Im Explorer zeigen“ und „Verwaisten Ordner hochladen …“: Dateien online in den richtigen Ordner, Original bleibt", async () => {
    const e = pruefung.letztePruefung()!;
    const verwaist = e.funde.find((f) => f.zustand === "verwaist")!;
    expect(await pruefung.imExplorer(verwaist)).toBe(true);
    expect(revealed).toEqual([dirIn(ALT, SONNENHAIN)]);
    applied.length = 0;
    const r = await pruefung.verwaistHochladen(verwaist);
    await drain();
    expect(r).toEqual({ dateien: 1, ausgelassen: 0 });
    const s = store.getState();
    const korr = s.files.find((f) => f.rootId === SONNENHAIN && !f.parentId && f.name === "Korrespondenz")!;
    const muster = s.files.find((f) => f.parentId === korr.id && f.name === "2026-12-17 - Muster")!;
    const datei = s.files.find((f) => f.parentId === muster.id && f.name === "Anhang.pdf")!;
    expect(datei).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
    // weder am alten noch am neuen Ort etwas geschrieben; das Original bleibt
    expect(applied.filter((a) => /^(write|mkdir|move|trash)/.test(a))).toEqual([]);
    expect(disk.get(`${dirIn(ALT, SONNENHAIN)}/Korrespondenz/2026-12-17 - Muster/Anhang.pdf`)?.kind).toBe("file");
  });

  it("„Zusammenführen …“: Inhalt des Doppels ins Original, der leere Ordner bleibt stehen", async () => {
    const doppel = pruefung.letztePruefung()!.funde.find((f) => f.name === "03_Messung-PC1")!;
    const r = await pruefung.zusammenfuehren(doppel);
    await drain();
    expect(r).toEqual({ verschoben: 1 });
    expect(disk.get(`${dirIn(NEU, LINDENWEG)}/03_Messung/Feldbuch.txt`)?.kind).toBe("file");
    expect(disk.get(`${dirIn(NEU, LINDENWEG)}/03_Messung-PC1`)?.kind).toBe("folder");
    expect(applied.filter((a) => a.startsWith("trash"))).toEqual([]);
  });

  it("gleichnamige Datei im Original: erst die Rückfrage, dann wie gewählt", async () => {
    put(`${dirIn(NEU, LINDENWEG)}/03_Messung-PC1/Feldbuch.txt`, "Punkt 2");
    await sync.rescanFolder(LINDENWEG, store.getState().files.find((f) => f.rootId === LINDENWEG && f.name === "03_Messung-PC1")!.id);
    await drain();
    const doppel = pruefung.letztePruefung()!.funde.find((f) => f.name === "03_Messung-PC1")!;
    expect(await pruefung.zusammenfuehren(doppel)).toEqual({ konflikte: ["Feldbuch.txt"] });
    expect(await pruefung.zusammenfuehren(doppel, "keep-both")).toEqual({ verschoben: 1 });
    await drain();
    expect(disk.get(`${dirIn(NEU, LINDENWEG)}/03_Messung/Feldbuch (2).txt`)?.kind).toBe("file");
  });

  it("Erkennen ohne Platte: Gerätename, Rechnername, Nummer – nicht jeder Bindestrich", () => {
    expect(pruefung.doppelArt("Bauplatz-PC1", "Bauplatz", [])).toBe("gerät");
    expect(pruefung.doppelArt("Bauplatz-Laptop Büro", "Bauplatz", ["laptop büro"])).toBe("gerät");
    expect(pruefung.doppelArt("Bauplatz (2)", "Bauplatz", [])).toBe("nummer");
    // „Name 2“ ist meist ein eigenes Projekt (Bauabschnitt 2): kein Doppel
    expect(pruefung.doppelArt("Bauplatz 2", "Bauplatz", [])).toBeNull();
    expect(pruefung.doppelArt("Bauplatz-Nord", "Bauplatz", [])).toBeNull();
    expect(pruefung.doppelArt("Bauplatz Nord", "Bauplatz", [])).toBeNull();
    expect(pruefung.doppelArt("bauplatz", "Bauplatz", [])).toBeNull();
  });

  it("Protokoll: nur Anzahlen, keine Namen oder Pfade", () => {
    const own = log.filter((l) => l.includes("Prüfung"));
    expect(own.length).toBeGreaterThanOrEqual(3);
    for (const l of own) expect(l).not.toMatch(/platte|Messung|Feldbuch|Korrespondenz|Muster|Anhang|PC1|Sonnenhain|Lindenweg/);
  });
});
