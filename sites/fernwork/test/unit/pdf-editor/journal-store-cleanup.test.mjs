import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IndexedDbCommandJournalStore,
  MemoryCommandJournalStore,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { createBindingsSidecarEncoder } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/checkpoint-bindings-sidecar.js';

function asyncRequest(operation) {
  const request = { result: undefined, error: null, onsuccess: null, onerror: null };
  queueMicrotask(() => {
    try {
      request.result = operation();
      request.onsuccess?.();
    } catch (error) {
      request.error = error;
      request.onerror?.();
    }
  });
  return request;
}

function fakeIndexedDb(initial = []) {
  const records = new Map(initial.map(record => [record.documentKey, structuredClone(record)]));
  const failures = {
    getAll: false,
    deleteKeys: new Set(),
  };
  const objectStore = {
    get: key => asyncRequest(() => structuredClone(records.get(key))),
    getAll: () => asyncRequest(() => {
      if (failures.getAll) throw new Error('journal listing failed');
      return structuredClone([...records.values()]);
    }),
    put: record => asyncRequest(() => {
      records.set(record.documentKey, structuredClone(record));
      return record.documentKey;
    }),
    delete: key => asyncRequest(() => {
      if (failures.deleteKeys.has(key)) throw new Error(`delete blocked for ${key}`);
      records.delete(key);
      return undefined;
    }),
  };
  const database = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => objectStore }),
  };
  return {
    records,
    failures,
    indexedDb: { open: () => asyncRequest(() => database) },
  };
}

function fakeTwoStoreIndexedDb() {
  const records = new Map();
  const resourceRecords = new Map();
  let resourceWrites = 0;
  const makeStore = (map, keyField) => ({
    get: key => asyncRequest(() => structuredClone(map.get(key))),
    getAll: () => asyncRequest(() => structuredClone([...map.values()])),
    put: record => asyncRequest(() => {
      map.set(record[keyField], structuredClone(record));
      if (map === resourceRecords) resourceWrites += 1;
      return record[keyField];
    }),
    delete: key => asyncRequest(() => map.delete(key)),
  });
  const database = {
    objectStoreNames: { contains: () => true },
    transaction(name) {
      return {
        objectStore: () => name === 'resources'
          ? makeStore(resourceRecords, 'key')
          : makeStore(records, 'documentKey'),
      };
    },
  };
  return {
    records,
    resourceRecords,
    get resourceWrites() { return resourceWrites; },
    indexedDb: { open: () => asyncRequest(() => database) },
  };
}

function transactionalFakeIndexedDb(initial = []) {
  const records = new Map(initial.map(record => [record.documentKey, structuredClone(record)]));
  const failures = {
    abortPutKeys: new Set(),
    abortDeleteKeys: new Set(),
  };
  const database = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const transaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore() {
          const request = (operation, rollback, abortMessage = '') => {
            const result = { result: undefined, error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              try {
                result.result = operation();
                result.onsuccess?.();
                queueMicrotask(() => {
                  if (abortMessage) {
                    rollback?.();
                    transaction.error = new Error(abortMessage);
                    transaction.onabort?.();
                  } else {
                    transaction.oncomplete?.();
                  }
                });
              } catch (error) {
                result.error = error;
                result.onerror?.();
              }
            });
            return result;
          };
          return {
            get: key => request(() => structuredClone(records.get(key))),
            getAll: () => request(() => structuredClone([...records.values()])),
            put: record => {
              const previous = structuredClone(records.get(record.documentKey));
              return request(
                () => {
                  records.set(record.documentKey, structuredClone(record));
                  return record.documentKey;
                },
                () => previous
                  ? records.set(record.documentKey, previous)
                  : records.delete(record.documentKey),
                failures.abortPutKeys.has(record.documentKey)
                  ? `put transaction aborted for ${record.documentKey}`
                  : '',
              );
            },
            delete: key => {
              const previous = structuredClone(records.get(key));
              return request(
                () => records.delete(key),
                () => { if (previous) records.set(key, previous); },
                failures.abortDeleteKeys.has(key) ? `delete transaction aborted for ${key}` : '',
              );
            },
          };
        },
      };
      return transaction;
    },
  };
  return {
    records,
    failures,
    indexedDb: { open: () => asyncRequest(() => database) },
  };
}

function fakeOpfs() {
  const files = new Map();
  const failures = { removeNames: new Set(), list: false };
  const writes = [];
  const directory = {
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name) && !create) {
        throw new DOMException(`Missing ${name}`, 'NotFoundError');
      }
      if (!files.has(name)) files.set(name, new Uint8Array());
      return {
        kind: 'file',
        async createWritable() {
          let pending = files.get(name);
          return {
            async write(bytes) {
              pending = new Uint8Array(bytes);
              writes.push({ name, byteLength: pending.byteLength });
            },
            async close() { files.set(name, pending); },
          };
        },
        async getFile() { return new Blob([files.get(name)]); },
      };
    },
    async removeEntry(name) {
      if (failures.removeNames.has(name)) throw new Error(`OPFS remove blocked for ${name}`);
      if (!files.delete(name)) throw new DOMException(`Missing ${name}`, 'NotFoundError');
    },
    async *entries() {
      if (failures.list) throw new Error('OPFS listing failed');
      for (const name of files.keys()) yield [name, { kind: 'file' }];
    },
  };
  return {
    files,
    failures,
    writes,
    storageManager: {
      async getDirectory() {
        return { getDirectoryHandle: async () => directory };
      },
    },
  };
}

function checkpointState(revision, marker = revision) {
  return {
    checkpointRevision: revision,
    checkpointBytes: new Uint8Array([marker]),
    checkpointBindings: [{ stableId: `object-${marker}` }],
    resources: [{ hash: `resource-${marker}`, bytes: new Uint8Array([marker, marker]) }],
    entries: [{ transactionId: `transaction-${marker}` }],
  };
}

function createStore(database, opfs, options = {}) {
  return new IndexedDbCommandJournalStore({
    indexedDb: database.indexedDb,
    storageManager: opfs.storageManager,
    ...options,
  });
}

function fileForRecord(database, documentKey, revision = 1) {
  return database.records.get(documentKey).checkpointRing
    .find(entry => entry.revision === revision).fileName;
}

test('revision-zero checkpoints remain durable while invalid or empty checkpoints are excluded', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const indexedStore = createStore(database, opfs);
  const memoryStore = new MemoryCommandJournalStore();
  const checkpoint = {
    checkpointRevision: 0,
    checkpointBytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]),
    checkpointBindings: [{ stableId: 'revision-zero-object', pageIndex: 0 }],
    resources: [],
    entries: [],
  };

  for (const [name, store] of [['indexeddb', indexedStore], ['memory', memoryStore]]) {
    await store.save(`${name}-revision-zero`, checkpoint);
    const loaded = await store.load(`${name}-revision-zero`);
    assert.equal(loaded.checkpointRevision, 0);
    assert.deepEqual([...loaded.checkpointBytes], [...checkpoint.checkpointBytes]);
    assert.deepEqual(loaded.checkpointBindings, checkpoint.checkpointBindings);
    assert.equal(loaded.checkpointRing.length, 1);
    assert.equal(loaded.checkpointRing[0].revision, 0);

    for (const [suffix, revision, bytes] of [
      ['negative', -1, checkpoint.checkpointBytes],
      ['fractional', 0.5, checkpoint.checkpointBytes],
      ['string', '0', checkpoint.checkpointBytes],
      ['empty', 0, new Uint8Array()],
    ]) {
      await store.save(`${name}-${suffix}`, {
        checkpointRevision: revision,
        checkpointBytes: bytes,
        checkpointBindings: checkpoint.checkpointBindings,
        resources: [],
        entries: [],
      });
      const invalid = await store.load(`${name}-${suffix}`);
      assert.equal(invalid.checkpointRevision, 0);
      assert.equal(invalid.checkpointBytes, null);
      assert.deepEqual(invalid.checkpointRing, []);
    }
  }
});

test('orphan cleanup retains active journals and their concurrently-created OPFS prefix', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  await store.save('active-document', checkpointState(1, 1));
  await store.save('other-tab-document', checkpointState(1, 11));
  await store.save('orphan-document', checkpointState(1, 2));
  const activeFile = fileForRecord(database, 'active-document');
  const otherTabFile = fileForRecord(database, 'other-tab-document');
  const orphanFile = fileForRecord(database, 'orphan-document');
  const activeConcurrentFile = `${activeFile.slice(0, 9)}2-concurrent.pdf`;
  const orphanStrandedFile = `${orphanFile.slice(0, 9)}2-stranded.pdf`;
  opfs.files.set(activeConcurrentFile, new Uint8Array([3]));
  opfs.files.set(orphanStrandedFile, new Uint8Array([4]));

  const result = await store.cleanupOrphans(['active-document', 'other-tab-document']);

  assert.deepEqual(result.retained, ['active-document', 'other-tab-document']);
  assert.deepEqual(result.removed, ['orphan-document']);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(new Set(result.checkpointFilesRemoved), new Set([orphanFile, orphanStrandedFile]));
  assert.deepEqual([...database.records.keys()], ['active-document', 'other-tab-document']);
  assert.equal(opfs.files.has(activeFile), true);
  assert.equal(opfs.files.has(otherTabFile), true);
  assert.equal(opfs.files.has(activeConcurrentFile), true);
  assert.equal(await store.load('orphan-document'), null);
  const storedResource = database.records.get('active-document').resources[0];
  assert.equal(storedResource.bytes, null, 'the IndexedDB manifest does not inline OPFS bytes');
  assert.equal(storedResource.byteLength, 2);
  assert.match(storedResource.fileName, /-resource-/);
  assert.deepEqual(
    [...(await store.loadResource('active-document', 'resource-1')).bytes],
    [1, 1],
  );
});

test('transaction aborts do not report durable writes or delete recoverable rows and checkpoints', async () => {
  const database = transactionalFakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);

  database.failures.abortPutKeys.add('save-aborts');
  await assert.rejects(
    store.save('save-aborts', checkpointState(1, 12)),
    /put transaction aborted for save-aborts/,
  );
  assert.equal(database.records.has('save-aborts'), false);
  assert.equal(opfs.files.size, 0, 'the pre-manifest OPFS checkpoint is rolled back');

  await store.save('delete-aborts', checkpointState(1, 13));
  const retainedFile = fileForRecord(database, 'delete-aborts');
  database.failures.abortDeleteKeys.add('delete-aborts');
  const deleted = await store.deleteDocument('delete-aborts');
  assert.equal(deleted.removed, false);
  assert.equal(deleted.errors[0].scope, 'indexeddb');
  assert.match(deleted.errors[0].message, /delete transaction aborted for delete-aborts/);
  assert.equal(database.records.has('delete-aborts'), true);
  assert.equal(opfs.files.has(retainedFile), true, 'recovery bytes survive an aborted row deletion');
});

test('explicit document deletion removes its journal, resources, checkpoint ring and stranded OPFS files', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs, { checkpointCount: 3 });
  await store.save('closed-document', checkpointState(1, 5));
  await store.save('closed-document', checkpointState(2, 6));
  const firstFile = fileForRecord(database, 'closed-document', 1);
  const secondFile = fileForRecord(database, 'closed-document', 2);
  const strandedFile = `${firstFile.slice(0, 9)}99-stranded.pdf`;
  opfs.files.set(strandedFile, new Uint8Array([7]));

  const deleted = await store.deleteDocument('closed-document');

  assert.equal(deleted.removed, true);
  assert.deepEqual(deleted.errors, []);
  assert.deepEqual(
    new Set(deleted.checkpointFilesRemoved),
    new Set([firstFile, secondFile, strandedFile]),
  );
  assert.equal(database.records.has('closed-document'), false);
  assert.equal(opfs.files.size, 0);

  const postManifestStray = `${firstFile.slice(0, 9)}100-post-manifest-stray.pdf`;
  opfs.files.set(postManifestStray, new Uint8Array([8]));
  const nonexistent = await store.deleteDocument('closed-document');
  assert.equal(nonexistent.removed, false);
  assert.deepEqual(nonexistent.checkpointFilesRemoved, [postManifestStray]);
  assert.deepEqual(nonexistent.errors, []);
  assert.equal(opfs.files.size, 0);
});

test('cleanup reports storage errors without rejecting or deleting failed-document checkpoints', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  await store.save('delete-fails', checkpointState(1, 8));
  await store.save('file-delete-fails', checkpointState(1, 9));
  const protectedFile = fileForRecord(database, 'delete-fails');
  const failedRemovalFile = fileForRecord(database, 'file-delete-fails');
  database.failures.deleteKeys.add('delete-fails');
  opfs.failures.removeNames.add(failedRemovalFile);

  const result = await store.cleanupOrphans([]);

  assert.deepEqual(result.removed, ['file-delete-fails']);
  assert.equal(result.errors.some(error => (
    error.scope === 'indexeddb-delete' && error.documentKey === 'delete-fails'
  )), true);
  assert.equal(result.errors.some(error => (
    error.scope === 'opfs-remove' && error.fileName === failedRemovalFile
  )), true);
  assert.equal(database.records.has('delete-fails'), true);
  assert.equal(database.records.has('file-delete-fails'), false);
  assert.equal(opfs.files.has(protectedFile), true);
  assert.equal(opfs.files.has(failedRemovalFile), true);
});

test('cleanup requires an explicit valid retained set and leaves storage untouched on listing failure', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  await store.save('existing-document', checkpointState(1, 10));
  const existingFile = fileForRecord(database, 'existing-document');

  const missingRetained = await store.cleanupOrphans();
  assert.equal(missingRetained.errors[0].scope, 'retained-document-keys');
  const ambiguousString = await store.cleanupOrphans('existing-document');
  assert.equal(ambiguousString.errors[0].scope, 'retained-document-keys');
  const invalidRetained = await store.cleanupOrphans(['existing-document', '']);
  assert.equal(invalidRetained.errors[0].scope, 'retained-document-keys');

  database.failures.getAll = true;
  const failedListing = await store.cleanupOrphans([]);
  assert.equal(failedListing.errors[0].scope, 'indexeddb-list');
  assert.equal(database.records.has('existing-document'), true);
  assert.equal(opfs.files.has(existingFile), true);
});

test('thirty 10 MiB snapshots write each content blob once and keep journal manifests metadata-only', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  const snapshotBytes = new Uint8Array(10 * 1024 * 1024);
  snapshotBytes.set([37, 80, 68, 70]);
  const resources = [];

  for (let index = 0; index < 30; index += 1) {
    const hash = index.toString(16).padStart(64, '0');
    await store.save('large-snapshot-history', {
      checkpointRevision: 0,
      checkpointBytes: null,
      checkpointBindings: [],
      entries: [{ transactionId: `delete-${index}` }],
      resources: [
        ...resources,
        { hash, kind: 'pdf-snapshot', bindings: [], bytes: snapshotBytes },
      ],
    });
    resources.push({ hash, kind: 'pdf-snapshot', bindings: [], byteLength: snapshotBytes.byteLength });
  }

  const record = database.records.get('large-snapshot-history');
  assert.equal(record.resources.length, 30);
  assert.equal(record.resources.every(resource => resource.bytes == null), true);
  assert.equal(record.resources.every(resource => resource.fileName), true);
  assert.equal(opfs.writes.length, 30, 'each new content hash is written once');
  assert.equal(
    opfs.writes.reduce((total, write) => total + write.byteLength, 0),
    30 * snapshotBytes.byteLength,
    'metadata saves do not rewrite prior snapshot bytes',
  );
  const hydrated = await store.loadResource('large-snapshot-history', resources[29].hash);
  assert.equal(hydrated.bytes.byteLength, snapshotBytes.byteLength);
  assert.deepEqual([...hydrated.bytes.subarray(0, 4)], [37, 80, 68, 70]);
});

test('OPFS denial falls back to one content-addressed IndexedDB resource row', async () => {
  const database = fakeTwoStoreIndexedDb();
  const store = new IndexedDbCommandJournalStore({
    indexedDb: database.indexedDb,
    storageManager: { async getDirectory() { throw new DOMException('denied', 'NotAllowedError'); } },
  });
  const resource = {
    hash: 'f'.repeat(64),
    kind: 'pdf-snapshot',
    bindings: [{ stableId: 'fallback-object', pageIndex: 0 }],
    bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]),
  };

  await store.save('private-context-document', { resources: [resource], entries: [] });
  await store.save('private-context-document', {
    resources: [{ ...resource, bytes: null, byteLength: resource.bytes.byteLength }],
    entries: [{ transactionId: 'metadata-only-save' }],
  });

  const manifestResource = database.records.get('private-context-document').resources[0];
  assert.equal(manifestResource.bytes, null);
  assert.equal(manifestResource.fileName, null);
  assert.ok(manifestResource.indexedDbKey);
  assert.equal(database.resourceRecords.size, 1);
  assert.equal(database.resourceWrites, 1, 'a metadata update does not rewrite the fallback blob');
  const hydrated = await store.loadResource('private-context-document', resource.hash);
  assert.deepEqual([...hydrated.bytes], [...resource.bytes]);
});

test('schema upgrade closes on version change and rejects a blocked legacy tab clearly', async () => {
  let requestedVersion = 0;
  const blockedIndexedDb = {
    open(_name, version) {
      requestedVersion = version;
      const request = {};
      queueMicrotask(() => request.onblocked?.());
      return request;
    },
  };
  const blockedStore = new IndexedDbCommandJournalStore({ indexedDb: blockedIndexedDb });
  await assert.rejects(
    blockedStore.load('blocked-document'),
    /Close other Fernwork tabs and reopen this document/,
  );
  assert.equal(requestedVersion, 2);

  let closed = false;
  const database = {
    onversionchange: null,
    close() { closed = true; },
    objectStoreNames: { contains: () => true },
    transaction() {
      return { objectStore: () => ({ get: () => asyncRequest(() => undefined) }) };
    },
  };
  const openedStore = new IndexedDbCommandJournalStore({
    indexedDb: { open: () => asyncRequest(() => database) },
  });
  assert.equal(await openedStore.load('version-change-document'), null);
  database.onversionchange();
  assert.equal(closed, true);
});

test('pre-encoded snapshot binding records are written as the sidecar unchanged and decoded on hydrate', async () => {
  const bindings = Array.from({ length: 80 }, (_, index) => ({ stableId: `object-${index}`, pageIndex: 0,
    locator: { objectIndex: index } }));
  const bindingsSidecar = new TextEncoder().encode(JSON.stringify(bindings));
  const resource = {
    hash: 'a'.repeat(64),
    kind: 'pdf-snapshot',
    bindingsSidecar,
    bindingsCount: bindings.length,
    bytes: new Uint8Array([37, 80, 68, 70]),
  };

  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  await store.save('encoded-bindings', { resources: [resource], entries: [] });
  const manifest = database.records.get('encoded-bindings').resources[0];
  assert.equal(Object.hasOwn(manifest, 'bindingsSidecar'), false, 'the encoded buffer never lands in the manifest');
  assert.equal(manifest.bindingsCount, bindings.length);
  assert.deepEqual(manifest.bindings, []);
  assert.deepEqual(opfs.writes.map(write => write.byteLength).sort((a, b) => a - b),
    [resource.bytes.byteLength, bindingsSidecar.byteLength], 'the snapshot and its sidecar, written once each');
  assert.deepEqual((await store.loadResource('encoded-bindings', resource.hash)).bindings, bindings);

  // Without OPFS the records stay inline, decoded.
  const fallbackDatabase = fakeTwoStoreIndexedDb();
  const fallback = new IndexedDbCommandJournalStore({
    indexedDb: fallbackDatabase.indexedDb,
    storageManager: { async getDirectory() { throw new DOMException('denied', 'NotAllowedError'); } },
  });
  await fallback.save('encoded-fallback', { resources: [resource], entries: [] });
  const fallbackManifest = fallbackDatabase.records.get('encoded-fallback').resources[0];
  assert.equal(Object.hasOwn(fallbackManifest, 'bindingsSidecar'), false);
  assert.deepEqual(fallbackManifest.bindings, bindings);
  assert.deepEqual((await fallback.loadResource('encoded-fallback', resource.hash)).bindings, bindings);

  const memory = new MemoryCommandJournalStore();
  await memory.save('encoded-memory', { resources: [resource], entries: [] });
  assert.deepEqual((await memory.loadResource('encoded-memory', resource.hash)).bindings, bindings);
  assert.equal(Object.hasOwn(await memory.loadResource('encoded-memory', resource.hash), 'bindingsSidecar'), false);
});

test('checkpoint sidecar blocks are written once, shared by later snapshots and removed with the last one', async () => {
  // PDF-A15 step 4: a text commit on dense plan A wrote its 23 MB sidecar again although a few records changed.
  const encoder = createBindingsSidecarEncoder();
  const bindings = Array.from({ length: 6000 }, (_, index) => ({ stableId: `object-${index}`, pageId: 'page-1',
    pageIndex: 0, locator: Object.freeze({ objectIndex: index }) }));
  const records = () => bindings.map(binding => ({ ...binding, semanticSourceIds: [] }));
  const snapshot = (hash, list) => {
    const { bytes, blocks } = encoder.encode(list);
    return { hash, kind: 'pdf-snapshot', bindingsSidecar: bytes, bindingsSidecarBlocks: blocks,
      bindingsCount: list.length, bytes: new Uint8Array([37, 80, 68, 70, hash.charCodeAt(0)]) };
  };
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  const first = snapshot('a'.repeat(64), records());
  await store.save('blocks', { resources: [first], entries: [] });
  const firstManifest = database.records.get('blocks').resources[0];
  assert.equal(Object.hasOwn(firstManifest, 'bindingsSidecarBlocks'), false);
  assert.equal(firstManifest.bindingsFileName, null);
  assert.equal(firstManifest.bindingsBlocks.length, first.bindingsSidecarBlocks.length);
  const firstWrites = opfs.writes.length;

  bindings[3000] = { ...bindings[3000], locator: Object.freeze({ objectIndex: 99999 }) };
  const secondList = records();
  const second = snapshot('b'.repeat(64), secondList);
  await store.save('blocks', { resources: [first, second], entries: [] });
  const written = opfs.writes.slice(firstWrites);
  assert.equal(written.length, 2, 'the snapshot and the one changed block');
  assert.ok(written[1].byteLength < second.bindingsSidecar.byteLength / 4, JSON.stringify(written));
  assert.deepEqual((await store.loadResource('blocks', second.hash)).bindings, secondList);
  assert.deepEqual((await store.loadResource('blocks', first.hash)).bindings.length, 6000);

  // New blocks of a save share one file: the first snapshot's file stays while the second uses blocks in it.
  assert.equal(new Set(database.records.get('blocks').resources[1].bindingsBlocks.map(block => block.fileName)).size, 2);
  const filesBefore = new Set(opfs.files.keys());
  await store.save('blocks', { resources: [second], entries: [] });
  await new Promise(resolve => setTimeout(resolve, 0));
  const removed = [...filesBefore].filter(name => !opfs.files.has(name));
  assert.equal(removed.length, 1, removed.join(', '));
  assert.ok(removed.every(name => name.includes('-resource-')));
  assert.deepEqual((await store.loadResource('blocks', second.hash)).bindings, secondList);

  // Blocks that do not describe the sidecar fall back to one sidecar file.
  const broken = { ...snapshot('c'.repeat(64), secondList) };
  broken.bindingsSidecarBlocks = [...broken.bindingsSidecarBlocks.slice(1)];
  await store.save('blocks', { resources: [second, broken], entries: [] });
  const brokenManifest = database.records.get('blocks').resources.find(resource => resource.hash === broken.hash);
  assert.ok(brokenManifest.bindingsFileName);
  assert.deepEqual((await store.loadResource('blocks', broken.hash)).bindings, secondList);

  // Without snapshots no block file is left.
  await store.save('blocks', { resources: [], entries: [] });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual([...opfs.files.keys()].filter(name => name.includes('-bindings-')), []);
});

test('a save carries the row this store wrote last; load, delete and a failed write read it again (w16-leadin)', async () => {
  const fake = fakeIndexedDb();
  const store = new IndexedDbCommandJournalStore({ indexedDb: fake.indexedDb, storageManager: null });
  const database = await new Promise(resolve => { const request = fake.indexedDb.open(); request.onsuccess = () => resolve(request.result); });
  const objectStore = database.transaction().objectStore();
  let reads = 0;
  const get = objectStore.get;
  objectStore.get = key => { reads += 1; return get(key); };
  const entry = status => ({ transactionId: 'tx-1', status, commands: [], inverseCommands: [] });
  await store.save('doc', { entries: [entry('pending')], resources: [] });
  assert.equal(reads, 1, 'the first save reads the row');
  await store.save('doc', { entries: [entry('committed')], resources: [] });
  assert.equal(reads, 1, 'the next save carries what it wrote');
  assert.equal(fake.records.get('doc').entries[0].status, 'committed');

  // Another writer took the document over: the store is read (load) before it writes again.
  fake.records.set('doc', { ...structuredClone(fake.records.get('doc')), entries: [entry('rejected')] });
  assert.equal((await store.load('doc')).entries[0].status, 'rejected');
  await store.save('doc', { entries: [entry('committed')], resources: [] });
  assert.equal(reads, 3, 'after load the row is read again');

  const put = objectStore.put;
  objectStore.put = () => { throw new Error('quota'); };
  await assert.rejects(store.save('doc', { entries: [], resources: [] }), /quota/);
  objectStore.put = put;
  await store.save('doc', { entries: [entry('committed')], resources: [] });
  assert.equal(reads, 4, 'a failed write forgets the carried row');
  await store.deleteDocument('doc');
  await store.save('doc', { entries: [], resources: [] });
  assert.equal(reads, 6, 'a deleted document is read again (delete reads it once too)');
});

// journal-saves-hold-every-commit: a checkpoint's binding records (43 641 on dense plan A's map) were cloned into the
// manifest by every save after the checkpoint (~245 ms each in the cloud). They are written once beside the checkpoint.
test('checkpoint binding records are written once beside the checkpoint, not into every manifest', async () => {
  const database = fakeIndexedDb();
  const opfs = fakeOpfs();
  const store = createStore(database, opfs);
  const bindings = Array.from({ length: 500 }, (_value, index) => ({ stableId: `object-${index}`, pageIndex: 1, objectIndex: index }));
  const state = entries => ({
    checkpointRevision: 20,
    checkpointBytes: new Uint8Array([37, 80, 68, 70]),
    checkpointBindings: bindings,
    resources: [],
    entries,
  });
  await store.save('bindings-doc', state([{ transactionId: 't-1' }]));
  const bindingFiles = () => [...opfs.files.keys()].filter(name => name.includes('-checkpoint-bindings-'));
  assert.equal(bindingFiles().length, 1);
  const row = () => database.records.get('bindings-doc');
  assert.deepEqual(row().checkpointBindings, []);
  assert.deepEqual(row().checkpointRing[0].bindings, []);
  assert.equal(row().checkpointRing[0].bindingsCount, 500);
  for (let index = 2; index <= 5; index += 1) {
    await store.save('bindings-doc', state(Array.from({ length: index }, (_v, n) => ({ transactionId: `t-${n + 1}` }))));
  }
  // Later saves of the same checkpoint write no records again.
  assert.equal(opfs.writes.filter(write => write.name.includes('-checkpoint-bindings-')).length, 1);
  assert.ok(JSON.stringify(row()).length < 2_000, `manifest is ${JSON.stringify(row()).length} bytes`);
  const loaded = await store.load('bindings-doc');
  assert.deepEqual(loaded.checkpointBindings, bindings);
  assert.deepEqual([...loaded.checkpointBytes], [37, 80, 68, 70]);
  assert.equal(loaded.entries.length, 5);

  // A newer checkpoint replaces the ring's only entry: the old records' file goes with it.
  const oldFile = bindingFiles()[0];
  await store.save('bindings-doc', { ...state([]), checkpointRevision: 40, checkpointBindings: bindings.slice(0, 100) });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(!opfs.files.has(oldFile));
  assert.equal(bindingFiles().length, 1);
  assert.deepEqual((await store.load('bindings-doc')).checkpointBindings, bindings.slice(0, 100));

  // A lost records file makes the checkpoint unusable, as a lost checkpoint file does: recovery replays from the start.
  opfs.files.delete(bindingFiles()[0]);
  const withoutRecords = await store.load('bindings-doc');
  assert.equal(withoutRecords.checkpointBytes, null);
  assert.deepEqual(withoutRecords.checkpointBindings, []);

  // Deleting the document removes the records file.
  await store.save('bindings-doc', { ...state([]), checkpointRevision: 60 });
  assert.equal(bindingFiles().length, 1);
  await store.deleteDocument('bindings-doc');
  assert.equal(bindingFiles().length, 0);
});

test('a journal stored with inline checkpoint records moves them out once and loads the same', async () => {
  const bindings = Array.from({ length: 300 }, (_value, index) => ({ stableId: `legacy-${index}` }));
  const opfs = fakeOpfs();
  // Written by the store before the change: the records inline in the ring entry and the manifest.
  const legacyStore = createStore(fakeIndexedDb(), { storageManager: null });
  await legacyStore.save('legacy-doc', {
    checkpointRevision: 20, checkpointBytes: new Uint8Array([1, 2, 3]), checkpointBindings: bindings, resources: [],
    entries: [{ transactionId: 't-1' }],
  });
  const legacyRecord = (await legacyStore.load('legacy-doc'));
  assert.equal(legacyRecord.checkpointRing[0].bindings.length, 300);
  // Without OPFS the records stay inline (the IndexedDB-only fallback keeps the checkpoint bytes inline too).
  const database = fakeIndexedDb([{
    documentKey: 'legacy-doc', version: 2, updatedAt: 1, checkpointRevision: 20, checkpointBytes: null,
    checkpointFile: null, checkpointByteLength: 3, checkpointBindings: bindings,
    checkpointRing: [{ revision: 20, bindings, bytes: null, fileName: 'legacy.pdf', byteLength: 3, createdAt: 1 }],
    resources: [], entries: [{ transactionId: 't-1' }],
  }]);
  opfs.files.set('legacy.pdf', new Uint8Array([1, 2, 3]));
  const store = createStore(database, opfs);
  const before = await store.load('legacy-doc');
  assert.deepEqual(before.checkpointBindings, bindings);
  await store.save('legacy-doc', {
    checkpointRevision: 20, checkpointBytes: new Uint8Array([1, 2, 3]), checkpointBindings: bindings, resources: [],
    entries: [{ transactionId: 't-1' }, { transactionId: 't-2' }],
  });
  const row = database.records.get('legacy-doc');
  assert.deepEqual(row.checkpointRing[0].bindings, []);
  assert.deepEqual(row.checkpointBindings, []);
  assert.equal(row.checkpointRing[0].fileName, 'legacy.pdf');
  const after = await store.load('legacy-doc');
  assert.deepEqual(after.checkpointBindings, bindings);
  assert.deepEqual([...after.checkpointBytes], [1, 2, 3]);
});
