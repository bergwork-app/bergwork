// #417: Hauptablage auf einem Netzlaufwerk bzw. lokal (nicht OneDrive). #398 prüfte das nur für Microsoft 365. Fälle: Laufwerk
// beim Start weg, während der Sitzung weg, kommt leer zurück, anderer Buchstabe, Projektordner gelöscht bzw. umbenannt. Nie
// wird etwas gelöscht, still leer neu angelegt oder ein Projekt bei Kollegen als weg gemeldet. Rahmen wie
// eigener-ordner-398.test.ts, Unterordner wie Rust `list_local_dirs`. Namen erfunden.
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

const DEV = "pc-417";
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
    if (!disk.has(path)) applied.push(`mkdirp ${path}`);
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

/** Kennung je Ordner wie Rust `dir_id` (bleibt beim Umbenennen) */
const kennung = new Map<string, string>();
let zaehler = 0;
const idVon = (p: string) => kennung.get(p) ?? (kennung.set(p, `u1-${(zaehler += 1)}`), kennung.get(p)!);
/** Gruppenordner, dessen Inhalt gerade nicht lesbar ist */
let unlesbar = "";
vi.mock("./session", async (original) => ({
  ...(await original<typeof import("./session")>()),
  // wie Rust `list_local_dirs`: fehlender Ordner bzw. Laufwerk = Fehler
  nativeCommand: async (cmd: string, args: { path: string }) => {
    if (cmd !== "list_local_dirs") throw new Error(`unerwartet: ${cmd}`);
    if ((laufwerkWeg && under(args.path, laufwerkWeg)) || disk.get(args.path)?.kind !== "folder" || (unlesbar && under(args.path, unlesbar))) throw new Error(`${args.path}: nicht gefunden (os error 2)`);
    return [...disk].filter(([p, v]) => v.kind === "folder" && parent(p) === args.path).map(([p, v]) => ({ name: p.slice(p.lastIndexOf("/") + 1), mtimeMs: v.mtimeMs, fileId: idVon(p) }));
  },
}));

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

// ---------------------------------------------------------------- Bürostand

const { seed } = await import("../domain/seed");
const { projectRootId } = await import("../domain/files");

const NETZ = "/netz/Bauprojekte";
const P = "p-sonnenhain";
const ROOT = projectRootId(P);

/** `anzahl` Projekte, ihre Ordner direkt in der Hauptablage auf dem Netzlaufwerk; nichts davon in Microsoft 365 */
function buero(anzahl: number, tiefe = 0): State {
  const s = seed();
  const auf = (path: string) => ({ kind: "network" as const, site: "netz", library: "Bauprojekte", path, url: NETZ });
  s.setup!.projectsStorage = auf("");
  if (tiefe) s.setup!.projectDepth = tiefe;
  const bleiben = [P, ...s.projects.filter((p) => !p.archived && p.id !== P && s.fileRoots.some((r) => r.id === projectRootId(p.id))).map((p) => p.id)].slice(0, anzahl);
  s.projects = s.projects.filter((p) => bleiben.includes(p.id));
  for (const p of s.projects) {
    delete p.graph;
    delete p.folderOnly;
    p.createdAt = "2026-01-05T08:00:00.000Z";
  }
  s.fileRoots = s.fileRoots.filter((r) => r.kind === "project" && bleiben.includes(r.projectId!));
  for (const r of s.fileRoots) {
    const p = s.projects.find((x) => x.id === r.projectId)!;
    delete r.localPaths;
    delete r.graph;
    delete r.linked;
    r.label = p.name;
    r.storage = auf(tiefe ? `2026/${p.name}` : p.name);
  }
  const da = new Set(s.fileRoots.map((r) => r.id));
  s.files = s.files.filter((f) => da.has(f.rootId) && !f.trashedAt).map(({ graph: _g, ...f }) => (void _g, f as FileNode));
  s.devices = [];
  return s;
}
const relOf = (s: State, f: FileNode): string => {
  const p = f.parentId ? s.files.find((x) => x.id === f.parentId) : undefined;
  return p ? `${relOf(s, p)}/${f.name}` : f.name;
};
const ordner = (s: State, id = P) => `${NETZ}/${s.fileRoots.find((r) => r.id === projectRootId(id))!.storage!.path}`;
function bringe(s: State) {
  mkdirp(NETZ);
  for (const p of s.projects) mkdirp(ordner(s, p.id));
  for (const f of s.files) {
    const path = `${ordner(s, s.fileRoots.find((r) => r.id === f.rootId)!.projectId!)}/${relOf(s, f)}`;
    if (f.kind === "folder") mkdirp(path);
    else (mkdirp(parent(path)), disk.set(path, { kind: "file", mtimeMs: clock }));
  }
}
function umbenennen(von: string, nach: string) {
  for (const [k, v] of [...disk]) if (under(k, von)) {
    const ziel = `${nach}${k.slice(von.length)}`;
    disk.delete(k);
    disk.set(ziel, v);
    kennung.set(ziel, idVon(k));
    kennung.delete(k);
  }
}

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
  const { refreshLocalCandidates } = await import("../features/projects/localCandidates");
  const log: string[] = [];
  const anKollegen: string[] = [];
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
  /** Aufträge an Microsoft 365, die Kollegen erreichen (projekt.json) */
  store.onStateChange((prev, next, source) => {
    if (source === "external" || source === "reset" || source === "remote") return;
    for (const op of diffToOps(prev, next, { onlineRoots: sync.onlineHere(next) })) if ("kind" in op && /^project\./.test(op.kind)) anKollegen.push(op.kind);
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
  /** wie App.tsx: beim Start, beim Zurückkehren ins Fenster und alle zwei Minuten */
  const einlesen = async () => {
    await refreshLocalCandidates();
    await drain();
  };
  return { store, sync, log, anKollegen, einlesen, geloescht, verschwunden, weiter, drain, ablagen, zuBeheben, ereignis, oben };
}
type App = Awaited<ReturnType<typeof starte>>;

function neu() {
  disk.clear();
  applied.length = 0;
  speicher.clear();
  kennung.clear();
  eintraege = [];
  laufwerkWeg = "";
  unlesbar = "";
  gesperrt.clear();
}
const projekte = (app: App) => app.store.getState().projects.map((p) => `${p.id}${p.archived ? " archiviert" : ""}`).sort();
const stand = (app: App) => ({ projekte: projekte(app), oben: app.oben(ROOT) });

function sauber(app: App, fall: string) {
  expect(app.geloescht, `${fall}: nichts in Microsoft 365 gelöscht`).toEqual([]);
  expect([...app.verschwunden].filter((x) => x !== "external"), `${fall}: nichts als eigene Änderung entfernt`).toEqual([]);
  expect(applied, `${fall}: nichts auf der Platte gelöscht, angelegt oder geschrieben`).toEqual([]);
  expect(app.anKollegen, `${fall}: nichts an Kollegen`).toEqual([]);
}

/** App läuft, Hauptablage auf dem Netzlaufwerk eingelesen */
async function amNetz(anzahl = 5, tiefe = 0) {
  neu();
  const s = buero(anzahl, tiefe);
  bringe(s);
  const app = await starte(s);
  await app.einlesen();
  expect(app.sync.localRootMap().get(ROOT)).toBe(ordner(s));
  expect(app.oben(ROOT).length).toBeGreaterThan(2);
  applied.length = 0;
  return { app, s, vor: stand(app) };
}
/** App beenden und mit dem gespeicherten Stand neu starten */
async function neustart(app: App) {
  const store = await import("../store/store");
  void store;
  const s = structuredClone(app.store.getState());
  const known = [...app.store.getKnown()];
  app.sync.stopFileSync();
  applied.length = 0;
  const neuApp = await starte(s, known);
  await neuApp.einlesen();
  await neuApp.weiter(5_000);
  return neuApp;
}

describe("Hauptablage auf dem Netzlaufwerk (#417)", () => {
  const anzahl = 5;
  it("Laufwerk während der Sitzung weg: alles bleibt, wieder da: derselbe Stand", async () => {
    const { app, vor } = await amNetz(anzahl);
    laufwerkWeg = "/netz";
    await app.ereignis(ROOT);
    await app.einlesen();
    await app.weiter(125_000);
    expect(stand(app)).toEqual(vor);
    sauber(app, "weg");
    laufwerkWeg = "";
    await app.einlesen();
    await app.weiter(65_000);
    expect(stand(app)).toEqual(vor);
    sauber(app, "wieder da");
  }, 60_000);

  it("Laufwerk beim Start weg (auch: anderer Buchstabe), später da: derselbe Stand", async () => {
    const { app, vor } = await amNetz(anzahl);
    laufwerkWeg = "/netz";
    const b = await neustart(app);
    expect(stand(b)).toEqual(vor);
    sauber(b, "Start ohne Laufwerk");
    laufwerkWeg = "";
    await b.einlesen();
    await b.weiter(65_000);
    expect(stand(b)).toEqual(vor);
    sauber(b, "später da");
  }, 60_000);

  it("Laufwerk kommt leer zurück, auch nach einem Neustart: kein Ordnergerüst, kein Projekt weg; Inhalt zurück: derselbe Stand", async () => {
    const { app, s, vor } = await amNetz(anzahl);
    removeDir("/netz");
    mkdirp(NETZ);
    await app.ereignis(ROOT);
    await app.einlesen();
    await app.weiter(5_000);
    expect(projekte(app)).toEqual(vor.projekte);
    sauber(app, "leer in der Sitzung");
    const b = await neustart(app);
    expect(projekte(b)).toEqual(vor.projekte);
    sauber(b, "leer beim Start");
    bringe(s);
    await b.einlesen();
    await b.ereignis(ROOT);
    await b.weiter(65_000);
    expect(stand(b)).toEqual(vor);
  }, 60_000);

  it("Projektordner gelöscht, während die App zu ist: nicht leer neu angelegt", async () => {
    const { app, s } = await amNetz(anzahl);
    removeDir(ordner(s));
    const b = await neustart(app);
    sauber(b, "gelöscht");
    expect(disk.has(ordner(s))).toBe(false);
    expect(b.log).toContainEqual(expect.stringContaining("gab es schon, fehlt jetzt, nicht neu angelegt"));
    bringe(s);
    await b.einlesen();
    await b.weiter(125_000);
    await b.einlesen();
    expect(projekte(b)).toContain(P);
    expect(b.sync.ordnerFehlt(ROOT)).toBe(false);
  }, 60_000);

  it("Kollege benennt den Projektordner um, während die App zu ist: dasselbe Projekt folgt, kein leerer Ordner am alten Ort", async () => {
    const { app, s, vor } = await amNetz(anzahl);
    const alt = ordner(s);
    umbenennen(alt, `${NETZ}/Umbenannt`);
    const b = await neustart(app);
    expect(disk.has(alt), "alter Ordner nicht neu angelegt").toBe(false);
    expect(projekte(b)).toEqual(vor.projekte);
    expect(b.store.getState().projects.find((p) => p.id === P)!.name).toBe("Umbenannt");
    expect(b.sync.localRootMap().get(ROOT)).toBe(`${NETZ}/Umbenannt`);
    await b.weiter(65_000);
    expect(b.oben(ROOT).length, "Dateien am neuen Ort").toBeGreaterThan(2);
    expect(b.sync.ordnerFehlt(ROOT), "kein „Ordner fehlt“ mehr").toBe(false);
  }, 60_000);

  it("umbenannt in der Sitzung: dasselbe Projekt folgt", async () => {
    const { app, s, vor } = await amNetz(anzahl);
    const alt = ordner(s);
    umbenennen(alt, `${NETZ}/Umbenannt`);
    await app.ereignis(ROOT);
    await app.einlesen();
    await app.weiter(5_000);
    expect(disk.has(alt)).toBe(false);
    expect(projekte(app)).toEqual(vor.projekte);
  }, 60_000);

  it("Gruppenordner gerade nicht lesbar: seine Projekte bleiben aktiv", async () => {
    const { app, vor } = await amNetz(anzahl, 1);
    unlesbar = `${NETZ}/2026`;
    await app.einlesen();
    expect(projekte(app)).toEqual(vor.projekte);
    sauber(app, "Gruppe");
  }, 60_000);
});

it("Gegenprobe: neues Projekt, dessen Ordner es noch nie gab, bekommt ihn beim Start", async () => {
  neu();
  const s = buero(5);
  bringe(s);
  removeDir(ordner(s));
  s.files = s.files.filter((f) => f.rootId !== ROOT);
  const app = await starte(s);
  await app.weiter(5_000);
  expect(disk.has(ordner(s))).toBe(true);
  expect(app.geloescht).toEqual([]);
}, 60_000);
