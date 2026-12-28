// Ablage-Ordner und Sync-Einträge auf der Platte (#333, Fehlerkatalog #328 Lücken 3 und 7). Rückmeldung 17.12.2026: 202 lokale
// Ablage-Ordner fehlten auf einmal. (3) OneDrive leert Ordner kurz (Neusynchronisation, Zurücksetzen) – bis 0.1.77 verloren
// alle Einträge darin ihre ID, Anhänge an Aufgaben zeigten danach ins Leere. Jetzt merkt die App fehlende Einträge mit ID
// und übernimmt sie bei Rückkehr am selben Pfad. (7) Die Sync-Einträge des OneDrive-Clients wurden nur beim Start gelesen –
// jetzt im Takt, mit einer Zeile bei jeder Änderung. Platte und OneDrive simuliert, Namen erfunden.
import "fake-indexeddb/auto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
/** Ordner-Ereignisse der Platte (wie der Wächter in Rust) */
let fsChanged: ((changes: { rootId: string; rel: string | null }[]) => void) | undefined;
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
/** Was der OneDrive-Client gerade führt (Registry) */
let syncList = (): SyncRoot[] => [{ kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl }];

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
    return syncList();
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
  async onChange(listener) {
    fsChanged = listener;
    return () => undefined;
  },
};

const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
  info: { deviceId: "pc-333", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { projectRootId, createFolder } = await import("../domain/files");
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


const { addTask } = await import("../domain/tasks");
const { attachFilesToTask } = await import("../domain/dnd");
const { dropMissingGone } = await import("../domain/files-missing");
const { MISSING_KEEP_MS } = await import("./localfs");
const { rebaseStorages } = await import("../domain/hauptablage-ort");
/** Abgleich übernommen (wie graph/map.ts: `lastSync` = Zeitpunkt des Abrufs) */
const synced = (fn: (d: ReturnType<typeof store.getState>) => void = () => undefined) =>
  store.applyExternal((d) => {
    fn(d);
    d.graph = { pending: 0, ...d.graph, lastSync: new Date(Date.now() + 1000).toISOString() };
  });

const P = "p-333";
const ROOT = projectRootId(P);
let mainDir = "";
const dirOf = (name: string) => `${mainDir}/${name}`;
const DIR = () => dirOf("Auweg");
const nodeAt = (name: string) => store.getState().files.find((f) => f.rootId === ROOT && f.parentId === null && f.name === name && !f.trashedAt);
const lines = (from: number) => log.slice(from);
let taskId = "";

describe("Ordner kurz leer, dann wieder da (#333, Lücke 3)", () => {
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
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P, templateId: "tpl-verm", name: "Auweg", number: "26-333", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    store.applyExternal((d) => void (d.projects.find((p) => p.id === P)!.graph = { id: "", extra: { folderId: `item-${P}`, driveId: "d-1" } }));
    await drain();
    for (const name of ["Lageplan.pdf", "Messung.dxf", "Foto 1.jpg"]) disk.set(`${DIR()}/${name}`, { kind: "file", mtimeMs: (clock += 1000) });
    mkdirp(`${DIR()}/Unterlagen`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Lageplan.pdf")).toBeDefined();
    store.mutate("Aufgabe", (d) => {
      taskId = addTask(d, { projectId: P, title: "Plan prüfen" });
      attachFilesToTask(d, taskId, [nodeAt("Lageplan.pdf")!.id]);
    });
    await drain();
  });

  it("OneDrive leert den Ordner und bringt ihn wieder: gleiche IDs, der Aufgaben-Anhang zeigt weiter auf die Datei", async () => {
    const ids = new Map(["Lageplan.pdf", "Messung.dxf", "Foto 1.jpg", "Unterlagen"].map((n) => [n, nodeAt(n)?.id] as const));
    expect([...ids.values()].every(Boolean), JSON.stringify([...ids])).toBe(true);
    const attachment = () => store.getState().tasks.find((t) => t.id === taskId)!.attachments![0]!;
    expect(attachment().fileId).toBe(ids.get("Lageplan.pdf"));
    // Neusynchronisation: Ordner bleibt, alles darin ist kurz weg
    const saved = [...disk].filter(([k]) => k.startsWith(`${DIR()}/`));
    for (const [k] of saved) disk.delete(k);
    const n = log.length;
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Lageplan.pdf")).toBeUndefined();
    // und wieder da
    for (const [k, v] of saved) disk.set(k, v);
    await sync.rescanFolder(ROOT, null);
    await drain();
    // vorher: neue IDs – der Anhang zeigte ins Leere
    for (const [name, id] of ids) expect(nodeAt(name)?.id, name).toBe(id);
    expect(store.getState().files.find((f) => f.id === attachment().fileId)?.name).toBe("Lageplan.pdf");
    expect(lines(n).some((l) => /^info \[ablage\] Einlesen: \d+ Einträge in 1 Ablagen nicht mehr auf der Platte \(#[0-9a-f]+\) – IDs 24 h gemerkt$/.test(l)), lines(n).join("\n")).toBe(true);
    expect(lines(n).some((l) => /^info \[ablage\] Einlesen: \d+ Einträge in 1 Ablagen wieder auf der Platte \(#[0-9a-f]+\) – frühere IDs übernommen$/.test(l)), lines(n).join("\n")).toBe(true);
    // was eingelesen ist, ist nicht mehr gemerkt (tiefere Ordner warten auf ihr Einlesen)
    expect((store.getState().filesMissing ?? []).filter((m) => m.node.rootId === ROOT && !m.rel.includes("/"))).toEqual([]);
    // nichts neu angelegt bzw. gelöscht auf der Platte
    expect(applied.some((op) => op.op === "trash")).toBe(false);
    // keine Namen im Protokoll
    expect(lines(0).some((l) => l.includes("Lageplan") || l.includes("Auweg"))).toBe(false);
  });

  it("wirklich gelöscht (auch in Microsoft 365): der Eintrag verschwindet weiter, eine neue Datei am selben Ort ist eine neue", async () => {
    const plan = nodeAt("Messung.dxf")!;
    store.applyExternal((d) => void (d.files.find((f) => f.id === plan.id)!.graph = { id: "g-messung" }));
    disk.delete(`${DIR()}/Messung.dxf`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Messung.dxf")).toBeUndefined();
    expect(store.getState().files.some((f) => f.id === plan.id)).toBe(false);
    // Microsoft 365 meldet die Datei im Delta als gelöscht (graph/map.ts)
    store.applyExternal((d) => void dropMissingGone(d, ["g-messung"]));
    expect(store.getState().filesMissing?.some((m) => m.node.id === plan.id) ?? false).toBe(false);
    disk.set(`${DIR()}/Messung.dxf`, { kind: "file", mtimeMs: (clock += 1000) });
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Messung.dxf")).toBeDefined();
    expect(nodeAt("Messung.dxf")!.id).not.toBe(plan.id);
  });

  it("ohne Graph-ID: nach der Frist ist eine Datei am selben Ort eine neue", async () => {
    afterEach(() => void vi.useRealTimers());
    const foto = nodeAt("Foto 1.jpg")!;
    disk.delete(`${DIR()}/Foto 1.jpg`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Foto 1.jpg")).toBeUndefined();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + MISSING_KEEP_MS + 60_000);
    disk.set(`${DIR()}/Foto 1.jpg`, { kind: "file", mtimeMs: (clock += 1000) });
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(nodeAt("Foto 1.jpg")!.id).not.toBe(foto.id);
    expect(store.getState().filesMissing?.some((m) => m.node.id === foto.id) ?? false).toBe(false);
  });
});

describe("Sync-Einträge im Takt (#333, Lücke 7)", () => {
  afterEach(() => {
    syncList = () => [{ kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl }];
  });

  it("beim Start eine Zeile mit dem Stand; unverändert: keine weitere", async () => {
    expect(log.some((l) => /^info \[ablage\] Sync-Einträge: 1 Einträge \(1 Bibliotheken, davon 0 Verknüpfung; 0 Konten, 0 nicht das angemeldete; 0 aus anderem Mandanten\), Hauptablage: /.test(l)), log.join("\n")).toBe(true);
    const n = log.length;
    await sync.recheckSyncEntries();
    expect(lines(n).some((l) => l.includes("Sync-Einträge"))).toBe(false);
  });

  it("Bibliothek nur noch als Verknüpfung, dazu ein anderes Konto: Zeile mit Änderung und neuem Stand, ohne Pfade und Adressen", async () => {
    const me = store.getState().people.find((p) => p.id === store.getState().me)!.email!;
    const own = "/platte/OneDrive - Firma";
    syncList = () => [
      { kind: "onedrive", label: "OneDrive - Firma", path: own, email: me },
      { kind: "onedrive", label: "OneDrive - Privat", path: "/platte/OneDrive", email: "jemand@example.org" },
      { kind: "sharepoint", label: "Projekte", path: `${own}/Projekte - Dokumente`, url: libUrl },
    ];
    const n = log.length;
    await sync.recheckSyncEntries();
    const got = lines(n).filter((l) => l.includes("Sync-Einträge geändert"));
    expect(got, lines(n).join("\n")).toEqual(["warn [ablage] Sync-Einträge geändert: +3 −1, 1 umgehängt (gleiche Adresse, anderer Ordner, Hauptablage) (Hauptablage nicht mehr als Sync eingetragen: Verknüpfung); jetzt 3 Einträge (1 Bibliotheken, davon 1 Verknüpfung; 2 Konten, 1 nicht das angemeldete; 0 aus anderem Mandanten), Hauptablage: Verknüpfung"]);
    expect(lines(n).some((l) => l.includes("/platte") || l.includes("sharepoint.com") || l.includes("@"))).toBe(false);
    // neu zugeordnet: das Gerät führt den neuen Eintrag
    await new Promise((resolve) => setTimeout(resolve, 2300));
    await drain();
    const device = store.getState().devices!.find((d) => d.id === "pc-333")!;
    expect(device.syncs.some((x) => x.localPath === `${own}/Projekte - Dokumente`)).toBe(true);
  });

  it("der Takt liest die Einträge selbst nach (geplanter Zeitgeber)", () => {
    expect(sync.SYNC_ENTRIES_MS).toBe(10 * 60_000);
    expect(sync.geplanteZeitgeber()).toBeGreaterThan(0);
  });
});

describe("Hauptablage in Microsoft 365 umbenannt, OneDrive benennt lokal um (#333, Lücke 4)", () => {
  const N = 25;
  const ids = Array.from({ length: N }, (_, i) => `p-333-${i}`);
  const hints = () => getHinweise().filter((h) => h.key.startsWith("ordner:"));

  it("der Abgleich ordnet die Pfade neu zu: alle Ablagen folgen, kein Hinweis „fehlt“", async () => {
    // wieder die ganze Bibliothek als Sync (der Test davor hatte sie zur Verknüpfung gemacht)
    await sync.recheckSyncEntries();
    await new Promise((resolve) => setTimeout(resolve, 2300));
    await drain();
    const before = store.getState().setup!.projectsStorage;
    const main = { ...before, path: "Extern/Projekte", driveId: "d-1", itemId: "i-main" };
    store.applyExternal((d) => void (d.setup!.projectsStorage = main));
    mkdirp(`${MOUNT}/Extern/Projekte`);
    await drain();
    for (const [i, id] of ids.entries()) store.mutate("Neues Projekt", (d) => void instantiate(d, { id, templateId: "tpl-verm", name: `Hangweg ${i}`, number: `26-4${String(i).padStart(2, "0")}`, ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    store.applyExternal((d) => {
      for (const id of ids) d.projects.find((p) => p.id === id)!.graph = { id: "", extra: { folderId: `item-${id}`, driveId: "d-1" } };
    });
    // neue Ordner online zuerst (#346): Microsoft 365 hat sie angelegt, OneDrive bringt sie auf die Platte
    for (const [i, id] of ids.entries()) {
      mkdirp(`${MOUNT}/Extern/Projekte/Hangweg ${i}`);
      await sync.rescanFolder(projectRootId(id), null);
    }
    await drain();
    for (const id of ids) expect(sync.localRootMap().get(projectRootId(id))).toMatch(/^\/platte\/Firma - Dokumente\/Extern\/Projekte\/Hangweg \d+$/);
    const hintsBefore = hints().length;

    // OneDrive zieht die Umbenennung auf der Platte sofort nach, der Abgleich kommt danach
    moveDir(`${MOUNT}/Extern`, `${MOUNT}/Archiv`);
    for (const id of ids) await sync.rescanFolder(projectRootId(id), null);
    await drain();
    expect(hints().length).toBe(hintsBefore);
    const n = log.length;
    // wie graph/map.ts `followMain`: Hauptablage an neuem Ort, Ablagen darunter umgehängt
    synced((d) => {
      const next = { ...main, path: "Archiv/Projekte" };
      rebaseStorages(d, main, next);
      d.setup!.projectsStorage = next;
    });
    await drain();
    await drain();
    for (const id of ids) expect(sync.localRootMap().get(projectRootId(id))).toMatch(/^\/platte\/Firma - Dokumente\/Archiv\/Projekte\/Hangweg \d+$/);
    await new Promise((resolve) => setTimeout(resolve, sync.LOCAL_SUMMARY_MS + 300));
    await drain();
    expect(hints().length).toBe(hintsBefore);
    expect(lines(n).some((l) => l.includes("auch nach dem Abgleich")), lines(n).join("\n")).toBe(false);
    // die lokale Sammelzeile: nichts fehlt mehr (zwischen Umbenennen auf der Platte und Abgleich fehlten sie kurz)
    expect(lines(n).some((l) => /\[ablage\] lokal: \d+ vorhanden, 0 fehlen \(0 in Microsoft 365 vorhanden\), \d+ wieder da/.test(l)), lines(n).join("\n")).toBe(true);
  });
});
