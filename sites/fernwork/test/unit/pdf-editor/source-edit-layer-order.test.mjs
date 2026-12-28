import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { objectEditIsOf } from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-edit-identity.js';
import { picturesRemoved, trimmedPicturePages } from '../../../../../packages/pdf-editor/src/pdf-editor/model/trimmed-pictures.js';

const shell = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const start = shell.indexOf('function applySourceUiEdit(');
const end = shell.indexOf('\nfunction acknowledgeInsertedAnnotationHistory(', start);
assert.ok(start > 0 && end > start, 'actual applySourceUiEdit source block is missing');

const keyFor = (kind, id) => `${kind}:${id}`;
const load = ({ originalKeysByPage }) => {
  const calls = [];
  const dependencies = {
    sourceEditCollectionName: kind => kind === 'text' ? 'textEdits' : kind === 'image' ? 'imageEdits' : 'objectEdits',
    sourceEditLayerKey: keyFor,
    objectEditIsOf,
    pageLayerKeys: (doc, pageId, options = {}) => {
      calls.push({ type: 'keys', doc, pageId, options });
      return options.includeOriginalObjects ? [...(originalKeysByPage[pageId] || [])] : [...(doc.layerOrder?.[pageId] || [])];
    },
    withLayerAppended: (doc, pageId, key) => {
      calls.push({ type: 'append', pageId, key });
      return { ...doc, layerOrder: { ...(doc.layerOrder || {}), [pageId]: [...(doc.layerOrder?.[pageId] || []), key] } };
    },
    moveLayerBetweenPages: (doc, from, to, key) => {
      calls.push({ type: 'move', from, to, key });
      return { ...doc, layerOrder: { ...(doc.layerOrder || {}), [from]: (doc.layerOrder?.[from] || []).filter(value => value !== key), [to]: [...(doc.layerOrder?.[to] || []), key] } };
    },
  };
  const apply = new Function(...Object.keys(dependencies), `${shell.slice(start, end)}; return applySourceUiEdit;`)(...Object.values(dependencies));
  return { apply, calls };
};

for (const kind of ['text', 'image', 'object']) {
  test(`first ${kind} source edit preserves complete original layer order`, () => {
    const id = 'native-1', key = keyFor(kind, id);
    const original = { id:'doc', textEdits:{}, imageEdits:{}, objectEdits:{}, layerOrder:{} };
    const snapshot = structuredClone(original);
    const { apply, calls } = load({ originalKeysByPage:{ p1:['object:native-0',key,'object:native-2'] } });
    const changed = apply(original, kind, id, { pageId:'p1', opacity:0 });
    assert.deepEqual(changed.layerOrder.p1, ['object:native-0',key,'object:native-2']);
    assert.equal(calls.some(call => call.type === 'append'), false);
    assert.deepEqual(original, snapshot, 'source document was mutated');
  });
}

test('repeat source edit retains saved order without append', () => {
  const original={ objectEdits:{ n1:{pageId:'p1',opacity:1} },layerOrder:{p1:['object:n0','object:n1']} };
  const {apply,calls}=load({originalKeysByPage:{p1:['object:n0','object:n1']}});
  const changed=apply(original,'object','n1',{opacity:.5});
  assert.deepEqual(changed.layerOrder.p1,original.layerOrder.p1);
  assert.equal(calls.some(call=>call.type==='append'),false);
});

test('a true new source key appends and an explicit page move keeps move semantics', () => {
  const base={objectEdits:{},layerOrder:{p1:['object:n0'],p2:[]}};
  const loaded=load({originalKeysByPage:{p1:['object:n0']}});
  const inserted=loaded.apply(base,'object','new',{pageId:'p1'});
  assert.deepEqual(inserted.layerOrder.p1,['object:n0','object:new']);
  assert.equal(loaded.calls.some(call=>call.type==='append'&&call.key==='object:new'),true);
  const moved=loaded.apply({ ...inserted,objectEdits:{new:{pageId:'p1'}} },'object','new',{pageId:'p2'});
  assert.deepEqual(moved.layerOrder.p1,['object:n0']);
  assert.deepEqual(moved.layerOrder.p2,['object:new']);
  assert.equal(loaded.calls.some(call=>call.type==='move'&&call.from==='p1'&&call.to==='p2'),true);
});

test('an object that took the place of a deleted one starts a record of its own', () => {
  const id = 'p1:object:object:p0:o12', key = keyFor('object', id);
  const { apply } = load({ originalKeysByPage: { p1: [key] } });
  const doc = { id: 'doc', textEdits: {}, imageEdits: {}, objectEdits: { [id]: { pageId: 'p1', liveStableId: 'a', deleted: true } }, layerOrder: { p1: [key] } };
  assert.deepEqual(apply(doc, 'object', id, { pageId: 'p1', liveStableId: 'b', x: 5 }).objectEdits[id], { pageId: 'p1', liveStableId: 'b', x: 5 });
  assert.deepEqual(apply(doc, 'object', id, { opacity: 1 }).objectEdits[id], { pageId: 'p1', liveStableId: 'a', deleted: true, opacity: 1 });
});

test('B11: moving pictures in a multi-selection keeps the export cleanup for each edit', () => {
  const start = shell.indexOf('const imageEditForSelectionMove =');
  const end = shell.indexOf('const nativeObjectEditForSelectionMove =', start);
  assert.ok(start > 0 && end > start);
  const page = { id: 'p1' }, rect = { x: 10, y: 30, w: 60, h: 40 };
  const makeMove = new Function('page', 'doc', 'useScopeFreeCallback', 'captureImageRegion', 'imagePreferencesForItem',
    'sourceRectForDisplayRect', 'targetSourceRectForPatch', shell.slice(start, end) + 'return imageEditForSelectionMove;');
  const move = makeMove(page, {}, fn => fn, null, () => null, (_, r) => r, (_, base, patch) => ({ ...base, ...patch }));
  const moved = patch => ({ pages: [page], imageEdits: {
    a: move({ sourceId: 'a', rect, edit: { sourcePageId: page.id, ...patch } }, 5, 0),
  } });
  assert.deepEqual(trimmedPicturePages(moved({ croppedAreasDeleted: true })), [0]);
  assert.equal(picturesRemoved(moved({ pictureReplaced: true })), true);
  assert.deepEqual(trimmedPicturePages(moved({})), []);
  assert.equal(picturesRemoved(moved({})), false);
});
