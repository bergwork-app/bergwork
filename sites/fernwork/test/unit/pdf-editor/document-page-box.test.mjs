import assert from 'node:assert/strict';
import test from 'node:test';
import { documentPageBox, pdfiumBoundsToTopLeft } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

test('bounds of a page cut out of its sheet are measured from the visible corner', () => {
  const page = { width: 540, height: 380, viewBox: [80, 60, 620, 440] };
  const bounds = { left: 140, bottom: 350, right: 240, top: 400 };
  assert.deepEqual(pdfiumBoundsToTopLeft(bounds, page.height, documentPageBox(page)), { x: 60, y: 40, w: 100, h: 50 });
});

test('a page without a readable box counts from its height', () => {
  for (const page of [null, {}, { viewBox: [0, 0, 1] }, { viewBox: [0, 0, 'x', 1] }]) assert.equal(documentPageBox(page), null);
  assert.deepEqual(pdfiumBoundsToTopLeft({ left: 1, bottom: 2, right: 3, top: 4 }, 10, null), { x: 1, y: 6, w: 2, h: 2 });
});
