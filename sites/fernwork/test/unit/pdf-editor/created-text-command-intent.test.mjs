import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { frameHeightToPageEdge, narrowsTextFrame } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = source.indexOf("    const textLike = annotation.type === 'text' || annotation.type === 'signature';", source.indexOf('async function commitLiveAnnotation('));
const end = source.lastIndexOf('  }', source.indexOf('  if (options.replaceCustomAppearance === true)', start));
assert.ok(start > 0 && end > start);
const generate = (...values) => generateWith(narrowsTextFrame, frameHeightToPageEdge, ...values);
const generateWith = new Function('narrowsTextFrame', 'frameHeightToPageEdge', 'annotation', 'previous', 'bounds', 'previousBounds', 'rotationMatrix', 'rotationObject',
  'snapshotsEqual', 'CommandType', 'pdfiumColorWithOpacity', 'physicalTextAxisMetrics', 'sourceRectForDisplayRect', 'page',
  'runtime', 'liveObjectDescriptor', 'translatedPdfObjectMatrix', 'stableId', 'createdTextRichDocumentForCommit', 'createdTextInverseRichDocument',
  'complexTextTransactionFontDependencies', 'currentNativeObject',
  `return (async () => { const doc = { fontCatalog: [] }; const options = {}; const commands = []; const add = (type, payload, inverse) => commands.push({type, payload, inverse});
    ${source.slice(start, end)}; return commands; })();`);
const types = { TEXT_REPLACE: 'text.replace', TEXT_BLOCK_REPLACE: 'text-block.replace', OBJECT_TRANSFORM: 'object.transform', OBJECT_SET_PROPERTIES: 'object.set-properties' };
const previous = { type: 'text', text: 'Before', fontSize: 18, fontKey: 'helvetica',
  fontWeight: '400', fontStyle: 'normal', color: '#112233', opacity: 0.6,
  x: 50, y: 100, w: 160, h: 26, textBlock: true };
const bounds = { left: 50, right: 210, bottom: 500, top: 526 };
const commands = (patch, nextBounds = bounds, rotationMatrix = null) => generate(
  { ...previous, ...patch }, previous, nextBounds, bounds, rotationMatrix,
  rotationMatrix ? { matrix: { a: 1, b: 0, c: 0, d: 1, e: 50, f: 500 } } : null,
  (a, b) => JSON.stringify(a) === JSON.stringify(b), types, value => value,
  value => ({ inlineSize: value.inlineSize ?? value.w, blockSize: value.blockSize ?? value.h }),
  (_page, value) => value, { sourceIndex: 0, rotation: 0, width: 400, height: 600 },
  { engine: { inspectPage: async () => ({ matrix: { a: 1, b: 0, c: 0, d: 1, e: 50, f: 500 } }) } },
  inspection => inspection,
  (object, before, after) => [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d,
    object.matrix.e + after.left - before.left, object.matrix.f + after.bottom - before.bottom], 'text', () => null, () => null,
  value => ({ fontResourceHash: value.fontResourceHash || '', fontResourceHashes: value.fontResourceHashes || [] }), null);

test('created text pure geometry does not require rich font metadata', async () => {
  const unavailableRichMetadata = () => {
    throw new Error('pure geometry attempted a rich font lookup');
  };
  const result = await generate(
    { ...previous, liveCommitted: true, liveStableId: 'created-text-stable' },
    { ...previous, liveCommitted: true, liveStableId: 'created-text-stable' },
    { ...bounds, left: 72, right: 232 }, bounds, null, null,
    (a, b) => JSON.stringify(a) === JSON.stringify(b), types, value => value,
    value => ({ inlineSize: value.inlineSize ?? value.w, blockSize: value.blockSize ?? value.h }),
    (_page, value) => value, { sourceIndex: 0 },
    { engine: { inspectPage: async () => ({ matrix: { a: 1, b: 0, c: 0, d: 1, e: 50, f: 500 } }) } },
    inspection => inspection,
    (object, before, after) => [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d,
      object.matrix.e + after.left - before.left, object.matrix.f + after.bottom - before.bottom],
    'created-text-stable', unavailableRichMetadata, unavailableRichMetadata, unavailableRichMetadata, null,
  );
  assert.deepEqual(result, [{
    type: 'object.transform',
    payload: { matrix: [1, 0, 0, 1, 72, 500] },
    inverse: { matrix: [1, 0, 0, 1, 50, 500] },
  }]);
});

test('created text content and face edits never add stale geometry or alpha mutations', async () => {
  for (const patch of [{ text: 'After' }, { fontWeight: '700' }, { fontSize: 24 },
    { color: '#ff0000' }, { fontResourceHash: 'verified-face', fontResourceHashes: ['verified-face'] }]) {
    const result = await commands(patch);
    assert.deepEqual(result.map(item => item.type), ['text-block.replace']);
    assert.equal(result[0].inverse.text, 'Before');
    assert.equal('opacity' in result[0].payload, false);
  }
});

test('created text move, resize, rotation and opacity each carry only their actual intent', async () => {
  assert.deepEqual(await commands({}), []);
  for (const next of [{ ...bounds, left: 60, right: 220 }]) {
    const result = await commands({}, next);
    assert.deepEqual(result, [{ type: 'object.transform', payload: { matrix: [1, 0, 0, 1, 60, 500] },
      inverse: { matrix: [1, 0, 0, 1, 50, 500] } }]);
  }
  const resized = await commands({ w: 240, h: 66, inlineSize: 240, blockSize: 66 });
  assert.deepEqual(resized.map(item => item.type), ['text-block.replace']);
  assert.equal(resized[0].payload.block.width, 240);
  assert.equal(resized[0].payload.block.height, 66);
  assert.equal(resized[0].payload.block.fontSize, 18);
  assert.equal(resized[0].inverse.block.width, 160);
  assert.equal(resized[0].inverse.block.height, 26);
  assert.equal(resized[0].inverse.block.fontSize, 18);
  const rotated = await commands({}, bounds, [0, 1, -1, 0, 50, 500]);
  assert.deepEqual(rotated.map(item => item.type), ['object.transform']);
  const opacity = await commands({ opacity: 0 });
  assert.deepEqual(opacity, [{ type: 'object.set-properties', payload: { opacity: 0 }, inverse: { opacity: 0.6 } }]);
  const contentAndOpacity = await commands({ text: 'After', opacity: 0.5 });
  assert.deepEqual(contentAndOpacity.map(item => item.type), [
    'text-block.replace',
    'object.set-properties',
  ]);
  assert.equal(contentAndOpacity[1].payload.opacity, 0.5);
  assert.equal(contentAndOpacity[1].inverse.opacity, 0.6);
});

test('PDF-D1: only a frame that gets narrower asks to grow with its text', async () => {
  const grows = async patch => (await commands(patch, { ...bounds, right: 180 })).find(item => item.type === types.TEXT_BLOCK_REPLACE)?.payload.block.growHeight;
  assert.equal(await grows({ w: 90 }), 500, 'down to the edge of the page');
  assert.equal(await grows({ w: 90, h: 14 }), 500);
  assert.equal(await grows({ w: 200 }), undefined, 'wider');
  assert.equal(await grows({ h: 14 }), undefined, 'only lower: the height the user gave');
  assert.equal(await grows({ w: 90, text: 'Be' }), undefined, 'shorter text brings its own frame');
  assert.equal((await commands({ w: 90 })).find(item => item.type === types.TEXT_BLOCK_REPLACE).inverse.block.growHeight, undefined);
});
