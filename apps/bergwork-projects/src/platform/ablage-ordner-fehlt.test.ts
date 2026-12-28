// „Ordner der Ablage fehlt“ (Protokoll 30.11.2026, #288): zwei Hinweise nach dem Aufwachen. (1) Projektordner in
// Microsoft 365 umbenannt, OneDrive hatte die Platte schon nachgezogen, der Abgleich kannte den neuen Namen noch nicht –
// jetzt wartet die Ablage still auf den nächsten Abgleich und meldet nur, was danach noch fehlt. (2) Projekt kurz danach
// weg (gelöscht/archiviert): der Hinweis blieb für eine Ablage stehen, die es nicht mehr gibt – jetzt erledigt.
// Platte und OneDrive simuliert, Namen erfunden.
import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";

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
  async onChange(listener) {
    fsChanged = listener;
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
const { projectRootId, createFolder } = await import("../domain/files");
const { renameProject } = await import("../domain/naming");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));
// Zeitgeber des Dateiabgleichs von Hand (#348): Nachprüfungen, Sammelzeile und Umbenennen fallen erst, wenn der Test die
// Zeit vorspult – unter Last (Oracle, 8 Worker) lagen sie sonst vor oder hinter den Schritten
const uhr = sync.zeitgeberVonHand();
// zwischen zwei Tests vergeht Zeit: das Einlesen davor ist abgeschlossen (Sammelzeile, gedeckelte Einzelzeilen je Einlesen)
beforeEach(async () => {
  await drain();
  uhr.vorspulen(sync.LOCAL_SUMMARY_MS);
  await drain();
});

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}
/** wie der Takt, der alle paar Sekunden nachsieht */
async function check() {
  await drain();
  await sync.checkRenamedFolders();
  await drain();
}

const P = "p-fehlt";
const ROOT = projectRootId(P);
let mainDir = "";
const dirOf = (name: string) => `${mainDir}/${name}`;
const rename = (name: string) => store.mutate("Bezeichnung", (d) => expect(renameProject(d, P, name)).toBeNull());
const P2 = "p-fehlt-weg";
const ROOT2 = projectRootId(P2);
const hint = (root: string) => getHinweise().find((h) => h.key === `ordner:${root}`);
/** Microsoft 365 hat den Projektordner angelegt (#346: neue Ordner online zuerst), OneDrive bringt ihn auf die Platte */
async function gebracht(...list: [string, string][]) {
  for (const [root, name] of list) {
    mkdirp(dirOf(name));
    await sync.rescanFolder(root, null);
  }
  await drain();
}
/**
 * Abgleich übernommen (wie graph/map.ts: `lastSync` = Zeitpunkt des Abrufs). Jeder Abgleich mit eigenem, späterem
 * Zeitpunkt (#367): zwei Aufrufe in derselben Millisekunde ergaben sonst denselben `lastSync` – die Ablage zählt einen
 * Abgleich nur, wenn sich `lastSync` ändert, und auf einem schnellen Lauf fehlte so der zweite (4 Rote auf Oracle).
 */
let syncAt = 0;
const synced = (fn: (d: ReturnType<typeof store.getState>) => void = () => undefined) =>
  store.applyExternal((d) => {
    fn(d);
    syncAt = Math.max(syncAt + 1000, Date.now() + 1000);
    d.graph = { pending: 0, ...d.graph, lastSync: new Date(syncAt).toISOString() };
  });

describe("Ordner der Ablage fehlt (#288)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    mainDir = [MOUNT, ...s.setup!.projectsStorage.path.split("/").filter(Boolean)].join("/");
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp(mainDir);
    store.startReal(s);
    await sync.startFileSync();
    await drain();
    await sync.ablagenAngemeldet();
    uhr.vorspulen(300);
    await drain();
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P, templateId: "tpl-verm", name: "Feldweg", number: "26-071", ownerId: d.me, memberIds: [], roleContacts: {} }));
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P2, templateId: "tpl-verm", name: "Talweg", number: "26-072", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    // beide in Microsoft 365 angelegt (neue Ordner online zuerst, #346), OneDrive bringt sie auf die Platte
    store.applyExternal((d) => {
      for (const id of [P, P2]) d.projects.find((p) => p.id === id)!.graph = { id: "", extra: { folderId: `item-${id}`, driveId: "d-1" } };
    });
    await gebracht([ROOT, "Feldweg"], [ROOT2, "Talweg"]);
  });

  it("in Microsoft 365 umbenannt, OneDrive war schneller als der Abgleich: kein Hinweis, Ablage folgt dem neuen Namen", async () => {
    expect(disk.get(dirOf("Feldweg"))?.kind).toBe("folder");
    moveDir(dirOf("Feldweg"), dirOf("Feldweg Ost"));
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(hint(ROOT)).toBeUndefined();
    expect(log).toContainEqual(`info [ablage] Ablage-Ordner fehlt: ${kurz(ROOT)} – in Microsoft 365 vorhanden (umbenannt oder verschoben?), wartet auf den nächsten Abgleich`);
    // der Abgleich bringt den neuen Namen
    synced((d) => void renameProject(d, P, "Feldweg Ost"));
    await check();
    expect(sync.localRootMap().get(ROOT)).toBe(dirOf("Feldweg Ost"));
    expect(hint(ROOT)).toBeUndefined();
    expect(log.some((l) => l.startsWith(`warn [ablage] Ablage-Ordner fehlt: ${kurz(ROOT)}`))).toBe(false);
  });

  it("fehlt auch nach dem Abgleich noch: dann der Hinweis", async () => {
    disk.delete(dirOf("Talweg"));
    for (const k of [...disk.keys()]) if (k.startsWith(`${dirOf("Talweg")}/`)) disk.delete(k);
    await sync.rescanFolder(ROOT2, null);
    await drain();
    expect(hint(ROOT2)).toBeUndefined();
    synced();
    await drain();
    await drain();
    expect(hint(ROOT2)).toBeDefined();
    expect(log).toContainEqual(`warn [ablage] Ablage-Ordner fehlt: ${kurz(ROOT2)} – auch nach dem Abgleich`);
  });

  it("Projekt danach weg (gelöscht, archiviert): Hinweis erledigt", async () => {
    expect(hint(ROOT2)).toBeDefined();
    store.applyExternal((d) => {
      d.projects = d.projects.filter((p) => p.id !== P2);
      d.fileRoots = d.fileRoots.filter((r) => r.id !== ROOT2);
    });
    await drain();
    await drain();
    expect(hint(ROOT2)).toBeUndefined();
    expect(log).toContainEqual(`info [ablage] Ablage-Ordner ${kurz(ROOT2)}: Ablage gibt es nicht mehr, Hinweis erledigt`);
  });
});

describe("Ordner der Ablage fehlt: Grenze für das stille Warten (#288)", () => {
  const P3 = "p-fehlt-umbenennen";
  const P4 = "p-fehlt-offline";
  const ROOT3 = projectRootId(P3);
  const ROOT4 = projectRootId(P4);
  afterEach(() => void vi.useRealTimers());
  beforeAll(async () => {
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P3, templateId: "tpl-verm", name: "Bergweg", number: "26-073", ownerId: d.me, memberIds: [], roleContacts: {} }));
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P4, templateId: "tpl-verm", name: "Seeweg", number: "26-074", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    store.applyExternal((d) => {
      for (const id of [P3, P4]) d.projects.find((p) => p.id === id)!.graph = { id: "", extra: { folderId: `item-${id}`, driveId: "d-1" } };
    });
    await gebracht([ROOT3, "Bergweg"], [ROOT4, "Seeweg"]);
  });

  it("neuer Name kommt, OneDrive legt den Ordner aber nicht an: nach 2 Abgleichen Hinweis „Umbenennung noch nicht übernommen“", async () => {
    // beide Abgleiche in derselben Millisekunde (#367: auf einem schnellen Lauf so geschehen): gezählt wird trotzdem jeder
    const halt = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      moveDir(dirOf("Bergweg"), `${mainDir}/Irgendwo anders`);
      await sync.rescanFolder(ROOT3, null);
      await drain();
      synced((d) => void renameProject(d, P3, "Bergweg Neu"));
      await check();
      expect(hint(ROOT3)).toBeUndefined();
      synced();
      await check();
      await drain();
      expect(hint(ROOT3)?.warum).toBe("OneDrive hat die Umbenennung noch nicht übernommen");
      expect(log.some((l) => l.startsWith(`warn [ablage] Ablage-Ordner fehlt: ${kurz(ROOT3)} – Umbenennen hängt (2 Abgleiche`))).toBe(true);
    } finally {
      halt.mockRestore();
    }
  });

  it("15 min kein erfolgreicher Abgleich (Anmeldung abgelaufen): Hinweis mit diesem Grund", async () => {
    for (const k of [...disk.keys()]) if (k === dirOf("Seeweg") || k.startsWith(`${dirOf("Seeweg")}/`)) disk.delete(k);
    await sync.rescanFolder(ROOT4, null);
    await drain();
    expect(hint(ROOT4)).toBeUndefined();
    store.applyExternal((d) => void (d.graph = { pending: 0, ...d.graph, error: "HTTP 401 InvalidAuthenticationToken" }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 14 * 60_000);
    await sync.rescanFolder(ROOT4, null);
    await drain();
    expect(hint(ROOT4)).toBeUndefined();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await sync.rescanFolder(ROOT4, null);
    await drain();
    expect(hint(ROOT4)?.warum).toBe("Anmeldung abgelaufen");
    expect(log.some((l) => l.startsWith(`warn [ablage] Ablage-Ordner fehlt: ${kurz(ROOT4)} – 16 min kein erfolgreicher Abgleich (Anmeldung)`))).toBe(true);
  });

  it("OneDrive bringt den Ordner nach der Grenze doch noch: Hinweis verschwindet nach dem nächsten Abgleich von selbst", async () => {
    expect(hint(ROOT3)).toBeDefined();
    mkdirp(dirOf("Bergweg Neu"));
    synced();
    await drain();
    await drain();
    expect(hint(ROOT3)).toBeUndefined();
    expect(sync.localRootMap().get(ROOT3)).toBe(dirOf("Bergweg Neu"));
  });

  it("… oder beim nächsten Ordner-Ereignis, ohne Abgleich und ohne „Erneut versuchen“", async () => {
    expect(hint(ROOT4)).toBeDefined();
    mkdirp(dirOf("Seeweg"));
    fsChanged!([{ rootId: "irgendeine-ablage", rel: "Seeweg" }]);
    uhr.vorspulen(1700);
    await drain();
    await drain();
    expect(hint(ROOT4)).toBeUndefined();
  });
});

describe("Protokoll: Rückkehr und viele fehlende Ablage-Ordner (#327)", () => {
  const P6 = "p-fehlt-zurueck";
  const ROOT6 = projectRootId(P6);
  /** Sammelzeile: das Fenster des Einlesens läuft ab */
  const summary = async () => {
    await drain();
    uhr.vorspulen(sync.LOCAL_SUMMARY_MS);
    await drain();
  };
  const lines = (from: number) => log.slice(from);

  it("Ordner kommt nach aufgegebenem Warten („auch nach dem Abgleich“) zurück: „wieder da“ und Sammelzeile", async () => {
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P6, templateId: "tpl-verm", name: "Lindenweg", number: "26-076", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    store.applyExternal((d) => void (d.projects.find((p) => p.id === P6)!.graph = { id: "", extra: { folderId: `item-${P6}`, driveId: "d-1" } }));
    await gebracht([ROOT6, "Lindenweg"]);
    const saved = [...disk].filter(([k]) => under(k, dirOf("Lindenweg")));
    for (const [k] of saved) disk.delete(k);
    await sync.rescanFolder(ROOT6, null);
    await drain();
    synced();
    await drain();
    await drain();
    expect(log).toContainEqual(`warn [ablage] Ablage-Ordner fehlt: ${kurz(ROOT6)} – auch nach dem Abgleich`);
    await summary();
    // OneDrive bringt ihn zurück; vorher: keine Zeile (nicht mehr „wartend“)
    const n = log.length;
    for (const [k, v] of saved) disk.set(k, v);
    await sync.rescanFolder(ROOT6, null);
    await drain();
    await summary();
    expect(lines(n)).toContainEqual(`info [ablage] Ablage-Ordner ${kurz(ROOT6)} wieder da`);
    expect(lines(n).some((l) => /^info \[ablage\] lokal: \d+ vorhanden, 0 fehlen \(0 in Microsoft 365 vorhanden\), 1 wieder da$/.test(l)), lines(n).join("\n")).toBe(true);
    expect(hint(ROOT6)).toBeUndefined();
  });

  it("OneDrive hängt die Synchronisierung ab (alle Ablage-Ordner auf einmal weg): Sammelzeile, deutlicher Hinweis, Sync-Ordner geprüft – danach „wieder da“", async () => {
    const ids = [...sync.localRootMap().keys()];
    expect(ids.length).toBeGreaterThanOrEqual(5);
    const saved = [...disk].filter(([k]) => under(k, MOUNT));
    for (const [k] of saved) disk.delete(k);
    let n = log.length;
    for (const id of ids) await sync.rescanFolder(id, null);
    await drain();
    await summary();
    const gone = lines(n);
    expect(gone.some((l) => new RegExp(`^warn \\[ablage\\] lokal: 0 vorhanden, ${ids.length} fehlen \\(\\d+ in Microsoft 365 vorhanden\\), 0 wieder da, ${ids.length} neu weg`).test(l)), gone.join("\n")).toBe(true);
    expect(gone).toContainEqual(`warn [ablage] viele Ablage-Ordner gleichzeitig weg (${ids.length} von ${ids.length}) – OneDrive-Synchronisierung prüfen`);
    await drain();
    expect(log.slice(n)).toContainEqual("warn [ablage] Sync-Ordner: OneDrive führt 1 (bisher 1), 0 von 1 auf der Platte");
    // keine Pfade oder Ordnernamen im Protokoll
    expect(log.slice(n).some((l) => l.includes(MOUNT) || l.includes("Lindenweg"))).toBe(false);

    for (const [k, v] of saved) disk.set(k, v);
    n = log.length;
    for (const id of ids) await sync.rescanFolder(id, null);
    await drain();
    await summary();
    expect(lines(n).some((l) => new RegExp(`^info \\[ablage\\] lokal: ${ids.length} vorhanden, 0 fehlen \\(0 in Microsoft 365 vorhanden\\), ${ids.length} wieder da`).test(l)), lines(n).join("\n")).toBe(true);
  });
});

describe("Zeitgeber des Dateiabgleichs (0.1.63: absturz-wirkung.test.ts hing auf Oracle)", () => {
  const P5 = "p-fehlt-zeitgeber";
  const ROOT5 = projectRootId(P5);
  const fertig = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => "fertig"), new Promise((resolve) => setTimeout(() => resolve("offen"), ms))]);

  it("geplante Nachprüfung hängt nicht an der Kette: settled() schließt ab", async () => {
    store.mutate("Neues Projekt", (d) => void instantiate(d, { id: P5, templateId: "tpl-verm", name: "Talgrund", number: "26-075", ownerId: d.me, memberIds: [], roleContacts: {} }));
    await drain();
    store.applyExternal((d) => void (d.projects.find((p) => p.id === P5)!.graph = { id: "", extra: { folderId: `item-${P5}`, driveId: "d-1" } }));
    await gebracht([ROOT5, "Talgrund"]);
    for (const k of [...disk.keys()]) if (k === dirOf("Talgrund") || k.startsWith(`${dirOf("Talgrund")}/`)) disk.delete(k);
    await sync.rescanFolder(ROOT5, null);
    await drain();
    expect(log).toContainEqual(`info [ablage] Ablage-Ordner fehlt: ${kurz(ROOT5)} – in Microsoft 365 vorhanden (umbenannt oder verschoben?), wartet auf den nächsten Abgleich`);
    expect(sync.geplanteZeitgeber()).toBeGreaterThan(0);
    expect(await fertig(sync.settled(), 2000)).toBe("fertig");
  });

  it("stopFileSync räumt alle geplanten Zeitgeber ab", async () => {
    expect(sync.geplanteZeitgeber()).toBeGreaterThan(0);
    sync.stopFileSync();
    expect(sync.geplanteZeitgeber()).toBe(0);
    expect(await fertig(sync.settled(), 2000)).toBe("fertig");
  });

  it("neu geladene Fassung (Neustart, vi.resetModules) räumt die Zeitgeber der vorigen ab", async () => {
    fsChanged!([{ rootId: "irgendeine-ablage", rel: "Talgrund" }]);
    expect(sync.geplanteZeitgeber()).toBeGreaterThan(0);
    vi.resetModules();
    const neu = await import("./filesync");
    expect(neu.geplanteZeitgeber()).toBe(0);
    expect(await fertig(neu.settled(), 2000)).toBe("fertig");
  });
});
