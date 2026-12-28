// PDF-A14: the per-document view kept past the window (reload, new desktop window, the same file again).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCUMENT_VIEW_STORAGE_KEY, MAX_AGE_MS, MAX_DOCUMENT_VIEWS, createDocumentViewMemory, documentViewKeys,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/document-view-memory.js';

function fakeStorage() {
  const items = new Map();
  return { items, getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
}

function memoryWith(storage, clock = { now: 1_000 }) {
  return createDocumentViewMemory({ storage, now: () => clock.now, setTimer: () => 1, clearTimer: () => {} });
}

const doc = (id, fingerprint = null, numPages = 4, name = 'Bericht Müller.pdf') =>
  ({ id, name, pdf: fingerprint ? { fingerprints: [fingerprint, null], numPages } : null });
const view = { page: 3, zoom: 1.5, anchor: { kind: 'page', pageIndex: 3, pageX: 120, pageY: 300, x: 700, y: 400, scrollLeft: 9, scrollTop: 9 } };

test('a document comes back with its page, zoom and page point; a new window finds it by its id', () => {
  const storage = fakeStorage();
  const first = memoryWith(storage);
  first.remember(doc('a'), view);
  first.flush();
  assert.deepEqual(memoryWith(storage).recall(doc('a')), {
    page: 3, zoom: 1.5, anchor: { kind: 'page', pageIndex: 3, pageX: 120, pageY: 300, x: 700, y: 400 },
  });
  assert.equal(memoryWith(storage).recall(doc('b')), null);
});

test('the same file opened again (a new id) finds its view by the PDF identifier and page count', () => {
  const storage = fakeStorage();
  const memory = memoryWith(storage);
  memory.remember(doc('a', 'ab'.repeat(16)), view);
  memory.flush();
  assert.equal(memoryWith(storage).recall(doc('b', 'ab'.repeat(16)))?.page, 3);
  assert.equal(memoryWith(storage).recall(doc('b', 'ab'.repeat(16))).opened, true, 'a new id: the file was opened, not reloaded');
  assert.equal(memoryWith(storage).recall(doc('a', 'ab'.repeat(16))).opened, undefined);
  assert.equal(memoryWith(storage).recall(doc('c', 'ab'.repeat(16), 5)), null, 'another page count is another file');
  assert.equal(memoryWith(storage).recall(doc('d', 'cd'.repeat(16))), null);
});

test('nothing but numbers is stored: no name, no path, no scroll pixels', () => {
  const storage = fakeStorage();
  const memory = memoryWith(storage);
  memory.remember({ ...doc('a', 'ab'.repeat(16)), path: '/home/x/Bericht Müller.pdf' }, { ...view, name: 'x', text: 'y' });
  memory.flush();
  const raw = storage.items.get(DOCUMENT_VIEW_STORAGE_KEY);
  assert.doesNotMatch(raw, /Müller|Bericht|home|scroll|"name"|"text"/u);
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['id:a', `pdf:${'ab'.repeat(16)}:4`]);
});

test('the store keeps the newest documents only and forgets old views', () => {
  const storage = fakeStorage();
  const clock = { now: 1_000 };
  const memory = memoryWith(storage, clock);
  for (let index = 0; index < MAX_DOCUMENT_VIEWS + 10; index += 1) {
    clock.now += 1;
    memory.remember(doc(`d${index}`, (index + 16).toString(16).padStart(32, '0')), view);
    memory.flush();
  }
  const keys = Object.keys(JSON.parse(storage.items.get(DOCUMENT_VIEW_STORAGE_KEY)));
  assert.equal(keys.length, MAX_DOCUMENT_VIEWS * 2);
  assert.equal(memory.recall(doc('d0')), null);
  assert.equal(memory.recall(doc(`d${MAX_DOCUMENT_VIEWS + 9}`))?.page, 3);
  clock.now += MAX_AGE_MS + 1;
  assert.equal(memory.recall(doc(`d${MAX_DOCUMENT_VIEWS + 9}`)), null);
});

test('two windows do not drop each other\'s views, and a broken store is ignored', () => {
  const storage = fakeStorage();
  const one = memoryWith(storage);
  const two = memoryWith(storage);
  one.remember(doc('a'), view);
  two.remember(doc('b'), { page: 1, zoom: 2 });
  one.flush();
  two.flush();
  assert.equal(memoryWith(storage).recall(doc('a'))?.page, 3);
  assert.equal(memoryWith(storage).recall(doc('b'))?.zoom, 2);
  storage.items.set(DOCUMENT_VIEW_STORAGE_KEY, '{not json');
  assert.equal(memoryWith(storage).recall(doc('a')), null);
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const blocked = memoryWith(throwing);
  blocked.remember(doc('a'), view);
  assert.equal(blocked.recall(doc('a'))?.page, 3, 'a view not written yet is found');
  assert.doesNotThrow(() => blocked.flush());
});

test('views that are not views are not kept', () => {
  const storage = fakeStorage();
  const memory = memoryWith(storage);
  memory.remember(doc('a'), { page: -1, zoom: 1 });
  memory.remember(doc('b'), { page: 1, zoom: Number.NaN });
  memory.remember(doc('c'), { page: 1, zoom: 1, anchor: { pageIndex: 0, pageX: 'x' } });
  memory.flush();
  assert.equal(memory.recall(doc('a')), null);
  assert.equal(memory.recall(doc('b')), null);
  assert.deepEqual(memory.recall(doc('c')), { page: 1, zoom: 1 });
  assert.deepEqual(documentViewKeys({}), []);
});
