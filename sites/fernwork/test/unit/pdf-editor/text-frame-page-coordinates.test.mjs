import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const functionSource = (name, next) => {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${next}(`, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
};
const convert = new Function(
  `${functionSource('firstFiniteNumber', 'rectWidth')}
   ${functionSource('rectFromTopLeft', 'targetRectFromEdit')}
   ${functionSource('pdfBoundsFromTopLeft', 'objectBoundsFromEdit')}
   return pdfBoundsFromTopLeft;`)();

test('text-frame source coordinates use the canonical page box at every native rotation', () => {
  const edit = { targetSourceX: 160, targetSourceY: 136, targetSourceW: 165, targetSourceH: 23 };
  const box = { left: 0, bottom: 0, right: 612, top: 792 };
  for (const rotation of [0, 90, 180, 270]) {
    const displayHeight = rotation % 180 ? 612 : 792;
    assert.deepEqual(convert(edit, displayHeight, 'targetSource', box),
      { left: 160, bottom: 633, right: 325, top: 656 });
  }
});

test('text-frame source coordinates retain CropBox origins and positive sub-point sizes', () => {
  assert.deepEqual(convert({ targetSourceX: 10, targetSourceY: 20, targetSourceW: 0.5, targetSourceH: 0.75 },
    612, 'targetSource', { left: -30, bottom: 50, right: 582, top: 842 }),
    { left: -20, bottom: 821.25, right: -19.5, top: 822 });
  assert.deepEqual(convert({ x: 10, y: 20, w: 30, h: 40 }, 792),
    { left: 10, bottom: 732, right: 40, top: 772 });
});
