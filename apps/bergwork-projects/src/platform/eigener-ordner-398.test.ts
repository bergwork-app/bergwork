// #398: Die Hauptablage bzw. ein Projektordner ist ein selbst gewählter Ordner außerhalb von OneDrive, und er ist weg.
// Bis 0.1.100 zeigte der Überblick „Liest lokal, Aktuell“. Unterschieden wird: gelöscht, Laufwerk nicht da, kein Zugriff.
// Je Fall: nichts wird in Microsoft 365 oder auf der Platte gelöscht, umgestellt oder neu angelegt; das Protokoll nennt den
// Fall ohne Pfade. Platte wie Rust simuliert (Rahmen wie umgehaengt-355.test.ts). Namen erfunden.
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";
import type { FileNode, State } from "../domain/types";

// Browser-Speicher des Fensters (frühere Sync-Orte, Merker je Gerät): bleibt über einen Neustart (f)
const speicher = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => speicher.get(k) ?? null,
  setItem: (k: string, v: string) => void speicher.set(k, String(v)),
  removeItem: (k: string) => void speicher.delete(k),
  clear: () => speicher.clear(),
  key: (i: number) => [...speicher.keys()][i] ?? null,
  get length() {
    return speicher.size;
  },
};

const DEV = "pc-355";
const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
const removeDir = (dir: string) => {
  for (const k of [...disk.keys()]) if (under(k, dir)) disk.delete(k);
};
/** Registry des OneDrive-Clients */
let eintraege: SyncRoot[] = [];
let rootPaths: string[] = [];
let pruefbar: string[] = [];
/** abgezogenes Laufwerk bzw. Ordner ohne Rechte */
let laufwerkWeg = "";
const gesperrt = new Set<string>();
const ROOT_MISSING = "bergwork:root-missing";
/** wie Rust `Roots::check_present`: Ordner der engsten Ablage auf der Platte? */
const present = (p: string) => {
  if (laufwerkWeg && under(p, laufwerkWeg)) return false;
  const r = rootPaths.filter((x) => under(p, x)).sort((a, b) => b.length - a.length)[0];
  return !r || disk.get(r)?.kind === "folder";
};

const files: FilesApi = {
  async setRoots(roots, pruefen) {
    rootPaths = roots.map((r) => r.path);
    pruefbar = pruefen ?? [];
  },
  async scan(root, rel, maxDepth) {
    if (gesperrt.has(root)) throw new Error("Zugriff verweigert (os error 5)");
    if ((laufwerkWeg && under(root, laufwerkWeg)) || disk.get(root)?.kind !== "folder") return null;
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
      const ziel = op.op === "mkdir" ? op.path : op.op === "copy" || op.op === "move" || op.op === "restore" ? op.to : op.op === "trash" ? op.path : null;
      if (op.op === "trash") {
        applied.push(`trash ${op.path}`);
        return { ok: false, error: "im Test nicht erwartet" };
      }
      if (ziel && !present(ziel)) return { ok: false, error: ROOT_MISSING };
      if (op.op === "mkdir") {
        applied.push(`mkdir ${op.path}`);
        mkdirp(op.path);
      } else if (ziel) applied.push(`${op.op} ${ziel}`);
      return { ok: true };
    });
  },
  async write(path) {
    if (!present(path)) throw new Error(ROOT_MISSING);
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
  // wie Rust `files_folder_states`: nur eingetragene Ablagen und der angemeldete Ordner der Hauptablage
  async folderStates(paths) {
    return paths.map((p) => {
      if (![...rootPaths, ...pruefbar].includes(p)) return "unbekannt";
      if (laufwerkWeg && under(p, laufwerkWeg)) return "laufwerk";
      if (gesperrt.has(p)) return "zugriff";
      return disk.get(p)?.kind === "folder" ? "da" : "fehlt";
    });
  },
  async syncRoots() {
    return eintraege.map((e) => ({ ...e }));
  },
  // wie Rust `dir_states`: nur in einem Sync-Ordner, den der Client gerade führt
  async syncDirStates(paths) {
    return paths.map((p) => (!eintraege.some((e) => under(p, e.path)) ? 0 : [...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path, base) {
    if (base && path.startsWith(base) && ((laufwerkWeg && under(base, laufwerkWeg)) || disk.get(base)?.kind !== "folder")) throw new Error("base-missing");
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
  info: { deviceId: DEV, hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  files,
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

// ---------------------------------------------------------------- Bürostand

const { seed } = await import("../domain/seed");
const { projectRootId } = await import("../domain/files");

const EIGEN = "/stick/Bauprojekte";
const FIRMA = "/platte/Firma/Unternehmen - Dokumente";
const ROOT = projectRootId("p-sonnenhain");
const COMPANY = "root:company";

interface Buero {
  s: State;
  urlP: string;
  urlU: string;
  /** Projektordner der Hauptablage (Wurzel-ID → Pfad in der Bibliothek) */
  projekte: Map<string, string>;
}

/** Seed als Büro: Projekte und Unternehmensablage in Microsoft 365 (Graph-IDs), Hauptablage bestätigt */
function buero(): Buero {
  const s = seed();
  s.setup!.projectsStorage = { ...s.setup!.projectsStorage, itemId: "item-p" };
  const urlP = s.setup!.projectsStorage.url;
  const company = s.fileRoots.find((r) => r.id === COMPANY)!;
  const urlU = company.storage!.url;
  company.graph = { id: "item-u" };
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  const projekte = new Map<string, string>();
  for (const r of s.fileRoots) {
    if (r.kind !== "project" || r.storage?.url !== urlP || r.linked || (r.projectId && archived.has(r.projectId))) continue;
    delete r.localPaths;
    r.graph = { id: `item-${r.id}` };
    const p = s.projects.find((x) => x.id === r.projectId)!;
    p.graph = { id: p.graph?.id ?? "", extra: { ...p.graph?.extra, folderId: `item-${r.id}`, driveId: "drive-p" } };
    projekte.set(r.id, r.storage.path);
  }
  return { s, urlP, urlU, projekte };
}

const relOf = (s: State, f: FileNode): string => {
  const p = f.parentId ? s.files.find((x) => x.id === f.parentId) : undefined;
  return p ? `${relOf(s, p)}/${f.name}` : f.name;
};

/** OneDrive bringt die Bibliotheken unter diese Ordner (Ordner und Dateien wie in Microsoft 365) */
function bringe(b: Buero, mountP: string, mountU: string, nur?: string) {
  for (const [id, path] of b.projekte) {
    if (nur && id !== nur) continue;
    const base = nur ? mountP : `${mountP}/${path}`;
    mkdirp(base);
    for (const f of b.s.files) if (f.rootId === id && !f.trashedAt) (f.kind === "folder" ? mkdirp : (x: string) => (mkdirp(parent(x)), disk.set(x, { kind: "file", mtimeMs: clock })))(`${base}/${relOf(b.s, f)}`);
  }
  if (nur) return;
  mkdirp(mountU);
  for (const f of b.s.files) if (f.rootId === COMPANY && !f.trashedAt) (f.kind === "folder" ? mkdirp : (x: string) => (mkdirp(parent(x)), disk.set(x, { kind: "file", mtimeMs: clock })))(`${mountU}/${relOf(b.s, f)}`);
}

const sp = (path: string, url: string): SyncRoot => ({ kind: "sharepoint", label: path.split("/").pop()!, path, url });

// ---------------------------------------------------------------- App

async function starte(state: State, known?: string[]) {
  // laufende Nachlade-Importe des vorigen Starts erst fertig werden lassen, sonst kann der Modul-Runner sich verklemmen (#387)
  await vi.dynamicImportSettled();
  vi.resetModules();
  const store = await import("../store/store");
  const sync = await import("./filesync");
  const zustand = await import("./ablage-zustand");
  const quelle = await import("../features/ablagen/quelle");
  const modell = await import("../features/ablagen/modell");
  const { getHinweise } = await import("./hinweise");
  const { onAppLog } = await import("./applog");
  const { diffToOps } = await import("../graph/ops");
  const { archiveIncoming } = await import("../domain/mail");
  const log: string[] = [];
  onAppLog((level, text) => void log.push(`${level} ${text}`));
  zustand.setOnlineKopf(async () => null);
  const uhr = sync.zeitgeberVonHand();
  store.startReal(state);
  if (known) store.setKnown(known);
  /** Was der Abgleich mit Microsoft 365 aus Änderungen des Nutzers löschen würde (graph/sync.ts plant nur diese) */
  const geloescht: string[] = [];
  /** Änderungen, die Einträge aus dem Zustand nehmen: nur „external“ – daraus plant der Abgleich nichts (graph/sync.ts) */
  const verschwunden = new Set<string>();
  store.onStateChange((prev, next, source) => {
    if (prev.files !== next.files) {
      const da = new Set(next.files.filter((f) => !f.trashedAt).map((f) => f.id));
      if (prev.files.some((f) => !f.trashedAt && !da.has(f.id))) verschwunden.add(source);
    }
    if (source === "external" || source === "reset" || source === "remote") return;
    for (const op of diffToOps(prev, next, { onlineRoots: sync.onlineHere(next) })) if ("kind" in op && op.kind === "file.delete") geloescht.push(op.ref);
  });
  await sync.startFileSync();
  const drain = async () => {
    for (let i = 0; i < 8; i += 1) await sync.settled();
    await zustand.verdachtFertig();
    for (let i = 0; i < 4; i += 1) await sync.settled();
  };
  await sync.ablagenAngemeldet();
  await drain();
  /** Zeit vergeht (geplante Zeitgeber: Sammelzeile, Neu-Zuordnen, Nachprüfen), danach ist alles abgearbeitet */
  const weiter = async (ms: number) => {
    for (let t = 0; t < ms; t += 500) {
      uhr.vorspulen(Math.min(500, ms - t));
      await drain();
    }
  };
  await weiter(5_000);
  await sync.ablagenAngemeldet();
  await drain();
  const ablagen = () => {
    const a = quelle.ablagen(store.getState(), getHinweise(), Date.now(), true);
    return { ...a, alle: [...(a.main ? [a.main] : []), ...a.weitere, ...a.projekte] };
  };
  const zuBeheben = () => modell.zuBeheben(ablagen().alle, { lokal: true }).map((x) => ({ id: x.ablage.id, lage: x.aktionen.lage, knopf: x.aktionen.empfohlen }));
  const RULE = { enabled: true, path: "Korrespondenz/{Datum}", skipInlineImages: false };
  const ablegen = (mailId: string) =>
    store.mutate("Mailanhänge ablegen", (d) => {
      const mail = d.mails.find((m) => m.id === mailId)!;
      delete mail.archivedFolderId;
      archiveIncoming(d, mail, RULE);
    });
  /** Watcher: Ereignis an diesen Ablagen (Rust meldet Änderungen an der Wurzel) */
  const ereignis = async (...ids: string[]) => {
    for (const id of ids) await sync.rescanFolder(id, null);
    await drain();
  };
  /** lebende Einträge der obersten Ebene einer Ablage (IDs) */
  const oben = (rootId: string) =>
    store
      .getState()
      .files.filter((f) => f.rootId === rootId && !f.parentId && !f.trashedAt)
      .map((f) => f.id)
      .sort();
  return { store, sync, log, geloescht, verschwunden, weiter, drain, ablagen, zuBeheben, ablegen, ereignis, oben };
}
type App = Awaited<ReturnType<typeof starte>>;

function neu() {
  disk.clear();
  applied.length = 0;
  speicher.clear();
  eintraege = [];
  laufwerkWeg = "";
  gesperrt.clear();
}

/** Gemeinsame Erwartungen nach jedem Fall */
function sauber(app: App, fall: string) {
  expect(app.geloescht, `${fall}: nichts in Microsoft 365 gelöscht`).toEqual([]);
  expect([...app.verschwunden].filter((x) => x !== "external"), `${fall}: nichts als eigene Änderung entfernt`).toEqual([]);
  expect(applied.filter((a) => a.startsWith("trash")), `${fall}: nichts auf der Platte gelöscht`).toEqual([]);
  expect(applied.filter((a) => !a.startsWith("trash")), `${fall}: nichts angelegt oder geschrieben`).toEqual([]);
  // Protokoll: nur Kurz-IDs und Anzahlen
  for (const l of app.log.filter((x) => x.includes("[ablage]"))) expect(l, fall).not.toMatch(/platte|stick|Bauprojekte|Dokumente|Sonnenhain|Firma/);
}

/** Hauptablage selbst gewählt (außerhalb von OneDrive), Projektordner darin eingelesen */
async function mitEigenemOrdner(b: Buero) {
  neu();
  eintraege = [sp(FIRMA, b.urlU)];
  bringe(b, EIGEN, FIRMA);
  const { chooseMainFolder } = await import("./sync-scopes");
  b.s.devices = [...(b.s.devices ?? []), { id: DEV, userId: b.s.me, name: "PC-BUERO", platform: "linux", syncs: [], lastSeen: new Date(clock).toISOString() }];
  chooseMainFolder(b.s, DEV, EIGEN);
  const app = await starte(b.s);
  expect(app.sync.localRootMap().get(ROOT)).toBe(`${EIGEN}/${b.projekte.get(ROOT)}`);
  expect(app.oben(ROOT).length).toBeGreaterThan(3);
  expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "chosen", pfad: EIGEN, gewaehlt: true });
  applied.length = 0;
  return app;
}
const haupt = (app: App) => app.zuBeheben().filter((z) => z.id === "main");

describe("selbst gewählter Ordner weg (#398)", () => {
  it("Hauptablage gelöscht: „Ordner fehlt“ mit „Ordner zuordnen …“, nichts gelöscht, angelegt oder umgestellt; wieder da: erledigt", async () => {
    const b = buero();
    const app = await mitEigenemOrdner(b);
    removeDir(EIGEN);
    await app.ereignis(ROOT);
    await app.weiter(5_000);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "missing", pfad: EIGEN, gewaehlt: true });
    expect(app.ablagen().main?.lokal?.grund).toBeUndefined();
    expect(haupt(app)).toEqual([{ id: "main", lage: "ordnerFehlt", knopf: "zuordnen" }]);
    expect(app.log).toContainEqual("warn [ablage] Ordner der Hauptablage fehlt (selbst gewählt, nicht auf der Platte)");
    // Neues geht nicht auf die Platte, der Ordner entsteht nicht neu
    app.ablegen("m-1");
    await app.weiter(20 * 60_000);
    expect(app.store.getState().devices!.find((d) => d.id === DEV)!.syncs.filter((x) => x.manual)).toHaveLength(1);
    sauber(app, "gelöscht");
    bringe(b, EIGEN, FIRMA);
    await app.weiter(65_000);
    expect(haupt(app)).toEqual([]);
    expect(app.log).toContainEqual("info [ablage] Ordner der Hauptablage wieder da");
    expect(app.geloescht).toEqual([]);
  }, 60_000);

  it("Ordner gelöscht und leer neu erstellt (oder anderer Stick): leer heißt nicht „in Microsoft 365 löschen“; Inhalt zurück, IDs zurück", async () => {
    const b = buero();
    const app = await mitEigenemOrdner(b);
    const vor = app.oben(ROOT);
    removeDir(EIGEN);
    mkdirp(`${EIGEN}/${b.projekte.get(ROOT)}`);
    await app.ereignis(ROOT);
    await app.weiter(5_000);
    expect(app.oben(ROOT)).toEqual([]);
    expect([...app.verschwunden]).toEqual(["external"]);
    sauber(app, "leer");
    bringe(b, EIGEN, FIRMA);
    await app.ereignis(ROOT);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor);
  }, 60_000);

  it("Laufwerk abgezogen: „nicht verbunden“ statt gelöscht, empfohlen „Neu einlesen“; eingesteckt: dieselben Einträge", async () => {
    const b = buero();
    const app = await mitEigenemOrdner(b);
    const vor = app.oben(ROOT);
    laufwerkWeg = "/stick";
    await app.ereignis(ROOT);
    await app.weiter(5_000);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "missing", grund: "laufwerk" });
    expect(haupt(app)).toEqual([{ id: "main", lage: "ordnerFehlt", knopf: "einlesen" }]);
    expect(app.ablagen().projekte.find((a) => a.id === ROOT)?.lokal).toMatchObject({ zustand: "missing", grund: "laufwerk" });
    expect(app.log).toContainEqual("warn [ablage] Ordner der Hauptablage nicht erreichbar (selbst gewählt, Laufwerk nicht da)");
    expect(app.oben(ROOT), "Einträge bleiben im Zustand").toEqual(vor);
    sauber(app, "Laufwerk");
    laufwerkWeg = "";
    await app.weiter(65_000);
    expect(haupt(app)).toEqual([]);
    expect(app.oben(ROOT)).toEqual(vor);
  }, 60_000);

  it("kein Zugriff: eigener Grund, nichts geändert", async () => {
    const b = buero();
    const app = await mitEigenemOrdner(b);
    const vor = app.oben(ROOT);
    gesperrt.add(EIGEN);
    gesperrt.add(`${EIGEN}/${b.projekte.get(ROOT)}`);
    await app.sync.hauptablagePruefen();
    await app.ereignis(ROOT);
    await app.weiter(3_000);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "missing", grund: "zugriff" });
    expect(app.ablagen().projekte.find((a) => a.id === ROOT)?.lokal).toMatchObject({ zustand: "missing", grund: "zugriff" });
    expect(app.oben(ROOT)).toEqual(vor);
    sauber(app, "Zugriff");
  }, 60_000);

  it("selbst zugeordneter Projektordner gelöscht, App neu gestartet: nicht leer neu angelegt, „Ordner fehlt“", async () => {
    const b = buero();
    neu();
    const ordner = "/stick/Einzelprojekt";
    eintraege = [sp(FIRMA, b.urlU)];
    bringe(b, EIGEN, FIRMA);
    mkdirp("/stick");
    b.s.fileRoots.find((r) => r.id === ROOT)!.localPaths = { [DEV]: ordner };
    const app = await starte(b.s);
    await app.weiter(5_000);
    expect(applied.filter((a) => a.includes(ordner)), "nicht neu angelegt").toEqual([]);
    expect(disk.has(ordner)).toBe(false);
    expect(app.ablagen().projekte.find((a) => a.id === ROOT)?.lokal).toMatchObject({ zustand: "missing", pfad: ordner });
    expect(app.zuBeheben()).toContainEqual({ id: ROOT, lage: "ordnerFehlt", knopf: "zuordnen" });
    expect(app.geloescht).toEqual([]);
  }, 60_000);
});
