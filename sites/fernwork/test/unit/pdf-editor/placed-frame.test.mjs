// An image placed near a page edge stays whole on the page, its handles inside the page surface (BW: image over the
// page edge). Run: node --test sites/fernwork/test/unit/pdf-editor/placed-frame.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawnEndOnPage, placedFrameOnPage, textBoxStartOnPage } from '../../../../../packages/pdf-editor/src/pdf-editor/model/placed-frame.js';

const page = { pageWidth: 595, pageHeight: 842 };

test('a frame in the middle of the page stays centred on the click', () => {
  assert.deepEqual(placedFrameOnPage({ at: { x: 300, y: 400 }, w: 100, h: 50, ...page, inset: 8 }),
    { x: 250, y: 375, w: 100, h: 50 });
});

test('near the top or the left edge the frame moves onto the page, inset for its handles', () => {
  assert.deepEqual(placedFrameOnPage({ at: { x: 20, y: 5 }, w: 200, h: 120, ...page, inset: 8 }),
    { x: 8, y: 8, w: 200, h: 120 });
});

test('near the bottom right corner it moves up and left', () => {
  assert.deepEqual(placedFrameOnPage({ at: { x: 590, y: 840 }, w: 200, h: 120, ...page, inset: 8 }),
    { x: 595 - 8 - 200, y: 842 - 8 - 120, w: 200, h: 120 });
});

test('a frame larger than the page shrinks to fit, keeping its proportions', () => {
  const frame = placedFrameOnPage({ at: { x: 300, y: 10 }, w: 300, h: 1200, ...page, inset: 0 });
  assert.equal(frame.h, 842);
  assert.equal(frame.w, 300 * 842 / 1200);
  assert.equal(frame.y, 0);
  assert.ok(Math.abs(frame.w / frame.h - 300 / 1200) < 1e-12);
});

test('the inset gives way on a tiny page; the frame never leaves it', () => {
  const frame = placedFrameOnPage({ at: { x: 0, y: 0 }, w: 80, h: 80, pageWidth: 20, pageHeight: 20, inset: 50 });
  assert.ok(frame.x >= 0 && frame.y >= 0 && frame.x + frame.w <= 20 && frame.y + frame.h <= 20, JSON.stringify(frame));
});

test('a text box starts at the click when its first word fits on the page', () => {
  assert.deepEqual(textBoxStartOnPage({ at: { x: 300, y: 400 }, width: 72, h: 25, ...page, inset: 8 }), { x: 300, y: 400 });
});

test('a text box clicked close to the right or bottom edge starts far enough inside for its first word and line', () => {
  assert.deepEqual(textBoxStartOnPage({ at: { x: 590, y: 838 }, width: 72, h: 25, ...page, inset: 8 }),
    { x: 595 - 8 - 72, y: 842 - 8 - 25 });
  assert.deepEqual(textBoxStartOnPage({ at: { x: 2, y: 1 }, width: 72, h: 25, ...page, inset: 8 }), { x: 8, y: 8 });
});

test('on a page narrower than the room asked for, the text box starts at the inset', () => {
  assert.deepEqual(textBoxStartOnPage({ at: { x: 50, y: 10 }, width: 200, h: 25, pageWidth: 60, pageHeight: 842, inset: 8 }),
    { x: 8, y: 10 });
});

test('a drawn shape ends at the pointer on the page, and at the edge (inset) when drawn past it', () => {
  assert.deepEqual(drawnEndOnPage({ end: { x: 300, y: 400 }, ...page, inset: 8 }), { x: 300, y: 400 });
  assert.deepEqual(drawnEndOnPage({ end: { x: 745, y: 300 }, ...page, inset: 8 }), { x: 587, y: 300 });
  assert.deepEqual(drawnEndOnPage({ end: { x: -40, y: 900 }, ...page, inset: 1 }), { x: 1, y: 841 });
  assert.deepEqual(drawnEndOnPage({ end: { x: 700, y: -5 }, ...page }), { x: 595, y: 0 });
});
