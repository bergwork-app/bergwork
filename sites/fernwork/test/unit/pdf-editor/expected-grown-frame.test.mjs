// PDF-D1: the height a frame made narrower is shown with from the moment the grip is let go, before the worker has written it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedGrownFrame, writtenTextFramePatch } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

const page = { width: 500, height: 400, rotation: 0 };
const before = { x: 60, y: 90, w: 240, h: 14, inlineSize: 240, blockSize: 14, fontSize: 10, textBlock: true, currentText: 'High school diploma or equivalent' };
const half = (value, size) => value.length * size * 0.5;
const narrow = extra => expectedGrownFrame(page, before, { ...before, w: 80, inlineSize: 80, ...extra }, half);

test('narrower: as high as the wrapped lines, its top left corner stays, both of its sizes agree', () => {
  // "High school" / "diploma or" / "equivalent": the third baseline at 2 x 12 + 10, and 0.35 of the size below it.
  const grown = narrow();
  assert.deepEqual([grown.x, grown.y, grown.w, grown.h, grown.blockSize].map(value => Math.round(value * 100) / 100), [60, 90, 80, 37.5, 37.5]);
  const source = narrow({ targetSourceX: 60, targetSourceY: 90, targetSourceW: 80, targetSourceH: 14 });
  assert.deepEqual([source.targetSourceY, Math.round(source.targetSourceH * 100) / 100], [90, 37.5]);
});

test('it ends at the edge of the page', () => {
  assert.equal(Math.round(narrow({ y: 370 }).blockSize * 100) / 100, 30);
});

test('nothing is expected where the worker does not let it grow either', () => {
  assert.equal(expectedGrownFrame(page, before, { ...before, w: 300, inlineSize: 300 }, half), null, 'wider');
  assert.equal(expectedGrownFrame(page, before, { ...before, h: 8, blockSize: 8 }, half), null, 'only lower');
  assert.equal(narrow({ textOverflow: 'clip' }), null, 'cut off on purpose');
  assert.equal(narrow({ h: 60, blockSize: 60 }), null, 'high enough already');
  assert.equal(narrow({ currentText: 'High' }), null, 'one line');
  assert.equal(expectedGrownFrame(null, before, { ...before, w: 80, inlineSize: 80 }, half), null);
});

test('the worker has the last word: grown as it wrote it, or back to what was asked for', () => {
  const asked = { ...before, w: 80, inlineSize: 80 }, commands = [{ payload: { block: { width: 80, height: 14, growHeight: 310 } } }];
  assert.equal(writtenTextFramePatch(asked, commands, { block: { width: 80, height: 50 } }).blockSize, 50);
  assert.equal(writtenTextFramePatch(asked, commands, { block: { width: 80, height: 14 } }).blockSize, 14);
  assert.equal(writtenTextFramePatch(asked, [{ payload: { block: { width: 80, height: 14 } } }], { block: { height: 50 } }), null);
});
