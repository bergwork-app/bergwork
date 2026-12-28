// Messlauf „ein Knoten je Ort“ (nur ausdrücklich: PERF_ORT=1 npx vitest run src/platform/ort-einmal.perf.test.ts):
// Unternehmensablage = Hauptablage, alle Projektordner darin (Lage seit 0.1.15). Dieselben Projektordner werden
// einmal über den Unternehmen-Explorer und einmal über den Projekt-Explorer geöffnet (oberste Ebene und jeder Ordner
// darin). Gemessen: eingelesene Ordner (`files.scan`), Dateiknoten im Zustand, Dauer. Nutzt nur die öffentliche
// Schnittstelle von platform/filesync, läuft deshalb unverändert auch gegen den Stand vor dem Umbau.

import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { FilesApi, Platform, ScanEntry } from "./types";

interface Entry {
  kind: "file" | "folder";
  size: number;
  mtimeMs: number;
}
const disk = new Map<string, Entry>();
const scans: string[] = [];
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", size: 0, mtimeMs: 1 });
}
// Kinder je Ordner (die Platte im Speicher soll nicht das Gemessene sein)
const kids = new Map<string, string[]>();
function add(path: string, e: Entry) {
  if (!disk.has(path)) (kids.get(parent(path)) ?? kids.set(parent(path), []).get(parent(path))!).push(path);
  disk.set(path, e);
}

const files: FilesApi = {
  async setRoots() {},
  async scan(root, rel, maxDepth) {
    scans.push(`${root}|${rel ?? ""}`);
    if (disk.get(root)?.kind !== "folder") return null;
    const out: ScanEntry[] = [];
    const walk = (dir: string, depth: number) => {
      for (const k of kids.get(dir) ?? []) {
        const v = disk.get(k)!;
        out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: v.size, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
        if (v.kind === "folder" && (maxDepth === undefined || depth + 1 < maxDepth)) walk(k, depth + 1);
      }
    };
    walk(rel ? `${root}/${rel}` : root, 0);
    return out;
  },
  async apply(ops) {
    return ops.map(() => ({ ok: true }));
  },
  async write(_path, data) {
    return { size: data.length, mtimeMs: 1 };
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
  info: { deviceId: "dev-perf", hostName: "Messrechner", userName: "t", platform: "linux", version: "0", sep: "/", mobile: false },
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

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}

const perfOn = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.PERF_ORT;

describe.skipIf(!perfOn)("Messlauf: Projektordner in der Unternehmensablage", () => {
  it("öffnet dieselben Projektordner über beide Explorer", async () => {
    const A = "/disk/Ablage";
    store.startDemo();
    const projects = store.getState().projects.filter((p) => !p.archived);
    // je Projekt 12 Ordner × 25 Dateien, darunter je 2 Unterordner × 10 Dateien
    projects.forEach((p, i) => {
      const root = `${A}/P${String(i).padStart(2, "0")}`;
      mkdirp(root);
      for (let f = 0; f < 12; f += 1) {
        const dir = `${root}/${String(f).padStart(2, "0")}_Ordner`;
        add(dir, { kind: "folder", size: 0, mtimeMs: 1 });
        for (let k = 0; k < 25; k += 1) add(`${dir}/Datei ${k}.pdf`, { kind: "file", size: 1000 + k, mtimeMs: 1 });
        for (let u = 0; u < 2; u += 1) {
          const sub = `${dir}/Unter ${u}`;
          add(sub, { kind: "folder", size: 0, mtimeMs: 1 });
          for (let k = 0; k < 10; k += 1) add(`${sub}/Plan ${k}.dwg`, { kind: "file", size: 500, mtimeMs: 1 });
        }
      }
    });
    for (const p of [...disk.keys()].filter((k) => k.startsWith(`${A}/P`) && k.split("/").length === 4)) {
      const list = kids.get(A) ?? kids.set(A, []).get(A)!;
      if (!list.includes(p)) list.push(p);
    }
    const roots = projects.map((p) => filesDomain.projectRootId(p.id));
    const C = filesDomain.COMPANY_ROOT;
    await sync.startFileSync();
    store.mutate("Ablagen verbinden", (d) => {
      d.files = d.files.filter((f) => f.rootId !== C && !roots.includes(f.rootId));
      projects.forEach((_, i) => chooseLocalPath(d, roots[i]!, "dev-perf", `${A}/P${String(i).padStart(2, "0")}`));
      chooseLocalPath(d, C, "dev-perf", A);
    });
    await drain();
    scans.length = 0;
    const started = performance.now();
    // Unternehmen-Explorer: oberste Ebene, jeder Projektordner, jeder Ordner darin
    await sync.ensureListed(C, null);
    await drain();
    for (let i = 0; i < projects.length; i += 1) {
      const s = store.getState();
      const m = s.files.find((f) => f.rootId === C && f.parentId === null && f.name === `P${String(i).padStart(2, "0")}` && !f.trashedAt)!;
      await sync.ensureListed(C, m.id);
      await drain();
      for (const child of filesDomain.childrenOf(store.getState(), C, m.id).filter((f) => f.kind === "folder")) await sync.ensureListed(child.rootId, child.id);
      await drain();
    }
    // Projekt-Explorer: dieselben Ordner
    for (const r of roots) {
      await sync.ensureListed(r, null);
      await drain();
      for (const child of filesDomain.childrenOf(store.getState(), r, null).filter((f) => f.kind === "folder")) await sync.ensureListed(r, child.id);
      await drain();
    }
    const ms = performance.now() - started;
    const s = store.getState();
    const nodes = s.files.filter((f) => !f.trashedAt && (f.rootId === C || roots.includes(f.rootId))).length;
    // gezeigt wurden Projektordner, ihre Ordner und deren Inhalt: so viele Einträge gibt es auf der Platte
    const shown = [...disk.keys()].filter((k) => k.startsWith(`${A}/P`) && k.split("/").length <= 6).length;
    const result = { projekte: projects.length, eingelesene_ordner: scans.length, knoten_im_zustand: nodes, gezeigte_eintraege_auf_der_platte: shown, dauer_ms: Math.round(ms) };
    console.log(`ORT-EINMAL ${JSON.stringify(result)}`);
    expect(nodes).toBeGreaterThan(0);
  });
});
