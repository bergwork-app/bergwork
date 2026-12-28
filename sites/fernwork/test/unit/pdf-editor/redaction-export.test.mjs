import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REDACTION_DEGENERATE_HALF_EXTENT,
  annotationIndicesToRemove,
  redactionMarkRects,
  survivingGlyphs,
  survivorRedactionRects,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/redaction-export.js';

const REDACT = 28;
const TEXT = 1;
const LINK = 2;
const FREETEXT = 3;
const POPUP = 16;
const WIDGET = 20;

test('a mark uses its quads first, else its rectangle, and a mark without area gets one', () => {
  const quads = [10, 30, 50, 30, 10, 20, 50, 20, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.deepEqual(redactionMarkRects({ rect: { left: 0, bottom: 0, right: 99, top: 99 }, quadPoints: quads }),
    { rects: [{ left: 10, bottom: 20, right: 50, top: 30 }], repairedRect: null });
  assert.deepEqual(redactionMarkRects({ rect: { left: 50, bottom: 40, right: 10, top: 20 } }),
    { rects: [{ left: 10, bottom: 20, right: 50, top: 40 }], repairedRect: null });
  const flat = redactionMarkRects({ rect: { left: 28, bottom: 793.37, right: 148, top: 793.37 } });
  assert.deepEqual(flat.repairedRect, {
    left: 28, bottom: 793.37 - REDACTION_DEGENERATE_HALF_EXTENT, right: 148, top: 793.37 + REDACTION_DEGENERATE_HALF_EXTENT,
  });
  assert.deepEqual(flat.rects, [flat.repairedRect]);
  const point = redactionMarkRects({ rect: { left: 100, bottom: 1100, right: 100, top: 1100 } });
  assert.equal(point.repairedRect.right - point.repairedRect.left, 2 * REDACTION_DEGENERATE_HALF_EXTENT);
  assert.deepEqual(redactionMarkRects({ rect: { left: NaN, bottom: 0, right: 1, top: 1 } }), { rects: [], repairedRect: null });
});

test('annotations under a mark go with their popups and replies; marks, widgets and others stay', () => {
  const rects = [{ left: 0, bottom: 0, right: 100, top: 100 }];
  const at = (left, bottom) => ({ left, bottom, right: left + 10, top: bottom + 10 });
  const annotations = [
    { index: 0, subtype: REDACT, rect: at(10, 10) },
    { index: 1, subtype: FREETEXT, rect: at(95, 95), popupIndex: -1, replyToIndex: -1 },
    { index: 2, subtype: TEXT, rect: at(20, 20), popupIndex: 3, replyToIndex: -1 },
    { index: 3, subtype: POPUP, rect: at(300, 300), parentIndex: 2, popupIndex: -1, replyToIndex: -1 },
    { index: 4, subtype: TEXT, rect: at(500, 500), popupIndex: 5, replyToIndex: 2 },
    { index: 5, subtype: POPUP, rect: at(600, 600), parentIndex: 4, popupIndex: -1, replyToIndex: -1 },
    { index: 6, subtype: POPUP, rect: at(30, 30), parentIndex: 7, popupIndex: -1, replyToIndex: -1 },
    { index: 7, subtype: TEXT, rect: at(400, 400), popupIndex: 6, replyToIndex: -1 },
    { index: 8, subtype: WIDGET, rect: at(40, 40), popupIndex: -1, replyToIndex: -1 },
    { index: 9, subtype: LINK, rect: at(100, 50), popupIndex: -1, replyToIndex: -1 },
    { index: 10, subtype: LINK, rect: { left: 50, bottom: 50, right: 50, top: 60 }, popupIndex: -1, replyToIndex: -1 },
  ];
  // 9 only touches the mark's edge; 10 has no width but lies inside it.
  assert.deepEqual(annotationIndicesToRemove(annotations, rects), [10, 5, 4, 3, 2, 1]);
});

test('glyphs count as left inside a mark only when their ink reaches into it', () => {
  const rects = [{ left: 100, bottom: 100, right: 200, top: 120 }];
  const glyph = (char, left, right, extra = {}) => ({ char, box: { left, bottom: 102, right, top: 112 }, generated: false, ...extra });
  const glyphs = [
    glyph('a', 150, 156),
    glyph('b', 199.9, 206),
    glyph(' ', 160, 163),
    glyph('c', 170, 176, { generated: true }),
    { char: 'd', box: null, generated: false },
    glyph('e', 195, 201),
  ];
  assert.deepEqual(survivingGlyphs(glyphs, rects).map(item => item.char), ['a', 'e']);
  const [box, origin] = survivorRedactionRects([{ ...glyph('a', 150, 156), originX: 150, originY: 104 }]);
  assert.ok(box.left < 150 && box.right > 156);
  assert.ok(origin.left < 150 && origin.right > 150 && origin.bottom < 104 && origin.top > 104);
});
