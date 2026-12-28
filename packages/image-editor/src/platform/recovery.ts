/** Crash recovery backed by append-only ScratchHost journals (PRODUCT-PLAN A4/P7). */
import { CrashJournal, publishScratch, type JournalCommit } from './journal';
import { BrowserScratchHost, OpfsScratchHost } from './opfsScratchHost';
import type { ScratchHost } from './scratchHost';
import type { CanvasDocument, Layer } from '../core/document';
import type { PersistedHistoryState } from '../core/history';
import { Raster } from '../core/raster';
import { loadRasterTiles, type RasterResidency, type StoredRasterTiles } from '../core/storage';
import { digestSha256, sha256Hex } from '../io/sha256';

export interface RecoveryRecord {
  id: string;
  name: string;
  savedAt: number;
  size: number;
  archive: Blob;
  /** The page load that wrote it; records from the current load are not offered back. */
  instance: string;
  command?: string;
  kind?: 'archive' | 'state';
  /** No complete copy is left: files of every stored version are missing or damaged. */
  damaged?: boolean;
}

export interface RecoveredProjectState {
  readonly document: CanvasDocument;
  readonly activeLayerId: string | null;
  readonly history: PersistedHistoryState;
  readonly name: string;
}

interface EncodedSnapshot { readonly document: string | null; readonly activeLayerId: string | null; readonly revision: number }
interface EncodedHistoryCommand { readonly name: string; readonly before: EncodedSnapshot; readonly after: EncodedSnapshot }
interface StoredResource { id: string; role: 'pattern' | 'embedded'; mime: string; storageKey: string; byteLength: number }
interface EncodedRecoveryState {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly activeLayerId: string | null;
  readonly current: string;
  readonly documents: Readonly<Record<string, unknown>>;
  readonly rasters: readonly { readonly stored: StoredRasterTiles; readonly reduced: StoredRasterTiles }[];
  readonly history: Omit<PersistedHistoryState, 'past' | 'future'> & {
    readonly past: readonly EncodedHistoryCommand[]; readonly future: readonly EncodedHistoryCommand[];
  };
}

const PREFIX = 'recovery/';
const SUFFIX = '.fwj';
const LEGACY_DB = 'fernwork-compositor';
const LEGACY_STORE = 'recovery';

function randomInstance(): string {
  const values = new Uint32Array(2);
  if (typeof crypto !== 'undefined') crypto.getRandomValues(values);
  else { values[0] = Math.random() * 0xffff_ffff; values[1] = Date.now(); }
  return values.join('-');
}

function rastersOf(document: CanvasDocument | null): Raster[] {
  if (!document) return [];
  const result: Raster[] = [];
  for (const layer of document.layers) {
    if (layer.raster) result.push(layer.raster);
    if (layer.mask) result.push(layer.mask.raster);
    if (layer.filterMask) result.push(layer.filterMask.raster);
  }
  if (document.selection) result.push(document.selection.mask);
  return result;
}

/**
 * What the journal stores for a raster's navigation copy. The copy itself must stay in memory: it is what the canvas shows
 * while the full pixels are swapped out, and a raster handed to the residency store can be swapped out like any other.
 */
const storedNavigationCopies = new WeakMap<Raster, Raster>();
function storedNavigationCopy(reduced: Raster): Raster {
  let copy = storedNavigationCopies.get(reduced);
  if (!copy) {
    copy = new Raster(reduced.width, reduced.height, reduced.channels, reduced.tiles.slice(), { format: reduced.format });
    storedNavigationCopies.set(reduced, copy);
  }
  return copy;
}

/** The tile list of a raster as JSON: a long history names tens of thousands of tiles, and only one stroke's are new. */
const encodedRasterCache = new WeakMap<Raster, string>();

async function encodeRecoveryState(name: string, document: CanvasDocument, activeLayerId: string | null,
  history: PersistedHistoryState, residency: RasterResidency, host: ScratchHost): Promise<Uint8Array> {
  const documents = new Map<CanvasDocument, string>();
  const allDocuments = [document, ...history.past.flatMap((entry) => [entry.before.document, entry.after.document]),
    ...history.future.flatMap((entry) => [entry.before.document, entry.after.document])].filter((value): value is CanvasDocument => !!value);
  for (const value of allDocuments) if (!documents.has(value)) documents.set(value, `d${documents.size}`);

  const rasters = new Map<string, Raster>();
  for (const value of documents.keys()) for (const raster of rastersOf(value)) rasters.set(raster.id, raster);
  const encodedRasters: string[] = [];
  for (const raster of rasters.values()) {
    const stored = await residency.manage(raster, 'history');
    const reducedRaster = storedNavigationCopy(raster.reducedCopy ?? raster.makeReducedCopy());
    const reduced = await residency.manage(reducedRaster, 'visible');
    await residency.persist([raster, reducedRaster]);
    let encoded = encodedRasterCache.get(raster);
    if (!encoded) { encoded = JSON.stringify({ stored, reduced }); encodedRasterCache.set(raster, encoded); }
    encodedRasters.push(encoded);
  }

  const encodedDocuments: Record<string, unknown> = {};
  for (const [value, id] of documents) {
    const resources = [];
    for (const resource of value.resources ?? []) {
      const key = assetKey(resource.bytes);
      await storeAsset(host, key, resource.bytes);
      resources.push({ ...resource, bytes: undefined, storageKey: key, byteLength: resource.bytes.byteLength });
    }
    encodedDocuments[id] = {
      ...value,
      layers: value.layers.map((layer) => ({ ...layer, raster: layer.raster?.id ?? null,
        mask: layer.mask ? { ...layer.mask, raster: layer.mask.raster.id } : null,
        filterMask: layer.filterMask ? { ...layer.filterMask, raster: layer.filterMask.raster.id } : null })),
      selection: value.selection ? { ...value.selection, mask: value.selection.mask.id } : null,
      resources,
    };
  }

  const snapshot = (value: { document: CanvasDocument | null; activeLayerId: string | null; revision: number }): EncodedSnapshot => ({
    document: value.document ? documents.get(value.document)! : null,
    activeLayerId: value.activeLayerId,
    revision: value.revision,
  });
  const command = (value: PersistedHistoryState['past'][number]): EncodedHistoryCommand => ({
    name: value.name, before: snapshot(value.before), after: snapshot(value.after),
  });
  const tables = new Map<string, Uint8Array>();
  const state: Omit<EncodedRecoveryState, 'rasters'> = {
    schemaVersion: 1, name, activeLayerId, current: documents.get(document)!, documents: encodedDocuments,
    history: { schemaVersion: 1, enabled: history.enabled, retainedByteLimit: history.retainedByteLimit,
      past: history.past.map(command), future: history.future.map(command) },
  };
  const text = JSON.stringify(state, (_key, value: unknown) => ArrayBuffer.isView(value) ? storedTable(value, tables)
    // Rasters are listed above; any other one is a passing preview.
    : value instanceof Raster ? undefined : value);
  for (const [key, bytes] of tables) await storeAsset(host, key, bytes);
  return new TextEncoder().encode(`${text.slice(0, -1)},"rasters":[${encodedRasters.join(',')}]}`);
}

const assetKeys = new WeakMap<ArrayBufferView, string>();
function assetKey(view: ArrayBufferView): string {
  let key = assetKeys.get(view);
  if (!key) { key = `assets/${sha256Hex(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))}.bin`; assetKeys.set(view, key); }
  return key;
}

/** Files known to be good. What an earlier session left is checked once: a power cut can leave a damaged file under its name. */
const storedAssets = new WeakMap<ScratchHost, Set<string>>();
async function storeAsset(host: ScratchHost, key: string, bytes: Uint8Array): Promise<void> {
  let stored = storedAssets.get(host);
  if (!stored) { stored = new Set(); storedAssets.set(host, stored); }
  if (stored.has(key)) return;
  const present = await host.read(key);
  if (!present || key !== `assets/${await digestSha256(present)}.bin`) await host.write(key, bytes);
  stored.add(key);
}

/** Color tables of gray and CMYK Photoshop files: kept as files, because JSON turns them into plain objects. */
interface StoredTable { readonly table: 'Float32Array' | 'Uint8Array'; readonly storageKey: string; readonly byteLength: number }
function storedTable(view: ArrayBufferView, tables: Map<string, Uint8Array>): StoredTable {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const key = assetKey(view);
  tables.set(key, bytes);
  return { table: view instanceof Float32Array ? 'Float32Array' : 'Uint8Array', storageKey: key, byteLength: bytes.byteLength };
}
function isStoredTable(value: object): value is StoredTable {
  const { table, storageKey, byteLength } = value as Partial<StoredTable>;
  return (table === 'Float32Array' || table === 'Uint8Array') && typeof storageKey === 'string' && Number.isSafeInteger(byteLength);
}
/** Every table a value refers to, wherever it sits (documents, adjustment layers, history). */
function storedTables(value: unknown, found: StoredTable[] = []): StoredTable[] {
  if (!value || typeof value !== 'object') return found;
  if (isStoredTable(value)) found.push(value);
  else for (const child of Object.values(value)) storedTables(child, found);
  return found;
}
function withTables<T>(value: T, tables: ReadonlyMap<string, Uint8Array>): T {
  if (!value || typeof value !== 'object') return value;
  if (isStoredTable(value)) {
    const bytes = tables.get(value.storageKey)!.slice();
    return (value.table === 'Float32Array' ? new Float32Array(bytes.buffer) : bytes) as T;
  }
  if (Array.isArray(value)) return value.map((child) => withTables(child, tables)) as T;
  const result = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, withTables(child, tables)])) as Record<string, unknown>;
  // Copies written before 0.1.4 hold these tables as {"0": …, "1": …}.
  const numbers = (table: unknown): number[] | null => table && typeof table === 'object' && !ArrayBuffer.isView(table)
    ? Object.values(table as Record<string, number>) : null;
  const gray = numbers(result.psdGrayTransfer), cmyk = result.psdCmykTransfer as Record<string, unknown> | undefined;
  if (gray) result.psdGrayTransfer = Float32Array.from(gray);
  for (const name of ['inverse', 'forward']) {
    const table = numbers(cmyk?.[name]);
    if (table) cmyk![name] = Uint8Array.from(table);
  }
  return result as T;
}

function parseRecoveryState(bytes: Uint8Array): EncodedRecoveryState {
  let parsed: EncodedRecoveryState;
  try { parsed = JSON.parse(new TextDecoder().decode(bytes)) as EncodedRecoveryState; }
  catch { throw new Error('Recovery journal structure is not valid JSON'); }
  if (parsed.schemaVersion !== 1 || typeof parsed.name !== 'string' || !parsed.documents || !Array.isArray(parsed.rasters)) {
    throw new Error('Recovery journal structure has an unsupported schema');
  }
  if (!parsed.documents[parsed.current]) throw new Error('Recovery journal current document is missing');
  return parsed;
}

/** Read the persisted files, bypassing in-memory pixels and the lazy restore of full-size tiles. */
async function verifyPayloads(state: EncodedRecoveryState, host: ScratchHost, verified = new Set<string>()): Promise<void> {
  const files = new Map<string, { key: string; size: number; prefix: string }>();
  const check = (key: string, size: number, prefix: string) => {
    const id = `${prefix} ${size} ${key}`;
    if (!verified.has(id)) files.set(id, { key, size, prefix });
  };
  for (const { stored, reduced } of state.rasters) {
    for (const raster of [stored, reduced]) for (const tile of raster.tiles) {
      if (tile) check(tile.key, tile.byteLength, `tiles/${tile.format}-`);
    }
  }
  for (const { storageKey, byteLength } of storedTables(state.documents)) check(storageKey, byteLength, 'assets/');
  // The document table also contains snapshots reachable only through undo and redo.
  for (const raw of Object.values(state.documents)) {
    const { resources } = raw as { resources?: readonly StoredResource[] };
    for (const resource of resources ?? []) check(resource.storageKey, resource.byteLength, 'assets/');
  }
  const waiting = files.entries();
  let failed = false;
  const work = async () => {
    for (const [id, { key, size, prefix }] of waiting) {
      if (failed) return;
      const bytes = await host.read(key);
      if (!bytes || bytes.byteLength !== size || key !== `${prefix}${await digestSha256(bytes)}.bin`) {
        failed = true;
        throw new Error('A recovery file is missing or damaged. The previous copy was kept.');
      }
      verified.add(id);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
}

async function decodeRecoveryState(bytes: Uint8Array, residency: RasterResidency, host: ScratchHost): Promise<RecoveredProjectState> {
  const parsed = parseRecoveryState(bytes);
  const rasters = new Map<string, Raster>();
  for (const record of parsed.rasters) {
    const reduced = await loadRasterTiles(record.reduced, residency.cache);
    const raster = residency.restore(record.stored, reduced);
    rasters.set(raster.id, raster);
  }
  const tables = new Map<string, Uint8Array>();
  for (const { storageKey, byteLength } of storedTables(parsed.documents)) {
    const table = await host.read(storageKey);
    if (!table || table.byteLength !== byteLength) throw new Error('A recovery file is missing or damaged.');
    tables.set(storageKey, table);
  }
  const documents = new Map<string, CanvasDocument>();
  for (const [id, raw] of Object.entries(withTables(parsed.documents, tables))) {
    const value = raw as Omit<CanvasDocument, 'layers' | 'selection' | 'resources'> & {
      layers: readonly (Omit<Layer, 'raster' | 'mask' | 'filterMask'> & { raster: string | null;
        filterMask?: (Omit<NonNullable<Layer['mask']>, 'raster'> & { raster: string }) | null; mask: (Omit<NonNullable<Layer['mask']>, 'raster'> & { raster: string }) | null })[];
      selection: (Omit<NonNullable<CanvasDocument['selection']>, 'mask'> & { mask: string }) | null;
      resources?: readonly StoredResource[];
    };
    const layers = value.layers.map((layer) => ({ ...layer, raster: layer.raster ? rasters.get(layer.raster) ?? null : null,
      mask: layer.mask ? { ...layer.mask, raster: rasters.get(layer.mask.raster)! } : null,
      // Journals written before 0.1.4 hold no pixels for this mask.
      filterMask: layer.filterMask && rasters.has(layer.filterMask.raster) ? { ...layer.filterMask, raster: rasters.get(layer.filterMask.raster)! } : null })) as Layer[];
    if (layers.some((layer) => layer.mask && !layer.mask.raster)) throw new Error('Recovery journal references a missing mask raster');
    const selection = value.selection ? { ...value.selection, mask: rasters.get(value.selection.mask)! } : null;
    if (value.selection && !selection?.mask) throw new Error('Recovery journal references a missing selection raster');
    const resources = [];
    for (const resource of value.resources ?? []) {
      const resourceBytes = await host.read(resource.storageKey);
      if (!resourceBytes || resourceBytes.byteLength !== resource.byteLength) throw new Error('Recovery journal resource is missing');
      resources.push({ id: resource.id, role: resource.role, mime: resource.mime, bytes: resourceBytes });
    }
    documents.set(id, { ...value, layers, selection, resources });
  }
  const snapshot = (value: EncodedSnapshot) => ({ document: value.document ? documents.get(value.document) ?? null : null,
    activeLayerId: value.activeLayerId, revision: value.revision });
  const command = (value: EncodedHistoryCommand) => ({ name: value.name, before: snapshot(value.before), after: snapshot(value.after) });
  const current = documents.get(parsed.current);
  if (!current) throw new Error('Recovery journal current document is missing');
  return { document: current, activeLayerId: parsed.activeLayerId, name: parsed.name,
    history: { schemaVersion: 1, enabled: parsed.history.enabled, retainedByteLimit: parsed.history.retainedByteLimit,
      past: parsed.history.past.map(command), future: parsed.history.future.map(command) } };
}

// The interval from writing the first payload through flushing the commit belongs to one writer.
// Cleanup is optional and must never wait on a writer that may itself have requested cleanup.
class RecoveryQueue {
  private tail: Promise<void> | null = null;
  get busy(): boolean { return !!this.tail; }

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = (this.tail ?? Promise.resolve()).then(operation);
    const clear = () => { if (this.tail === done) this.tail = null; };
    const done = result.then(clear, clear);
    this.tail = done;
    return result;
  }
}

/**
 * Waiting for the disk happens beside the copies: on a busy disk one confirmation can take half a minute, and everything
 * painted meanwhile would be lost. One runs at a time, always for the newest state.
 */
const confirmations = new WeakMap<ScratchHost, { again: boolean }>();
function confirmScratch(host: ScratchHost, failed: (error: unknown) => void): void {
  if (!host.publish) return;
  const running = confirmations.get(host);
  if (running) { running.again = true; return; }
  const state = { again: false };
  confirmations.set(host, state);
  void (async () => {
    do {
      state.again = false;
      try { await host.flush(); } catch (error) { failed(error); }
    } while (state.again);
    confirmations.delete(host);
  })();
}

const queues = new WeakMap<ScratchHost, RecoveryQueue>();
const defaultQueue = new RecoveryQueue();
const SESSION_LOCK = 'fernwork-image-scratch';

export class RecoveryStore {
  private ownedHost: ScratchHost | null = null;
  private hostPromise: Promise<ScratchHost> | null;
  readonly instance = randomInstance();

  private readonly queue: RecoveryQueue;
  private releaseSession?: () => void;

  /** Whether copies lie in a file of the desktop app rather than in the browser's storage. */
  readonly onDisk: boolean;

  /** `unconfirmed` hears when the disk refuses, after `putState` has answered, what it was given. */
  constructor(host?: ScratchHost, private readonly unconfirmed: (error: unknown) => void = () => undefined) {
    this.onDisk = host?.kind === 'tauri';
    this.hostPromise = host ? Promise.resolve(host) : null;
    this.queue = host ? queues.get(host) ?? new RecoveryQueue() : defaultQueue;
    if (host) queues.set(host, this.queue);
  }

  /** Sweep only at startup. Other windows may still be using tiles that have no journal entry. */
  async beginSession(empty: boolean): Promise<void> {
    if ((await this.host()).kind === 'memory') {
      if (empty) await this.collectGarbage();
      return;
    }
    const locks = globalThis.navigator?.locks;
    if (!locks) return; // Cannot establish exclusive use. Leave orphan files alone.
    if (empty) await locks.request(SESSION_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock) await this.collectGarbage();
    });
    // Wait for a concurrent startup sweep, then allow any number of editors to run together.
    await new Promise<void>((ready, reject) => {
      void locks.request(SESSION_LOCK, { mode: 'shared' }, () => new Promise<void>((release) => {
        this.releaseSession = release;
        ready();
      })).catch(reject);
    });
  }

  private readonly report = (error: unknown): void => this.unconfirmed(error);

  private async host(): Promise<ScratchHost> {
    if (!this.hostPromise) this.hostPromise = Promise.resolve(new BrowserScratchHost()).then((host) => (this.ownedHost = host));
    return this.hostPromise;
  }

  static available(host?: ScratchHost): boolean {
    return !!host || OpfsScratchHost.available() || typeof indexedDB !== 'undefined';
  }

  /**
   * Metadata-only compatibility index; recovery archive bytes live exclusively in ScratchHost. Never in the desktop app: WebKitGTK
   * waits for the disk with every entry, and two per stroke held up every copy behind them on a busy disk.
   */
  private legacyIndex(action: (store: IDBObjectStore) => IDBRequest): Promise<void> {
    if (this.onDisk || typeof indexedDB === 'undefined') return Promise.resolve();
    return new Promise((resolve, reject) => {
      // Version 2 reserves this store as metadata-only. Opening at v2 also repairs a v1 database
      // that another tab created before the recovery controller initialized.
      const request = indexedDB.open(LEGACY_DB, 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(LEGACY_STORE)) request.result.createObjectStore(LEGACY_STORE, { keyPath: 'id' });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        let operation: IDBRequest;
        try { operation = action(db.transaction(LEGACY_STORE, 'readwrite').objectStore(LEGACY_STORE)); }
        catch (error) { db.close(); reject(error); return; }
        operation.onerror = () => { db.close(); reject(operation.error); };
        operation.onsuccess = () => { db.close(); resolve(); };
      };
    });
  }

  async put(record: Omit<RecoveryRecord, 'instance'>): Promise<void> {
    return this.queue.run(async () => {
      const bytes = new Uint8Array(await record.archive.arrayBuffer());
      await new CrashJournal(await this.host(), `${PREFIX}${record.id}${SUFFIX}`).append(bytes, {
        name: record.name, time: record.savedAt, instance: this.instance, command: record.command,
      });
      await this.legacyIndex((store) => store.put({ id: record.id, name: record.name, savedAt: record.savedAt,
        size: record.size, instance: this.instance }));
    });
  }
  async putState(record: { id: string; name: string; savedAt: number; document: CanvasDocument;
    activeLayerId: string | null; history: PersistedHistoryState; command?: string }, residency: RasterResidency,
    /** False once nobody needs this copy any more: the project was saved or closed. Further edits are no reason, or a
     * slow disk and a busy hand would never let a copy finish. */
    isWanted: () => boolean = () => true): Promise<boolean> {
    return this.queue.run(async () => {
      const host = await this.host();
      const bytes = await encodeRecoveryState(record.name, record.document, record.activeLayerId, record.history, residency, host);
      if (!isWanted()) return false;
      // The desktop store makes the data and the entry that names it durable in one step, and the entry last. Elsewhere
      // the tiles must be on the disk before the journal mentions them.
      if (host.kind !== 'tauri') await host.flush();
      await new CrashJournal(host, `${PREFIX}${record.id}${SUFFIX}`).appendState(bytes, {
        name: record.name, time: record.savedAt, instance: this.instance, command: record.command,
      });
      confirmScratch(host, this.report);
      if (!isWanted()) return false;
      await this.legacyIndex((store) => store.put({ id: record.id, name: record.name, savedAt: record.savedAt,
        size: bytes.byteLength, instance: this.instance }));
      return true;
    });
  }
  /** Hides a known-stale compatibility marker while the newer journal commit is pending. */
  async markPending(id: string): Promise<void> { await this.legacyIndex((store) => store.delete(id)); }
  async remove(id: string): Promise<void> {
    return this.queue.run(async () => {
      const host = await this.host();
      await host.remove(`${PREFIX}${id}${SUFFIX}`);
      await publishScratch(host);
      confirmScratch(host, this.report);
      await this.legacyIndex((store) => store.delete(id));
    });
  }
  /**
   * Whether the copy written at `savedAt`, or a later one, may take the place of an older journal: it must be on the disk
   * and readable. A commit marker alone does not prove that it can be restored.
   */
  async verifyReplacement(id: string, savedAt: number): Promise<void> {
    const host = await this.host();
    if (host.publish) await host.flush();
    const latest = await new CrashJournal(host, `${PREFIX}${id}${SUFFIX}`).latest();
    storedAssets.delete(host); // Should this copy turn out damaged, the next one looks at its files again.
    if (latest?.commit.instance !== this.instance || latest.commit.time < savedAt
      || sha256Hex(latest.bytes) !== latest.commit.asset) {
      throw new Error('The new recovery copy could not be read. The previous copy was kept.');
    }
    if (latest.commit.format === 'state') await verifyPayloads(parseRecoveryState(latest.bytes), host);
  }

  /** Latest committed state from each journal left by an earlier page/app instance. */
  async previous(): Promise<RecoveryRecord[]> {
    const host = await this.host();
    const result: RecoveryRecord[] = [];
    for (const key of await host.list(PREFIX)) {
      if (!key.endsWith(SUFFIX)) continue;
      // The newest copy whose files are all there; after a power cut that can be the one before.
      const verified = new Set<string>();
      let latest: { commit: JournalCommit; bytes: Uint8Array } | undefined, damaged = false;
      for await (const copy of new CrashJournal(host, key).copies(this.instance)) {
        try {
          if (copy.commit.format === 'state') await verifyPayloads(parseRecoveryState(copy.bytes), host, verified);
          latest = copy; damaged = false; break;
        } catch { latest ??= copy; damaged = true; } // Try the one before.
      }
      if (!latest) continue;
      result.push({ id: key.slice(PREFIX.length, -SUFFIX.length), name: latest.commit.name,
        savedAt: latest.commit.time, size: latest.commit.size,
        archive: new Blob([latest.bytes as BlobPart], { type: latest.commit.format === 'state' ? 'application/x-fernwork-recovery+json' : 'application/zip' }),
        instance: latest.commit.instance, kind: latest.commit.format ?? 'archive',
        ...(latest.commit.command ? { command: latest.commit.command } : {}), ...(damaged ? { damaged } : {}) });
    }
    return result.sort((a, b) => a.savedAt - b.savedAt);
  }
  async recover(record: RecoveryRecord, residency: RasterResidency): Promise<RecoveredProjectState> {
    if (record.kind !== 'state') throw new Error('Legacy recovery records must be opened as project archives');
    return decodeRecoveryState(new Uint8Array(await record.archive.arrayBuffer()), residency, await this.host());
  }

  /** Removes content-addressed payloads referenced by neither a journal nor a live document. */
  async collectGarbage(liveKeys: Iterable<string> = []): Promise<number> {
    if (this.queue.busy) return 0;
    return this.queue.run(() => this.sweep(new Set(liveKeys)));
  }

  private async sweep(retained: Set<string>): Promise<number> {
    const host = await this.host();
    for (const journal of await host.list(PREFIX)) {
      if (!journal.endsWith(SUFFIX)) continue;
      const bytes = await host.read(journal);
      if (!bytes) return 0; // Do not guess what an unreadable journal references.
      const text = new TextDecoder().decode(bytes);
      for (const match of text.matchAll(/(?:tiles\/(?:rgba8|rgba16|gray8)-[a-f0-9]{64}|assets\/[a-f0-9]{64})\.bin/g)) {
        retained.add(match[0]);
      }
    }
    storedAssets.delete(host);
    let removed = 0;
    for (const prefix of ['tiles/', 'assets/']) for (const key of await host.list(prefix)) {
      if (!retained.has(key)) { await host.remove(key); removed++; }
    }
    if (removed) { await publishScratch(host); confirmScratch(host, this.report); }
    return removed;
  }
  close(): void {
    this.releaseSession?.();
    if (this.ownedHost) void this.ownedHost.close();
  }
}

export function isQuotaError(error: unknown): boolean {
  const name = (error as { name?: string })?.name;
  // The desktop store passes the system's message on: ENOSPC, or ERROR_DISK_FULL on Windows.
  return /os error (?:28|112)\b|no space left/i.test(error instanceof Error ? error.message : String(error)) || name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}
