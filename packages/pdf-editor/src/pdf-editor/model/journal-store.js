// @ts-check

import { product } from '../brand.js';

const DEFAULT_DB_NAME = 'oo-pdf-engine-journal';
const STORE_NAME = 'sessions';
const RESOURCE_STORE_NAME = 'resources';
const DEFAULT_CHECKPOINT_RING_BYTES = 192 * 1024 * 1024;
const DEFAULT_RESOURCE_BYTES = 256 * 1024 * 1024;
const DEFAULT_OPFS_RESOURCE_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_CHECKPOINT_COUNT = 1;

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array();
}

function resourceBytes(resources = []) {
  return resources.reduce((total, resource) => total + (
    asBytes(resource?.bytes).byteLength || Number(resource?.byteLength || 0)
  ), 0);
}

// Snapshot resources of large documents carry thousands of binding records
// (several MB of JSON). Structured-cloning that into the IndexedDB manifest on
// every commit dominated the journal write, so bindings above this size live
// in an OPFS sidecar file and are read back when the resource is hydrated.
const RESOURCE_BINDINGS_SIDECAR_MIN_ENTRIES = 64;
let blockFileSequence = 0;

function encodeBindingsSidecar(bindings) {
  return new TextEncoder().encode(JSON.stringify(bindings));
}

// A checkpoint the worker retained arrives with its sidecar in blocks (`bindingsSidecarBlocks`: ID and byte length of
// each, see engine/checkpoint-bindings-sidecar.js): the sidecar is `[` + the blocks joined by `,` + `]`, and a block
// ID always names the same bytes. The store writes each block once and shares it between the sidecars of later
// snapshots, which differ from their predecessor in a few records (PDF-A15 step 4: Musterdorf-1120 wrote 23 MB per
// text commit). Returns the blocks with their byte ranges, or null when the description does not fit the sidecar.
function sidecarBlocks(resource) {
  const sidecar = resource?.bindingsSidecar;
  const blocks = resource?.bindingsSidecarBlocks;
  if (!(sidecar instanceof Uint8Array) || !Array.isArray(blocks) || !blocks.length || resource.bindings?.length) return null;
  const ranges = [];
  let offset = 1;
  for (const block of blocks) {
    const length = Number(block?.length);
    if (typeof block?.id !== 'string' || !/^[A-Za-z0-9-]{1,96}$/.test(block.id) || !Number.isSafeInteger(length) || length < 1) {
      return null;
    }
    ranges.push({ id: block.id, start: offset, end: offset + length });
    offset += length + 1;
  }
  return offset === sidecar.byteLength && sidecar[0] === 0x5b && sidecar[sidecar.byteLength - 1] === 0x5d ? ranges : null;
}

function joinSidecarBlocks(parts) {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength + 1, 1));
  bytes[0] = 0x5b;
  let offset = 1;
  parts.forEach((part, index) => {
    if (index) bytes[offset++] = 0x2c;
    bytes.set(part, offset);
    offset += part.byteLength;
  });
  bytes[offset] = 0x5d;
  return bytes;
}

function decodeBindingsSidecar(bytes) {
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  return Array.isArray(parsed) ? parsed : [];
}

// A checkpoint's binding records (one per native object: 43 641 on Musterdorf-1120's map) lived inline in the ring entry
// of the manifest, so every save after a checkpoint structured-cloned them again on the main thread: ~245 ms of each of
// the journal's two or three saves per commit and Undo in the cloud, ~0.5 s on the PC, from the 20th commit on
// (journal-saves-hold-every-commit). They are written once, beside the checkpoint's bytes, when the checkpoint enters
// the ring, and read back only when the record is loaded.
function checkpointBindingsFileName(documentKey, revision) {
  return `${checkpointKey(documentKey)}-checkpoint-bindings-${revision}-${Date.now().toString(36)}-${blockFileSequence += 1}.json`;
}

/**
 * Binding records of a snapshot resource. A snapshot the worker retained
 * itself arrives with its records pre-encoded (`bindingsSidecar`, the exact
 * sidecar encoding) instead of as an array; decode only when the records are
 * really needed as objects.
 */
export function resourceBindingRecords(resource) {
  if (Array.isArray(resource?.bindings) && resource.bindings.length) return resource.bindings;
  const sidecar = resource?.bindingsSidecar;
  if (sidecar instanceof Uint8Array && sidecar.byteLength) return decodeBindingsSidecar(sidecar);
  return Array.isArray(resource?.bindings) ? resource.bindings : [];
}

// A checkpoint's records as the kernel hands them over: pre-encoded by the worker (`checkpointBindingsSidecar`, exactly
// `encodeBindingsSidecar(records)`, with `checkpointBindingsCount`) or as an array (fakes, recovered records).
function checkpointStateBindings(state) {
  return resourceBindingRecords({
    bindings: state?.checkpointBindings,
    bindingsSidecar: state?.checkpointBindingsSidecar,
  });
}

function checkpointStateSidecar(state) {
  const sidecar = state?.checkpointBindingsSidecar;
  return sidecar instanceof Uint8Array && sidecar.byteLength && Number.isSafeInteger(state.checkpointBindingsCount)
    ? { bytes: sidecar, count: state.checkpointBindingsCount }
    : null;
}

function resourceBindingCount(resource) {
  if (resource?.bindingsSidecar instanceof Uint8Array && Number.isSafeInteger(resource.bindingsCount)) {
    return resource.bindingsCount;
  }
  return Array.isArray(resource?.bindings) ? resource.bindings.length : 0;
}

function resourceMetadata(resource, storage = {}) {
  const {
    bytes: _bytes,
    fileName: _fileName,
    indexedDbKey: _indexedDbKey,
    byteLength: _byteLength,
    bindingsSidecar: _bindingsSidecar,
    bindingsSidecarBlocks: _bindingsSidecarBlocks,
    ...metadata
  } = resource || {};
  return {
    ...metadata,
    bytes: storage.bytes || null,
    fileName: storage.fileName || null,
    indexedDbKey: storage.indexedDbKey || null,
    byteLength: Number(storage.byteLength || 0),
  };
}

function resourceStorageKey(documentKey, hash) {
  return JSON.stringify([String(documentKey), String(hash)]);
}

function checkpointKey(documentKey) {
  let hash = 2166136261;
  for (const char of String(documentKey)) {
    hash ^= char.codePointAt(0) || 0;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function validCheckpointRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function normalizeCheckpointRing(record) {
  if (Array.isArray(record?.checkpointRing)) {
    return record.checkpointRing.filter(entry => (
      validCheckpointRevision(entry?.revision) && Number(entry?.byteLength || 0) > 0
    ));
  }
  const revision = record?.checkpointRevision;
  const byteLength = asBytes(record?.checkpointBytes).byteLength ||
    Number(record?.checkpointByteLength || 0);
  if (validCheckpointRevision(revision) && byteLength > 0) {
    return [{
      revision,
      bindings: record.checkpointBindings || [],
      bytes: record.checkpointBytes || null,
      fileName: record.checkpointFile || null,
      byteLength,
      createdAt: Number(record.updatedAt || Date.now()),
    }];
  }
  return [];
}

function boundedCheckpointRing(entries, { byteLimit, countLimit }) {
  const byRevision = new Map();
  for (const entry of entries) {
    if (validCheckpointRevision(entry?.revision) && Number(entry?.byteLength || 0) > 0) {
      byRevision.set(entry.revision, entry);
    }
  }
  let ring = [...byRevision.values()].sort((left, right) => left.revision - right.revision);
  if (ring.length > countLimit) {
    if (countLimit <= 1) {
      ring = ring.slice(-1);
    } else {
      const first = ring[0];
      ring = [first, ...ring.slice(-(countLimit - 1))];
    }
  }
  while (
    ring.length > 1 &&
    ring.reduce((total, entry) => total + Number(entry.byteLength || 0), 0) > byteLimit
  ) {
    ring.splice(ring.length > 2 ? 1 : 0, 1);
  }
  return ring;
}

function quotaError(message) {
  if (typeof DOMException === 'function') return new DOMException(message, 'QuotaExceededError');
  const error = new Error(message);
  error.name = 'QuotaExceededError';
  return error;
}

function retainedDocumentKeySet(value) {
  if (value == null || typeof value === 'string' || typeof value[Symbol.iterator] !== 'function') {
    return null;
  }
  try {
    const keys = new Set(value);
    return [...keys].every(key => typeof key === 'string' && key) ? keys : null;
  } catch {
    return null;
  }
}

/**
 * Durable typed-command storage. Journal rows contain typed command batches,
 * content-addressed resources, and a byte-bounded checkpoint ring. When OPFS
 * is available, checkpoint bytes are written before the IndexedDB manifest is
 * atomically advanced; IndexedDB remains the complete fallback.
 */
const writerRowKey = documentKey => `#writer:${documentKey}`;
const openTextRowKey = documentKey => `#open-text:${documentKey}`;

// A kernel numbers its journal writes (`state.saveOrder`): writes run side by side, and one that finishes after a newer
// write of the same kernel must not put its older state over it (the newer one already holds everything it held).
// A skipped write returns once the newer one is durable (its caller relies on the state it held being written).
function staleSave(newest, documentKey, order) {
  const written = newest.get(documentKey);
  if (!order || typeof order.writer !== 'string' || !Number.isSafeInteger(order.sequence)) return null;
  if (written?.writer === order.writer && written.sequence > order.sequence) return written;
  newest.set(documentKey, { writer: order.writer, sequence: order.sequence, done: null });
  return null;
}

export class IndexedDbCommandJournalStore {
  #dbName;
  #indexedDb;
  #storageManager;
  #openPromise = null;
  #checkpointByteLimit;
  #resourceByteLimit;
  #opfsResourceByteLimit;
  #checkpointCount;
  #opfsRootPromise = null;
  // The row this store wrote last per document (w16-leadin): a save read it back first, 10-90 ms on the commit's
  // path (Musterdorf-1120). One writer holds a document (writer lease) and reads it with load() before its first write;
  // load, delete and any failed write forget it.
  #lastSaved = new Map();
  #newestSave = new Map();
  #writerId;
  #watch;

  constructor({
    dbName = DEFAULT_DB_NAME,
    checkpointByteLimit = DEFAULT_CHECKPOINT_RING_BYTES,
    resourceByteLimit = DEFAULT_RESOURCE_BYTES,
    opfsResourceByteLimit = DEFAULT_OPFS_RESOURCE_BYTES,
    checkpointCount = DEFAULT_CHECKPOINT_COUNT,
    indexedDb = globalThis.indexedDB,
    storageManager = globalThis.navigator?.storage,
    // The tab that writes (document-ownership.js); a document another tab has claimed since is refused.
    writerId = '',
    // Notices a storage that does not answer (storage-watch.js).
    watch = null,
  } = {}) {
    this.#watch = watch;
    this.#dbName = dbName;
    this.#writerId = writerId;
    this.#indexedDb = indexedDb;
    this.#storageManager = storageManager;
    this.#checkpointByteLimit = Math.max(1, Number(checkpointByteLimit));
    this.#resourceByteLimit = Math.max(1, Number(resourceByteLimit));
    this.#opfsResourceByteLimit = Math.max(this.#resourceByteLimit, Number(opfsResourceByteLimit));
    this.#checkpointCount = Math.max(1, Number(checkpointCount));
  }

  async load(documentKey) {
    this.#lastSaved.delete(documentKey);
    this.#newestSave.delete(documentKey);
    const record = await this.#get(documentKey);
    if (!record) return null;
    const ring = normalizeCheckpointRing(record);
    const active = ring.at(-1) || null;
    let checkpointBytes = asBytes(active?.bytes);
    if (!checkpointBytes.byteLength && active?.fileName) {
      checkpointBytes = await this.#readOpfs(active.fileName);
    }
    let checkpointBindings = active?.bindings || [];
    if (active?.bindingsFileName && !checkpointBindings.length) {
      const sidecar = await this.#readOpfs(active.bindingsFileName);
      let decoded = null;
      try {
        decoded = sidecar.byteLength ? decodeBindingsSidecar(sidecar) : null;
      } catch {
        decoded = null;
      }
      if (decoded && decoded.length === Number(active.bindingsCount ?? decoded.length)) {
        checkpointBindings = decoded;
      } else {
        // Without its binding records the checkpoint cannot seed the engine: recover as without its bytes.
        checkpointBytes = new Uint8Array();
      }
    }
    return {
      ...record,
      checkpointRing: ring,
      checkpointRevision: active?.revision || 0,
      checkpointBindings,
      checkpointBytes: checkpointBytes.byteLength ? checkpointBytes : null,
      checkpointStorage: active?.fileName ? 'opfs' : 'indexeddb',
      checkpointRingBytes: ring.reduce((total, item) => total + Number(item.byteLength || 0), 0),
    };
  }

  async loadResource(documentKey, hash) {
    const record = await this.#get(documentKey);
    const resource = (record?.resources || []).find(candidate => candidate?.hash === hash);
    if (!resource) return null;
    let bytes = asBytes(resource.bytes);
    if (!bytes.byteLength && resource.fileName) bytes = await this.#readOpfs(resource.fileName);
    if (!bytes.byteLength && resource.indexedDbKey) {
      bytes = asBytes((await this.#getResource(resource.indexedDbKey))?.bytes);
    }
    if (!bytes.byteLength || bytes.byteLength !== Number(resource.byteLength || bytes.byteLength)) {
      throw new Error(`PDF recovery resource is unavailable: ${hash}`);
    }
    let bindings = Array.isArray(resource.bindings) ? resource.bindings : [];
    if (resource.bindingsFileName && !bindings.length) {
      const sidecar = await this.#readOpfs(resource.bindingsFileName);
      if (!sidecar.byteLength) throw new Error(`PDF recovery resource bindings are unavailable: ${hash}`);
      bindings = decodeBindingsSidecar(sidecar);
    } else if (Array.isArray(resource.bindingsBlocks) && resource.bindingsBlocks.length && !bindings.length) {
      const files = new Map();
      const parts = [];
      for (const block of resource.bindingsBlocks) {
        if (!files.has(block?.fileName)) files.set(block?.fileName, await this.#readOpfs(block?.fileName));
        const file = files.get(block?.fileName);
        const offset = Number(block?.offset || 0);
        const length = Number(block?.length);
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 ||
            offset + length > file.byteLength) {
          throw new Error(`PDF recovery resource bindings are unavailable: ${hash}`);
        }
        parts.push(file.subarray(offset, offset + length));
      }
      bindings = decodeBindingsSidecar(joinSidecarBlocks(parts));
    }
    return { ...resource, bytes, bindings };
  }

  save(documentKey, state) {
    if (!this.#watch) return this.#save(documentKey, state);
    return this.#watch.run(() => this.#save(documentKey, state), resourceBytes(state.resources) + asBytes(state.checkpointBytes).byteLength);
  }

  async #save(documentKey, state) {
    const previous = this.#lastSaved.get(documentKey) || await this.#get(documentKey);
    this.#lastSaved.delete(documentKey);
    const previousRing = normalizeCheckpointRing(previous);
    const previousResources = new Map((previous?.resources || []).map(resource => [resource.hash, resource]));
    // Sidecar blocks already on disk, by block ID: the earlier snapshots' and those written by this save.
    const storedBlocks = new Map();
    for (const resource of previousResources.values()) {
      for (const block of Array.isArray(resource.bindingsBlocks) ? resource.bindingsBlocks : []) {
        if (typeof block?.id === 'string' && typeof block.fileName === 'string') storedBlocks.set(block.id, block);
      }
    }
    const resources = [];
    const createdResourceFiles = [];
    const createdResourceKeys = [];
    const seenResourceHashes = new Set();
    for (const resource of state.resources || []) {
      if (typeof resource?.hash !== 'string' || !resource.hash || seenResourceHashes.has(resource.hash)) continue;
      seenResourceHashes.add(resource.hash);
      const prior = previousResources.get(resource.hash);
      const incomingBytes = asBytes(resource.bytes);
      if (prior && (prior.fileName || prior.indexedDbKey)) {
        resources.push(resourceMetadata({
          ...prior,
          ...resource,
          // Keep the already-written sidecar instead of re-cloning the bindings.
          ...(prior.bindingsFileName || prior.bindingsBlocks?.length
            ? { bindings: [], bindingsFileName: prior.bindingsFileName || null,
                bindingsBlocks: prior.bindingsBlocks?.length ? prior.bindingsBlocks : null,
                bindingsCount: prior.bindingsCount }
            : { bindingsFileName: null, bindingsBlocks: null, bindingsCount: undefined }),
        }, {
          bytes: null,
          fileName: prior.fileName,
          indexedDbKey: prior.indexedDbKey,
          byteLength: Number(prior.byteLength || asBytes(prior.bytes).byteLength),
        }));
        continue;
      }
      const resourceBody = incomingBytes.byteLength ? incomingBytes : asBytes(prior?.bytes);
      if (!resourceBody.byteLength) {
        throw new Error(`PDF recovery resource bytes are unavailable: ${resource.hash}`);
      }
      const fileName = await this.#writeOpfsResource(documentKey, resource.hash, resourceBody);
      if (fileName) createdResourceFiles.push(fileName);
      let indexedDbKey = null;
      if (!fileName) {
        const stored = await this.#writeIndexedDbResource(
          documentKey,
          resource.hash,
          resourceBody,
        );
        indexedDbKey = stored.key;
        if (stored.created) createdResourceKeys.push(stored.key);
      }
      // A sidecar name from another machine's journal (portable import) is
      // meaningless here; only a file written by this store counts.
      let bindingsStorage = { bindingsFileName: null, bindingsBlocks: null, bindingsCount: undefined };
      const bindingCount = resourceBindingCount(resource);
      const ranges = bindingCount >= RESOURCE_BINDINGS_SIDECAR_MIN_ENTRIES ? sidecarBlocks(resource) : null;
      if (ranges) {
        // The blocks not on disk yet go into one new file, one after the other.
        const missing = ranges.filter(range => !storedBlocks.has(range.id));
        const packLength = missing.reduce((total, range) => total + range.end - range.start, 0);
        const packOffsets = new Map();
        let pack = null;
        if (missing.length === ranges.length) {
          pack = resource.bindingsSidecar.subarray(1, resource.bindingsSidecar.byteLength - 1);
          for (const range of missing) packOffsets.set(range.id, range.start - 1);
        } else if (missing.length) {
          pack = new Uint8Array(packLength);
          let offset = 0;
          for (const range of missing) {
            pack.set(resource.bindingsSidecar.subarray(range.start, range.end), offset);
            packOffsets.set(range.id, offset);
            offset += range.end - range.start;
          }
        }
        // Unique per write: a delayed removal of an earlier file never hits this one.
        const packFileName = pack ? await this.#writeOpfsFile(
          `${checkpointKey(documentKey)}-resource-bindings-${Date.now().toString(36)}-${blockFileSequence += 1}.json`,
          pack,
        ) : null;
        if (!pack || packFileName) {
          if (packFileName) createdResourceFiles.push(packFileName);
          const blocks = ranges.map(({ id, start, end }) => {
            if (!storedBlocks.has(id)) {
              storedBlocks.set(id, { id, fileName: packFileName, offset: packOffsets.get(id), length: end - start });
            }
            return storedBlocks.get(id);
          });
          bindingsStorage = { bindings: [], bindingsFileName: null, bindingsBlocks: blocks, bindingsCount: bindingCount };
        }
      }
      if (bindingCount >= RESOURCE_BINDINGS_SIDECAR_MIN_ENTRIES && !bindingsStorage.bindingsBlocks) {
        const bindingsFileName = await this.#writeOpfsResource(
          documentKey,
          `${resource.hash}-bindings`,
          resource.bindingsSidecar instanceof Uint8Array && !resource.bindings?.length
            ? resource.bindingsSidecar
            : encodeBindingsSidecar(resource.bindings),
        );
        if (bindingsFileName) {
          createdResourceFiles.push(bindingsFileName);
          bindingsStorage = { bindings: [], bindingsFileName, bindingsCount: bindingCount };
        }
      }
      // Without a sidecar file the records stay inline in the manifest.
      if (!bindingsStorage.bindingsFileName && !bindingsStorage.bindingsBlocks &&
          resource.bindingsSidecar instanceof Uint8Array) {
        bindingsStorage = { ...bindingsStorage, bindings: resourceBindingRecords(resource) };
      }
      resources.push(resourceMetadata({ ...resource, ...bindingsStorage }, {
        bytes: null,
        fileName,
        indexedDbKey,
        byteLength: resourceBody.byteLength,
      }));
    }
    const inlineResourceBytes = resources.reduce(
      (total, resource) => total + asBytes(resource.bytes).byteLength,
      0,
    );
    const totalResourceBytes = resourceBytes(resources);
    if (
      inlineResourceBytes > this.#resourceByteLimit ||
      totalResourceBytes > this.#opfsResourceByteLimit
    ) {
      for (const fileName of createdResourceFiles) await this.#removeOpfs(fileName);
      for (const key of createdResourceKeys) await this.#deleteResource(key);
      throw quotaError('PDF recovery resources exceed the configured byte budget.');
    }
    let ring = previousRing;
    let createdCheckpointFile = null;
    const createdBindingsFiles = [];
    // Binding records go beside the checkpoint (OPFS); without OPFS they stay inline, as the bytes do.
    // `sidecar`: the records already encoded by the worker (written as they are, no JSON on the main thread).
    const bindingsOutOfLine = async (entryRevision, bindings, sidecar = null) => {
      const count = sidecar ? sidecar.count : Array.isArray(bindings) ? bindings.length : 0;
      if (count < RESOURCE_BINDINGS_SIDECAR_MIN_ENTRIES) return null;
      const bindingsFileName = await this.#writeOpfsFile(
        checkpointBindingsFileName(documentKey, entryRevision),
        sidecar ? sidecar.bytes : encodeBindingsSidecar(bindings),
      );
      if (!bindingsFileName) return null;
      createdBindingsFiles.push(bindingsFileName);
      return { bindings: [], bindingsFileName, bindingsCount: count };
    };
    // A ring written before (or without OPFS at the time) keeps its records inline: move them out once.
    if (ring.some(entry => Array.isArray(entry.bindings) && entry.bindings.length >= RESOURCE_BINDINGS_SIDECAR_MIN_ENTRIES)) {
      const moved = [];
      for (const entry of ring) {
        const outOfLine = await bindingsOutOfLine(entry.revision, entry.bindings);
        moved.push(outOfLine ? { ...entry, ...outOfLine } : entry);
      }
      ring = moved;
    }
    const revision = state.checkpointRevision;
    const bytes = asBytes(state.checkpointBytes);
    if (validCheckpointRevision(revision) && bytes.byteLength && !ring.some(entry => entry.revision === revision)) {
      if (bytes.byteLength > this.#checkpointByteLimit) {
        for (const fileName of createdBindingsFiles) await this.#removeOpfs(fileName);
        throw quotaError('A PDF checkpoint exceeds the configured checkpoint byte budget.');
      }
      const fileName = await this.#writeOpfs(documentKey, revision, bytes);
      createdCheckpointFile = fileName;
      const sidecar = checkpointStateSidecar(state);
      const bindingsStorage = fileName
        ? await bindingsOutOfLine(revision, sidecar ? null : state.checkpointBindings || [], sidecar)
        : null;
      ring = boundedCheckpointRing([
        ...ring,
        {
          revision,
          // Decoded only where the records stay inline (no OPFS, small sets).
          bindings: bindingsStorage ? [] : checkpointStateBindings(state),
          bindingsFileName: null,
          ...(bindingsStorage || {}),
          bytes: fileName ? null : bytes.slice(),
          fileName,
          byteLength: bytes.byteLength,
          createdAt: Date.now(),
        },
      ], {
        byteLimit: this.#checkpointByteLimit,
        countLimit: this.#checkpointCount,
      });
    }
    const active = ring.at(-1) || null;
    const record = {
      documentKey,
      version: 2,
      updatedAt: Date.now(),
      checkpointRevision: active?.revision || 0,
      checkpointBytes: active && !active.fileName ? active.bytes : null,
      checkpointFile: active?.fileName || null,
      checkpointByteLength: active?.byteLength || 0,
      // Inline only while the records are (the ring entry names their file otherwise); the manifest never holds them twice.
      checkpointBindings: active?.bindingsFileName ? [] : active?.bindings || [],
      checkpointRing: ring,
      resources,
      entries: state.entries || [],
    };
    // Checked right before the put: IndexedDB runs the puts in the order they are made.
    const newer = staleSave(this.#newestSave, documentKey, state.saveOrder);
    if (newer) {
      await newer.done;
      return record;
    }
    try {
      const put = this.#putRow(record);
      const marker = this.#newestSave.get(documentKey);
      if (marker && state.saveOrder && marker.writer === state.saveOrder.writer &&
          marker.sequence === state.saveOrder.sequence) marker.done = put;
      await put;
      this.#lastSaved.set(documentKey, record);
    } catch (error) {
      // OPFS is written first so a committed manifest never points at a
      // partial checkpoint. If the later IDB transaction aborts, remove the
      // unreferenced file instead of leaving recovery storage stranded.
      if (createdCheckpointFile) await this.#removeOpfs(createdCheckpointFile);
      for (const fileName of createdBindingsFiles) await this.#removeOpfs(fileName);
      for (const fileName of createdResourceFiles) await this.#removeOpfs(fileName);
      for (const key of createdResourceKeys) await this.#deleteResource(key);
      throw error;
    }
    const retained = new Set(ring.flatMap(entry => [entry.fileName, entry.bindingsFileName]).filter(Boolean));
    for (const entry of previousRing) {
      if (entry.fileName && !retained.has(entry.fileName)) void this.#removeOpfs(entry.fileName);
      if (entry.bindingsFileName && !retained.has(entry.bindingsFileName)) void this.#removeOpfs(entry.bindingsFileName);
    }
    const retainedResources = new Set(resources
      .flatMap(resource => [resource.fileName, resource.bindingsFileName,
        ...(resource.bindingsBlocks || []).map(block => block.fileName)])
      .filter(Boolean));
    const retainedResourceKeys = new Set(resources.map(resource => resource.indexedDbKey).filter(Boolean));
    for (const resource of previousResources.values()) {
      if (resource.fileName && !retainedResources.has(resource.fileName)) {
        void this.#removeOpfs(resource.fileName);
      }
      if (resource.bindingsFileName && !retainedResources.has(resource.bindingsFileName)) {
        void this.#removeOpfs(resource.bindingsFileName);
      }
      for (const block of resource.bindingsBlocks || []) {
        if (block?.fileName && !retainedResources.has(block.fileName)) {
          retainedResources.add(block.fileName);
          void this.#removeOpfs(block.fileName);
        }
      }
      if (resource.indexedDbKey && !retainedResourceKeys.has(resource.indexedDbKey)) {
        void this.#deleteResource(resource.indexedDbKey);
      }
    }
    return record;
  }

  async clear(documentKey) {
    const result = await this.deleteDocument(documentKey);
    const blockingError = result.errors.find(error => (
      error.scope === 'document-key' || error.scope === 'indexeddb'
    ));
    if (blockingError) throw new Error(blockingError.message);
    return result;
  }

  /**
   * Best-effort deletion for a document that has been explicitly closed. The
   * checkpoint prefix sweep also removes OPFS files stranded before a manifest
   * write. Cleanup failures are returned instead of rejecting the UI action.
   */
  async deleteDocument(documentKey) {
    this.#newestSave.delete(documentKey);
    const result = {
      documentKey,
      removed: false,
      checkpointFilesRemoved: [],
      resourceFilesRemoved: [],
      resourceRecordsRemoved: [],
      errors: [],
    };
    if (typeof documentKey !== 'string' || !documentKey) {
      result.errors.push({ scope: 'document-key', message: 'A non-empty document key is required.' });
      return result;
    }
    let previous;
    this.#lastSaved.delete(documentKey);
    try {
      previous = await this.#get(documentKey);
      await this.#deleteRow(documentKey);
      result.removed = Boolean(previous);
    } catch (error) {
      result.errors.push({ scope: 'indexeddb', message: String(error?.message || error) });
      return result;
    }
    try {
      const records = await this.#allResources();
      for (const resource of records.filter(candidate => candidate?.documentKey === documentKey)) {
        await this.#deleteResource(resource.key);
        result.resourceRecordsRemoved.push(resource.key);
      }
    } catch (error) {
      result.errors.push({ scope: 'indexeddb-resource', message: String(error?.message || error) });
    }
    const manifestFiles = new Set(normalizeCheckpointRing(previous)
      .flatMap(entry => [entry.fileName, entry.bindingsFileName])
      .filter(Boolean));
    const prefix = `${checkpointKey(documentKey)}-`;
    const listing = await this.#listOpfsFiles();
    if (listing.error) {
      result.errors.push({ scope: 'opfs-list', message: listing.error });
    }
    for (const fileName of new Set([
      ...manifestFiles,
      ...listing.files.filter(name => name.startsWith(prefix)),
    ])) {
      const removal = await this.#removeOpfs(fileName);
      if (removal.error) {
        result.errors.push({ scope: 'opfs-remove', fileName, message: removal.error });
      } else if (removal.removed) {
        (fileName.includes('-resource-')
          ? result.resourceFilesRemoved
          : result.checkpointFilesRemoved).push(fileName);
      }
    }
    return result;
  }

  /**
   * Remove journal rows and checkpoint files for documents absent from the
   * caller's active workspace. Passing the retained keys is mandatory so an
   * active writer's current and concurrently-created OPFS files stay protected.
   */
  async cleanupOrphans(retainedDocumentKeys) {
    const result = {
      retained: [],
      removed: [],
      checkpointFilesRemoved: [],
      resourceFilesRemoved: [],
      resourceRecordsRemoved: [],
      errors: [],
    };
    const retained = retainedDocumentKeySet(retainedDocumentKeys);
    if (!retained) {
      result.errors.push({
        scope: 'retained-document-keys',
        message: 'An explicit iterable of non-empty retained document keys is required.',
      });
      return result;
    }
    result.retained = [...retained];
    let records;
    try {
      records = await this.#all();
    } catch (error) {
      result.errors.push({ scope: 'indexeddb-list', message: String(error?.message || error) });
      return result;
    }

    const protectedDocumentKeys = new Set(retained);
    for (const record of records) {
      const documentKey = record?.documentKey;
      if (typeof documentKey !== 'string' || !documentKey || retained.has(documentKey)) continue;
      try {
        this.#lastSaved.delete(documentKey);
        await this.#deleteRow(documentKey);
        result.removed.push(documentKey);
        const resources = await this.#allResources();
        for (const resource of resources.filter(candidate => candidate?.documentKey === documentKey)) {
          await this.#deleteResource(resource.key);
          result.resourceRecordsRemoved.push(resource.key);
        }
      } catch (error) {
        protectedDocumentKeys.add(documentKey);
        result.errors.push({
          scope: 'indexeddb-delete',
          documentKey,
          message: String(error?.message || error),
        });
      }
    }

    const protectedPrefixes = [...protectedDocumentKeys].map(key => `${checkpointKey(key)}-`);
    const listing = await this.#listOpfsFiles();
    if (listing.error) {
      result.errors.push({ scope: 'opfs-list', message: listing.error });
      return result;
    }
    for (const fileName of listing.files) {
      if (protectedPrefixes.some(prefix => fileName.startsWith(prefix))) continue;
      const removal = await this.#removeOpfs(fileName);
      if (removal.error) {
        result.errors.push({ scope: 'opfs-remove', fileName, message: removal.error });
      } else if (removal.removed) {
        (fileName.includes('-resource-')
          ? result.resourceFilesRemoved
          : result.checkpointFilesRemoved).push(fileName);
      }
    }
    return result;
  }

  async #get(documentKey) {
    return await this.#request('readonly', store => store.get(documentKey)) || null;
  }

  async #all() {
    return await this.#request('readonly', store => store.getAll()) || [];
  }

  /** From here on only this store's tab may save the documents (saves other tabs began before are complete). */
  async claim(documentKeys) {
    for (const documentKey of documentKeys) {
      this.#lastSaved.delete(documentKey);
      await this.#request('readwrite', store => store.put({
        key: writerRowKey(documentKey), documentKey, writer: this.#writerId,
      }), RESOURCE_STORE_NAME);
    }
  }

  /**
   * The words of a field that is still open (persistence/open-text.js), or null to take them away. A small row of the
   * document: it goes with the others in deleteDocument. Not written once another tab has claimed the document.
   */
  async saveOpenText(documentKey, entry) {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(RESOURCE_STORE_NAME, 'readwrite');
      let written = false;
      transaction.oncomplete = () => resolve(written);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('The open text was not stored.'));
      const rows = transaction.objectStore(RESOURCE_STORE_NAME);
      const claimed = rows.get(writerRowKey(documentKey));
      claimed.onsuccess = () => {
        if (this.#writerId && claimed.result && claimed.result.writer !== this.#writerId) return;
        written = true;
        if (entry) rows.put({ key: openTextRowKey(documentKey), documentKey, entry });
        else rows.delete(openTextRowKey(documentKey));
      };
    });
  }

  async loadOpenText(documentKey) {
    return (await this.#getResource(openTextRowKey(documentKey)))?.entry || null;
  }

  // The row, unless another tab has claimed the document: checked in the transaction that writes it, so a tab that was
  // frozen while the other took over cannot put its older journal over the newer one.
  async #putRow(record) {
    if (!this.#writerId) return this.#request('readwrite', store => store.put(record));
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      let refusal = null;
      const transaction = db.transaction([STORE_NAME, RESOURCE_STORE_NAME], 'readwrite');
      transaction.oncomplete = () => resolve(undefined);
      transaction.onerror = () => reject(refusal || transaction.error);
      transaction.onabort = () => reject(refusal || transaction.error ||
        new Error('The PDF journal readwrite transaction was aborted.'));
      const claimed = transaction.objectStore(RESOURCE_STORE_NAME).get(writerRowKey(record.documentKey));
      claimed.onsuccess = () => {
        if (claimed.result && claimed.result.writer !== this.#writerId) {
          refusal = new Error('This PDF is being edited in another tab.');
          refusal.code = 'writer-lease-unavailable';
          transaction.abort();
          return;
        }
        try {
          transaction.objectStore(STORE_NAME).put(record);
        } catch (error) {
          refusal = error;
          transaction.abort();
        }
      };
    });
  }

  async #deleteRow(documentKey) {
    await this.#request('readwrite', store => store.delete(documentKey));
  }

  async #getResource(key) {
    return await this.#request('readonly', store => store.get(key), RESOURCE_STORE_NAME) || null;
  }

  async #allResources() {
    return await this.#request('readonly', store => store.getAll(), RESOURCE_STORE_NAME) || [];
  }

  async #writeIndexedDbResource(documentKey, hash, bytes) {
    const key = resourceStorageKey(documentKey, hash);
    const existing = await this.#getResource(key);
    if (existing) return { key, created: false };
    await this.#request('readwrite', store => store.put({
      key,
      documentKey,
      hash,
      bytes: bytes.slice(),
    }), RESOURCE_STORE_NAME);
    return { key, created: true };
  }

  async #deleteResource(key) {
    await this.#request('readwrite', store => store.delete(key), RESOURCE_STORE_NAME);
  }

  async #request(mode, createRequest, storeName = STORE_NAME) {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      let settled = false;
      let requestResult;
      let request;
      let transaction;
      const finish = value => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const fail = error => {
        if (settled) return;
        settled = true;
        reject(error || new Error(`The PDF journal ${mode} transaction failed.`));
      };
      try {
        transaction = db.transaction(storeName, mode);
        const supportsCompletion = 'oncomplete' in transaction;
        if (supportsCompletion) {
          transaction.oncomplete = () => finish(requestResult);
          transaction.onerror = () => fail(transaction.error || request?.error);
          transaction.onabort = () => fail(transaction.error || request?.error || new Error(
            `The PDF journal ${mode} transaction was aborted.`,
          ));
        }
        request = createRequest(transaction.objectStore(storeName));
        request.onsuccess = () => {
          requestResult = request.result;
          // Lightweight injected stores used outside a browser may not expose
          // transaction completion events. Real IndexedDB resolves only after
          // oncomplete, which is the durability boundary.
          if (!supportsCompletion) finish(requestResult);
        };
        request.onerror = () => fail(request.error || transaction.error);
      } catch (error) {
        fail(error);
      }
    });
  }

  #open() {
    if (this.#openPromise) return this.#openPromise;
    if (!this.#indexedDb?.open) {
      return Promise.reject(new Error('IndexedDB is unavailable for the PDF command journal.'));
    }
    this.#openPromise = new Promise((resolve, reject) => {
      const request = this.#indexedDb.open(this.#dbName, 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'documentKey' });
        }
        if (!request.result.objectStoreNames.contains(RESOURCE_STORE_NAME)) {
          request.result.createObjectStore(RESOURCE_STORE_NAME, { keyPath: 'key' });
        }
      };
      request.onblocked = () => reject(new Error(
        `PDF recovery storage upgrade is blocked. Close other ${product().appName} tabs and reopen this document.`,
      ));
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
    return this.#openPromise;
  }

  async #opfsRoot() {
    if (this.#opfsRootPromise) return this.#opfsRootPromise;
    this.#opfsRootPromise = (async () => {
      try {
        const storageRoot = await this.#storageManager?.getDirectory?.();
        return await storageRoot?.getDirectoryHandle?.('fernwork-pdf-checkpoints', { create: true }) || null;
      } catch {
        return null;
      }
    })();
    return this.#opfsRootPromise;
  }

  async #writeOpfs(documentKey, revision, bytes) {
    const root = await this.#opfsRoot();
    if (!root) return null;
    const fileName = `${checkpointKey(documentKey)}-${revision}-${Date.now()}.pdf`;
    try {
      const handle = await root.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return fileName;
    } catch {
      await this.#removeOpfs(fileName);
      return null;
    }
  }

  async #writeOpfsResource(documentKey, hash, bytes) {
    return this.#writeOpfsFile(`${checkpointKey(documentKey)}-resource-${checkpointKey(hash)}-${Date.now()}.bin`, bytes);
  }

  async #writeOpfsFile(fileName, bytes) {
    const root = await this.#opfsRoot();
    if (!root) return null;
    try {
      const handle = await root.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return fileName;
    } catch {
      await this.#removeOpfs(fileName);
      return null;
    }
  }

  async #readOpfs(fileName) {
    try {
      const root = await this.#opfsRoot();
      const handle = await root?.getFileHandle(fileName);
      const file = await handle?.getFile();
      return file ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
    } catch {
      return new Uint8Array();
    }
  }

  async #listOpfsFiles() {
    const root = await this.#opfsRoot();
    if (!root?.entries) return { files: [], error: null };
    try {
      const files = [];
      for await (const [name, handle] of root.entries()) {
        if (!handle?.kind || handle.kind === 'file') files.push(name);
      }
      return { files, error: null };
    } catch (error) {
      return { files: [], error: String(error?.message || error) };
    }
  }

  async #removeOpfs(fileName) {
    try {
      const root = await this.#opfsRoot();
      if (!root?.removeEntry) return { removed: false, error: null };
      await root.removeEntry(fileName);
      return { removed: true, error: null };
    } catch (error) {
      if (error?.name === 'NotFoundError') return { removed: false, error: null };
      return { removed: false, error: String(error?.message || error) };
    }
  }
}

export class MemoryCommandJournalStore {
  #records = new Map();
  #newestSave = new Map();
  #checkpointByteLimit;
  #resourceByteLimit;
  #checkpointCount;

  constructor({
    checkpointByteLimit = DEFAULT_CHECKPOINT_RING_BYTES,
    resourceByteLimit = DEFAULT_RESOURCE_BYTES,
    checkpointCount = DEFAULT_CHECKPOINT_COUNT,
  } = {}) {
    this.#checkpointByteLimit = checkpointByteLimit;
    this.#resourceByteLimit = resourceByteLimit;
    this.#checkpointCount = checkpointCount;
  }

  async load(documentKey) {
    this.#newestSave.delete(documentKey);
    const record = this.#records.get(documentKey);
    return record ? structuredClone(record) : null;
  }

  async loadResource(documentKey, hash) {
    const resource = this.#records.get(documentKey)?.resources
      ?.find(candidate => candidate?.hash === hash);
    return resource ? structuredClone(resource) : null;
  }

  // Stored resource and checkpoint entries are immutable: their bytes are
  // copied once, when they first arrive, and later saves reuse the entry, as
  // the IndexedDB store keeps an already written OPFS file. Copying and
  // structured-cloning every snapshot of the history on every save was
  // quadratic in the history (the corpus harness spent 180 s of one undo run
  // there). Like the IndexedDB store, `save` returns the manifest without
  // resource bytes; `load` and `loadResource` still return private copies.
  async save(documentKey, state) {
    const previous = this.#records.get(documentKey);
    const previousResources = new Map((previous?.resources || []).map(resource => [resource.hash, resource]));
    const resources = [];
    const seenResourceHashes = new Set();
    for (const resource of state.resources || []) {
      if (typeof resource?.hash !== 'string' || !resource.hash || seenResourceHashes.has(resource.hash)) continue;
      seenResourceHashes.add(resource.hash);
      const bytes = asBytes(resource.bytes);
      const prior = previousResources.get(resource.hash);
      const priorBytes = asBytes(prior?.bytes);
      const retainedBytes = priorBytes.byteLength && (!bytes.byteLength || bytes.byteLength === priorBytes.byteLength)
        ? priorBytes
        : bytes.byteLength ? bytes.slice() : priorBytes;
      if (!retainedBytes.byteLength) {
        throw new Error(`PDF recovery resource bytes are unavailable: ${resource.hash}`);
      }
      const {
        bytes: _bytes, bindingsSidecar: _sidecar, bindingsSidecarBlocks: _blocks, bindings: incomingBindings, ...metadata
      } = resource;
      // A resource is content-addressed: once stored, its binding records are
      // kept (the IndexedDB store keeps its written sidecar the same way).
      const bindingRecords = Array.isArray(prior?.bindings) && prior.bindings.length
        ? prior.bindings
        : resource.bindingsSidecar instanceof Uint8Array
          ? structuredClone(resourceBindingRecords(resource))
          : incomingBindings !== undefined ? structuredClone(incomingBindings) : prior?.bindings;
      resources.push(Object.freeze(resourceMetadata({
        ...prior,
        ...structuredClone(metadata),
        ...(bindingRecords !== undefined ? { bindings: bindingRecords } : {}),
      }, {
        bytes: retainedBytes,
        byteLength: retainedBytes.byteLength,
      })));
    }
    if (resourceBytes(resources) > this.#resourceByteLimit) {
      throw quotaError('PDF recovery resources exceed the configured byte budget.');
    }
    let ring = normalizeCheckpointRing(previous);
    const bytes = asBytes(state.checkpointBytes);
    const revision = state.checkpointRevision;
    if (validCheckpointRevision(revision) && bytes.byteLength && !ring.some(entry => entry.revision === revision)) {
      if (bytes.byteLength > this.#checkpointByteLimit) {
        throw quotaError('A PDF checkpoint exceeds the configured checkpoint byte budget.');
      }
      ring = boundedCheckpointRing([
        ...ring,
        Object.freeze({
          revision,
          bindings: state.checkpointBindingsSidecar
            ? checkpointStateBindings(state)
            : structuredClone(state.checkpointBindings || []),
          bytes: bytes.slice(),
          fileName: null,
          byteLength: bytes.byteLength,
          createdAt: Date.now(),
        }),
      ], {
        byteLimit: this.#checkpointByteLimit,
        countLimit: this.#checkpointCount,
      });
    }
    const active = ring.at(-1) || null;
    const record = {
      documentKey,
      version: 2,
      updatedAt: Date.now(),
      checkpointRevision: active?.revision || 0,
      checkpointBytes: active?.bytes || null,
      checkpointBindings: active?.bindings || [],
      checkpointRing: ring,
      checkpointRingBytes: ring.reduce((total, item) => total + Number(item.byteLength || 0), 0),
      resources,
      entries: structuredClone(state.entries || []),
    };
    if (!staleSave(this.#newestSave, documentKey, state.saveOrder)) this.#records.set(documentKey, record);
    // Binding records (thousands per snapshot of a large document) stay out of
    // the returned manifest too, counted as the IndexedDB sidecar is.
    return structuredClone({
      ...record,
      checkpointBytes: null,
      checkpointRing: ring.map(entry => ({ ...entry, bytes: null, bindings: [] })),
      checkpointBindings: [],
      resources: resources.map(resource => ({
        ...resource, bytes: null, bindings: [],
        ...(Array.isArray(resource.bindings) && resource.bindings.length ? { bindingsCount: resource.bindings.length } : {}),
      })),
    });
  }

  async clear(documentKey) {
    this.#newestSave.delete(documentKey);
    this.#records.delete(documentKey);
  }

  async deleteDocument(documentKey) {
    if (typeof documentKey !== 'string' || !documentKey) {
      return {
        documentKey,
        removed: false,
        checkpointFilesRemoved: [],
        errors: [{ scope: 'document-key', message: 'A non-empty document key is required.' }],
      };
    }
    this.#newestSave.delete(documentKey);
    const removed = this.#records.delete(documentKey);
    return { documentKey, removed, checkpointFilesRemoved: [], errors: [] };
  }

  async cleanupOrphans(retainedDocumentKeys) {
    const result = { retained: [], removed: [], checkpointFilesRemoved: [], errors: [] };
    const retained = retainedDocumentKeySet(retainedDocumentKeys);
    if (!retained) {
      result.errors.push({
        scope: 'retained-document-keys',
        message: 'An explicit iterable of non-empty retained document keys is required.',
      });
      return result;
    }
    result.retained = [...retained];
    for (const documentKey of this.#records.keys()) {
      if (!retained.has(documentKey)) {
        this.#records.delete(documentKey);
        result.removed.push(documentKey);
      }
    }
    return result;
  }
}
