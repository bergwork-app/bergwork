// Umbau U2c1: the text-object store mirrors `doc.textEdits` per key, notifies per key, keeps identical entries while
// nothing changed (useSyncExternalStore), and renames with its subscriptions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTextObjectStore, createTextObjectStoreRegistry, plainValuesEqual, rebaseOpenStep, textObjectStoreParity,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-object-store.js';

// Both kinds of key: the native one and the PDF.js index (old workspaces, a page without its line list).
const NATIVE = 'p1:txt:native:12';
const PDFJS = 'p1:txt:4';
const doc = (textEdits, id = 'd1') => ({ id, pages: [{ id: 'p1' }], textEdits });

test('replaceFromDoc takes over every key of doc.textEdits, both key kinds', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', color: '#2050c0' };
  const b = { text: 'Beta', fontSize: 12 };
  assert.deepEqual(store.replaceFromDoc(doc({ [NATIVE]: a, [PDFJS]: b })).sort(), [NATIVE, PDFJS].sort());
  assert.equal(store.getVisible(NATIVE), a);
  assert.equal(store.getVisible(PDFJS), b);
  const entry = store.get(NATIVE);
  assert.equal(entry.confirmed, a);
  assert.deepEqual(entry.pending, []);
  assert.equal(entry.key, NATIVE);
  assert.ok(Object.isFrozen(entry));
  assert.equal(textObjectStoreParity(store, doc({ [NATIVE]: a, [PDFJS]: b })).ok, true);
});

test('get returns the identical entry while the version is unchanged; a plain-equal copy keeps it', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', runs: [{ text: 'Al', bold: true }, { text: 'pha' }] };
  store.replaceFromDoc(doc({ [NATIVE]: a }));
  const first = store.get(NATIVE);
  assert.equal(store.get(NATIVE), first);
  // Undo clones the snapshot: new objects, same values.
  assert.deepEqual(store.replaceFromDoc(doc(structuredClone({ [NATIVE]: a }))), []);
  assert.equal(store.get(NATIVE), first);
  // A real change: new entry, higher version, no open steps.
  store.replaceFromDoc(doc({ [NATIVE]: { ...a, text: 'Alpha!' } }));
  const second = store.get(NATIVE);
  assert.notEqual(second, first);
  assert.ok(second.version > first.version);
  assert.equal(second.visible.text, 'Alpha!');
  assert.deepEqual(second.pending, []);
});

test('the same textEdits object is not walked again', () => {
  const store = createTextObjectStore();
  const textEdits = { [NATIVE]: { text: 'x' } };
  store.replaceFromDoc(doc(textEdits));
  textEdits[PDFJS] = { text: 'y' }; // nobody mutates in place; the identity check is the fast path
  assert.deepEqual(store.replaceFromDoc(doc(textEdits)), []);
});

test('a removed key loses its entry and its listeners hear of it', () => {
  const store = createTextObjectStore();
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' }, [PDFJS]: { text: 'b' } }));
  let heard = 0;
  store.subscribe(NATIVE, () => { heard += 1; });
  assert.deepEqual(store.replaceFromDoc(doc({ [PDFJS]: { text: 'b' } })), [NATIVE]);
  assert.equal(store.get(NATIVE), undefined);
  assert.equal(heard, 1);
  // An undefined value counts as absent, as in doc.textEdits[key] lookups.
  assert.deepEqual(store.replaceFromDoc(doc({ [PDFJS]: { text: 'b' }, [NATIVE]: undefined })), []);
  assert.equal(store.has(NATIVE), false);
});

test('subscribe notifies only the listeners of the changed key', () => {
  const store = createTextObjectStore();
  const heard = [];
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' }, [PDFJS]: { text: 'b' } }));
  const offA = store.subscribe(NATIVE, () => heard.push('A'));
  store.subscribe(PDFJS, () => heard.push('B'));
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a2' }, [PDFJS]: { text: 'b' } }));
  assert.deepEqual(heard, ['A']);
  offA();
  assert.equal(store.listenerCount(NATIVE), 0);
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a3' }, [PDFJS]: { text: 'b' } }));
  assert.deepEqual(heard, ['A']);
});

test('notify: false defers the notifications to flush', () => {
  const store = createTextObjectStore();
  const heard = [];
  store.subscribe(NATIVE, () => heard.push(store.getVisible(NATIVE)?.text));
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' } }), { notify: false });
  assert.deepEqual(heard, []);
  assert.equal(store.getVisible(NATIVE).text, 'a'); // readable at once (a render in the same pass sees it)
  store.flush();
  assert.deepEqual(heard, ['a']);
  store.flush();
  assert.deepEqual(heard, ['a']);
});

test('a listener that unsubscribes another during a notification does not call it', () => {
  const store = createTextObjectStore();
  const heard = [];
  let offSecond = () => {};
  store.subscribe(NATIVE, () => { heard.push(1); offSecond(); });
  offSecond = store.subscribe(NATIVE, () => heard.push(2));
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' } }));
  assert.deepEqual(heard, [1]);
});

test('rename moves the entry and its subscriptions to the new key', () => {
  const store = createTextObjectStore();
  const value = { text: 'Kopfzeile' };
  store.replaceFromDoc(doc({ [PDFJS]: value }));
  const heard = [];
  const off = store.subscribe(PDFJS, () => heard.push('moved'));
  assert.equal(store.rename(PDFJS, NATIVE), true);
  assert.equal(store.get(PDFJS), undefined);
  assert.equal(store.getVisible(NATIVE), value);
  assert.equal(store.get(NATIVE).key, NATIVE);
  assert.deepEqual(heard, ['moved']);
  assert.equal(store.listenerCount(PDFJS), 0);
  assert.equal(store.listenerCount(NATIVE), 1);
  // The moved subscription hears the new key, and its unsubscribe still works.
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'Kopfzeile 2' } }));
  assert.deepEqual(heard, ['moved', 'moved']);
  off();
  assert.equal(store.listenerCount(NATIVE), 0);
});

test('rename refuses a missing source and an occupied target', () => {
  const store = createTextObjectStore();
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' }, [PDFJS]: { text: 'b' } }));
  assert.equal(store.rename('p1:txt:9', 'p1:txt:10'), false);
  assert.equal(store.rename(PDFJS, NATIVE), false);
  assert.equal(store.getVisible(NATIVE).text, 'a');
  assert.equal(store.getVisible(PDFJS).text, 'b');
});

test('parity names missing, extra and different keys', () => {
  const store = createTextObjectStore();
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'a' }, [PDFJS]: { text: 'b' } }));
  const result = textObjectStoreParity(store, doc({ [NATIVE]: { text: 'a!' }, 'p1:txt:7': { text: 'c' } }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.mismatches.map(m => `${m.key} ${m.reason}`).sort(),
    [`${NATIVE} value`, `${PDFJS} extra`, 'p1:txt:7 missing'].sort());
});

test('registry: one store per document, synced in one call, dropped when the document closes', () => {
  const registry = createTextObjectStoreRegistry();
  const one = doc({ [NATIVE]: { text: 'a' } }, 'd1');
  const two = doc({ [NATIVE]: { text: 'other document' } }, 'd2');
  registry.syncDocs([one, two], { notify: false });
  assert.equal(registry.forDoc('d1').getVisible(NATIVE).text, 'a');
  assert.equal(registry.forDoc('d2').getVisible(NATIVE).text, 'other document');
  assert.notEqual(registry.forDoc('d1'), registry.forDoc('d2'));
  assert.equal(registry.parity([one, two]).ok, true);
  let heard = 0;
  registry.forDoc('d1').subscribe(NATIVE, () => { heard += 1; });
  registry.syncDocs([{ ...one, textEdits: { [NATIVE]: { text: 'b' } } }, two], { notify: false });
  assert.equal(heard, 0);
  registry.flush();
  assert.equal(heard, 1);
  registry.syncDocs([two]);
  assert.equal(registry.has('d1'), false);
  assert.equal(registry.parity([two]).ok, true);
});

test('plainValuesEqual: plain data only, budget ends in false', () => {
  assert.equal(plainValuesEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true);
  assert.equal(plainValuesEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(plainValuesEqual([1], { 0: 1 }), false);
  assert.equal(plainValuesEqual(new Date(0), new Date(0)), false);
  const big = { runs: Array.from({ length: 50 }, (_, i) => ({ i })) };
  assert.equal(plainValuesEqual(big, structuredClone(big), { nodes: 10 }), false);
  assert.equal(plainValuesEqual(big, structuredClone(big)), true);
});

test('U2c3: the line list keeps the last line per key, also after the page list moved on', () => {
  const store = createTextObjectStore();
  const row = { str: 'Seite 1', textSource: 'pdfjs' };
  const line = { str: 'Seite 1', textSource: 'pdfium' };
  store.rememberLines([[PDFJS, row]]);
  assert.equal(store.line(PDFJS), row);
  // The page's PDFium line list came: the native line is there, the PDF.js row stays known under its key.
  store.rememberLines([[NATIVE, line]]);
  assert.equal(store.line(NATIVE), line);
  assert.equal(store.line(PDFJS), row);
  // A newer row under the same key replaces it; an empty entry does not.
  const newer = { str: 'Seite 1 ', textSource: 'pdfjs' };
  store.rememberLines([[PDFJS, newer], [NATIVE, undefined]]);
  assert.equal(store.line(PDFJS), newer);
  assert.equal(store.line(NATIVE), line);
  // The line list is not part of the mirror of doc.textEdits.
  assert.equal(textObjectStoreParity(store, doc({})).ok, true);
});

test('U2c4: an open step keeps the confirmed state while its prediction is shown; confirm and reject close steps', () => {
  const store = createTextObjectStore();
  const confirmedU = { text: 'Zeile', underline: true, y: 440 };
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'Zeile', y: 440 } }));
  // Underline: step 1 opens, its prediction goes into doc.textEdits.
  store.openStep(NATIVE, 1);
  const predictionU = { text: 'Zeile', underline: true, y: 436 };
  store.replaceFromDoc(doc({ [NATIVE]: predictionU }));
  assert.equal(store.getVisible(NATIVE), predictionU);
  assert.deepEqual(store.confirmed(NATIVE), { text: 'Zeile', y: 440 });
  assert.equal(store.hasOpenSteps(NATIVE), true);
  // Typing: step 2 opens on the prediction of step 1.
  const base = store.confirmations(NATIVE);
  store.openStep(NATIVE, 2);
  store.replaceFromDoc(doc({ [NATIVE]: { ...predictionU, text: 'Zeile F1' } }));
  // PDFium confirms step 1 while step 2 is open: confirmed changes, step 2 stays open, the shown value stays.
  store.confirm(NATIVE, confirmedU, 1);
  assert.equal(store.confirmed(NATIVE), confirmedU);
  assert.deepEqual(store.get(NATIVE).pending, [2]);
  assert.equal(store.getVisible(NATIVE).text, 'Zeile F1');
  assert.equal(store.confirmations(NATIVE) > base, true);
  // A confirmation without a generation (the state when nothing was in flight) leaves open steps open.
  store.confirm(NATIVE, confirmedU);
  assert.deepEqual(store.get(NATIVE).pending, [2]);
  // Step 2 refused: it and every step after it close.
  store.openStep(NATIVE, 3);
  assert.deepEqual(store.rejectStep(NATIVE, 2), [2, 3]);
  assert.equal(store.hasOpenSteps(NATIVE), false);
  // Without open steps a new doc value is confirmed again (Undo, a page rebuild).
  store.replaceFromDoc(doc({ [NATIVE]: { text: 'Zeile' } }));
  assert.deepEqual(store.confirmed(NATIVE), { text: 'Zeile' });
  assert.equal(textObjectStoreParity(store, doc({ [NATIVE]: { text: 'Zeile' } })).ok, true);
});

test('U2c4: a step for a key without an edit yet is not an extra key of the mirror; rename keeps the count', () => {
  const store = createTextObjectStore();
  store.openStep(PDFJS, 1);
  store.confirm(PDFJS, { text: 'a' }, 1);
  assert.equal(textObjectStoreParity(store, doc({})).ok, true);
  store.replaceFromDoc(doc({ [PDFJS]: { text: 'a' } }));
  const count = store.confirmations(PDFJS);
  assert.equal(store.rename(PDFJS, NATIVE), true);
  assert.equal(store.confirmations(NATIVE), count);
  assert.equal(store.confirmations(PDFJS), 0);
});

test('U2c4: rebaseOpenStep carries only what the step changed onto the confirmed state', () => {
  const doc0 = { version: 1, text: 'Zeile', marks: [] };
  const docU = { version: 1, text: 'Zeile', marks: ['u'] };
  const base = { text: 'Zeile', richTextDocument: doc0, y: 436, liveStableId: '' };
  const next = { ...base, text: 'Zeile F1', currentText: 'Zeile F1' };
  const confirmed = { text: 'Zeile', richTextDocument: docU, y: 440, liveStableId: 's7', textFrame: true };
  assert.deepEqual(rebaseOpenStep(base, next, confirmed), {
    text: 'Zeile F1', richTextDocument: docU, y: 440, liveStableId: 's7', textFrame: true, currentText: 'Zeile F1',
  });
  // A field the step set back to the base's value is the confirmed one; one it changed wins.
  assert.equal(rebaseOpenStep({ underline: true }, { underline: false }, { underline: true }).underline, false);
  assert.equal(rebaseOpenStep(base, next, null), next);
});

// Umbau U2d: drafts per key and owner, outside `visible`, without notifications.
test('a draft is held per owner, never changes visible and notifies nobody', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', x: 10, y: 20 };
  store.replaceFromDoc(doc({ [NATIVE]: a }));
  const entry = store.get(NATIVE);
  let calls = 0;
  store.subscribe(NATIVE, () => { calls += 1; });
  const drag = {};
  const frame = { ...a, x: 14 };
  store.setDraft(NATIVE, frame, drag);
  assert.equal(calls, 0);
  assert.equal(store.get(NATIVE), entry);
  assert.equal(store.getVisible(NATIVE), a);
  assert.equal(store.draft(NATIVE), frame);
  assert.equal(store.draft(NATIVE, drag), frame);
  assert.equal(store.latest(NATIVE), frame);
  // A key without an entry (a line never edited) can hold a draft too.
  store.setDraft(PDFJS, { x: 1 }, drag);
  assert.deepEqual(store.latest(PDFJS), { x: 1 });
  assert.equal(store.getVisible(PDFJS), undefined);
  assert.throws(() => store.setDraft(NATIVE, frame, null));
  assert.equal(store.clearDraft(NATIVE, drag), true);
  assert.equal(store.latest(NATIVE), a);
  assert.equal(store.hasDraft(NATIVE), false);
  assert.equal(store.clearDraft(NATIVE, drag), false);
});

test('the newest owner is the key\'s draft; each owner keeps its own value', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', x: 10 };
  store.replaceFromDoc(doc({ [NATIVE]: a }));
  const coalesced = {};
  const drag = {};
  store.setDraft(NATIVE, { ...a, x: 30 }, coalesced);
  store.setDraft(NATIVE, { ...a, x: 31 }, drag);
  assert.equal(store.latest(NATIVE).x, 31);
  // The coalescer reads its own draft, not the newer drag's.
  assert.equal(store.draft(NATIVE, coalesced).x, 30);
  // Setting again moves an owner to the top.
  store.setDraft(NATIVE, { ...a, x: 40 }, coalesced);
  assert.equal(store.latest(NATIVE).x, 40);
  assert.equal(store.draftCount(), 2);
  store.clearDraft(NATIVE, coalesced);
  assert.equal(store.latest(NATIVE).x, 31);
});

test('latest reads geometry drafts only; a typing draft is kept but not shown as geometry', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', x: 10 };
  store.replaceFromDoc(doc({ [NATIVE]: a }));
  const editor = {};
  store.setDraft(NATIVE, 'Alpha typed', editor, { kind: 'text' });
  assert.equal(store.draft(NATIVE, editor), 'Alpha typed');
  assert.equal(store.latest(NATIVE), a);
  const drag = {};
  store.setDraft(NATIVE, { ...a, x: 12 }, drag);
  assert.equal(store.latest(NATIVE).x, 12);
});

test('a settled draft stays until the document value of its key changes, an open one stays through changes', () => {
  const store = createTextObjectStore();
  const a = { text: 'Alpha', x: 10 };
  store.replaceFromDoc(doc({ [NATIVE]: a, [PDFJS]: { text: 'Beta' } }));
  const drag = {};
  const pending = {};
  const dropped = { ...a, x: 50 };
  store.setDraft(NATIVE, dropped, drag);
  store.setDraft(PDFJS, { text: 'Beta', x: 3 }, pending);
  assert.equal(store.settleDraft(NATIVE, drag), true);
  // Another key changes: the settled draft of NATIVE stays (its document value is the same object).
  store.replaceFromDoc(doc({ [NATIVE]: a, [PDFJS]: { text: 'Beta', x: 2 } }));
  assert.equal(store.latest(NATIVE), dropped);
  // The open draft of PDFJS stays although its document value changed.
  assert.equal(store.latest(PDFJS).x, 3);
  // The drop reaches the document: the settled draft goes.
  const published = { ...a, x: 50 };
  store.replaceFromDoc(doc({ [NATIVE]: published, [PDFJS]: { text: 'Beta', x: 2 } }));
  assert.equal(store.hasDraft(NATIVE), false);
  assert.equal(store.latest(NATIVE), published);
  assert.equal(store.latest(PDFJS).x, 3);
  // Setting a settled owner again opens it again.
  store.setDraft(NATIVE, { ...a, x: 60 }, drag);
  store.settleDraft(NATIVE, drag);
  store.setDraft(NATIVE, { ...a, x: 61 }, drag);
  store.replaceFromDoc(doc({ [NATIVE]: { ...a, x: 99 } }));
  assert.equal(store.latest(NATIVE).x, 61);
});

test('clearOwner drops the drafts one owner holds in every store, and only those', () => {
  const registry = createTextObjectStoreRegistry();
  registry.syncDocs([doc({ [NATIVE]: { text: 'A', x: 1 } }, 'd1'), doc({}, 'd2')]);
  const drag = {};
  const other = {};
  registry.forDoc('d1').setDraft(NATIVE, { text: 'A', x: 9 }, drag);
  registry.forDoc('d1').setDraft(NATIVE, { text: 'A', x: 5 }, other);
  registry.forDoc('d2').setDraft(PDFJS, { x: 2 }, drag);
  assert.equal(registry.clearOwner(drag), 2);
  assert.equal(registry.forDoc('d1').latest(NATIVE).x, 5);
  assert.equal(registry.forDoc('d2').hasDraft(PDFJS), false);
  assert.equal(registry.clearOwner(drag), 0);
});

test('rename carries the drafts of a key', () => {
  const store = createTextObjectStore();
  store.replaceFromDoc(doc({ [PDFJS]: { text: 'Alpha' } }));
  const drag = {};
  store.setDraft(PDFJS, { text: 'Alpha', x: 5 }, drag);
  assert.equal(store.rename(PDFJS, NATIVE), true);
  assert.equal(store.draft(NATIVE, drag).x, 5);
  assert.equal(store.hasDraft(PDFJS), false);
});

test('the registry lists the drafts of every document', () => {
  const registry = createTextObjectStoreRegistry();
  registry.syncDocs([doc({ [NATIVE]: { text: 'A' } }, 'd1'), doc({}, 'd2')]);
  const editor = {};
  registry.forDoc('d2').setDraft(PDFJS, 'typed', editor, { kind: 'text' });
  assert.deepEqual(registry.drafts(), [{ docId: 'd2', key: PDFJS, kind: 'text', settled: false }]);
  registry.forDoc('d2').clearDraft(PDFJS, editor);
  assert.deepEqual(registry.drafts(), []);
});
