// Dateiabgleich mit einer Platte im Speicher: Zustand → Platte, Platte → Zustand, Papierkorb, Rückgängig.

import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";
import type { FileNode } from "../domain/types";
import type { Resolution } from "../domain/files";

// ---------------------------------------------------------------- Platte im Speicher

interface Entry {
  kind: "file" | "folder";
  data?: Uint8Array;
  mtimeMs: number;
  /** OneDrive-Platzhalter simuliert: Lesen ohne `download` schlägt fehl, mit lädt „herunter“ */
  cloud?: "online";
}
const downloads: string[] = [];
/** OneDrive lädt gerade: so viele Bytes liegen schon auf der Platte (Platzhalter) */
const onDisk = new Map<string, number>();
/** Gespeicherte Downloads (Download-Ordner) */
const saved = new Map<string, Uint8Array>();

const disk = new Map<string, Entry>();
const osTrash = new Map<string, Map<string, Entry>>();
const indexOfTrash = new Map<string, { path: string; members: string[] }>();
let sentRoots: { id: string; path: string }[] = [];
/** An Rust geschickte Operationen */
const applied: DiskOp[] = [];
/** Eingelesene Ordner (Wurzelpfad|relativ) */
const scans: string[] = [];
let changeListener: ((c: { rootId: string; rel: string | null }[]) => void) | null = null;
let clock = 1_700_000_000_000;
/** Nächste Kopie/Verschiebung „abbrechen“ (wie fsops.rs: nichts am Ziel, Quelle bleibt) */
let cancelNext = false;
/** Vor dem Ausführen abwarten (#296: Kopie läuft, Rust zählt Bytes) */
let applyGate: ((ops: DiskOp[]) => Promise<void>) | null = null;
/** In einem anderen Programm offen (Pfad → Programme), wie fsops.rs nach dem Wiederholen (#173) */
const lockedPaths = new Map<string, string[]>();

/** Ohne Rechte (#235): Einlesen wirft wie Rust unter Windows „Zugriff verweigert (os error 5)“ */
const deniedPaths = new Set<string>();
/** Davon versteckte/System-Ordner: Rust prüft sie beim Einlesen des Elternordners vorab (`denied` im Eintrag) */
const systemPaths = new Set<string>();
/** Andere Plattenfehler beim Einlesen (Pfad → Text) */
const brokenPaths = new Map<string, string>();

const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
function take(p: string) {
  const out = new Map<string, Entry>();
  for (const [k, v] of [...disk]) if (under(k, p)) {
    out.set(k, v);
    disk.delete(k);
  }
  return out;
}

const files: FilesApi = {
  async setRoots(roots) {
    sentRoots = roots;
  },
  async scan(root, rel, maxDepth) {
    scans.push(`${root}|${rel ?? ""}`);
    if (disk.get(root)?.kind !== "folder") return null;
    const start = rel ? `${root}/${rel}` : root;
    if (deniedPaths.has(start)) throw new Error("Zugriff verweigert (os error 5)");
    if (brokenPaths.has(start)) throw new Error(brokenPaths.get(start));
    const out: ScanEntry[] = [];
    for (const [k, v] of disk) {
      if (k === start || !under(k, start)) continue;
      // wie fsops.rs `is_junk`: Systemdateien werden nicht gemeldet
      if (/\/desktop\.ini$/i.test(k)) continue;
      if (maxDepth !== undefined && k.slice(start.length + 1).split("/").length > maxDepth) continue;
      out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: v.data?.length ?? 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs, ...(v.cloud ? { cloud: v.cloud } : {}), ...(systemPaths.has(k) && deniedPaths.has(k) ? { hidden: true, denied: true } : {}) });
    }
    return out;
  },
  async apply(ops: DiskOp[]) {
    // #296: eine laufende Kopie anhalten (Fortschritt zählt mit, während Rust kopiert)
    if (applyGate) await applyGate(ops);
    applied.push(...ops);
    return ops.map((op): OpResult => {
      // wie fsops.rs: Ordner mit Inhalt nur bestätigt
      if (op.op === "trash" && !op.confirmed && [...disk.keys()].some((k) => k.startsWith(`${op.path}/`))) return { ok: false, error: "Ordner mit Inhalt nur nach Rückfrage" };
      // wie fsops.rs auf einem Laufwerk ohne Papierkorb (USB-Stick): endgültig nur nach „Endgültig löschen“
      if (op.op === "trash" && op.path.startsWith("/stick/")) {
        if (!(op.confirmed && op.permanent)) return { ok: false, error: "Auf diesem Laufwerk gibt es keinen Papierkorb. Nichts gelöscht." };
        take(op.path);
        return { ok: true, purged: true };
      }
      const source = op.op === "move" ? op.from : op.op === "trash" ? op.path : null;
      const lock = source ? [...lockedPaths].find(([p]) => under(p, source)) : undefined;
      if (lock) return { ok: false, error: "Zugriff verweigert (os error 5)", locked: true, ...(lock[1].length ? { lockedBy: lock[1] } : {}) };
      if ((op.op === "copy" || op.op === "move") && cancelNext) {
        cancelNext = false;
        return { ok: false, error: "bergwork:cancelled" };
      }
      if (op.op === "mkdir") mkdirp(op.path);
      else if (op.op === "copy" || op.op === "move") {
        if (disk.has(op.to)) return { ok: false, error: "existiert" };
        const moved = op.op === "move" ? take(op.from) : new Map([...disk].filter(([k]) => under(k, op.from)));
        mkdirp(parent(op.to));
        for (const [k, v] of moved) disk.set(op.to + k.slice(op.from.length), { ...v });
      } else if (op.op === "trash") {
        osTrash.set(op.id, take(op.path));
        indexOfTrash.set(op.id, { path: op.path, members: op.members });
      } else if (op.op === "restore") {
        const saved = osTrash.get(op.id)!;
        const from = indexOfTrash.get(op.id)!.path;
        mkdirp(parent(op.to));
        for (const [k, v] of saved) disk.set(op.to + k.slice(from.length), v);
        osTrash.delete(op.id);
        indexOfTrash.delete(op.id);
      } else if (op.op === "purge") {
        osTrash.delete(op.id);
        indexOfTrash.delete(op.id);
      }
      return { ok: true };
    });
  },
  async write(path, data, opts) {
    if (opts?.createNew && disk.has(path)) throw new Error("exists");
    mkdirp(parent(path));
    disk.set(path, { kind: "file", data, mtimeMs: (clock += 1000) });
    return { size: data.length, mtimeMs: clock };
  },
  async read(path, opts) {
    const e = disk.get(path)!;
    if (e.cloud && !opts?.download) throw new Error("online: Datei liegt nur in der Cloud.");
    if (e.cloud) {
      downloads.push(path);
      delete e.cloud;
    }
    return e.data!;
  },
  async trashIndex() {
    return {};
  },
  async syncRoots() {
    return [];
  },
  async mkdirp(path, base) {
    // wie Rust `files_mkdirp`: auch der Ordner selbst als Basis (selbst gewählt, #398)
    if (base && `${path}/`.startsWith(`${base}/`) && disk.get(base)?.kind !== "folder") throw new Error("base-missing");
    mkdirp(path);
  },
  async open() {},
  async reveal() {},
  async presence(path) {
    const e = disk.get(path)!;
    const size = e.data?.length ?? 0;
    return { size, onDisk: e.cloud ? (onDisk.get(path) ?? 0) : size, remote: !!e.cloud };
  },
  async saveDownload(name, data) {
    const path = `/home/t/Downloads/${saved.has(`/home/t/Downloads/${name}`) ? `(2) ${name}` : name}`;
    saved.set(path, data);
    return path;
  },
  async openDownload() {},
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
  info: { deviceId: "dev-test", hostName: "Testrechner", userName: "t", platform: "linux", version: "0", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  files,
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

/** Inhalte in Microsoft 365 (`<Laufwerk>/<Element>` → Base64), #423 */
const inMicrosoft365 = new Map<string, string>();
vi.mock("../graph/boot", async (original) => ({
  ...(await original<typeof import("../graph/boot")>()),
  graphSync: () =>
    inMicrosoft365.size
      ? { transport: { request: async ({ path }: { path: string }) => {
          const [, drive, item, inhalt] = /^\/drives\/([^/]+)\/items\/([^/?]+)(\/content)?/.exec(path) ?? [];
          const bytes = inMicrosoft365.get(`${drive}/${item}`);
          const body = bytes === undefined || inhalt ? bytes : { id: item, eTag: `e-${bytes}`, cTag: `c-${bytes}` };
          return body === undefined ? { status: 404, headers: {}, body: null } : { status: 200, headers: {}, body };
        } } }
      : null,
}));

// ---------------------------------------------------------------- Tests

const store = await import("../store/store");
const sync = await import("./filesync");
const filesDomain = await import("../domain/files");
const favorites = await import("../domain/file-favorites");
const { chooseLocalPath } = await import("../domain/workspace");
const { getBlob, putBlob } = await import("../domain/blobs");
const transfers = await import("./transfers");
const { isFinishedDownload } = await import("../domain/downloads");
const { allowDelete, deleteWithoutAsking } = await import("../domain/delete-guard");
const { adoptFolder } = await import("../domain/folder-projects");
const { t } = await import("../i18n");
await import("../i18n/hinweise");

async function drain() {
  for (let i = 0; i < 6; i += 1) await sync.settled();
}

const P = "/disk/Projekt";
let rootId = "";
const node = (name: string) => store.getState().files.find((f) => f.rootId === rootId && f.name === name && !f.trashedAt);

describe("Dateiabgleich", () => {
  beforeAll(async () => {
    store.startDemo();
    const project = store.getState().projects[0]!;
    rootId = filesDomain.projectRootId(project.id);
    // Projektordner ohne Beispieldateien, aber mit einem Ordner aus der Vorlage
    store.mutate("leeren", (d) => {
      d.files = d.files.filter((f) => f.rootId !== rootId);
      filesDomain.createFolder(d, rootId, null, "01_Eingang");
    });
    await sync.startFileSync();
    // gewählt wird im Systemdialog: der Ordner ist da (#398)
    mkdirp(P);
    store.mutate("Lokaler Ordner gewählt", (d) => chooseLocalPath(d, rootId, "dev-test", P));
    await drain();
  });

  it("trägt dieses Gerät ein und schreibt fehlende Ordner in den gewählten Projektordner", () => {
    expect(store.getState().devices?.some((d) => d.id === "dev-test" && d.platform === "linux")).toBe(true);
    expect(disk.get(P)?.kind).toBe("folder");
    expect(disk.get(`${P}/01_Eingang`)?.kind).toBe("folder");
    expect(sync.hasLocalFiles(rootId)).toBe(true);
  });

  it("Datei nicht im Ordner (Mailanhang lädt noch, OneDrive synchronisiert noch): kein Öffnen ins Leere, danach normal", async () => {
    // Rückmeldung 24.11.2026: während des Hochladens erscheint eine unverständliche Fehlermeldung – Windows „… konnte nicht
    // gefunden werden“, danach os error 1223
    const open = vi.spyOn(files, "open");
    let id = "";
    store.mutate("Anhang abgelegt", (d) => {
      const f = filesDomain.createFile(d, { rootId, parentId: null, name: "Erdgeschoss.pdf", content: { type: "text", text: "" } });
      const n = d.files.find((x) => x.id === f.id)!;
      delete n.content;
      n.sourceMailId = "m-test";
      id = n.id;
    });
    await drain();
    expect(disk.has(`${P}/Erdgeschoss.pdf`)).toBe(false);
    expect(await sync.openLocal(node("Erdgeschoss.pdf")!)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    // Inhalt kommt (graph/sync fillAttachments): Datei wird geschrieben, Öffnen geht ans Standardprogramm
    const key = await putBlob(new Blob(["%PDF-1"]));
    // wie graph/sync `localChange` (Anhänge nachgeladen)
    store.mutate("Anhänge nachgeladen", (d) => void (d.files.find((x) => x.id === id)!.content = { type: "blob", key }), { undoable: false });
    await drain();
    expect(disk.has(`${P}/Erdgeschoss.pdf`)).toBe(true);
    expect(await sync.openLocal(node("Erdgeschoss.pdf")!)).toBe(true);
    expect(open).toHaveBeenCalledWith(`${P}/Erdgeschoss.pdf`);
    open.mockRestore();
    store.mutate("aufräumen", (d) => void filesDomain.trashNodes(d, [id]));
    await drain();
  });

  it("neuere Fassung in Microsoft 365 (#198): Hinweis mit „Online öffnen“ statt still die alte; danach normal", async () => {
    // Rückmeldung 25.11.2026: die neue Fassung einer PDF kam beim anderen Gerät erst sehr spät an – der Ablage-Puls kennt die neue Fassung, der OneDrive-Client hat sie noch nicht geholt
    const { noteCloudVersion, libraryPathOf, clearCloudVersions } = await import("../domain/cloud-version");
    const ui = await import("../store/ui");
    const open = vi.spyOn(files, "open");
    const openUrl = vi.spyOn(fake, "openUrl");
    const before = store.getState().fileRoots.find((x) => x.id === rootId)!.storage;
    store.mutate("Ort in Microsoft 365", (d) => {
      const r = d.fileRoots.find((x) => x.id === rootId)!;
      r.storage = { kind: "sharepoint", site: "Projekte", library: "Dokumente", path: "Projekte/Test", url: "https://firma.sharepoint.com/sites/Projekte/Dokumente", driveId: "drv-test" };
    });
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "Lageplan.pdf", content: { type: "text", text: "%PDF alt" } }));
    await drain();
    const onDisk = disk.get(`${P}/Lageplan.pdf`)!;
    const at = libraryPathOf(store.getState(), node("Lageplan.pdf")!)!;
    expect(at).toEqual({ driveId: "drv-test", path: "Projekte/Test/Lageplan.pdf" });
    const remote = new Date(onDisk.mtimeMs + 10 * 60_000).toISOString();
    const write = vi.spyOn(files, "write");
    const ops = applied.length;
    noteCloudVersion({ ...at, itemId: "it-lageplan", modifiedAt: remote, size: 4096, by: "Florian", webUrl: "https://firma.sharepoint.com/sites/Projekte/Dokumente/Projekte/Test/Lageplan.pdf" });
    expect(await sync.openLocal(node("Lageplan.pdf")!)).toBe(true);
    expect(open, "alte Fassung nicht still geöffnet").not.toHaveBeenCalled();
    const shown = ui.getUI().toasts.at(-1)!;
    expect(shown.text).toContain("Lageplan.pdf");
    expect(shown.text).toContain("Florian");
    shown.action!.run();
    expect(openUrl).toHaveBeenCalledWith("https://firma.sharepoint.com/sites/Projekte/Dokumente/Projekte/Test/Lageplan.pdf");
    shown.second!.run();
    expect(open).toHaveBeenCalledWith(`${P}/Lageplan.pdf`);
    await drain();
    expect(write, "nie selbst in den synchronisierten Ordner schreiben").not.toHaveBeenCalled();
    expect(applied.length).toBe(ops);
    write.mockRestore();
    // der OneDrive-Client hat die neue Fassung geholt (Änderungszeit der Platte = die aus Microsoft 365): öffnet direkt
    open.mockClear();
    const toasts = ui.getUI().toasts.length;
    disk.set(`${P}/Lageplan.pdf`, { ...onDisk, mtimeMs: Date.parse(remote) });
    expect(await sync.openLocal(node("Lageplan.pdf")!)).toBe(true);
    expect(open).toHaveBeenCalledWith(`${P}/Lageplan.pdf`);
    expect(ui.getUI().toasts.length).toBe(toasts);
    // eigene, lokal neuere Fassung: kein Hinweis
    open.mockClear();
    disk.set(`${P}/Lageplan.pdf`, { ...onDisk, mtimeMs: Date.parse(remote) + 60_000 });
    expect(await sync.openLocal(node("Lageplan.pdf")!)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
    openUrl.mockRestore();
    clearCloudVersions();
    store.mutate("aufräumen", (d) => {
      void filesDomain.trashNodes(d, [node("Lageplan.pdf")!.id]);
      const r = d.fileRoots.find((x) => x.id === rootId)!;
      if (before) r.storage = before;
      else delete r.storage;
    });
    await drain();
  });

  it("abgebrochene Kopie: nichts am Ziel, Knoten verschwindet aus dem Zustand, der Abgleich kopiert nicht erneut", async () => {
    store.mutate("Quelle", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "gross.bin", content: { type: "text", text: "x".repeat(64) } }));
    await drain();
    const copies = () => applied.filter((o) => o.op === "copy").length;
    const before = copies();
    cancelNext = true;
    store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [node("gross.bin")!.id], { rootId, parentId: node("01_Eingang")!.id }, "copy"));
    await drain();
    await drain();
    expect(copies()).toBe(before + 1);
    expect(disk.has(`${P}/01_Eingang/gross.bin`)).toBe(false);
    expect(store.getState().files.filter((f) => f.rootId === rootId && f.name === "gross.bin").length).toBe(1);
    // abgebrochenes Verschieben: die Quelle bleibt auf der Platte und im Zustand an ihrem Ort
    cancelNext = true;
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [node("gross.bin")!.id], { rootId, parentId: node("01_Eingang")!.id }, "move"));
    await drain();
    await drain();
    expect(disk.has(`${P}/gross.bin`)).toBe(true);
    expect(disk.has(`${P}/01_Eingang/gross.bin`)).toBe(false);
    await vi.waitFor(() => expect(store.getState().files.find((f) => f.rootId === rootId && f.name === "gross.bin")?.parentId ?? null).toBeNull());
    store.mutate("aufräumen", (d) => void filesDomain.trashNodes(d, [node("gross.bin")!.id]));
    await drain();
  });

  it("anlegen, umbenennen, verschieben, Text speichern", async () => {
    store.mutate("Neuer Ordner", (d) => void filesDomain.createFolder(d, rootId, null, "Plan"));
    await drain();
    expect(disk.has(`${P}/Plan`)).toBe(true);
    store.mutate("Umbenennen", (d) => void filesDomain.renameNode(d, node("Plan")!.id, "Pläne"));
    await drain();
    expect(disk.has(`${P}/Plan`)).toBe(false);
    expect(disk.has(`${P}/Pläne`)).toBe(true);
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: node("Pläne")!.id, name: "notiz.txt", content: { type: "text", text: "hallo" } }));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/Pläne/notiz.txt`)!.data)).toBe("hallo");
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [node("Pläne")!.id], { rootId, parentId: node("01_Eingang")!.id }, "move"));
    await drain();
    expect(disk.has(`${P}/01_Eingang/Pläne/notiz.txt`)).toBe(true);
    store.mutate("Speichern", (d) => filesDomain.saveText(d, node("notiz.txt")!.id, "neu"));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/01_Eingang/Pläne/notiz.txt`)!.data)).toBe("neu");
  });

  it("gesperrt (#173): Meldung nennt das Programm, „Erneut versuchen“ benennt um bzw. löscht, wenn es frei ist", async () => {
    const { getHinweise } = await import("./hinweise");
    // die Meldung kommt über ein nachgeladenes Modul (hinweis-melden.ts)
    const hint = () =>
      vi.waitFor(() => {
        const h = getHinweise().find((x) => x.key === "dateien:vorgang:inUse");
        if (!h) throw new Error("kein Hinweis");
        return h;
      });
    store.mutate("Neuer Ordner", (d) => void filesDomain.createFolder(d, rootId, null, "Gesperrt"));
    await drain();
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: node("Gesperrt")!.id, name: "plan.txt", content: { type: "text", text: "x" } }));
    await drain();
    lockedPaths.set(`${P}/Gesperrt/plan.txt`, ["Adobe Acrobat"]);
    store.mutate("Umbenennen", (d) => void filesDomain.renameNode(d, node("Gesperrt")!.id, "Gesperrt neu"));
    await drain();
    expect(disk.has(`${P}/Gesperrt/plan.txt`)).toBe(true);
    let h = await hint();
    expect(h.was).toBe(t("hw.files.renameNotDone"));
    expect(h.warum).toBe(t("hw.warum.inUseBy", { app: "Adobe Acrobat" }));
    expect(h.erneut).toBeTypeOf("function");
    // noch gesperrt: wieder gemeldet, nichts umbenannt
    await h.erneut!();
    await drain();
    expect(disk.has(`${P}/Gesperrt neu`)).toBe(false);
    lockedPaths.clear();
    h = await hint();
    await h.erneut!();
    await drain();
    expect(disk.has(`${P}/Gesperrt neu/plan.txt`)).toBe(true);
    expect(node("Gesperrt neu")).toBeTruthy();
    await vi.waitFor(() => expect(getHinweise().some((x) => x.key.startsWith("dateien:vorgang:"))).toBe(false));

    // Löschen: ohne bekanntes Programm „in einem anderen Programm geöffnet“; danach in den Papierkorb der App
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "brief.txt", content: { type: "text", text: "x" } }));
    await drain();
    lockedPaths.set(`${P}/brief.txt`, []);
    const plan = node("brief.txt")!;
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [plan.id]));
    await drain();
    h = await hint();
    expect(h.was).toBe(t("hw.files.trashNotDone"));
    expect(h.warum).toBe(t("hw.warum.inUse"));
    expect(node("brief.txt")).toBeTruthy();
    lockedPaths.clear();
    await h.erneut!();
    await drain();
    expect(disk.has(`${P}/brief.txt`)).toBe(false);
    expect(store.getState().files.find((f) => f.id === plan.id)?.trashedAt).toBeTruthy();
  });

  it("neue Datei, deren Name auf der Platte schon belegt ist (Kollege, noch nicht eingelesen): nichts überschrieben, „Name (2)“", async () => {
    disk.set(`${P}/bericht.txt`, { kind: "file", data: new TextEncoder().encode("vom Kollegen"), mtimeMs: (clock += 1000) });
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "bericht.txt", content: { type: "text", text: "meins" } }));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/bericht.txt`)!.data)).toBe("vom Kollegen");
    expect(new TextDecoder().decode(disk.get(`${P}/bericht (2).txt`)!.data)).toBe("meins");
    expect(node("bericht (2).txt")).toBeDefined();
    // danach normales Speichern derselben Datei überschreibt sie selbst (keine weitere Kopie)
    store.mutate("Speichern", (d) => filesDomain.saveText(d, node("bericht (2).txt")!.id, "meins, neu"));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/bericht (2).txt`)!.data)).toBe("meins, neu");
    expect(disk.has(`${P}/bericht (3).txt`)).toBe(false);
    take(`${P}/bericht.txt`);
    take(`${P}/bericht (2).txt`);
    changeListener!([{ rootId, rel: "" }]);
    await drain();
  });

  it("nach Absturz wiederholter Automationslauf: gleiche Datei schon auf der Platte → übernommen, anderer Inhalt → „Name (2)“", async () => {
    const { markResumed } = await import("../domain/resume");
    disk.set(`${P}/protokoll.txt`, { kind: "file", data: new TextEncoder().encode("gleich"), mtimeMs: (clock += 1000) });
    disk.set(`${P}/anders.txt`, { kind: "file", data: new TextEncoder().encode("vom Kollegen"), mtimeMs: (clock += 1000) });
    store.mutate("Datei", (d) => {
      const a = filesDomain.createFile(d, { rootId, parentId: null, name: "protokoll.txt", content: { type: "text", text: "gleich" } });
      const b = filesDomain.createFile(d, { rootId, parentId: null, name: "anders.txt", content: { type: "text", text: "meins" } });
      markResumed([a.id, b.id]);
    });
    await drain();
    expect(disk.has(`${P}/protokoll (2).txt`)).toBe(false);
    expect(node("protokoll.txt")).toBeDefined();
    expect(new TextDecoder().decode(disk.get(`${P}/protokoll.txt`)!.data)).toBe("gleich");
    // anderer Inhalt unter dem Namen: nie übernommen, nie überschrieben
    expect(new TextDecoder().decode(disk.get(`${P}/anders.txt`)!.data)).toBe("vom Kollegen");
    expect(new TextDecoder().decode(disk.get(`${P}/anders (2).txt`)!.data)).toBe("meins");
    // ohne Wiederholung bleibt es beim bisherigen Weg: gleicher Inhalt → trotzdem „(2)“ (nichts still übernehmen)
    disk.set(`${P}/neu.txt`, { kind: "file", data: new TextEncoder().encode("x"), mtimeMs: (clock += 1000) });
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "neu.txt", content: { type: "text", text: "x" } }));
    await drain();
    expect(disk.has(`${P}/neu (2).txt`)).toBe(true);
    for (const name of ["protokoll.txt", "anders.txt", "anders (2).txt", "neu.txt", "neu (2).txt"]) take(`${P}/${name}`);
    changeListener!([{ rootId, rel: "" }]);
    await drain();
  });

  it("Hauptablage (Sync-Ordner) fehlt auf der Platte: Projektordner wird nicht neu angelegt", async () => {
    const { chooseMainFolder } = await import("./sync-scopes");
    const other = store.getState().projects[1]!;
    const otherRoot = filesDomain.projectRootId(other.id);
    const HAUPT = "/disk/Firma - Projekte";
    // Projektordner aus dem Ordner der Hauptablage abgeleitet, nicht selbst zugeordnet
    const verbinden = (path: string | null) => store.mutate("Hauptablage lokal", (d) => void chooseMainFolder(d, "dev-test", path));
    verbinden(HAUPT);
    await drain();
    const ordner = sync.localRootMap().get(otherRoot)!;
    expect(ordner.startsWith(`${HAUPT}/`)).toBe(true);
    expect(disk.has(ordner)).toBe(false);
    expect(disk.has(HAUPT)).toBe(false);
    // Sync wieder da: beim nächsten Verbinden angelegt
    mkdirp(HAUPT);
    verbinden(null);
    await drain();
    verbinden(HAUPT);
    await drain();
    expect(disk.get(ordner)?.kind).toBe("folder");
    verbinden(null);
    await drain();
  });

  it("selbst zugeordneter Projektordner fehlt: nie angelegt, auch wenn der Ordner darüber da ist (#398)", async () => {
    const otherRoot = filesDomain.projectRootId(store.getState().projects[1]!.id);
    mkdirp("/disk/Eigene");
    store.mutate("Zuordnen", (d) => chooseLocalPath(d, otherRoot, "dev-test", "/disk/Eigene/Zweites Projekt"));
    await drain();
    expect(disk.has("/disk/Eigene/Zweites Projekt")).toBe(false);
    store.mutate("weg", (d) => chooseLocalPath(d, otherRoot, "dev-test", null));
    await drain();
  });

  it("kopieren nutzt die Datei auf der Platte", async () => {
    store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [node("Pläne")!.id], { rootId, parentId: null }, "copy"));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/Pläne/notiz.txt`)!.data)).toBe("neu");
  });

  it("Kopie aus einer online geführten Ablage, hier nie geöffnet (#423): die Bytes kommen aus Microsoft 365, nie eine leere Datei", async () => {
    const online = store.getState().fileRoots.find((r) => r.id !== rootId && !sync.hasLocalFiles(r.id))!;
    const kopiere = async (name: string, item: string, cTag?: string) => {
      let id = "";
      store.mutate("Fremd", (d) => {
        const f = filesDomain.createFile(d, { rootId: online.id, parentId: null, name, content: { type: "text", text: "" } });
        const n = d.files.find((x) => x.id === f.id)!;
        delete n.content;
        n.graph = { id: item, extra: { driveId: "drv", ...(cTag ? { cTag } : {}) } };
        id = f.id;
      });
      store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [id], { rootId, parentId: null }, "copy"));
      await drain();
    };
    inMicrosoft365.set("drv/da", btoa("Fremder Inhalt"));
    await kopiere("Fremd 423.txt", "da");
    expect(new TextDecoder().decode(disk.get(`${P}/Fremd 423.txt`)!.data)).toBe("Fremder Inhalt");
    expect(node("Fremd 423.txt")!.kopieVon).toBeUndefined();
    // seit dem Kopieren geändert (#426): nie still der spätere Stand
    await kopiere("Neuer 426.txt", "da", "c-vorher");
    expect(disk.has(`${P}/Neuer 426.txt`)).toBe(false);
    expect(node("Neuer 426.txt")).toBeUndefined();
    await kopiere("Gleich 426.txt", "da", `c-${btoa("Fremder Inhalt")}`);
    expect(disk.has(`${P}/Gleich 426.txt`)).toBe(true);
    await kopiere("Weg 423.txt", "weg");
    expect(disk.has(`${P}/Weg 423.txt`)).toBe(false);
    expect(node("Weg 423.txt")).toBeUndefined();
    inMicrosoft365.clear();
    // nie still: die Person erfährt es
    const { ausblenden, getHinweise } = await import("./hinweise");
    const hinweise = () => getHinweise().filter((h) => h.key.startsWith("dateien:vorgang:"));
    await vi.waitFor(() => expect(hinweise()).toHaveLength(2));
    for (const h of hinweise()) ausblenden(h.id);
  });

  for (const [fall, item] of [["da", "da"], ["gelöscht", "weg"]] as const)
    it(`Kopieren mit Ersetzen auf die Platte, Original nur in Microsoft 365 und ${fall} (#426): das Ziel bleibt unberührt`, async () => {
      const online = store.getState().fileRoots.find((r) => r.id !== rootId && !sync.hasLocalFiles(r.id))!;
      const { ausblenden, getHinweise } = await import("./hinweise");
      const hinweise = () => getHinweise().filter((h) => h.key.startsWith("dateien:vorgang:"));
      for (const h of hinweise()) ausblenden(h.id);
      const name = `Ersatz ${fall}.txt`;
      let ziel = "";
      store.mutate("Ziel", (d) => void (ziel = filesDomain.createFile(d, { rootId, parentId: null, name, content: { type: "text", text: "Ziel" } }).id));
      await drain();
      let quelle = "";
      store.mutate("Fremd", (d) => {
        quelle = filesDomain.createFile(d, { rootId: online.id, parentId: null, name, content: { type: "text", text: "" } }).id;
        const n = d.files.find((x) => x.id === quelle)!;
        delete n.content;
        n.graph = { id: item, extra: { driveId: "drv" } };
      });
      inMicrosoft365.set("drv/da", btoa("Fremder Inhalt"));
      applied.length = 0;
      store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [quelle], { rootId, parentId: null }, "copy", "replace"));
      await drain();
      inMicrosoft365.clear();
      const text = (p: string) => (disk.has(`${P}/${p}`) ? new TextDecoder().decode(disk.get(`${P}/${p}`)!.data) : undefined);
      expect(text(name)).toBe("Ziel");
      expect(text(`Ersatz ${fall} (2).txt`)).toBe(fall === "da" ? "Fremder Inhalt" : undefined);
      expect(!!node(`Ersatz ${fall} (2).txt`)).toBe(fall === "da");
      expect(applied.filter((o) => o.op === "trash")).toEqual([]);
      expect(store.getState().files.find((f) => f.id === ziel)?.trashedAt).toBeUndefined();
      await vi.waitFor(() => expect(hinweise()).toHaveLength(fall === "da" ? 0 : 1));
      for (const h of hinweise()) ausblenden(h.id);
    });

  it("Ordner kopiert, dessen Inhalt hier nie geöffnet war (#423): die Kopie ist vollständig", async () => {
    disk.set(`${P}/Tief 423`, { kind: "folder", mtimeMs: (clock += 1000) });
    disk.set(`${P}/Tief 423/Innen`, { kind: "folder", mtimeMs: (clock += 1000) });
    disk.set(`${P}/Tief 423/Innen/plan.txt`, { kind: "file", data: new TextEncoder().encode("Plan"), mtimeMs: (clock += 1000) });
    changeListener!([{ rootId, rel: "" }]);
    await drain();
    const quelle = node("Tief 423")!;
    expect(store.getState().files.some((f) => f.parentId === quelle.id)).toBe(false);
    store.mutate("Ziel", (d) => void filesDomain.createFolder(d, rootId, null, "Ziel 423"));
    await drain();
    const ziel = { rootId, parentId: node("Ziel 423")!.id };
    await sync.listForTransfer([quelle.id], ziel, "copy");
    store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [quelle.id], ziel, "copy"));
    await drain();
    expect(new TextDecoder().decode(disk.get(`${P}/Ziel 423/Tief 423/Innen/plan.txt`)?.data)).toBe("Plan");
    take(`${P}/Tief 423`);
    take(`${P}/Ziel 423`);
    changeListener!([{ rootId, rel: "" }]);
    await drain();
  });

  it("Bytes für eine Kopie nach online (#423): auch eine Datei, die OneDrive hier nur online hält", async () => {
    disk.set(`${P}/Platz 423.txt`, { kind: "file", data: new TextEncoder().encode("Wolke"), mtimeMs: (clock += 1000), cloud: "online" });
    changeListener!([{ rootId, rel: "" }]);
    await drain();
    const f = node("Platz 423.txt")!;
    const key = (f.content as { key: string }).key;
    expect(await getBlob(key)).toBeUndefined();
    expect(await (await sync.ladeLokal(key))!.text()).toBe("Wolke");
    downloads.length = 0;
    take(`${P}/Platz 423.txt`);
    changeListener!([{ rootId, rel: "" }]);
    await drain();
  });

  it("in eine online geführte Ablage verschoben (#423): die Platte löscht die Quelle nicht, sie erscheint wieder", async () => {
    const online = store.getState().fileRoots.find((r) => r.id !== rootId && !sync.hasLocalFiles(r.id))!;
    store.mutate("Neu", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "Bleibt 423.txt", content: { type: "text", text: "da" } }));
    await drain();
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [node("Bleibt 423.txt")!.id], { rootId: online.id, parentId: null }, "move"));
    await drain();
    expect(disk.has(`${P}/Bleibt 423.txt`)).toBe(true);
    expect(node("Bleibt 423.txt")).toBeTruthy();
    store.mutate("aufräumen", (d) => void filesDomain.trashNodes(d, [node("Bleibt 423.txt")!.id]));
    await drain();
  });

  it("Hochgeladenes (Datei aus dem Betriebssystem gezogen) wird als echte Datei geschrieben und danach von der Platte gelesen", async () => {
    const key = await putBlob(new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: "image/png" }));
    store.mutate("Hochladen", (d) => void filesDomain.createFile(d, { rootId, parentId: null, name: "foto.png", content: { type: "blob", key }, size: 5 }));
    await drain();
    expect(disk.get(`${P}/foto.png`)?.data).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    const n = node("foto.png")!;
    expect(n.content?.type === "blob" && n.content.key.startsWith(`local:${n.id}@5-`)).toBe(true);
    disk.get(`${P}/foto.png`)!.data = new Uint8Array([9, 9]);
    const blob = await getBlob(n.content!.type === "blob" ? n.content!.key : "");
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([9, 9]));
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [n.id]));
    await drain();
  });

  it("Papierkorb, Wiederherstellen, Rückgängig", async () => {
    const id = node("01_Eingang")!.id;
    allowDelete([id]);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [id]));
    await drain();
    expect(disk.has(`${P}/01_Eingang`)).toBe(false);
    expect(osTrash.has(id)).toBe(true);
    store.mutate("Wiederherstellen", (d) => filesDomain.restoreNodes(d, [id]));
    await drain();
    expect(disk.has(`${P}/01_Eingang/Pläne/notiz.txt`)).toBe(true);
    store.undo();
    await drain();
    expect(disk.has(`${P}/01_Eingang`)).toBe(false);
    store.redo();
    await drain();
    expect(disk.has(`${P}/01_Eingang/Pläne/notiz.txt`)).toBe(true);
    expect(node("01_Eingang")!.id).toBe(id);
  });

  it("Änderungen auf der Platte kommen in den Zustand, Inhalte werden bei Bedarf gelesen", async () => {
    disk.set(`${P}/Bericht.pdf`, { kind: "file", data: new Uint8Array([37, 80, 68, 70]), mtimeMs: (clock += 1000) });
    changeListener!([{ rootId, rel: null }]);
    await drain();
    const pdf = node("Bericht.pdf")!;
    expect(pdf).toMatchObject({ kind: "file", size: 4, mime: "application/pdf" });
    expect(pdf.content?.type).toBe("blob");
    const blob = await getBlob(pdf.content!.type === "blob" ? pdf.content!.key : "");
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
    take(`${P}/Bericht.pdf`);
    take(`${P}/Pläne`);
    changeListener!([{ rootId, rel: "" }]);
    await drain();
    expect(node("Bericht.pdf")).toBeUndefined();
    expect(node("Pläne")).toBeDefined(); // die andere Kopie unter 01_Eingang
    expect(store.getState().files.filter((f) => f.rootId === rootId && f.name === "Pläne")).toHaveLength(1);
  });

  it("Rückgängig löscht nichts, was von außen kam", async () => {
    disk.set(`${P}/Extern`, { kind: "folder", mtimeMs: (clock += 1000) });
    changeListener!([{ rootId, rel: null }]);
    await drain();
    expect(node("Extern")).toBeDefined();
    store.mutate("Neuer Ordner", (d) => void filesDomain.createFolder(d, rootId, null, "Eigener"));
    await drain();
    store.undo();
    await drain();
    expect(disk.has(`${P}/Eigener`)).toBe(false);
    expect(disk.has(`${P}/Extern`)).toBe(true);
    expect(node("Extern")).toBeDefined();
  });

  it("spiegelt nur gezeigte Ordner: tiefe Ordner erst beim Öffnen", async () => {
    for (const p of ["Archiv", "Archiv/2019", "Archiv/2019/Fotos"]) disk.set(`${P}/${p}`, { kind: "folder", mtimeMs: (clock += 1000) });
    disk.set(`${P}/Archiv/2019/Fotos/a.jpg`, { kind: "file", data: new Uint8Array([1]), mtimeMs: (clock += 1000) });
    changeListener!([{ rootId, rel: "" }, { rootId, rel: "Archiv" }, { rootId, rel: "Archiv/2019" }, { rootId, rel: "Archiv/2019/Fotos" }]);
    await drain();
    expect(node("Archiv")).toBeDefined();
    expect(node("2019"), "Archiv wurde nie geöffnet").toBeUndefined();
    await sync.ensureListed(rootId, node("Archiv")!.id);
    expect(node("2019")).toBeDefined();
    expect(node("Fotos")).toBeUndefined();
    await sync.ensureListed(rootId, node("2019")!.id);
    await sync.ensureListed(rootId, node("Fotos")!.id);
    expect(node("a.jpg")?.parentId).toBe(node("Fotos")!.id);
    // jetzt gezeigt: Änderungen darin werden nachgeführt
    take(`${P}/Archiv/2019/Fotos/a.jpg`);
    changeListener!([{ rootId, rel: "Archiv/2019/Fotos" }]);
    await drain();
    expect(node("a.jpg")).toBeUndefined();
  });

  it("Suchtreffer aus dem Index samt Elternordnern in den Zustand holen", async () => {
    disk.set(`${P}/Tief`, { kind: "folder", mtimeMs: (clock += 1000) });
    disk.set(`${P}/Tief/X`, { kind: "folder", mtimeMs: (clock += 1000) });
    disk.set(`${P}/Tief/X/treffer.dwg`, { kind: "file", data: new Uint8Array([1, 2]), mtimeMs: (clock += 1000) });
    const ids = await sync.materialize(rootId, [{ rootId, rel: "Tief/X/treffer.dwg", name: "treffer.dwg", kind: "file", size: 2, mtimeMs: clock }]);
    const hit = node("treffer.dwg")!;
    expect(ids.get("Tief/X/treffer.dwg")).toBe(hit.id);
    expect(store.getState().files.find((f) => f.id === hit.parentId)?.name).toBe("X");
    expect(sync.localPathOf(hit)).toBe(`${P}/Tief/X/treffer.dwg`);
    // Ordner später geöffnet: nichts doppelt
    await sync.ensureListed(rootId, node("Tief")!.id);
    await sync.ensureListed(rootId, node("X")!.id);
    expect(store.getState().files.filter((f) => f.rootId === rootId && f.name === "treffer.dwg")).toHaveLength(1);
  });

  it("versteckter Suchtreffer bleibt versteckt (zählt nie als offener Download)", async () => {
    disk.set(`${P}/Tief/X/versteckt.pdf`, { kind: "file", data: new Uint8Array([1]), mtimeMs: (clock += 1000) });
    await sync.materialize(rootId, [{ rootId, rel: "Tief/X/versteckt.pdf", name: "versteckt.pdf", kind: "file", size: 1, mtimeMs: clock, hidden: true }]);
    expect(node("versteckt.pdf")!.hidden).toBe(true);
    expect(isFinishedDownload(node("versteckt.pdf")!)).toBe(false);
  });

  it("Nur-online-Dateien: markiert, nie gelesen, nur ausdrücklich heruntergeladen; keine Inhalte im Zustand", async () => {
    disk.set(`${P}/Plan online.pdf`, { kind: "file", data: new Uint8Array([37, 80]), mtimeMs: (clock += 1000), cloud: "online" });
    disk.set(`${P}/notiz lokal.txt`, { kind: "file", data: new TextEncoder().encode("geheim"), mtimeMs: (clock += 1000) });
    changeListener!([{ rootId, rel: "" }]);
    await drain();
    const online = node("Plan online.pdf")!;
    expect(online.cloud).toBe("online");
    expect(await getBlob(online.content!.type === "blob" ? online.content!.key : "")).toBeUndefined();
    expect(downloads).toEqual([]);
    expect(JSON.stringify(store.getState().files)).not.toContain("geheim");
    expect(node("notiz lokal.txt")!.content?.type).toBe("blob");
    const blob = await sync.downloadLocal(online);
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([37, 80]));
    expect(downloads).toEqual([`${P}/Plan online.pdf`]);
    await drain();
    expect(node("Plan online.pdf")!.cloud).toBeUndefined();
  });

  it("Nur-online-Datei herunterladen: Übertragung an der Datei mit dem Stand von OneDrive, dann fertig", async () => {
    transfers.resetTransfers();
    disk.set(`${P}/Scan gross.pdf`, { kind: "file", data: new Uint8Array(1000), mtimeMs: (clock += 1000), cloud: "online" });
    changeListener!([{ rootId, rel: "" }]);
    await drain();
    const online = node("Scan gross.pdf")!;
    onDisk.set(`${P}/Scan gross.pdf`, 400);
    const blob = await sync.downloadLocal(online);
    expect(blob?.size).toBe(1000);
    const [x] = transfers.getTransfers();
    expect(x).toMatchObject({ kind: "cloud", name: "Scan gross.pdf", nodeId: online.id, state: "done", total: 1000 });
  });

  it("Datei nur online im Programm öffnen: zeigt „OneDrive lädt“ mit Fortschritt, bis sie ganz da ist", async () => {
    vi.useFakeTimers();
    try {
      transfers.resetTransfers();
      const path = `${P}/Foto.jpg`;
      disk.set(path, { kind: "file", data: new Uint8Array(2000), mtimeMs: (clock += 1000), cloud: "online" });
      changeListener!([{ rootId, rel: "" }]);
      await vi.advanceTimersByTimeAsync(50);
      await drain();
      const online = node("Foto.jpg")!;
      onDisk.set(path, 500);
      sync.trackCloudOpen(online);
      await vi.advanceTimersByTimeAsync(200);
      expect(transfers.getTransfers()[0]).toMatchObject({ kind: "cloud", state: "running", loaded: 500, total: 2000 });
      onDisk.set(path, 1500);
      await vi.advanceTimersByTimeAsync(600);
      expect(transfers.getTransfers()[0]).toMatchObject({ loaded: 1500 });
      // OneDrive ist fertig: kein Platzhalter mehr
      delete disk.get(path)!.cloud;
      await vi.advanceTimersByTimeAsync(600);
      expect(transfers.getTransfers()[0]).toMatchObject({ state: "done", loaded: 2000 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("Gespeichertes landet im Download-Ordner und steht mit Pfad in der Übertragungsliste", async () => {
    transfers.resetTransfers();
    await sync.saveDownload(new Blob(["abc"]), "Bericht.txt");
    await sync.saveDownload(new Blob(["abcd"]), "Bericht.txt");
    const [second, first] = transfers.getTransfers();
    expect(first).toMatchObject({ kind: "download", state: "done", path: "/home/t/Downloads/Bericht.txt", name: "Bericht.txt" });
    expect(second).toMatchObject({ path: "/home/t/Downloads/(2) Bericht.txt", name: "(2) Bericht.txt", loaded: 4 });
    expect(new TextDecoder().decode(saved.get("/home/t/Downloads/Bericht.txt"))).toBe("abc");
  });

  it("Zusatz-Rollen (Downloads, Datei-Auslöser) gehen ins selbe Ort-Register wie die Ablagen", async () => {
    const off = sync.registerWatchedRoot("sys:downloads", "/home/t/Downloads");
    await sync.settled();
    expect(sentRoots).toEqual(expect.arrayContaining([{ id: rootId, path: P }, { id: "sys:downloads", path: "/home/t/Downloads" }]));
    expect(sync.hasLocalFiles("sys:downloads")).toBe(false);
    off();
    await sync.settled();
    expect(sentRoots.some((r) => r.id === "sys:downloads")).toBe(false);
    expect(sentRoots.some((r) => r.id === rootId)).toBe(true);
  });

  it("merkt sich, was auf der Platte liegt", () => {
    const live = filesDomain.childrenOf(store.getState(), rootId, null).map((f) => f.id);
    expect(sync.knownLive(rootId)).toEqual(expect.arrayContaining(live));
  });

  it("trägt das Gerät nach einem Neustart der Demo wieder ein", async () => {
    store.startDemo();
    await drain();
    expect(store.getState().devices?.some((d) => d.id === "dev-test")).toBe(true);
  });
});

// ---------------------------------------------------------------- Ein Knoten je Ort
// #235 (Rückmeldung 27.11.2026: „Dieser PC“ › Windows (C:) aufgeklappt → „Teil der App nicht gestartet: Dateiabgleich /
// Zugriff verweigert (os error 5)“. Ein geschützter Ordner ist kein Startfehler: dort „Kein Zugriff“, der Rest läuft.
describe("Dateiabgleich: Ordner ohne Zugriff (#235)", () => {
  const Z = "/disk/Zugriff";
  let zr = "";
  const node = (name: string) => store.getState().files.find((f) => f.rootId === zr && f.name === name && !f.trashedAt);
  beforeAll(async () => {
    const project = store.getState().projects[1]!;
    zr = filesDomain.projectRootId(project.id);
    store.mutate("leeren", (d) => void (d.files = d.files.filter((f) => f.rootId !== zr)));
    mkdirp(Z);
    store.mutate("Ort", (d) => chooseLocalPath(d, zr, "dev-test", Z));
    await drain();
  });
  const hints = async () => (await import("./hinweise")).getHinweise().filter((h) => h.key.startsWith("dateien:"));
  const logged = async () => (await import("./applog")).recentLog();

  it("geschützter Ordner: „Kein Zugriff“ an Ort und Stelle, kein Hinweis, übriger Abgleich läuft weiter", async () => {
    const errors = vi.spyOn(console, "error");
    for (const name of ["System Volume Information", "Gesperrt", "Offen"]) mkdirp(`${Z}/${name}`);
    disk.set(`${Z}/Offen/plan.txt`, { kind: "file", data: new TextEncoder().encode("p"), mtimeMs: (clock += 1000) });
    deniedPaths.add(`${Z}/System Volume Information`);
    systemPaths.add(`${Z}/System Volume Information`);
    deniedPaths.add(`${Z}/Gesperrt`);
    await sync.rescanFolder(zr, null);
    await drain();
    // Systemordner schon beim Einlesen des Elternordners erkannt, der gewöhnliche erst beim Öffnen
    expect(sync.folderDenied(zr, node("System Volume Information")!.id)).toBe(true);
    expect(sync.folderDenied(zr, node("Gesperrt")!.id)).toBe(false);
    expect((await sync.ensureListed(zr, node("Gesperrt")!.id)).denied).toBe(true);
    expect(sync.folderDenied(zr, node("Gesperrt")!.id)).toBe(true);
    expect((await sync.ensureListed(zr, node("System Volume Information")!.id)).denied).toBe(true);
    // daneben geht alles weiter
    await sync.ensureListed(zr, node("Offen")!.id);
    await drain();
    expect(node("plan.txt")?.parentId).toBe(node("Offen")!.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(await hints()).toEqual([]);
    expect(errors.mock.calls.filter((c) => String(c[0]).startsWith("Dateiabgleich"))).toEqual([]);
    // Protokoll: was und wo (Kurz-ID, Ebene), ohne Pfad
    const lines = (await logged()).filter((l) => l.includes("folder without access"));
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/os error 5/);
    expect(lines.join("\n")).not.toMatch(/Gesperrt|System Volume|\/disk/);
    // Rechte wieder da: beim nächsten Zeigen wieder lesbar
    deniedPaths.delete(`${Z}/Gesperrt`);
    expect((await sync.ensureListed(zr, node("Gesperrt")!.id)).denied).toBeUndefined();
    expect(sync.folderDenied(zr, node("Gesperrt")!.id)).toBe(false);
    errors.mockRestore();
  });

  it("anderer Plattenfehler beim Einlesen: Protokoll nennt Art und Schritt, Hinweis ist kein „nicht gestartet“", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    brokenPaths.set(`${Z}/Offen`, "Das Gerät ist nicht bereit. (os error 21)");
    await sync.rescanFolder(zr, node("Offen")!.id);
    await drain();
    expect(errors.mock.calls.map((c) => String(c[0]))).toContain("Dateiabgleich scan/read-folder: os error 21");
    const h = await vi.waitFor(async () => {
      const found = (await hints()).find((x) => x.key === "dateien:fehler:scan");
      if (!found) throw new Error("kein Hinweis");
      return found;
    });
    expect(h.was).toBe(t("hw.files.syncError"));
    expect((await hints()).some((x) => x.key === "dateien:abgleich")).toBe(false);
    brokenPaths.clear();
    errors.mockRestore();
  });

  it("Ablagen lassen sich nicht anmelden: erst dann „Teil der App nicht gestartet: Dateiabgleich“", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const setRoots = vi.spyOn(files, "setRoots").mockRejectedValueOnce(new Error("Zugriff verweigert (os error 5)"));
    mkdirp("/disk/Projekt-neu");
    store.mutate("Ort neu", (d) => chooseLocalPath(d, zr, "dev-test", "/disk/Projekt-neu"));
    await drain();
    expect(errors.mock.calls.map((c) => String(c[0]))).toContain("Dateiabgleich roots/set-roots: os error 5");
    const h = await vi.waitFor(async () => {
      const found = (await hints()).find((x) => x.key === "dateien:abgleich");
      if (!found) throw new Error("kein Hinweis");
      return found;
    });
    expect(h.was).toBe(t("hw.start.failed", { teil: t("hw.teil.dateien") }));
    store.mutate("Ort zurück", (d) => chooseLocalPath(d, zr, "dev-test", Z));
    await drain();
    expect(setRoots).toHaveBeenCalled();
    setRoots.mockRestore();
    errors.mockRestore();
  });
});


describe("Projektordner in der Unternehmensablage (ein Knoten je Ort)", () => {
  const A = "/disk/Ablage";
  const PP = `${A}/26-001 Neubau`;
  let pRoot = "";
  const C = () => filesDomain.COMPANY_ROOT;
  const st = () => store.getState();
  const mount = () => st().files.find((f) => f.rootId === C() && f.parentId === null && f.name === "26-001 Neubau" && !f.trashedAt);

  beforeAll(async () => {
    store.startDemo();
    await drain();
    pRoot = filesDomain.projectRootId(st().projects[0]!.id);
    mkdirp(`${PP}/01_Eingang`);
    disk.set(`${PP}/01_Eingang/plan.pdf`, { kind: "file", data: new Uint8Array([1, 2]), mtimeMs: (clock += 1000) });
    mkdirp(`${A}/Vorlagen`);
    store.mutate("Ablagen verbinden", (d) => {
      d.files = d.files.filter((f) => f.rootId !== pRoot && f.rootId !== C());
      chooseLocalPath(d, pRoot, "dev-test", PP);
      chooseLocalPath(d, C(), "dev-test", A);
    });
    await drain();
    await sync.ensureListed(C(), null);
    await drain();
  });

  it("der Projektordner im Unternehmen-Explorer zeigt die Projektknoten, einmal eingelesen", async () => {
    const m = mount();
    expect(m?.kind).toBe("folder");
    scans.length = 0;
    await sync.ensureListed(C(), m!.id);
    await drain();
    // die oberste Projektebene ist beim Verbinden schon eingelesen worden: kein zweites Lesen als Unternehmensordner
    expect(scans).toEqual([]);
    const viaCompany = filesDomain.childrenOf(st(), C(), m!.id).map((f) => f.id);
    const viaProject = filesDomain.childrenOf(st(), pRoot, null).map((f) => f.id);
    expect(viaCompany).toEqual(viaProject);
    expect(viaProject.length).toBeGreaterThan(0);
    expect(st().files.filter((f) => f.rootId === C() && f.parentId === m!.id)).toEqual([]);
    const eingang = filesDomain.childrenOf(st(), C(), m!.id).find((f) => f.name === "01_Eingang")!;
    expect(eingang.rootId).toBe(pRoot);
    await sync.ensureListed(eingang.rootId, eingang.id);
    await drain();
    expect(st().files.filter((f) => f.name === "plan.pdf" && !f.trashedAt)).toHaveLength(1);
    expect(filesDomain.folderStats(st(), m!.id)).toMatchObject({ files: 1, size: 2 });
  });

  it("Favorit, Anlegen und Ablegen über den Unternehmen-Explorer treffen den Projektknoten", async () => {
    const m = mount()!;
    const plan = st().files.find((f) => f.name === "plan.pdf" && !f.trashedAt)!;
    store.mutate("Favorit", (d) => favorites.setFavorite(d, [plan.id], true));
    expect(favorites.favoritesOf(st(), [pRoot]).map((f) => f.id)).toContain(plan.id);
    store.mutate("Neuer Ordner", (d) => void filesDomain.createFolder(d, C(), m.id, "02_Neu"));
    await drain();
    const neu = st().files.find((f) => f.name === "02_Neu")!;
    expect(neu).toMatchObject({ rootId: pRoot, parentId: null });
    expect(disk.get(`${PP}/02_Neu`)?.kind).toBe("folder");
    expect(filesDomain.resolveTarget(st(), { rootId: C(), parentId: m.id })).toEqual({ rootId: pRoot, parentId: null });
    const eingang = st().files.find((f) => f.rootId === pRoot && f.name === "01_Eingang")!;
    expect(filesDomain.resolveTarget(st(), { rootId: C(), parentId: eingang.id })).toEqual({ rootId: pRoot, parentId: eingang.id });
  });

  it("Änderungen im Projektordner werden einmal eingelesen (über das Projekt), Index-Treffer der Ablage sind Projektknoten", async () => {
    scans.length = 0;
    changeListener!([
      { rootId: C(), rel: "26-001 Neubau/01_Eingang" },
      { rootId: pRoot, rel: "01_Eingang" },
    ]);
    await drain();
    expect(scans).toEqual([`${PP}|01_Eingang`]);
    const plan = st().files.find((f) => f.name === "plan.pdf" && !f.trashedAt)!;
    const got = await sync.materialize(C(), [{ rootId: C(), rel: "26-001 Neubau/01_Eingang/plan.pdf", name: "plan.pdf", kind: "file", size: 2, mtimeMs: 1 }]);
    expect(got.get("26-001 Neubau/01_Eingang/plan.pdf")).toBe(plan.id);
  });

  it("frühere Doppel (Unternehmensknoten unterhalb des Projektordners) verschwinden", async () => {
    const m = mount()!;
    const at = new Date().toISOString();
    store.applyExternal((d) => {
      d.files.push({ id: "f-alt", rootId: C(), parentId: m.id, name: "Alt", kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: d.me });
      return true;
    });
    const off = sync.registerWatchedRoot("sys:test", "/tmp/anderswo");
    await drain();
    expect(st().files.some((f) => f.id === "f-alt")).toBe(false);
    off();
    await drain();
    expect(filesDomain.childrenOf(st(), C(), null).map((f) => f.name)).toEqual(expect.arrayContaining(["26-001 Neubau", "Vorlagen"]));
  });
});


// ---------------------------------------------------------------- Lösch-Bremse (23.11.2026)

describe("Lösch-Bremse auf der Platte", () => {
  const N = "/disk/Netz";
  const NETZ = "root:netz";
  const st = () => store.getState();
  const named = (name: string) => st().files.find((f) => f.rootId === NETZ && f.name === name);
  const trashes = () => applied.filter((o) => o.op === "trash" || o.op === "purge");

  beforeAll(async () => {
    store.startDemo();
    await drain();
    mkdirp(`${N}/26168-Proj/Plan`);
    disk.set(`${N}/26168-Proj/Plan/lageplan.pdf`, { kind: "file", data: new Uint8Array([1]), mtimeMs: (clock += 1000) });
    disk.set(`${N}/26168-Proj/notiz.txt`, { kind: "file", data: new Uint8Array([2]), mtimeMs: (clock += 1000) });
    mkdirp(`${N}/Alt/Unter`);
    disk.set(`${N}/Alt/Unter/a.txt`, { kind: "file", data: new Uint8Array([3]), mtimeMs: (clock += 1000) });
    mkdirp(`${N}/Leer`);
    mkdirp(`${N}/NurSystem`);
    disk.set(`${N}/NurSystem/desktop.ini`, { kind: "file", data: new Uint8Array([9]), mtimeMs: (clock += 1000) });
    mkdirp(`${N}/Viele`);
    for (let i = 0; i < 25; i += 1) disk.set(`${N}/Viele/f${i}.txt`, { kind: "file", data: new Uint8Array([i]), mtimeMs: (clock += 1000) });
    store.mutate("Netzablage", (d) => {
      d.fileRoots.push({ id: NETZ, kind: "personal", ownerId: d.me, label: "Netz", storage: { kind: "network", site: "", library: "", path: "", url: N } });
    });
    await drain();
    await sync.ensureListed(NETZ, null);
    await drain();
    await sync.ensureListed(NETZ, named("Viele")!.id);
    await drain();
    for (const name of ["Leer", "NurSystem"]) {
      await sync.ensureListed(NETZ, named(name)!.id);
      await drain();
    }
  });

  it("leerer, eingelesener Ordner ohne Rückfrage: unbestätigt in den Papierkorb", async () => {
    applied.length = 0;
    const leer = named("Leer")!;
    expect(deleteWithoutAsking(st(), [leer], (n) => sync.isLocalListed(n.rootId, n.id))).toBe(true);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [leer.id]));
    await drain();
    expect(trashes()).toMatchObject([{ op: "trash", id: leer.id, path: `${N}/Leer`, members: [], confirmed: false }]);
    expect(disk.has(`${N}/Leer`)).toBe(false);
  });

  it("Ordner nur mit Systemdatei (in der App leer): die Platte lehnt ab, er bleibt, danach wird gefragt", async () => {
    applied.length = 0;
    const node = named("NurSystem")!;
    const known = (n: { id: string; rootId: string }) => sync.isLocalListed(n.rootId, n.id);
    expect(deleteWithoutAsking(st(), [node], known)).toBe(true);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [node.id]));
    await drain();
    expect(trashes()).toMatchObject([{ op: "trash", id: node.id, confirmed: false }]);
    expect(disk.has(`${N}/NurSystem/desktop.ini`)).toBe(true);
    expect(named("NurSystem")!.trashedAt).toBeUndefined();
    expect(deleteWithoutAsking(st(), [named("NurSystem")!], known)).toBe(false);
  });

  it("„Als Projekt“ auf einem Ordner lässt ihn samt Inhalt auf der Platte", async () => {
    applied.length = 0;
    const folder = named("26168-Proj")!;
    store.mutate("Als Projekt", (d) => {
      d.projects.push({ ...structuredClone(d.projects[0]!), id: "p-adopt", name: "26168-Proj" });
      adoptFolder(d, "p-adopt", folder.id);
    });
    await drain();
    expect(trashes()).toEqual([]);
    expect(disk.has(`${N}/26168-Proj/Plan/lageplan.pdf`)).toBe(true);
    expect(disk.has(`${N}/26168-Proj/notiz.txt`)).toBe(true);
    expect(sentRoots).toEqual(expect.arrayContaining([{ id: filesDomain.projectRootId("p-adopt"), path: `${N}/26168-Proj` }]));
  });

  it("Ordner mit Inhalt ohne Rückfrage: geht nicht an die Platte und bleibt sichtbar", async () => {
    applied.length = 0;
    const alt = named("Alt")!;
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [alt.id]));
    await drain();
    expect(trashes()).toEqual([]);
    expect(disk.has(`${N}/Alt/Unter/a.txt`)).toBe(true);
    expect(named("Alt")!.trashedAt).toBeUndefined();
  });

  it("mehr als 20 Dateien ohne Rückfrage: keine gelöscht", async () => {
    applied.length = 0;
    const ids = st().files.filter((f) => f.rootId === NETZ && f.parentId === named("Viele")!.id).map((f) => f.id);
    expect(ids).toHaveLength(25);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, ids));
    await drain();
    expect(trashes()).toEqual([]);
    expect([...disk.keys()].filter((k) => k.startsWith(`${N}/Viele/`))).toHaveLength(25);
    expect(st().files.filter((f) => ids.includes(f.id) && f.trashedAt)).toEqual([]);
  });

  it("nach Rückfrage: Ordner samt Inhalt in den Papierkorb, als bestätigt gemeldet", async () => {
    applied.length = 0;
    const alt = named("Alt")!;
    allowDelete([alt.id]);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [alt.id]));
    await drain();
    expect(trashes()).toEqual([{ op: "trash", id: alt.id, path: `${N}/Alt`, members: expect.any(Array), confirmed: true }]);
    expect(disk.has(`${N}/Alt`)).toBe(false);
  });

  it("Rust lehnt ab (eigener Ordner, auf der Platte inzwischen nicht leer): wieder sichtbar statt im Papierkorb der App", async () => {
    store.mutate("Neuer Ordner", (d) => void filesDomain.createFolder(d, NETZ, null, "Neu"));
    await drain();
    // ein Kollege legt etwas hinein, noch nicht eingelesen
    disk.set(`${N}/Neu/vom-kollegen.txt`, { kind: "file", data: new Uint8Array([4]), mtimeMs: (clock += 1000) });
    applied.length = 0;
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [named("Neu")!.id]));
    await drain();
    expect(trashes()).toMatchObject([{ op: "trash", path: `${N}/Neu`, confirmed: false }]);
    expect(disk.has(`${N}/Neu/vom-kollegen.txt`)).toBe(true);
    expect(named("Neu")!.trashedAt).toBeUndefined();
  });

  it("einzelne Dateien ohne Rückfrage weiterhin", async () => {
    applied.length = 0;
    const f = st().files.find((x) => x.rootId === NETZ && x.name === "f0.txt")!;
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [f.id]));
    await drain();
    expect(trashes()).toMatchObject([{ op: "trash", id: f.id, confirmed: false }]);
    expect(disk.has(`${N}/Viele/f0.txt`)).toBe(false);
  });
});

// ---------------------------------------------------------------- Laufwerk ohne Papierkorb (Sicherheitsprüfung 0.1.20)

describe("USB-Stick: Löschen ohne Papierkorb", () => {
  const S = "/stick";
  const STICK = "root:stick";
  const st = () => store.getState();
  const named = (name: string) => st().files.find((f) => f.rootId === STICK && f.name === name);

  beforeAll(async () => {
    store.startDemo();
    await drain();
    mkdirp(`${S}/Pläne/Alt`);
    disk.set(`${S}/Pläne/Alt/lageplan.pdf`, { kind: "file", data: new Uint8Array([1]), mtimeMs: (clock += 1000) });
    disk.set(`${S}/notiz.txt`, { kind: "file", data: new Uint8Array([2]), mtimeMs: (clock += 1000) });
    store.mutate("Stick", (d) => {
      d.fileRoots.push({ id: STICK, kind: "personal", ownerId: d.me, label: "Stick", storage: { kind: "network", site: "", library: "", path: "", url: S } });
    });
    await drain();
    await sync.ensureListed(STICK, null);
    await drain();
  });

  it("nur „In den Papierkorb“ bestätigt: nichts gelöscht, der Eintrag bleibt sichtbar", async () => {
    applied.length = 0;
    const n = named("notiz.txt")!;
    allowDelete([n.id]);
    store.mutate("Löschen", (d) => filesDomain.trashNodes(d, [n.id]));
    await drain();
    expect(applied).toMatchObject([{ op: "trash", id: n.id, confirmed: true }]);
    expect((applied[0] as { permanent?: boolean }).permanent).toBeUndefined();
    expect(disk.has(`${S}/notiz.txt`)).toBe(true);
    expect(named("notiz.txt")!.trashedAt).toBeUndefined();
  });

  it("„Endgültig löschen“ bestätigt: Ordner samt Inhalt weg, nicht im Papierkorb der App", async () => {
    applied.length = 0;
    const folder = named("Pläne")!;
    allowDelete([folder.id], true);
    store.mutate("Endgültig gelöscht", (d) => filesDomain.trashNodes(d, [folder.id]));
    await drain();
    expect(applied).toMatchObject([{ op: "trash", id: folder.id, confirmed: true, permanent: true }]);
    expect([...disk.keys()].some((k) => k.startsWith(`${S}/Pläne`))).toBe(false);
    expect(st().files.some((f) => f.rootId === STICK && (f.id === folder.id || f.parentId === folder.id))).toBe(false);
  });
});

// ---------------------------------------------------------------- Gleichnamigen Ordner hineinziehen (Rückmeldung 26.11.2026)

describe("Ordner zusammenführen auf der Platte", () => {
  // einen Ordner mit vorhandenem Namen beim Hineinziehen zusammenführen, nicht umbenennen oder ersetzen – Weg bis auf die Platte: je Kind ein Verschieben bzw. Kopieren, danach der leere Quellordner (unbestätigt,
  // Rust prüft „leer?“). Nie im Papierkorb, nie verloren, auch wenn der Quellordner noch nie geöffnet war.
  const M = "/disk/Merge";
  const st = () => store.getState();
  let root = "";
  let n = 0;
  /** Knoten unter seinem relativen Pfad („Quelle/Fotos“) */
  const at = (rel: string) => {
    let parent: string | null = null;
    let hit: FileNode | undefined;
    for (const seg of rel.split("/")) {
      hit = st().files.find((f) => f.rootId === root && f.parentId === parent && f.name === seg && !f.trashedAt);
      if (!hit) return undefined;
      parent = hit.id;
    }
    return hit;
  };
  /** Platte unter M als relativer Pfad → Inhalt („/“ am Ende = Ordner) */
  const tree = () =>
    Object.fromEntries(
      [...disk]
        .filter(([k]) => k.startsWith(`${M}/`))
        .map(([k, v]) => [k.slice(M.length + 1) + (v.kind === "folder" ? "/" : ""), v.data ? new TextDecoder().decode(v.data) : ""] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  const put = (rel: string, text: string) => disk.set(`${M}/${rel}`, { kind: "file", data: new TextEncoder().encode(text), mtimeMs: (clock += 1000) });
  const ops = () => applied.map((o) => (o.op === "move" || o.op === "copy" ? `${o.op} ${o.from.slice(M.length + 1)} → ${o.to.slice(M.length + 1)}` : o.op === "trash" ? `trash ${o.path.slice(M.length + 1)}${o.confirmed ? " (bestätigt)" : ""}` : o.op === "mkdir" ? `mkdir ${o.path.slice(M.length + 1)}` : o.op));
  const trashed = () => [...osTrash.values()].flatMap((m) => [...m.keys()]).filter((k) => k.startsWith(`${M}/`));

  async function fresh(opts: { open?: string[] } = {}) {
    for (const k of [...disk.keys()]) if (under(k, M)) disk.delete(k);
    // Quelle/Fotos/{1.jpg, gleich.txt, Unter/u.txt}  →  Ziel/fotos/{2.jpg, gleich.txt, unter/}
    mkdirp(`${M}/Quelle/Fotos/Unter`);
    put("Quelle/Fotos/1.jpg", "eins");
    put("Quelle/Fotos/gleich.txt", "neu");
    put("Quelle/Fotos/Unter/u.txt", "u");
    mkdirp(`${M}/Ziel/fotos/unter`);
    put("Ziel/fotos/2.jpg", "zwei");
    put("Ziel/fotos/gleich.txt", "alt");
    n += 1;
    root = `root:merge-${n}`;
    store.mutate("Ablage", (d) => {
      d.fileRoots = d.fileRoots.filter((r) => !r.id.startsWith("root:merge-"));
      d.files = d.files.filter((f) => !f.rootId.startsWith("root:merge-"));
      d.fileRoots.push({ id: root, kind: "personal", ownerId: d.me, label: "Merge", storage: { kind: "network", site: "", library: "", path: "", url: M } });
    });
    await drain();
    await sync.ensureListed(root, null);
    for (const rel of opts.open ?? []) await sync.ensureListed(root, at(rel)!.id);
    await drain();
    applied.length = 0;
  }

  beforeAll(async () => {
    store.startDemo();
    await drain();
  });

  const START = {
    "Quelle/": "",
    "Quelle/Fotos/": "",
    "Quelle/Fotos/1.jpg": "eins",
    "Quelle/Fotos/Unter/": "",
    "Quelle/Fotos/Unter/u.txt": "u",
    "Quelle/Fotos/gleich.txt": "neu",
    "Ziel/": "",
    "Ziel/fotos/": "",
    "Ziel/fotos/2.jpg": "zwei",
    "Ziel/fotos/gleich.txt": "alt",
    "Ziel/fotos/unter/": "",
  };

  it("Frage 1 – ohne Einlesen (Fotos nie geöffnet): nichts geht verloren oder in den Papierkorb, alles bleibt stehen", async () => {
    await fresh({ open: ["Quelle", "Ziel"] });
    expect(at("Quelle/Fotos/1.jpg"), "Inhalt nicht eingelesen").toBeUndefined();
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Quelle/Fotos")!.id], { rootId: root, parentId: at("Ziel")!.id }, "move", "keep-both"));
    await drain();
    await drain();
    expect(tree()).toEqual(START);
    expect(trashed()).toEqual([]);
    expect(at("Quelle/Fotos")).toBeDefined();
  });

  for (const [resolution, gleich, rest] of [
    ["replace", { "Ziel/fotos/gleich.txt": "neu" }, {}],
    ["keep-both", { "Ziel/fotos/gleich.txt": "alt", "Ziel/fotos/gleich (2).txt": "neu" }, {}],
    ["skip", { "Ziel/fotos/gleich.txt": "alt" }, { "Quelle/Fotos/": "", "Quelle/Fotos/gleich.txt": "neu" }],
  ] as [Resolution, Record<string, string>, Record<string, string>][]) {
    it(`Verschieben (vorher eingelesen), gleichnamige Datei „${resolution}“: zusammengeführt, leere Quellordner weg`, async () => {
      await fresh({ open: ["Quelle", "Ziel"] });
      const target = { rootId: root, parentId: at("Ziel")!.id };
      await sync.listForTransfer([at("Quelle/Fotos")!.id], target);
      if (resolution === "replace") allowDelete(filesDomain.findConflicts(st(), [at("Quelle/Fotos")!.id], target).map((c) => c.existing.id));
      store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Quelle/Fotos")!.id], target, "move", resolution));
      await drain();
      await drain();
      expect(tree()).toEqual({
        "Quelle/": "",
        "Ziel/": "",
        "Ziel/fotos/": "",
        "Ziel/fotos/1.jpg": "eins",
        "Ziel/fotos/2.jpg": "zwei",
        "Ziel/fotos/unter/": "",
        "Ziel/fotos/unter/u.txt": "u",
        ...gleich,
        ...rest,
      });
      // im Papierkorb nur, was „Ersetzen“ ersetzt hat, und die leeren Quellordner (je einzeln, unbestätigt, tiefste zuerst)
      expect(trashed().filter((k) => /\.(txt|jpg)$/.test(k))).toEqual(resolution === "replace" ? [`${M}/Ziel/fotos/gleich.txt`] : []);
      expect(ops().filter((o) => o.startsWith("trash"))).toEqual([
        ...(resolution === "replace" ? ["trash Ziel/fotos/gleich.txt (bestätigt)"] : []),
        ...(resolution === "skip" ? ["trash Quelle/Fotos/Unter"] : ["trash Quelle/Fotos/Unter", "trash Quelle/Fotos"]),
      ]);
      expect(ops().filter((o) => o.startsWith("move")).sort()).toEqual(
        [
          "move Quelle/Fotos/1.jpg → Ziel/fotos/1.jpg",
          "move Quelle/Fotos/Unter/u.txt → Ziel/fotos/unter/u.txt",
          ...(resolution === "replace" ? ["move Quelle/Fotos/gleich.txt → Ziel/fotos/gleich.txt"] : resolution === "keep-both" ? ["move Quelle/Fotos/gleich.txt → Ziel/fotos/gleich (2).txt"] : []),
        ].sort(),
      );
      expect(at("Ziel/fotos")).toBeDefined();
      expect(!!at("Quelle/Fotos"), "Quellordner bleibt nur mit Ausgelassenem").toBe(resolution === "skip");
      // nächstes Einlesen: der Zustand zeigt dasselbe wie die Platte
      await sync.rescanFolder(root, at("Quelle")!.id);
      await drain();
      expect(!!at("Quelle/Fotos")).toBe(resolution === "skip");
      if (resolution === "skip") expect(at("Quelle/Fotos/gleich.txt")).toBeDefined();
    });
  }

  it("auf der Platte kommt vor dem Löschen etwas in den Quellordner (Kollege über OneDrive): Rust lehnt ab, er bleibt mit Inhalt", async () => {
    await fresh({ open: ["Quelle", "Ziel"] });
    const target = { rootId: root, parentId: at("Ziel")!.id };
    await sync.listForTransfer([at("Quelle/Fotos")!.id], target);
    put("Quelle/Fotos/vom-kollegen.txt", "k");
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Quelle/Fotos")!.id], target, "move", "keep-both"));
    await drain();
    await drain();
    expect(tree()["Quelle/Fotos/vom-kollegen.txt"]).toBe("k");
    expect(trashed().filter((k) => /\.(txt|jpg)$/.test(k))).toEqual([]);
    await sync.rescanFolder(root, at("Quelle")!.id);
    await sync.rescanFolder(root, at("Quelle/Fotos")!.id);
    await drain();
    expect(at("Quelle/Fotos/vom-kollegen.txt")).toBeDefined();
    expect(at("Quelle/Fotos/Unter"), "Unter war leer und ist weg").toBeUndefined();
  });

  it("Rückgängig nach dem Zusammenführen: Quellordner samt Inhalt wieder wie vorher", async () => {
    await fresh({ open: ["Quelle", "Ziel"] });
    const target = { rootId: root, parentId: at("Ziel")!.id };
    await sync.listForTransfer([at("Quelle/Fotos")!.id], target);
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Quelle/Fotos")!.id], target, "move", "keep-both"));
    await drain();
    await drain();
    expect(disk.has(`${M}/Quelle/Fotos`)).toBe(false);
    store.undo();
    await drain();
    await drain();
    expect(tree()).toEqual(START);
    expect(at("Quelle/Fotos/Unter/u.txt")).toBeDefined();
  });

  it("Kopieren: Inhalt kommt dazu (Unterordner zusammengeführt), die Quelle bleibt ganz", async () => {
    await fresh({ open: ["Quelle", "Ziel"] });
    const target = { rootId: root, parentId: at("Ziel")!.id };
    await sync.listForTransfer([at("Quelle/Fotos")!.id], target);
    store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [at("Quelle/Fotos")!.id], target, "copy", "keep-both"));
    await drain();
    await drain();
    expect(tree()).toEqual({ ...START, "Ziel/fotos/1.jpg": "eins", "Ziel/fotos/gleich (2).txt": "neu", "Ziel/fotos/unter/u.txt": "u" });
    expect(trashed()).toEqual([]);
  });
});


// ---------------------------------------------------------------- #296 Fortschritt
// Rückmeldung 03.12.2026: beim Verschieben vom Messgerät (erst lokal, dann OneDrive) war kein Fortschritt zu sehen,
// auch nicht in den Aktivitäten. Jeder Kopier- und
// Verschiebevorgang in einen Projektordner steht in den Aktivitäten (Bytes bzw. Elemente, Abschluss oder Fehler) und
// zeigt seinen Fortschritt an der Zeile.
describe("Fortschritt beim Hineinziehen, Kopieren und Verschieben (#296)", () => {
  const T = "/disk/Projekt296";
  const st = () => store.getState();
  let root = "";
  const at = (rel: string) => {
    let parent: string | null = null;
    let hit: FileNode | undefined;
    for (const seg of rel.split("/")) {
      hit = st().files.find((f) => f.rootId === root && f.parentId === parent && f.name === seg && !f.trashedAt);
      if (!hit) return undefined;
      parent = hit.id;
    }
    return hit;
  };
  const onDiskUnder = (dir: string) => [...disk.keys()].filter((k) => k.startsWith(`${T}/${dir}`)).sort();
  /** Datei wie aus dem Explorer bzw. vom Feldrechner gezogen */
  const dropped = (path: string, bytes: number, lastModified = Date.parse("2026-11-30T08:31:00Z")) => ({ path, file: new File([new Uint8Array(bytes).fill(65)], path.split("/").pop()!, { lastModified }) });
  const last = () => transfers.getTransfers()[0]!;
  /** bis der Eintrag nicht mehr läuft (Schreiben kommt nach dem Anlegen über den Abgleich) */
  async function finished() {
    // der Abgleich plant im Leerlauf: erst ausführen lassen, dann auf das Ende warten
    await drain();
    for (let i = 0; i < 50 && last()?.state === "running"; i += 1) {
      await drain();
      await new Promise((r) => setTimeout(r, 5));
    }
    return last();
  }
  let upload: typeof import("../features/files/upload");

  beforeAll(async () => {
    upload = await import("../features/files/upload");
    store.startDemo();
    await drain();
    mkdirp(`${T}/Eingang`);
    mkdirp(`${T}/Archiv`);
    root = "root:p296";
    store.mutate("Ablage", (d) => {
      d.fileRoots.push({ id: root, kind: "personal", ownerId: d.me, label: "Projekt 296", storage: { kind: "network", site: "", library: "", path: "", url: T } });
    });
    await drain();
    await sync.ensureListed(root, null);
    await drain();
  });

  it("Hineinziehen vom Feldrechner: Eintrag in den Aktivitäten, fertig erst, wenn alles im Ordner liegt; Änderungszeit bleibt", async () => {
    transfers.resetTransfers();
    const write = vi.spyOn(files, "write");
    const incoming = [dropped("DFK GK3.dxf", 1200), dropped("DFK GK3.dwl", 54), dropped("DFK GK3.dwl2", 180)];
    await upload.importIncoming(incoming, { rootId: root, parentId: at("Eingang")!.id }, "keep-both");
    const x = await finished();
    expect(x).toMatchObject({ kind: "copy", state: "done", total: 1434, loaded: 1434 });
    expect(x.name).toContain("Eingang");
    expect(onDiskUnder("Eingang/")).toEqual([`${T}/Eingang/DFK GK3.dwl`, `${T}/Eingang/DFK GK3.dwl2`, `${T}/Eingang/DFK GK3.dxf`]);
    // an jeder Zeile der eigene Anteil, am Ende ganz
    for (const n of ["DFK GK3.dxf", "DFK GK3.dwl", "DFK GK3.dwl2"]) expect(x.parts?.[at(`Eingang/${n}`)!.id]).toBe(1);
    // wie der Explorer: „Geändert“ ist die Zeit der Quelle, nicht die des Kopierens
    expect(write.mock.calls.filter(([p]) => p.startsWith(`${T}/Eingang/`)).every(([, , o]) => o?.modifiedMs === Date.parse("2026-11-30T08:31:00Z"))).toBe(true);
    write.mockRestore();
  });

  it("große Menge in Unterordnern (250 Dateien, leerer Ordner): Liste klappt auf, Bytes stimmen, Ordnerzeile zeigt den Anteil", async () => {
    transfers.resetTransfers();
    const incoming = [
      ...Array.from({ length: 250 }, (_, i) => dropped(`Messung Tag ${(i % 5) + 1}/Punkt ${String(i).padStart(3, "0")}.txt`, 100_000)),
      { path: "Messung Tag 1/Leer/", file: new File([], "") },
    ].map((x) => ({ ...x, path: `Messung/${x.path}` }));
    const seen: string[] = [];
    const off = transfers.onTransferStart((t) => seen.push(t.id));
    await upload.importIncoming(incoming, { rootId: root, parentId: at("Eingang")!.id }, "keep-both");
    off();
    const x = await finished();
    expect(seen.length).toBe(1);
    expect(x).toMatchObject({ state: "done", total: 25_000_000, loaded: 25_000_000 });
    expect(x.quiet).toBeUndefined();
    expect(onDiskUnder("Eingang/Messung/").filter((k) => k.endsWith(".txt")).length).toBe(250);
    expect(disk.get(`${T}/Eingang/Messung/Messung Tag 1/Leer`)?.kind).toBe("folder");
    expect(x.parts?.[at("Eingang/Messung")!.id]).toBe(1);
  });

  it("Abbrechen beim Schreiben: Übriges wird nicht geschrieben und verschwindet aus dem Zustand, Geschriebenes bleibt", async () => {
    transfers.resetTransfers();
    const real = files.write.bind(files);
    let writes = 0;
    const write = vi.spyOn(files, "write").mockImplementation(async (path, data, opts) => {
      const out = await real(path, data, opts);
      if (path.includes("/Abbruch/") && (writes += 1) === 2) transfers.cancelTransfer(last().id);
      return out;
    });
    const incoming = Array.from({ length: 6 }, (_, i) => dropped(`Abbruch/Datei ${i}.dxf`, 500));
    await upload.importIncoming(incoming, { rootId: root, parentId: at("Eingang")!.id }, "keep-both");
    const x = await finished();
    write.mockRestore();
    expect(x.state).toBe("canceled");
    const onDisk = onDiskUnder("Eingang/Abbruch/").filter((k) => k.endsWith(".dxf"));
    expect(onDisk.length).toBe(2);
    const inState = st().files.filter((f) => f.rootId === root && f.parentId === at("Eingang/Abbruch")?.id && !f.trashedAt).map((f) => f.name).sort();
    expect(inState).toEqual(onDisk.map((k) => k.split("/").pop()).sort());
  });

  it("Abbrechen beim Einlesen: nichts angelegt, Eintrag abgebrochen", async () => {
    transfers.resetTransfers();
    // gleich nach dem Start (die Liste trägt den Abbruch erst nach den Start-Hörern ein)
    const off = transfers.onTransferStart((t) => queueMicrotask(() => transfers.cancelTransfer(t.id)));
    const before = st().files.length;
    await upload.importIncoming([dropped("Nie/a.dxf", 10), dropped("Nie/b.dxf", 10)], { rootId: root, parentId: at("Eingang")!.id }, "keep-both");
    off();
    await drain();
    expect(last().state).toBe("canceled");
    expect(st().files.length).toBe(before);
    expect(onDiskUnder("Eingang/Nie")).toEqual([]);
  });

  it("Kopieren in der App: während Rust kopiert, zählen die Bytes mit (auch an der Zeile), danach fertig", async () => {
    transfers.resetTransfers();
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId: root, parentId: at("Archiv")!.id, name: "Punktwolke.laz", content: { type: "text", text: "x".repeat(4000) }, size: 4000 }));
    await drain();
    let copied = 0;
    files.copyProgress = async () => copied;
    let release!: () => void;
    const midway = new Promise<void>((r) => (release = r));
    applyGate = async (ops) => {
      if (!ops.some((o) => o.op === "copy")) return;
      copied += 1000;
      await new Promise((r) => setTimeout(r, 300));
      copied += 1500;
      await midway;
      copied += 1500;
    };
    try {
      store.mutate("Kopieren", (d) => void filesDomain.transferNodes(d, [at("Archiv/Punktwolke.laz")!.id], { rootId: root, parentId: at("Eingang")!.id }, "copy"));
      const copy = () => st().files.find((f) => f.rootId === root && f.parentId === at("Eingang")!.id && f.name === "Punktwolke.laz")!;
      for (let i = 0; i < 60 && !(last()?.loaded > 0); i += 1) await new Promise((r) => setTimeout(r, 20));
      const mid = last();
      expect(mid.state).toBe("running");
      expect(mid.loaded).toBeGreaterThan(0);
      expect(mid.loaded).toBeLessThan(4000);
      expect(mid.parts?.[copy().id]).toBeGreaterThan(0);
      expect(transfers.nodeTransfer(transfers.getTransfers(), copy().id)?.id).toBe(mid.id);
      release();
      const x = await finished();
      expect(x).toMatchObject({ kind: "copy", state: "done", total: 4000, loaded: 4000 });
    } finally {
      applyGate = null;
      delete files.copyProgress;
    }
  });

  it("Verschieben in einen anderen Ordner (dasselbe Laufwerk): Eintrag mit Abschluss; Umbenennen nicht", async () => {
    transfers.resetTransfers();
    store.mutate("Datei", (d) => void filesDomain.createFile(d, { rootId: root, parentId: at("Eingang")!.id, name: "Lageplan.pdf", content: { type: "text", text: "%PDF" } }));
    await drain();
    expect(transfers.getTransfers()).toEqual([]);
    store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Eingang/Lageplan.pdf")!.id], { rootId: root, parentId: at("Archiv")!.id }, "move"));
    const x = await finished();
    expect(x).toMatchObject({ kind: "move", state: "done", name: "Lageplan.pdf" });
    expect(x.quiet).toBe(true);
    expect(disk.has(`${T}/Archiv/Lageplan.pdf`)).toBe(true);
    transfers.resetTransfers();
    store.mutate("Umbenennen", (d) => void (d.files.find((f) => f.id === at("Archiv/Lageplan.pdf")!.id)!.name = "Lageplan alt.pdf"));
    await drain();
    expect(disk.has(`${T}/Archiv/Lageplan alt.pdf`)).toBe(true);
    expect(transfers.getTransfers()).toEqual([]);
  });

  it("Verschieben scheitert (Datei offen): Eintrag endet mit Fehler", async () => {
    transfers.resetTransfers();
    lockedPaths.set(`${T}/Archiv/Lageplan alt.pdf`, ["Acrobat"]);
    try {
      store.mutate("Verschieben", (d) => void filesDomain.transferNodes(d, [at("Archiv/Lageplan alt.pdf")!.id], { rootId: root, parentId: at("Eingang")!.id }, "move"));
      const x = await finished();
      expect(x.state).toBe("error");
      expect(x.error).toContain("Zugriff verweigert");
    } finally {
      lockedPaths.clear();
    }
  });
});
