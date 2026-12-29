// Testgerüst: Store-Nachbau (wie src/store/store.ts: mutate/applyExternal/onStateChange) + Mock-Graph + Abgleich.

import { nachlesen } from "./unterschied";
import type { ID, State } from "../domain/types";
import { applyPatches, diff, produce, type Patch } from "../store/patches";
import { memoryKv, mockAuth } from "./auth";
import type { Capabilities } from "./capabilities";
import { emptyState } from "./map";
import { createValidator } from "./mock/openapi";
import { createMockGraph, type MockGraph, type MockGraphOptions } from "./mock/server";
import { startGraphSync, type GraphSync, type GraphSyncStatus, type StoreApi } from "./sync";
import type { KeyValueStore } from "./types";
import type { PrefStore } from "../domain/account-prefs";

type Source = "mutate" | "undo" | "redo" | "external" | "reset";

export function testStore(initial: State = emptyState()) {
  let state = initial;
  let mode: "demo" | "real" = "real";
  const listeners = new Set<(prev: State, next: State, source: Source) => void>();
  // Rückgängig wie im echten Store: Gegenänderung auf den aktuellen Zustand
  const past: Patch[][] = [];
  const commit = (next: State, source: Source) => {
    const prev = state;
    state = next;
    for (const l of listeners) l(prev, next, source);
  };
  const api: StoreApi & Required<Pick<StoreApi, "mutate">> & { undo(): void; setMode(m: "demo" | "real"): void } = {
    getState: () => state,
    onStateChange(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    applyExternal(fn) {
      const { next } = produce(state, fn);
      if (next !== state) commit(next, "external");
    },
    mutate(_label, fn, options = {}) {
      const { next } = produce(state, fn);
      if (next === state) return;
      if (options.undoable !== false) past.push(diff(next, state));
      commit(next, "mutate");
    },
    startReal(next) {
      mode = "real";
      commit(next, "reset");
    },
    getMode: () => mode,
    undo() {
      const patches = past.pop();
      if (!patches) return;
      const { next } = produce(state, (d) => applyPatches(d, patches));
      if (next !== state) commit(next, "undo");
    },
    setMode(m) {
      mode = m;
    },
  };
  return api;
}

const allMocks: MockGraph[] = [];
// zweites Lesen ohne echte Wartezeit (graph/unterschied.ts)
nachlesen.ms = 0;

/** Alle Anfragen der Tests als JSON-Zeilen schreiben (GRAPH_DUMP=<datei>), Grundlage für mock-graph/extract-openapi.py */
export async function dumpRequests(): Promise<void> {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const file = env?.GRAPH_DUMP;
  if (!file) return;
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { appendFileSync(f: string, d: string): void };
  const lines = allMocks.flatMap((m) => m.allRequests().map((r) => JSON.stringify({ method: r.method, path: r.path.split("?")[0], body: r.body, contentType: r.headers["content-type"] ?? "" })));
  fs.appendFileSync(file, lines.join("\n") + "\n");
  allMocks.length = 0;
}

export interface Harness {
  mock: MockGraph;
  store: ReturnType<typeof testStore>;
  sync: GraphSync;
  kv: KeyValueStore;
  /** Änderung wie aus der Oberfläche, danach Warteschlange abarbeiten */
  change(fn: (d: State) => void): Promise<void>;
  /** Zustand neu aus Graph lesen */
  pull(): Promise<void>;
}

/** `mock`: zweites Gerät am selben Mandanten (eigener Zustand, eigene Anmeldung, gleiche Daten in Microsoft 365) */
export async function harness(options: MockGraphOptions & { manual?: boolean; capabilities?: Capabilities; user?: string; mock?: MockGraph; onlineRoots?: (s: State) => Set<ID>; /** vom OneDrive-Client hier synchronisierte Ablagen (lokal zuerst, platform/filesync.ts `syncedHere`) */ localSync?: (s: State) => Set<ID> | null; firstMailWindowDays?: number; sendDelayMs?: number; prefs?: PrefStore; storeBlob?: (b64: string, mime: string) => Promise<string>; /** Rückfrage vor Einladung/Aktualisierung/Absage (domain/aussen.ts): Standard „nicht senden“; gezählt in `asked` */ aussen?: "send" | "skip"; decideAussen?: import("./sync").GraphSyncOptions["decideAussen"]; asked?: { an: { email: string; art: string }[] }[]; /** Inhalt hochgeladener Dateien (IndexedDB-Schlüssel → Base64) */ blob?: (key: string, laden?: boolean) => Promise<string | null>; /** Mails wie 0.1.41 als Klartext senden */ plainMail?: () => boolean; /** vom OneDrive-Client hier synchronisierte Bibliotheken bzw. Ordner (Adressen) */ syncedLibraries?: string[]; /** Uhr des Abgleichs (Drosselungen) */ now?: () => number; /** Netz dieses Geräts (z. B. offline für bestimmte Pfade) */ wrapFetch?: (f: typeof fetch) => typeof fetch; /** Gerät für `.bergwork/personen.json` (Fassung, Name) */ device?: () => { id?: string; name?: string; version?: string; localFiles?: boolean }; /** eigener Gerätebericht fürs Team (#340) */ geraeteBericht?: (geraet: string) => Promise<import("../domain/geraete-bericht").BerichtInhalt | null>; /** Speicher der Geräteberichte (#340) */ geraeteSpeicher?: import("./geraete-berichte").GeraeteBerichtSpeicher; /** gespeicherter Zustand eines Geräts (Neustart, Update; graph/bestand-fixture.ts) */ initial?: State; /** Schlüsselspeicher des Geräts (Warteschlange, Delta-Stände) */ kv?: KeyValueStore; /** Fenster der App sichtbar (Pulse); fehlt = immer */ visible?: () => Promise<boolean>; /** Teams im vollen Abgleich höchstens so oft (ms); Standard in Tests 0 */ teamsFullMs?: number; onShown?: (listener: () => void | Promise<void>) => () => void; /** Zustand auf die Platte (Desktop: Rust-Journal mit fsync); fehlt = Speicher sagt das nicht zu (Web) */ persistDurably?: (state: State) => Promise<boolean>; /** Token-Abruf scheitert gerade (Anmeldedienst gestört): Fehler, sonst null */ tokenFehler?: () => Error | null; /** Zustand des Abgleichs mitlesen (Reihenfolge, #318) */ onStatus?: (status: GraphSyncStatus) => void; /** Gesamtfrist der Nachlese neuer Online-Ablagen (#318) */ nachleseFristMs?: number; /** auf die Nachlese neuer Online-Ablagen nach einem Durchgang warten (Standard ja; nein = Überschneidung prüfen, #318) */ nachleseAbwarten?: boolean; /** Minutentakt mitlaufen lassen (Takt, Pause in ms; #318) */ takt?: { ms: number; pauseMs: number }; /** Datenbibliothek nutzen (#344); false = Gerät mit alter Fassung */ datenbibliothek?: boolean; /** Phase 2 der Datenbibliothek erlauben (#344) */ datenNurNeu?: boolean } = {}): Promise<Harness> {
  // Jede Anfrage gegen die offizielle Graph-API-Beschreibung prüfen (außer beim Erzeugen der Teilmenge)
  const dumping = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.GRAPH_DUMP;
  const mock = options.mock ?? createMockGraph({ validate: dumping ? undefined : createValidator(), ...options });
  if (!options.mock) allMocks.push(mock);
  const store = testStore(options.initial);
  if (options.persistDurably) store.persistDurably = () => options.persistDurably!(store.getState());
  const kv = options.kv ?? memoryKv();
  const base = "https://graph.microsoft.com";
  // Mock-Anmeldung läuft über denselben fetch (kein Netz)
  const realFetch = globalThis.fetch;
  const auth = mockAuth(base, options.user);
  const sync = startGraphSync(store, {
    auth: {
      ...auth,
      login: () => withFetch(mock.fetch, realFetch, () => auth.login()),
      token: (force) => {
        const fehler = options.tokenFehler?.();
        return fehler ? Promise.reject(fehler) : withFetch(mock.fetch, realFetch, () => auth.token(force));
      },
      account: () => auth.account(),
    },
    kv,
    fetch: options.wrapFetch ? options.wrapFetch(mock.fetch) : mock.fetch,
    manual: options.manual ?? true,
    ...(options.now ? { now: options.now } : {}),
    // Tests senden sofort (die Verzögerung hat ihren eigenen Test)
    sendDelayMs: options.sendDelayMs ?? 0,
    // Teams in jedem Abgleich (der Fünf-Minuten-Rhythmus hat seinen eigenen Test)
    teamsFullMs: options.teamsFullMs ?? 0,
    capabilities: options.capabilities,
    onlineRoots: options.onlineRoots,
    localSync: options.localSync,
    ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    ...(options.nachleseFristMs !== undefined ? { nachleseFristMs: options.nachleseFristMs } : {}),
    ...(options.takt ? { taktImTest: true, intervalMs: options.takt.ms, taktPauseMs: options.takt.pauseMs } : {}),
    // Verträge prüfen das ganze Fenster ab dem ersten Abruf; die Etappen hat ihr eigener Test (graph/robust.test.ts)
    firstMailWindowDays: options.firstMailWindowDays ?? 0,
    storeBlob: options.storeBlob ?? (async (b64) => `blob-${b64.length}`),
    blob: options.blob,
    plainMail: options.plainMail,
    prefs: options.prefs,
    syncedLibraries: options.syncedLibraries ? () => options.syncedLibraries! : undefined,
    device: options.device,
    geraeteBericht: options.geraeteBericht,
    geraeteSpeicher: options.geraeteSpeicher,
    ...(options.datenbibliothek !== undefined ? { datenbibliothek: options.datenbibliothek } : {}),
    ...(options.datenNurNeu !== undefined ? { datenNurNeu: options.datenNurNeu } : {}),
    visible: options.visible,
    onShown: options.onShown,
    decideAussen: options.decideAussen ?? (async (info) => {
      options.asked?.push(info);
      return options.aussen ?? "skip";
    }),
  });
  await sync.login();
  await sync.syncNow();
  // die Nachlese neuer Online-Ablagen läuft nach dem Durchgang im Hintergrund (#318): Tests sehen den Stand danach
  const nachlese = () => (options.nachleseAbwarten === false ? Promise.resolve() : (sync.nachleseFertig?.() ?? Promise.resolve()));
  await nachlese();
  return {
    mock,
    store,
    sync,
    kv,
    async change(fn) {
      store.mutate("Test", fn);
      await sync.flush();
    },
    async pull() {
      await sync.syncNow();
      await nachlese();
      // Anhänge füllt der Abgleich im Hintergrund nach (graph/sync.ts): Tests sehen den Stand danach
      await sync.attachmentsSettled?.();
    },
  };
}

async function withFetch<T>(f: typeof fetch, real: typeof fetch, fn: () => Promise<T>): Promise<T> {
  globalThis.fetch = f;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
