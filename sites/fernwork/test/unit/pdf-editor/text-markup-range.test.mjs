// The two grips of a text markup (phone-markup-grips-and-ios): the range a mark covers and the mark for a dragged end.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  draggedTextRange, gripPlace, markupForTextRange, markupTextLines, markupTextRange, textStopAt,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-markup-range.js';

const measure = text => text.length; // every character is one wide
/** Lines of 10-unit characters, 20 high, turned by `angle` around `about`. */
function page(texts, angle = 0, about = [100, 100]) {
  return markupTextLines(texts.map((text, row) => {
    const inlineSize = text.length * 10;
    const at = [50 + inlineSize / 2 - about[0], 60 + row * 30 - about[1]];
    const centre = [about[0] + at[0] * Math.cos(angle) - at[1] * Math.sin(angle), about[1] + at[0] * Math.sin(angle) + at[1] * Math.cos(angle)];
    const w = Math.abs(inlineSize * Math.cos(angle)) + Math.abs(20 * Math.sin(angle));
    const h = Math.abs(inlineSize * Math.sin(angle)) + Math.abs(20 * Math.cos(angle));
    return { text, angle, inlineSize, blockSize: 20, x: centre[0] - w / 2, y: centre[1] - h / 2, w, h };
  }), measure);
}
const near = (left, right) => left.forEach((value, index) => assert.ok(Math.abs(value - right[index]) < 1e-6, `${left} is not ${right}`));
const highlight = { id: 'm', type: 'highlight', fill: '#ff0', opacity: 0.5 };
const TEXTS = ['Erste Zeile', 'Zweite Zeile', 'Dritte'];
const MARK = { start: { line: 0, offset: 6 }, end: { line: 1, offset: 6 } };

for (const [name, angle] of [['upright', 0], ['a page turned right', Math.PI / 2], ['upside down', Math.PI], ['turned left', -Math.PI / 2], ['slanted', 0.4]]) {
  test(`${name}: the mark covers what its range says, and the other way round`, () => {
    const lines = page(TEXTS, angle);
    const mark = markupForTextRange(lines, highlight, MARK);
    assert.equal(mark.text, 'Zeile Zweite');
    assert.equal(mark.quads.length, 2);
    assert.equal(mark.fill, '#ff0');
    assert.deepEqual(markupTextRange(lines, mark), MARK);
    for (const side of ['start', 'end']) assert.deepEqual(textStopAt(lines, gripPlace(lines, MARK, side).middle), MARK[side]);
  });
}

test('an upright line is a plain box, a slanted one keeps its corners', () => {
  const box = markupForTextRange(page(TEXTS), highlight, { start: { line: 0, offset: 0 }, end: { line: 0, offset: 5 } });
  near([box.x, box.y, box.w, box.h], [50, 50, 50, 20]);
  assert.equal(box.quads[0].points, undefined);
  assert.equal(markupForTextRange(page(TEXTS, 0.4), highlight, MARK).quads[0].points.length, 4);
});

test('dragging an end over lines, into the margin and between lines', () => {
  const lines = page(TEXTS);
  assert.deepEqual(textStopAt(lines, [500, 60]), { line: 0, offset: 11 });
  assert.deepEqual(textStopAt(lines, [-50, 92]), { line: 1, offset: 0 });
  assert.deepEqual(textStopAt(lines, [60, 900]), { line: 2, offset: 1 });
  const longer = draggedTextRange(lines, MARK, 'end', textStopAt(lines, [92, 121]));
  assert.equal(markupForTextRange(lines, highlight, longer).text, 'Zeile Zweite Zeile Drit');
  const shorter = draggedTextRange(lines, longer, 'start', textStopAt(lines, [121, 90]));
  assert.equal(markupForTextRange(lines, highlight, shorter).text, 'Zeile Drit');
});

test('the ends never pass each other', () => {
  const lines = page(TEXTS);
  const range = { start: { line: 1, offset: 2 }, end: { line: 1, offset: 5 } };
  assert.deepEqual(draggedTextRange(lines, range, 'end', { line: 0, offset: 3 }).end, { line: 1, offset: 3 });
  assert.deepEqual(draggedTextRange(lines, range, 'start', { line: 2, offset: 3 }).start, { line: 1, offset: 4 });
});

test('a mark beside the text has no range, and a range of spaces no mark', () => {
  const lines = page(TEXTS);
  assert.equal(markupTextRange(lines, { ...highlight, x: 0, y: 700, w: 40, h: 20 }), null);
  assert.equal(markupForTextRange(lines, highlight, { start: { line: 0, offset: 5 }, end: { line: 0, offset: 6 } }), null);
});
