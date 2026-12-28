import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  expectedSelectionAfterHistory,
  reconcileHistorySelection,
  reconcileHistorySelectionFromPages,
  historyLayerHasExactFreshBinding,
  indexLiveObjectsByStableId,
  sameHistorySelectionIdentity,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-selection.js';

const candidate = (payload, eligible = true) => ({ payload, eligible });

test('history selection is rebuilt from fresh annotation data', () => {
  const previous = { type: 'annotation', id: 'signature-1', pageId: 'page-1', item: { x: 1 } };
  const fresh = { type: 'annotation', id: 'signature-1', pageId: 'page-1', item: { x: 42 } };
  assert.equal(reconcileHistorySelection(previous, [candidate(fresh)]), fresh);
});

test('stale projection eligibility is repaired only by one exact top-level live binding', () => {
  const layer = {
    original:true, type:'text',
    item:{ stableId:'stable-text-9', nativeLayerTarget:false },
  };
  const exact = { stableId:'stable-text-9', typeName:'text', nested:false, formPath:[] };
  assert.equal(historyLayerHasExactFreshBinding(layer, [exact]), true);
  assert.equal(historyLayerHasExactFreshBinding(layer, [{ ...exact }, { ...exact }]), false);
  assert.equal(historyLayerHasExactFreshBinding(layer, [{ ...exact, nested:true }]), false);
  assert.equal(historyLayerHasExactFreshBinding(layer, [{ ...exact, typeName:'image' }]), false);
  // A page's objects indexed once give the same answers (a linear scan per layer was quadratic on dense plans).
  assert.equal(historyLayerHasExactFreshBinding(layer, indexLiveObjectsByStableId([exact])), true);
  assert.equal(historyLayerHasExactFreshBinding(layer, indexLiveObjectsByStableId([{ ...exact }, { ...exact }])), false);
  assert.equal(historyLayerHasExactFreshBinding(layer, indexLiveObjectsByStableId([{ ...exact, nested:true }, exact])), true);
  assert.equal(historyLayerHasExactFreshBinding(layer, indexLiveObjectsByStableId([{ ...exact, formPath:['f1'] }])), false);
});

test('history reconciliation does no layer work without selection and visits selected pages once', () => {
  const calls = [];
  const provider = pageId => {
    calls.push(pageId);
    return [candidate({ type: 'annotation', id: pageId, pageId })];
  };
  assert.equal(reconcileHistorySelectionFromPages(null, provider), null);
  assert.deepEqual(calls, []);

  const previous = {
    type: 'multi', pageId: 'page-2',
    items: [
      { type: 'annotation', id: 'page-2', pageId: 'page-2' },
      { type: 'annotation', id: 'deleted', pageId: 'page-2' },
    ],
  };
  assert.deepEqual(reconcileHistorySelectionFromPages(previous, provider), {
    type: 'annotation', id: 'page-2', pageId: 'page-2',
  });
  assert.deepEqual(calls, ['page-2']);
});

test('deleted, unbound, duplicate, and cross-page identities fail closed', () => {
  const previous = { type: 'nativeObject', sourceId: 'native-7', pageId: 'page-1' };
  const fresh = { ...previous, item: { stableId: 'stable-7' } };
  assert.equal(reconcileHistorySelection(previous, []), null);
  assert.equal(reconcileHistorySelection(previous, [candidate(fresh, false)]), null);
  assert.equal(reconcileHistorySelection(previous, [candidate(fresh), candidate({ ...fresh })]), null);
  assert.equal(reconcileHistorySelection(previous, [candidate({ ...fresh, pageId: 'page-2' })]), null);
});

test('multi selection retains fresh survivors on one page without stale payloads', () => {
  const previous = {
    type: 'multi',
    pageId: 'page-1',
    items: [
      { type: 'text', sourceId: 'text-1', pageId: 'page-1', rect: { x: 1 } },
      { type: 'annotation', id: 'deleted', pageId: 'page-1' },
      { type: 'imageRegion', sourceId: 'image-1', pageId: 'page-1' },
    ],
  };
  const text = { type: 'text', sourceId: 'text-1', pageId: 'page-1', rect: { x: 20 } };
  const image = { type: 'imageRegion', sourceId: 'image-1', pageId: 'page-1', rect: { x: 30 } };
  assert.deepEqual(reconcileHistorySelection(previous, [candidate(text), candidate(image)]), {
    type: 'multi', pageId: 'page-1', items: [text, image],
  });
  assert.equal(sameHistorySelectionIdentity(previous, { ...previous, items: [...previous.items] }), true);
  assert.equal(sameHistorySelectionIdentity(previous, text), false);
});

test('redo remaps a changed text source fingerprint through one exact stable binding', () => {
  const previous = {
    type:'text', sourceId:'page-1:txt:old-fingerprint', pageId:'page-1',
    item:{ liveStableId:'stable-text-9', x:10 },
  };
  const remapped = {
    type:'text', sourceId:'page-1:txt:new-fingerprint', pageId:'page-1',
    item:{ liveStableId:'stable-text-9', x:80 },
  };
  assert.equal(reconcileHistorySelection(previous, [candidate(remapped)]), remapped);
  assert.equal(reconcileHistorySelection(previous, [
    candidate(remapped),
    candidate({ ...remapped, sourceId:'page-1:txt:duplicate-claim' }),
  ]), null);
});

test('cross-page image history follows exact target edits and retains its durable origin for two cycles', () => {
  const pages = [{ id:'page-1' }, { id:'page-2' }];
  const moved = {
    type:'imageRegion', sourceId:'image-1', pageId:'page-2',
    item:{ liveStableId:'stable-image-1', sourcePageId:'page-1' },
  };
  const undoTarget = { pages, imageEdits:{} };
  const undone = expectedSelectionAfterHistory(moved, undoTarget);
  assert.equal(undone.pageId, 'page-1');
  const freshOrigin = { ...undone, item:{ ...undone.item, x:20 } };
  assert.equal(reconcileHistorySelectionFromPages(undone, pageId => pageId === 'page-1'
    ? [candidate(freshOrigin)] : []), freshOrigin);

  const redoTarget = { pages, imageEdits:{ 'image-1':{ sourceId:'image-1', pageId:'page-2' } } };
  const redoneExpected = expectedSelectionAfterHistory(freshOrigin, redoTarget);
  assert.equal(redoneExpected.pageId, 'page-2');
  assert.equal(redoneExpected.item.sourcePageId, 'page-1');
  const freshDestination = { ...redoneExpected, item:{ ...redoneExpected.item, x:70 } };
  assert.equal(reconcileHistorySelectionFromPages(redoneExpected, pageId => pageId === 'page-2'
    ? [candidate(freshDestination)] : []), freshDestination);
  assert.equal(expectedSelectionAfterHistory(freshDestination, undoTarget).pageId, 'page-1',
    'A second Undo still uses the preserved original page, not the last rendered page.');
});

test('history page remapping rejects missing pages and never searches unrelated pages', () => {
  const selection = { type:'nativeObject', sourceId:'object-1', pageId:'page-2',
    item:{ liveStableId:'stable-object-1', sourcePageId:'removed-page' } };
  assert.equal(expectedSelectionAfterHistory(selection, { pages:[{ id:'page-1' }], objectEdits:{} }), null);
  assert.equal(expectedSelectionAfterHistory(selection, {
    pages:[{ id:'page-1' }, { id:'page-2' }],
    objectEdits:{ 'different-object':{ pageId:'page-1' } },
  }), null);
});

test('same-page payload shapes retain exact top-level source pages or their valid current page', () => {
  const targetDoc = { pages:[{ id:'page-1' }], textEdits:{} };
  assert.deepEqual(expectedSelectionAfterHistory({
    type:'text', sourceId:'text-1', pageId:'stale-render-page', sourcePageId:'page-1',
    item:{ liveStableId:'stable-text-1' },
  }, targetDoc), {
    type:'text', sourceId:'text-1', pageId:'page-1', sourcePageId:'page-1',
    item:{ liveStableId:'stable-text-1' },
  });
  assert.equal(expectedSelectionAfterHistory({
    type:'text', sourceId:'text-1', pageId:'page-1', item:{ liveStableId:'stable-text-1' },
  }, targetDoc)?.pageId, 'page-1');
  assert.equal(expectedSelectionAfterHistory({
    type:'text', sourceId:'text-1', pageId:'page-1', item:{ liveStableId:'stable-text-1' },
  }, { ...targetDoc, textEdits:{ 'text-1':{ sourceId:'other-text', pageId:'page-1' } } }), null,
  'A mismatched edit stored under an exact collection key is not treated as a relocation claim.');
});

test('Shell preserves durable source pages and reconciles from the exact target snapshot', () => {
  const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  assert.match(shell, /sourcePageId:\s*layer\.item\.sourcePageId\s*\|\|\s*layer\.pageId/);
  assert.match(shell, /expectedSelectionAfterHistory\(selectionBeforeHistory, reconciledTargetDoc\)/);
  assert.match(shell, /reconcileHistorySelectionFromPages\(\s*expectedSelection,/);
});
