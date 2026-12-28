// #408: Gebremstes Löschen in einer online geführten Ablage (Ordner mit Inhalt ohne Rückfrage) zeigt denselben Hinweis
// wie auf der Platte (filesync.ts `holdDeletes`), nicht nur eine Protokollzeile; der Ordner bleibt online und im Zustand.
// Echt verdrahtet: Store, Dateiabgleich (Platte ohne Projektordner: Ablage online) und Abgleich mit dem Graph-Mock.
import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FilesApi, Platform, SyncRoot } from "./types";

const files: FilesApi = {
  async setRoots() {},
  async scan() {
    return null;
  },
  async apply(ops) {
    return ops.map(() => ({ ok: false, error: "im Test nicht erwartet" }));
  },
  async write() {
    throw new Error("im Test nicht erwartet");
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
    return paths.map(() => 0);
  },
  async mkdirp() {},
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
  info: { deviceId: "pc-408", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { createFile, createFolder, projectRootId, trashNodes } = await import("../domain/files");
const { memoryKv, mockAuth } = await import("../graph/auth");
const { emptyState } = await import("../graph/map");
const { createMockGraph } = await import("../graph/mock/server");
const { startGraphSync } = await import("../graph/sync");
const { getUI } = await import("../store/ui");
const { t } = await import("../i18n");
const uhr = sync.zeitgeberVonHand();

const P = "p-sonnenhain";
const ROOT = projectRootId(P);
const mock = createMockGraph({});
const requests: string[] = [];
const fetchMock: typeof fetch = async (input, init) => {
  const req = new Request(input as RequestInfo, init);
  requests.push(`${req.method} ${decodeURIComponent(new URL(req.url).pathname.replace(/^\/v1\.0/, ""))}`);
  return mock.fetch(req);
};
const real = globalThis.fetch;
const auth = mockAuth("https://graph.microsoft.com");
const withFetch = async <T,>(fn: () => Promise<T>) => {
  globalThis.fetch = mock.fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
};
store.startReal(emptyState());
const graph = startGraphSync(
  { getState: store.getState, onStateChange: store.onStateChange, applyExternal: store.applyExternal, startReal: store.startReal, getMode: store.getMode, mutate: store.mutate },
  {
    auth: { ...auth, login: () => withFetch(() => auth.login()), token: (f) => withFetch(() => auth.token(f)), account: () => auth.account() },
    kv: memoryKv(),
    fetch: fetchMock,
    manual: true,
    firstMailWindowDays: 0,
    sendDelayMs: 0,
    teamsFullMs: 0,
    storeBlob: async () => "blob-1",
    blob: async () => btoa("Inhalt"),
    onlineRoots: (s) => sync.onlineHere(s),
    localSync: (s) => sync.syncedHere(s),
    decideAussen: async () => "skip",
  },
);

async function ruhig() {
  for (let i = 0; i < 6; i += 1) {
    for (let k = 0; k < 8; k += 1) await sync.settled();
    uhr.vorspulen(500);
    await graph.flush();
    for (let k = 0; k < 10 && graph.queue.size; k += 1) await graph.flush();
  }
}

afterAll(() => graph.stop?.());

describe("Gebremstes Löschen in Microsoft 365 (#408)", () => {
  beforeAll(async () => {
    await graph.login();
    await graph.syncNow();
    await sync.startFileSync();
    await sync.ablagenAngemeldet();
    await ruhig();
    expect(sync.onlineHere(store.getState()).has(ROOT)).toBe(true);
  }, 120_000);

  it("Ordner mit Inhalt ohne Rückfrage: derselbe Hinweis wie auf der Platte, Ordner bleibt online und in der Ablage", async () => {
    let ordner = "";
    store.mutate("Ordner", (d) => {
      const f = createFolder(d, ROOT, null, "Bemusterung Bad");
      ordner = f.id;
      createFile(d, { rootId: ROOT, parentId: f.id, name: "Fliesen.txt", content: { type: "text", text: "Inhalt" } });
      createFile(d, { rootId: ROOT, parentId: f.id, name: "Armaturen.txt", content: { type: "text", text: "Inhalt" } });
    });
    await ruhig();
    const graphId = store.getState().files.find((f) => f.id === ordner)!.graph?.id;
    expect(graphId, requests.join("\n")).toBeTruthy();
    requests.length = 0;
    store.mutate("Löschen", (d) => trashNodes(d, [ordner]));
    await ruhig();
    // Hinweis wie auf der Platte: drei Einträge (Ordner und Inhalt)
    expect(getUI().toasts.map((x) => x.text)).toContain(t("platform.deleteHeld", { count: 3 }));
    expect(requests.filter((r) => r.startsWith("DELETE "))).toEqual([]);
    expect(store.getState().files.find((f) => f.id === ordner)?.trashedAt).toBeUndefined();
  }, 120_000);
});
