// #355 (Rückmeldung 18.12.2026): Wegen Sync-Problemen hat die IT einen Ordner lokal ganz gelöscht und die OneDrive-Bibliothek
// unter einem etwas anderen Namen neu eingehängt. Sechs Fälle, jeweils mit Hauptablage, Unternehmensablage und
// Projektordnern, Platte und OneDrive-Client (Registry `SyncEngines\Providers\OneDrive`) simuliert wie Rust:
//   (a) gleiche Adresse, neuer MountPoint, alter Ordner gelöscht
//   (b) wie (a), vorher Hauptablage und ein Projektordner selbst gewählt („Ordner selbst wählen“, „Ordner zuordnen …“)
//   (c) neuer MountPoint „… (2)“, der alte Ordner bleibt leer stehen, der neue ist zuerst leer (OneDrive füllt ihn)
//   (d) statt Sync jetzt eine Verknüpfung in „Eigene Dateien“
//   (e) Bereich geändert: nur ein Projektordner synchronisiert statt der ganzen Bibliothek
//   (f) App läuft während des Umhängens (Eintrag weg, dann neu) bzw. startet erst danach
// Je Fall: kein Löschen nach Microsoft 365 (weder über Graph noch über die Platte, die OneDrive hochlädt), nichts am
// alten Ort, keine doppelten Ordner, dieselben Einträge mit denselben IDs, die Zuordnung folgt schnell (ohne den
// 10-min-Takt) bzw. der Überblick zeigt genau eine Zeile mit einem Knopf; das Protokoll erkennt den Fall ohne Pfade.
// Namen erfunden.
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
/** Inhalt leeren, der Ordner selbst bleibt stehen */
const leeren = (dir: string) => {
  for (const k of [...disk.keys()]) if (k !== dir && under(k, dir)) disk.delete(k);
};

/** Registry des OneDrive-Clients */
let eintraege: SyncRoot[] = [];
let rootPaths: string[] = [];
const ROOT_MISSING = "bergwork:root-missing";
/** wie Rust `Roots::check_present`: Ordner der engsten Ablage auf der Platte? */
const present = (p: string) => {
  const r = rootPaths.filter((x) => under(p, x)).sort((a, b) => b.length - a.length)[0];
  return !r || disk.get(r)?.kind === "folder";
};

const files: FilesApi = {
  async setRoots(roots) {
    rootPaths = roots.map((r) => r.path);
  },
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
  async syncRoots() {
    return eintraege.map((e) => ({ ...e }));
  },
  // wie Rust `dir_states`: nur in einem Sync-Ordner, den der Client gerade führt
  async syncDirStates(paths) {
    return paths.map((p) => (!eintraege.some((e) => under(p, e.path)) ? 0 : [...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path, base) {
    if (base && path.startsWith(base) && disk.get(base)?.kind !== "folder") throw new Error("base-missing");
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

const OWN = "/platte/OneDrive - Firma";
const ALT_P = "/platte/Firma/Projekte - Dokumente";
const ALT_U = "/platte/Firma/Unternehmen - Dokumente";
const OWN_URL = "https://firma-my.sharepoint.com/personal/m_firma_de/Documents";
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
const own = (): SyncRoot => ({ kind: "onedrive", label: "OneDrive - Firma", path: OWN, url: OWN_URL });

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
  store.onStateChange((prev, next, source) => {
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
  return { store, sync, log, geloescht, weiter, drain, ablagen, zuBeheben, ablegen, ereignis, oben };
}
type App = Awaited<ReturnType<typeof starte>>;

function neu() {
  disk.clear();
  applied.length = 0;
  speicher.clear();
  eintraege = [];
}

/** Gemeinsame Erwartungen nach jedem Fall */
function sauber(app: App, alt: string[], fall: string) {
  expect(app.geloescht, `${fall}: nichts in Microsoft 365 gelöscht`).toEqual([]);
  expect(applied.filter((a) => a.startsWith("trash")), `${fall}: nichts auf der Platte gelöscht`).toEqual([]);
  expect(applied.filter((a) => alt.some((x) => a.includes(x))), `${fall}: nichts am alten Ort`).toEqual([]);
  // Protokoll: nur Kurz-IDs und Anzahlen
  for (const l of app.log.filter((x) => x.includes("[ablage]"))) expect(l, fall).not.toMatch(/platte|Dokumente|Sonnenhain|Firma|OneDrive - /);
}

/** Start am alten Ort: alles synchronisiert, eingelesen, IDs gemerkt */
async function vorher(b: Buero) {
  neu();
  eintraege = [sp(ALT_P, b.urlP), sp(ALT_U, b.urlU)];
  bringe(b, ALT_P, ALT_U);
  const app = await starte(b.s);
  expect(app.sync.localRootMap().get(ROOT)).toBe(`${ALT_P}/${b.projekte.get(ROOT)}`);
  expect(app.sync.localRootMap().get(COMPANY)).toBe(ALT_U);
  const vor = { projekt: app.oben(ROOT), firma: app.oben(COMPANY) };
  expect(vor.projekt.length).toBeGreaterThan(3);
  expect(vor.firma.length).toBeGreaterThan(1);
  // was der Seed sonst schon zu beheben hat (andere Bibliotheken), bleibt außen vor
  const basis = app.zuBeheben();
  expect(basis.filter((z) => z.id === "main" || z.id === ROOT || z.id === COMPANY)).toEqual([]);
  return { app, vor, basis };
}

describe("OneDrive neu eingehängt (#355)", () => {
  it("(a) gleiche Adresse, neuer Ordner, alter gelöscht: Zuordnung folgt in Sekunden, nichts gelöscht, keine doppelten Ordner", async () => {
    const b = buero();
    const { app, vor, basis } = await vorher(b);
    const NEU_P = "/platte/Firma neu/Projekte - Dokumente";
    const NEU_U = "/platte/Firma neu/Unternehmen - Dokumente";
    // IT: alter Ordner weg, die Bibliotheken neu eingehängt, OneDrive bringt sie
    removeDir("/platte/Firma");
    eintraege = [sp(NEU_P, b.urlP), sp(NEU_U, b.urlU)];
    bringe(b, NEU_P, NEU_U);
    applied.length = 0;
    // Wächter meldet die gelöschte Ablage; kein 10-min-Takt
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(5_000);
    expect(app.sync.localRootMap().get(ROOT), "folgt ohne Takt").toBe(`${NEU_P}/${b.projekte.get(ROOT)}`);
    expect(app.sync.localRootMap().get(COMPANY)).toBe(NEU_U);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    // dieselben Einträge mit denselben IDs, nichts angelegt (OneDrive hat alles gebracht)
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    expect(app.oben(COMPANY)).toEqual(vor.firma);
    expect(applied.filter((a) => /^(mkdir|mkdirp|write|copy)/.test(a)), "keine doppelten Ordner").toEqual([]);
    // Überblick: alles in Ordnung, Hauptablage automatisch am neuen Ort
    expect(app.zuBeheben()).toEqual(basis);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "synced", pfad: NEU_P });
    expect(app.ablagen().main?.lokal?.gewaehlt).toBeUndefined();
    // Protokoll erkennt den Fall
    expect(app.log).toContainEqual(expect.stringMatching(/^warn \[ablage\] Sync-Einträge geändert: \+2 −2, 2 umgehängt \(gleiche Adresse, anderer Ordner, Hauptablage\)/));
    expect(app.log).toContainEqual(expect.stringMatching(/^info \[ablage\] Sync-Einträge sofort gelesen \((Ordner fehlt|Ordner leer|Hauptablage fehlt)\): geändert, Zuordnung folgt/));
    sauber(app, ["/platte/Firma/"], "a");
  }, 60_000);

  it("(a) zwischen Löschen und neuem Eintrag: Anhänge gehen online, der Überblick zeigt die Hauptablage als fehlend mit einem Knopf", async () => {
    const b = buero();
    const { app } = await vorher(b);
    removeDir("/platte/Firma");
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(5_000);
    applied.length = 0;
    app.ablegen("m-1");
    await app.weiter(2_000);
    expect(applied.filter((a) => a.includes("/platte/Firma/")), "nichts am alten Ort").toEqual([]);
    const neu = app.store.getState().files.filter((f) => f.rootId === ROOT && f.onlineAbgelegt);
    expect(neu.length).toBeGreaterThan(0);
    const main = app.ablagen().main!;
    expect(main.lokal).toMatchObject({ zustand: "missing", pfad: ALT_P });
    const zeilen = app.zuBeheben().filter((z) => z.id === "main");
    expect(zeilen).toEqual([{ id: "main", lage: "ordnerFehlt", knopf: "zuordnen" }]);
    expect(app.log).toContainEqual("warn [ablage] Ordner der Hauptablage fehlt (Sync-Eintrag besteht, Ordner nicht auf der Platte)");
    sauber(app, ["/platte/Firma/"], "a-zwischen");
  }, 60_000);

  it("(b) Hauptablage und Projektordner vorher selbst gewählt: die Wahl folgt dem neuen Sync-Eintrag", async () => {
    const b = buero();
    const { chooseMainFolder } = await import("./sync-scopes");
    const { app, vor, basis } = await vorher(b);
    app.store.applyExternal((d) => {
      chooseMainFolder(d, DEV, ALT_P);
      d.fileRoots.find((r) => r.id === ROOT)!.localPaths = { [DEV]: `${ALT_P}/${b.projekte.get(ROOT)}` };
    });
    await app.weiter(3_000);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "synced", pfad: ALT_P, gewaehlt: true });
    const NEU_P = "/platte/Firma neu/Projekte - Dokumente";
    const NEU_U = "/platte/Firma neu/Unternehmen - Dokumente";
    removeDir("/platte/Firma");
    eintraege = [sp(NEU_P, b.urlP), sp(NEU_U, b.urlU)];
    bringe(b, NEU_P, NEU_U);
    applied.length = 0;
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(6_000);
    const device = app.store.getState().devices!.find((d) => d.id === DEV)!;
    expect(device.syncs.filter((x) => x.manual), "eigene Wahl am alten Ort aufgehoben").toEqual([]);
    expect(app.store.getState().fileRoots.find((r) => r.id === ROOT)!.localPaths?.[DEV]).toBeUndefined();
    expect(app.sync.localRootMap().get(ROOT)).toBe(`${NEU_P}/${b.projekte.get(ROOT)}`);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    expect(app.zuBeheben()).toEqual(basis);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "synced", pfad: NEU_P });
    expect(app.log).toContainEqual(expect.stringMatching(/^warn \[ablage\] Zuordnung folgt OneDrive: selbst gewählter Ordner lag im früheren Sync-Ordner, jetzt aus dem Sync-Eintrag \(Hauptablage ja, 1 Ablagen: /));
    expect(applied.filter((a) => /^(mkdir|mkdirp|write|copy)/.test(a))).toEqual([]);
    sauber(app, ["/platte/Firma/"], "b");
  }, 60_000);

  // #396: Einträge, die in der laufenden Sitzung kurz nacheinander wechseln. Bis 0.1.100 schob jede Änderung an
  // Einrichtung, Ablagen oder Geräten das Neu-Zuordnen hinaus; der mittlere Ort wurde nie gemerkt, die Wahl darin blieb hängen
  for (const [fall, zwischen, ende] of [
    ["andere Änderungen dazwischen", 1_500, "/platte/Ende"],
    ["zweiter Wechsel vor dem Neu-Zuordnen", 0, "/platte/Ende"],
    ["gleich wieder am ersten Ort", 0, "/platte/Firma"],
  ] as const) {
    it(`(b) zweimal umgehängt, Wahl im mittleren Ordner, ${fall}: die Wahl folgt`, async () => {
      const b = buero();
      const { chooseMainFolder } = await import("./sync-scopes");
      const { app } = await vorher(b);
      const umhaengen = async (ordner: string) => {
        eintraege = [sp(`${ordner}/Projekte - Dokumente`, b.urlP), sp(`${ordner}/Unternehmen - Dokumente`, b.urlU)];
        bringe(b, eintraege[0]!.path, eintraege[1]!.path);
        await app.sync.recheckSyncEntries();
        await app.drain();
      };
      await umhaengen("/platte/Mitte");
      if (zwischen) {
        // z. B. Übernahme der Anhang-Regel kurz nach dem Start (features/automations/engine.ts)
        await app.weiter(zwischen);
        app.store.mutate("Einrichtung", (d) => void (d.setup = { ...d.setup! }));
        await app.weiter(1_000);
      }
      app.store.applyExternal((d) => void chooseMainFolder(d, DEV, "/platte/Mitte/Projekte - Dokumente"));
      await app.weiter(500);
      await umhaengen(ende);
      await app.weiter(6_000);
      const device = app.store.getState().devices!.find((d) => d.id === DEV)!;
      expect(device.syncs.filter((x) => x.manual), "eigene Wahl am mittleren Ort aufgehoben").toEqual([]);
      expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "synced", pfad: `${ende}/Projekte - Dokumente` });
      expect(app.log).toContainEqual(expect.stringMatching(/^warn \[ablage\] Zuordnung folgt OneDrive: .*\(Hauptablage ja/));
    }, 60_000);
  }

  it("(c) „… (2)“, alter Ordner bleibt leer stehen, neuer erst leer: nichts in den alten, Zuordnung folgt, sobald OneDrive füllt", async () => {
    const b = buero();
    const { app, vor, basis } = await vorher(b);
    const NEU_P = `${ALT_P} (2)`;
    const NEU_U = `${ALT_U} (2)`;
    // alte Ordner leer (OneDrive hat die Verbindung gelöst), neue Einträge, neue Ordner noch leer
    leeren(ALT_P);
    leeren(ALT_U);
    eintraege = [sp(NEU_P, b.urlP), sp(NEU_U, b.urlU)];
    mkdirp(NEU_P);
    mkdirp(NEU_U);
    applied.length = 0;
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(5_000);
    // Neues in der Unternehmensablage geht nicht in den alten, leeren Ordner
    const { createFile } = await import("../domain/files");
    app.store.mutate("Neue Datei", (d) => void createFile(d, { rootId: COMPANY, parentId: null, name: "Notiz.txt", content: { type: "text", text: "x" } }));
    await app.weiter(2_000);
    expect(applied.filter((a) => a.includes(`${ALT_U}/`))).toEqual([]);
    // OneDrive füllt die neuen Ordner; der nächste Blick (Ordner-Ereignis bzw. Nachprüfen) ordnet zu
    bringe(b, NEU_P, NEU_U);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(65_000);
    expect(app.sync.localRootMap().get(ROOT), "folgt in den „(2)“-Ordner").toBe(`${NEU_P}/${b.projekte.get(ROOT)}`);
    expect(app.sync.localRootMap().get(COMPANY)).toBe(NEU_U);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    expect(app.zuBeheben()).toEqual(basis);
    expect(applied.filter((a) => /^(mkdir|mkdirp)/.test(a))).toEqual([]);
    expect([...disk.keys()].filter((k) => under(k, ALT_P) && k !== ALT_P), "alter Ordner bleibt leer").toEqual([]);
    sauber(app, [`${ALT_P}/`, `${ALT_U}/`], "c");
  }, 60_000);

  it("(d) Verknüpfung statt Sync: Zuordnung folgt, der Überblick zeigt „Nur als Verknüpfung“ mit „In OneDrive synchronisieren“", async () => {
    const b = buero();
    const { app, vor } = await vorher(b);
    const LINK_P = `${OWN}/Projekte - Dokumente`;
    const LINK_U = `${OWN}/Unternehmen - Dokumente`;
    removeDir("/platte/Firma");
    eintraege = [own(), sp(LINK_P, b.urlP), sp(LINK_U, b.urlU)];
    bringe(b, LINK_P, LINK_U);
    applied.length = 0;
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(5_000);
    expect(app.sync.localRootMap().get(ROOT)).toBe(`${LINK_P}/${b.projekte.get(ROOT)}`);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "shortcut", pfad: LINK_P });
    const zeilen = app.zuBeheben();
    expect(zeilen.filter((z) => z.id === "main")).toEqual([{ id: "main", lage: "verknuepft", knopf: "sync" }]);
    expect(app.log).toContainEqual(expect.stringMatching(/Sync-Einträge geändert: \+3 −2, 2 umgehängt .*Hauptablage nicht mehr als Sync eingetragen: Verknüpfung/));
    sauber(app, ["/platte/Firma/"], "d");
  }, 60_000);

  it("(e) Bereich geändert, nur ein Projektordner synchronisiert: Hauptablage „fehlt“ mit „In OneDrive synchronisieren“, der eine Ordner folgt", async () => {
    const b = buero();
    const { app, vor } = await vorher(b);
    const NUR = `/platte/Firma neu/Projekte - ${b.projekte.get(ROOT)}`;
    removeDir(ALT_P);
    eintraege = [sp(NUR, b.urlP), sp(ALT_U, b.urlU)];
    bringe(b, NUR, ALT_U, ROOT);
    applied.length = 0;
    await app.ereignis(ROOT);
    await app.weiter(5_000);
    expect(app.sync.localRootMap().get(ROOT)).toBe(NUR);
    await app.ereignis(ROOT);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    // die übrigen Projektordner online, keiner leer angelegt
    expect(applied.filter((a) => /^(mkdir|mkdirp)/.test(a))).toEqual([]);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "notSynced", pfad: ALT_P });
    expect(app.zuBeheben().filter((z) => z.id === "main")).toEqual([{ id: "main", lage: "ordnerFehlt", knopf: "sync" }]);
    sauber(app, [`${ALT_P}/`], "e");
  }, 60_000);

  it("(f) App läuft, Eintrag erst weg, dann neu und leer, dann gefüllt: nichts gelöscht, nichts angelegt, Zuordnung folgt", async () => {
    const b = buero();
    const { app, vor, basis } = await vorher(b);
    const NEU_P = "/platte/Firma neu/Projekte - Dokumente";
    const NEU_U = "/platte/Firma neu/Unternehmen - Dokumente";
    removeDir("/platte/Firma");
    eintraege = [];
    applied.length = 0;
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(65_000);
    expect(app.oben(ROOT), "Einträge bleiben im Zustand, solange der Ordner fehlt").toEqual(vor.projekt);
    eintraege = [sp(NEU_P, b.urlP), sp(NEU_U, b.urlU)];
    mkdirp(NEU_P);
    mkdirp(NEU_U);
    await app.weiter(65_000);
    bringe(b, NEU_P, NEU_U);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(65_000);
    expect(app.sync.localRootMap().get(ROOT)).toBe(`${NEU_P}/${b.projekte.get(ROOT)}`);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(vor.projekt);
    expect(app.oben(COMPANY)).toEqual(vor.firma);
    expect(applied.filter((a) => /^(mkdir|mkdirp|write|copy)/.test(a))).toEqual([]);
    expect(app.zuBeheben()).toEqual(basis);
    sauber(app, ["/platte/Firma/"], "f-läuft");
  }, 90_000);

  it("(f) App startet erst nach dem Umhängen (vorher selbst gewählt): gleich am neuen Ort, dieselben IDs, nichts angelegt", async () => {
    const b = buero();
    const { chooseMainFolder } = await import("./sync-scopes");
    const erst = await vorher(b);
    erst.app.store.applyExternal((d) => void chooseMainFolder(d, DEV, ALT_P));
    await erst.app.weiter(3_000);
    const stand = erst.app.store.getState();
    const known = [...erst.app.store.getKnown()];
    erst.app.sync.stopFileSync();
    // App zu; IT hängt um; App startet
    const NEU_P = "/platte/Firma neu/Projekte - Dokumente";
    const NEU_U = "/platte/Firma neu/Unternehmen - Dokumente";
    removeDir("/platte/Firma");
    eintraege = [sp(NEU_P, b.urlP), sp(NEU_U, b.urlU)];
    bringe(b, NEU_P, NEU_U);
    applied.length = 0;
    const app = await starte(stand, known);
    expect(app.sync.localRootMap().get(ROOT)).toBe(`${NEU_P}/${b.projekte.get(ROOT)}`);
    expect(app.sync.localRootMap().get(COMPANY)).toBe(NEU_U);
    await app.ereignis(ROOT, COMPANY);
    await app.weiter(3_000);
    expect(app.oben(ROOT)).toEqual(erst.vor.projekt);
    expect(app.oben(COMPANY)).toEqual(erst.vor.firma);
    expect(applied.filter((a) => /^(mkdir|mkdirp|write|copy)/.test(a))).toEqual([]);
    expect(app.zuBeheben()).toEqual(erst.basis);
    expect(app.ablagen().main?.lokal).toMatchObject({ zustand: "synced", pfad: NEU_P });
    sauber(app, ["/platte/Firma/"], "f-start");
  }, 60_000);
});
