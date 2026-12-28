// #407 auf der Platte: Zuordnen legt die Anhänge in den lokalen Projektordner. Der Nutzer speichert eine davon gleich in
// Excel & Co., der Dateiabgleich hat das noch nicht eingelesen, dann Strg Z bzw. „Lauf rückgängig“: unmittelbar vor dem
// Papierkorb wird die Platte verglichen – die geänderte Datei (und ihr Ordner) bleibt, die übrigen gehen. Store,
// Automation und Dateiabgleich echt, Platte simuliert. Namen erfunden.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number; size: number }>();
const papierkorb: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000), size: 0 });
}
const LOKAL = "/platte/projekte/Neubau Sonnenhain";

const files: FilesApi = {
  async setRoots() {},
  async scan(root, rel, maxDepth) {
    if (disk.get(root)?.kind !== "folder") return null;
    const start = rel ? `${root}/${rel}` : root;
    const out: ScanEntry[] = [];
    for (const [k, v] of disk) {
      if (k === start || !under(k, start)) continue;
      if (maxDepth !== undefined && k.slice(start.length + 1).split("/").length > maxDepth) continue;
      out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: v.size, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
    }
    return out;
  },
  async apply(ops: DiskOp[]) {
    return ops.map((op): OpResult => {
      if (op.op === "mkdir") mkdirp(op.path);
      else if (op.op === "trash") {
        papierkorb.push(op.path);
        for (const k of [...disk.keys()]) if (under(k, op.path)) disk.delete(k);
      }
      return { ok: true };
    });
  },
  async write(path, data) {
    mkdirp(parent(path));
    disk.set(path, { kind: "file", mtimeMs: (clock += 1000), size: data.length });
    return { size: data.length, mtimeMs: clock };
  },
  async read() {
    return new Uint8Array();
  },
  async trashIndex() {
    return {};
  },
  async syncRoots(): Promise<SyncRoot[]> {
    return [];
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
  info: { deviceId: "pc-407p", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { projectRootId } = await import("../domain/files");
const engine = await import("../features/automations/engine");
const { assignConversation } = await import("../domain/mail");
const { onAppLog } = await import("./applog");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));
const uhr = sync.zeitgeberVonHand();

const P = "p-sonnenhain";
const ROOT = projectRootId(P);

async function ruhig() {
  for (let i = 0; i < 6; i += 1) {
    for (let k = 0; k < 8; k += 1) await sync.settled();
    uhr.vorspulen(500);
  }
}
async function zuordnen(conversationId: string) {
  const off = store.onStateChange(engine.__test.onChange);
  try {
    store.mutate("Zuordnen", (d) => assignConversation(d, conversationId, P));
    for (let i = 0; i < 30; i += 1) await new Promise((r) => setTimeout(r, 10));
    await engine.drainQueue();
  } finally {
    off();
  }
}
let n = 0;
/** neue Mail mit zwei Anhängen (Inhalt da) in einer eigenen, nicht zugeordneten Unterhaltung */
function neueMail() {
  n += 1;
  const id = `m-platte-${n}`;
  store.mutate("Mail", (d) => {
    const vorlage = d.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared)!;
    d.mails.push({
      ...structuredClone(vorlage),
      id,
      conversationId: `c-platte-${n}`,
      subject: `Fliesenmuster ${n}`,
      archivedFolderId: undefined,
      attachments: [
        { id: `${id}-a`, name: `Angebot-${n}.pdf`, mime: "application/pdf", size: 9, content: { type: "text", text: `Angebot-${n}` } },
        { id: `${id}-b`, name: `Muster-${n}.txt`, mime: "text/plain", size: 7, content: { type: "text", text: `Muster${n}` } },
      ],
    } as never);
  }, { undoable: false });
  return store.getState().mails.find((m) => m.id === id)!;
}
const abgelegt = (mailId: string) => store.getState().files.filter((f) => f.sourceMailId === mailId && !f.trashedAt);
const aufPlatte = (name: string) => [...disk.keys()].filter((k) => k.endsWith(`/${name}`));
/** in Excel gespeichert: Platte neuer, der Dateiabgleich hat es noch nicht eingelesen */
function gespeichert(name: string) {
  const k = aufPlatte(name)[0]!;
  const e = disk.get(k)!;
  disk.set(k, { ...e, mtimeMs: e.mtimeMs + 5 * 60_000, size: e.size + 100 });
}

describe("Rückgängig eines Ablegens auf der Platte (#407)", () => {
  beforeAll(async () => {
    store.startDemo();
    // Projektordner lokal (kein OneDrive)
    engine.__test.reset();
    expect(await engine.adoptLegacyRules()).toBe(true);
    for (const x of ["", "/01_Eingang", "/02_Ausgang"]) mkdirp(LOKAL + x);
    store.mutate("Lokaler Ordner", (d) => void (d.fileRoots.find((r) => r.id === ROOT)!.localPaths = { "pc-407p": LOKAL }), { undoable: false });
    await sync.startFileSync();
    await ruhig();
    expect(sync.localRootMap().get(ROOT)).toBe(LOKAL);
  }, 120_000);

  it("Strg Z: eben in Excel gespeicherte, noch nicht eingelesene Datei bleibt auf der Platte, die andere geht", async () => {
    const mail = neueMail();
    await zuordnen(mail.conversationId);
    await ruhig();
    expect(aufPlatte(`Angebot-${n}.pdf`), log.join("\n")).toHaveLength(1);
    expect(aufPlatte(`Muster-${n}.txt`)).toHaveLength(1);
    gespeichert(`Angebot-${n}.pdf`);
    papierkorb.length = 0;
    log.length = 0;
    store.undo();
    expect(store.getState().conversations[mail.conversationId]).toBeFalsy();
    await ruhig();
    expect(aufPlatte(`Angebot-${n}.pdf`), `${papierkorb.join("\n")}\n${log.join("\n")}`).toHaveLength(1);
    expect(aufPlatte(`Muster-${n}.txt`)).toEqual([]);
    expect(log.join("\n")).toMatch(/abgelegte Datei\(en\) auf der Platte inzwischen geändert, bleiben/);
  }, 120_000);

  it("„Lauf rückgängig“: ebenso", async () => {
    const mail = neueMail();
    await zuordnen(mail.conversationId);
    await ruhig();
    const run = store.getState().automationRuns!.find((r) => r.target?.id === mail.id && r.status === "ok")!;
    gespeichert(`Angebot-${n}.pdf`);
    papierkorb.length = 0;
    expect(engine.undoRun(run.id)).toBe(true);
    await ruhig();
    expect(aufPlatte(`Angebot-${n}.pdf`), papierkorb.join("\n")).toHaveLength(1);
    expect(aufPlatte(`Muster-${n}.txt`)).toEqual([]);
    expect(abgelegt(mail.id).filter((f) => f.kind === "file")).toEqual([]);
  }, 120_000);
});
