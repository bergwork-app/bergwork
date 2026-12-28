import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
function extract(name, next) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${next}(`, start + 1);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const load = new Function('nativeObjectForDisplay', 'nativeRotatedDisplayQuad', 'imageObjectGeometryScore', 'sourceRectForDisplayRect', 'pdfPointToSourceTopLeft',
  extract('bindPdfImageItemsToNativeObjects', 'initialPdfImageEdit') +
  // Umbau U5b3: objectAspectRatioForItem, which followed it, moved into model/text-frame-geometry.js.
  extract('imagePreferencesForItem', 'snapshotsEqual') +
  'return { bind: bindPdfImageItemsToNativeObjects, preferences: imagePreferencesForItem };');
// Geometry is already canonical at this boundary; exercise asynchronous preview
// arrival, collisions, cross-page identities and legacy preference ownership.
const model = load((_page, object) => object, () => null,
  (item, object) => Math.abs(item.x - object.bbox.x), (_page, rect) => rect, (_page, point) => point);
const page = { id: 'page-a' };
const image = { typeName: 'image', stableId: 'stable-1', objectId: 'p0:o1', objectIndex: 1, bbox: { x: 10, y: 20, w: 30, h: 40 } };
const preview = { id: '17', x: 10, y: 20, w: 30, h: 40, imageKey: 'resource-17' };

test('late image preview arrival never changes native selection identity', () => {
  const initial = model.bind(page, [], [image])[0];
  const loaded = model.bind(page, [preview], [image])[0];
  const unloaded = model.bind(page, [], [image])[0];
  assert.equal(initial.id, loaded.id);
  assert.equal(loaded.id, unloaded.id);
  assert.equal(loaded.imageKey, 'resource-17');
  assert.equal(loaded.legacySourceId, 'page-a:img:17');
});

test('coincident independent native images never borrow one another’s preview or preference alias', () => {
  const twin = { ...image, stableId: 'stable-2', objectId: 'p0:o2', objectIndex: 2 };
  const bound = model.bind(page, [preview], [image, twin]);
  assert.equal(new Set(bound.map(item => item.id)).size, 2);
  assert.ok(bound.every(item => !item.imageKey && !item.legacySourceId));
});

test('existing cross-page edited identity survives preview changes', () => {
  const edits = { 'original-page:img:old': { liveStableId: image.stableId } };
  const before = model.bind(page, [], [image], edits)[0];
  const after = model.bind(page, [preview], [image], edits)[0];
  assert.equal(before.sourceId, 'original-page:img:old');
  assert.equal(after.sourceId, before.sourceId);
  assert.equal(after.id, before.id);
});

test('legacy preferences remain readable and native overrides win without changing source data', () => {
  const item = model.bind(page, [preview], [image])[0];
  const sourceId = `${page.id}:img:${item.id}`;
  const doc = { imagePreferences: { 'page-a:img:17': { keepAspectRatio: false } } };
  const before = structuredClone(doc);
  assert.deepEqual(model.preferences(doc, sourceId, item), { keepAspectRatio: false });
  assert.deepEqual(doc, before);
  doc.imagePreferences[sourceId] = { keepAspectRatio: true };
  assert.deepEqual(model.preferences(doc, sourceId, item), { keepAspectRatio: true });
  delete doc.imagePreferences[sourceId];
  assert.deepEqual(model.preferences(doc, sourceId, item), { keepAspectRatio: false });
});
