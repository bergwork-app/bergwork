// berg:work: the desktop windows' workspace records (node --test apps/bergwork-pdf/tests/unit/).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimOrphanWorkspaces, deleteEmptyWorkspace, moveWorkspaceDocument, noteClosedJournal, retryClosedJournals,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/desktop-windows.js';

/** A one-store IndexedDB: writes are kept back until the transaction completes, and vanish when `failCommit` is set. */
function fakeDb(records = [], { failCommit = false } = {}) {
  const rows = new Map(records.map(record => [record.id, record]));
  const request = result => {
    const pending = {};
    queueMicrotask(() => { pending.result = result; pending.onsuccess?.(); });
    return pending;
  };
  return {
    rows,
    transaction() {
      const writes = [];
      const transaction = {
        objectStore: () => ({
          get: id => request(rows.get(id)),
          getAll: () => request([...rows.values()]),
          put: value => { writes.push(() => rows.set(value.id, value)); return request(value.id); },
          delete: id => { writes.push(() => rows.delete(id)); return request(undefined); },
        }),
      };
      setTimeout(() => {
        if (failCommit) { transaction.error = new Error('quota'); transaction.onabort?.(); return; }
        for (const write of writes) write();
        transaction.oncomplete?.();
      }, 0);
      return transaction;
    },
  };
}

const doc = id => ({ id, name: `${id}.pdf` });
const move = (db, target = { id: 'doc-1', docs: [doc('a')], activeDocId: 'a' }) => moveWorkspaceDocument(db, 'workspaces', {
  sourceId: 'default', documentId: 'a', nextActiveDocId: 'b', target,
});

test('a move takes the document out of the source and writes the target', async () => {
  const db = fakeDb([{ id: 'default', docs: [doc('a'), doc('b')], activeDocId: 'a', zoom: 2 }]);
  await move(db);
  assert.deepEqual(db.rows.get('default').docs, [doc('b')]);
  assert.equal(db.rows.get('default').activeDocId, 'b');
  assert.equal(db.rows.get('default').zoom, 2);
  assert.deepEqual(db.rows.get('doc-1').docs, [doc('a')]);
});

test('a document not stored yet still moves', async () => {
  const db = fakeDb();
  await move(db);
  assert.equal(db.rows.has('default'), false);
  assert.deepEqual(db.rows.get('doc-1').docs, [doc('a')]);
});

test('a failed move leaves the document where it was', async () => {
  const before = { id: 'default', docs: [doc('a'), doc('b')], activeDocId: 'a' };
  const db = fakeDb([before], { failCommit: true });
  await assert.rejects(move(db));
  assert.deepEqual(db.rows.get('default'), before);
  assert.equal(db.rows.has('doc-1'), false);
});

test('an empty closed window loses its record and stamp', async () => {
  const db = fakeDb([{ id: 'doc-1', docs: [] }, { id: '#shared:doc-1' }]);
  await deleteEmptyWorkspace(db, 'workspaces', 'doc-1');
  assert.equal(db.rows.size, 0);
});

test('after a crash every window comes back', async () => {
  const db = fakeDb([
    { id: 'default', docs: [doc('a')], savedAt: 3 },
    { id: 'doc-2', docs: [doc('c')], savedAt: 2 },
    { id: 'doc-1', docs: [doc('b')], savedAt: 1 },
  ]);
  assert.deepEqual(await claimOrphanWorkspaces(db, 'workspaces', 'default'), ['doc-1', 'doc-2']);
  assert.equal(db.rows.size, 3);
});

test('an empty main window takes over the first window instead of staying empty next to it', async () => {
  const db = fakeDb([
    { id: 'default', docs: [], savedAt: 3 },
    { id: 'doc-2', docs: [doc('c')], savedAt: 2 },
    { id: 'doc-1', docs: [doc('b')], savedAt: 1 },
  ]);
  assert.deepEqual(await claimOrphanWorkspaces(db, 'workspaces', 'default'), ['doc-2']);
  assert.deepEqual(db.rows.get('default').docs, [doc('b')]);
  assert.equal(db.rows.get('default').id, 'default');
  assert.equal(db.rows.has('doc-1'), false);
});

test('records without documents are cleared', async () => {
  const db = fakeDb([{ id: 'default', docs: [doc('a')] }, { id: 'doc-1', docs: [] }]);
  assert.deepEqual(await claimOrphanWorkspaces(db, 'workspaces', 'default'), []);
  assert.equal(db.rows.has('doc-1'), false);
});

test('closing a blank secondary window preserves an unreadable draft, unknown record or late write', async () => {
  for (const extra of [{ docs: [{ id: 'broken', editVersion: 5 }] }, { future: true }, { docs: null },
    { docs: [{ id: 'late', workspaceVersion: 2 }] }]) {
    const record = { id: 'doc-1', ...extra };
    const stamp = { id: '#shared:doc-1', seq: 4 };
    const db = fakeDb([record, stamp]);
    await deleteEmptyWorkspace(db, 'workspaces', record.id);
    assert.deepEqual([...db.rows.values()], [record, stamp]);
  }
});

test('the startup scan leaves records of unknown shape untouched, including the main one', async () => {
  const records = [{ id: 'default' }, { id: 'doc-1', docs: {} }, { id: 'doc-2', docs: [doc('ok')] }];
  const db = fakeDb(records);
  assert.deepEqual(await claimOrphanWorkspaces(db, 'workspaces', 'default'), ['doc-2']);
  assert.deepEqual([...db.rows.values()], records);
});

test('an aborted cleanup keeps the empty row and its stamp together', async () => {
  const records = [{ id: 'doc-1', docs: [] }, { id: '#shared:doc-1' }];
  const db = fakeDb(records, { failCommit: true });
  await assert.rejects(deleteEmptyWorkspace(db, 'workspaces', 'doc-1'), /quota/);
  assert.deepEqual([...db.rows.values()], records);
});

test('a scan that timed out while opening or reading storage never moves a draft over the new window', async () => {
  const records = [{ id: 'doc-1', docs: [doc('saved')] }, { id: 'doc-2', docs: [] }];
  const db = fakeDb(records);
  const controller = new AbortController();
  const scan = () => claimOrphanWorkspaces(db, 'workspaces', 'default', controller.signal);
  const started = scan();
  controller.abort();
  assert.deepEqual(await started, []);
  assert.deepEqual(await scan(), []);
  assert.deepEqual([...db.rows.values()], records);
});

test('deferred journal deletion requires a marker, a lease and absence from all windows', async () => {
  const values = new Map();
  const storage = {
    key: i => [...values.keys()][i], get length() { return values.size; },
    setItem: (k, v) => values.set(k, v), getItem: k => values.get(k), removeItem: k => values.delete(k),
  };
  const removed = [], released = [];
  for (const id of ['absent', 'kept', 'busy']) noteClosedJournal(storage, id);
  const retry = db => retryClosedJournals(db, 'workspaces', storage,
    () => ({ deleteDocument: async id => { removed.push(id); return { errors: [] }; } }),
    id => ({ writable: true, acquire: () => id !== 'busy', release: () => released.push(id) }));
  await retry(fakeDb([{ id: 'unknown', docs: [null] }]));
  assert.deepEqual(removed, []);
  await retry(fakeDb([{ id: 'default', docs: [] }, { id: 'other', docs: [doc('kept')] }]));
  assert.deepEqual(removed, ['absent']);
  assert.deepEqual(released, ['absent', 'kept', 'absent', 'kept']);
  assert.equal(values.size, 2);
});
