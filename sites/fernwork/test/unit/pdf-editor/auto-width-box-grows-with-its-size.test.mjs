// A text box made wide by typing got a larger size: it kept its width, and "Entwurf" broke after "Entwu" (browser run 2026-12-27).
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoWidthFrameForSize } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

const box = { type: 'text', autoWidth: true, text: 'Entwurf alt', fontSize: 18, x: 150, y: 138, w: 128, h: 25 };
const runs = (...sizes) => ({ richTextDocument: { runs: sizes.map(fontSize => ({ style: { fontSize } })) } });

test('the box grows and shrinks with its letters', () => {
  assert.deepEqual(autoWidthFrameForSize(box, { ...box, fontSize: 36 }, 400), { w: 248, h: 48 });
  assert.deepEqual(autoWidthFrameForSize(box, { ...box, fontSize: 9 }, 400), { w: 68, h: 13.5 });
  assert.deepEqual(autoWidthFrameForSize({ ...box, inlineSize: 128 }, { ...box, inlineSize: 128, fontSize: 36 }, 400), { w: 248, h: 48, inlineSize: 248, blockSize: 48 });
  assert.deepEqual(autoWidthFrameForSize({ ...box, ...runs(18) }, { ...box, ...runs(36) }, 400), { w: 248, h: 48 });
});
test('one word larger: room for it; one word smaller, or a box of several sizes: nothing gets too narrow', () => {
  assert.equal(autoWidthFrameForSize({ ...box, ...runs(18) }, { ...box, ...runs(18, 27) }, 400).w, 188);
  assert.equal(autoWidthFrameForSize({ ...box, ...runs(18) }, { ...box, ...runs(18, 9) }, 400), null);
  assert.equal(autoWidthFrameForSize({ ...box, ...runs(18, 36) }, { ...box, ...runs(18) }, 400), null);
});
test('at the edge of the page it wraps and gets higher', () => {
  assert.deepEqual(autoWidthFrameForSize(box, { ...box, fontSize: 36 }, 150), { w: 150, h: 94 });
});
test('a box the user made as wide as they want it, another colour, another width: as asked', () => {
  assert.equal(autoWidthFrameForSize({ ...box, autoWidth: false }, { ...box, autoWidth: false, fontSize: 36 }, 400), null);
  assert.equal(autoWidthFrameForSize(box, { ...box, color: '#ff0000' }, 400), null);
  assert.equal(autoWidthFrameForSize(box, { ...box, fontSize: 36, w: 90 }, 400), null);
});
