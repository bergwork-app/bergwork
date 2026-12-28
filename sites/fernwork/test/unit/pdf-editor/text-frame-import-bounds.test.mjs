import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function configureTextFrameImportBounds(');
const end = source.indexOf('function createStandardTextBlockForm(', start);
assert.ok(start >= 0 && end > start);
const configure = new Function('objectBounds', `${source.slice(start, end)}; return configureTextFrameImportBounds;`)(
  (_pdfium, object) => object,
);
function run(overflow, objects) {
  const boxes = [];
  const api = {
    FPDFPage_CountObjects: () => objects.length,
    FPDFPage_GetObject: (_page, index) => objects[index],
    FPDFPage_SetMediaBox: (_page, ...box) => boxes.push(['media', ...box]),
    FPDFPage_SetCropBox: (_page, ...box) => boxes.push(['crop', ...box]),
  };
  const origin = configure(api, 1, { left: 0, bottom: 30, right: 120, top: 70 }, overflow);
  return { origin, boxes };
}

test('visible text preserves negative bearings and overflow without changing frame dimensions', () => {
  assert.deepEqual(run('visible', [{ left: -2, bottom: 5, right: 140, top: 75 }]), {
    origin: { x: -3, y: 4 },
    boxes: [['media', -3, 4, 141, 76], ['crop', -3, 4, 141, 76]],
  });
});

test('explicit clipping limits the Form BBox to its frame while preserving the source objects', () => {
  const objects = [{ left: -2, bottom: 5, right: 140, top: 75 }];
  assert.deepEqual(run('clip', objects), {
    origin: { x: 0, y: 30 },
    boxes: [['media', 0, 30, 120, 70], ['crop', 0, 30, 120, 70]],
  });
  assert.deepEqual(objects, [{ left: -2, bottom: 5, right: 140, top: 75 }]);
});

test('empty frames and unreadable ink bounds produce finite deterministic import boxes', () => {
  const expected = {
    origin: { x: -1, y: 29 },
    boxes: [['media', -1, 29, 121, 71], ['crop', -1, 29, 121, 71]],
  };
  assert.deepEqual(run('visible', []), expected);
  assert.deepEqual(run('visible', [{ left: NaN, bottom: 5, right: 140, top: 75 }]), expected);
});
