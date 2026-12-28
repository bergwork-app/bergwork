// #337: Projektordner auf der Platte umbenannt, kurz nach dem Start. Das Einlesen meldet „Ordner der Ablage fehlt“,
// danach meldete das Anmelden der Ablagen im Leerlauf (je zehn) den Ordner an und legte ihn am alten Ort neu an – samt
// leerem Ordnergerüst aus dem Zustand – und der Hinweis verschwand. Jetzt bleibt der Ordner weg und der Hinweis stehen.
// Ablagen ohne OneDrive (eigener Ordner), Platte im Speicher.

import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: DiskOp[] = [];
const mkdirps: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}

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
    return [];
  },
  async mkdirp(path) {
    mkdirps.push(path);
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
  info: { deviceId: "dev-337", hostName: "Testrechner", userName: "t", platform: "linux", version: "0", sep: "/", mobile: false },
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
const filesDomain = await import("../domain/files");
const { chooseLocalPath } = await import("../domain/workspace");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
await import("../i18n/hinweise");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}

const DA = "/disk/Bergweg";
const WEG = "/disk/Seeweg";
let da = "";
let weg = "";

describe("Projektordner kurz nach dem Start umbenannt (#337)", () => {
  beforeAll(async () => {
    store.startDemo();
    const [p1, p2] = store.getState().projects;
    da = filesDomain.projectRootId(p1!.id);
    weg = filesDomain.projectRootId(p2!.id);
    store.mutate("Ordner gewählt", (d) => {
      chooseLocalPath(d, da, "dev-337", DA);
      chooseLocalPath(d, weg, "dev-337", WEG);
      // Ordner aus der Vorlage im Zustand: die schrieb das Einlesen danach leer an den alten Ort
      filesDomain.createFolder(d, weg, null, "01_Eingang");
      filesDomain.createFolder(d, weg, null, "02_Plaene");
    });
    mkdirp(DA);
    mkdirp(`${WEG} (alt)/01_Eingang`);
  });

  it("Einlesen meldet „Ordner fehlt“ vor dem Anmelden im Leerlauf: kein neuer Ordner am alten Ort, Hinweis bleibt", async () => {
    await sync.startFileSync();
    // vor dem ersten Leerlauf: die Ansicht liest den Projektordner ein (wie die Ablagen-Ansicht bzw. „Neu einlesen“)
    await sync.scanLevel(weg, "");
    await drain();
    await vi.waitFor(() => expect(getHinweise().some((h) => h.key === `ordner:${weg}`)).toBe(true));
    // Anmelden im Leerlauf abwarten (Zeile am Ende)
    await vi.waitFor(() => expect(log.some((l) => l.includes("[ablage] Projektordner beim Start:"))).toBe(true), { timeout: 5_000 });
    await drain();
    expect(log.find((l) => l.includes("[ablage] Projektordner beim Start:"))).toContain("1 fehlt, nicht neu angelegt");
    expect(mkdirps).not.toContain(WEG);
    expect(disk.has(WEG)).toBe(false);
    expect(applied.filter((o) => o.op === "mkdir" && under(o.path, WEG))).toEqual([]);
    expect(getHinweise().some((h) => h.key === `ordner:${weg}`)).toBe(true);
    expect(log).toContainEqual(`warn [ablage] Ablage-Ordner fehlt: ${kurz(weg)}`);
    // der andere Projektordner ist da und bleibt unberührt
    expect(disk.get(DA)?.kind).toBe("folder");
  });

  it("Ordner wieder da (zurückbenannt): Hinweis erledigt", async () => {
    for (const k of [...disk.keys()].filter((k) => under(k, `${WEG} (alt)`))) {
      disk.set(WEG + k.slice(`${WEG} (alt)`.length), disk.get(k)!);
      disk.delete(k);
    }
    await sync.scanLevel(weg, "");
    await drain();
    await vi.waitFor(() => expect(getHinweise().some((h) => h.key === `ordner:${weg}`)).toBe(false));
    expect(log).toContainEqual(`info [ablage] Ablage-Ordner ${kurz(weg)} wieder da`);
  });
});
