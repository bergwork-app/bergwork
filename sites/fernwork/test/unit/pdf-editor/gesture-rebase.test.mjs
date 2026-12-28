import assert from 'node:assert/strict';
import test from 'node:test';
import { gestureOnCurrentEdit } from '../../../../../packages/pdf-editor/src/pdf-editor/model/gesture-rebase.js';

const pressed = { x: 10, y: 20, w: 100, h: 12, fontWeight: '400', text: 'Line', richTextDocument: { runs: [{ style: { weight: 400 } }] } };
const dropped = { ...pressed, x: 10, y: 60, targetSourceY: 61 };

test('a drop keeps the Bold that landed while the line was dragged, and its own place', () => {
  const bold = { ...pressed, w: 108, fontWeight: '700', richTextDocument: { runs: [{ style: { weight: 700 } }] }, liveCommitted: { x: 10, y: 20 } };
  const step = gestureOnCurrentEdit(pressed, dropped, bold);
  assert.deepEqual(step.next, { ...bold, y: 60, targetSourceY: 61 });
  assert.deepEqual(step.previous, bold);
  assert.deepEqual(step.taken.sort(), ['fontWeight', 'liveCommitted', 'richTextDocument', 'w']);
});

test('a resize keeps its own size, whatever changed the size meanwhile', () => {
  const step = gestureOnCurrentEdit(pressed, { ...pressed, w: 200 }, { ...pressed, w: 108, fontWeight: '700' });
  assert.deepEqual([step.next.w, step.next.fontWeight], [200, '700']);
});

test('where the object was put meanwhile does not move the drop', () => {
  assert.equal(gestureOnCurrentEdit(pressed, dropped, { ...pressed, x: 300, y: 300, targetSourceX: 299 }), null);
});

test('nothing changed meanwhile: the gesture goes as it is', () => {
  assert.equal(gestureOnCurrentEdit(pressed, dropped, structuredClone(pressed)), null);
  assert.equal(gestureOnCurrentEdit(pressed, dropped, null), null);
  assert.equal(gestureOnCurrentEdit(null, dropped, pressed), null);
});

test('the look a drop read from the page when it was picked up does not win over a style set since', () => {
  const { fontWeight, ...picked } = pressed;
  const step = gestureOnCurrentEdit(picked, { ...dropped, fontWeight, fontFamily: 'Sampled' }, { ...pressed, fontWeight: '700', fontFamily: 'Real' });
  assert.deepEqual([step.next.fontWeight, step.next.fontFamily, step.next.y], ['700', 'Real', 60]);
});

test('a resize without "Keep proportions" says so: the document still holds the value of the resize before', () => {
  const now = { x: 10, y: 10, w: 80, h: 60, opacity: 0.35, keepAspectRatio: true };
  const pressed = { ...now, opacity: 1, keepAspectRatio: false };
  const step = gestureOnCurrentEdit(pressed, { ...pressed, w: 140 }, now);
  assert.deepEqual([step.next.keepAspectRatio, step.next.opacity, step.next.w, step.next.h], [false, 0.35, 140, 60]);
  assert.deepEqual(step.taken, ['opacity']);
});

test('fast resizes of a text frame: the size of the one before does not mix into this one', () => {
  const before = { x: 10, y: 40, w: 200, h: 60, inlineSize: 200, blockSize: 60, fontWeight: '400' };
  // The resize before this one landed while the handle was held; this one changes the height only.
  const now = { ...before, y: 10, w: 90, h: 90, inlineSize: 90, blockSize: 90, fontWeight: '700' };
  const { next, taken } = gestureOnCurrentEdit(before, { ...before, h: 120, blockSize: 120 }, now);
  assert.deepEqual([next.w, next.inlineSize, next.h, next.blockSize, next.y], [200, 200, 120, 120, 40]);
  assert.deepEqual([next.fontWeight, taken], ['700', ['fontWeight']]);
});
