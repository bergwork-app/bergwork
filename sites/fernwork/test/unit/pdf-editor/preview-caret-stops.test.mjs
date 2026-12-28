// Caret stops of a line PDFium drew with a substitute font (packages/pdf-editor/src/pdf-editor/text/preview-caret-stops.js,
// interne Notiz caret-missing-substitute-font): every offset of the typed text has one, also for the spaces PDFium does
// not read back; a line that is not all there has none (the field then shows its own caret).
import assert from 'node:assert/strict';
import test from 'node:test';
import { selectionBars } from '../../../../../packages/pdf-editor/src/pdf-editor/text/selection-bars.js';
import { previewCaretStops } from '../../../../../packages/pdf-editor/src/pdf-editor/text/preview-caret-stops.js';

const line = (text, from = 100, step = 10) => Array.from(text).map((character, index) => ({ character, x: from + index * step, y: 50, right: from + index * step + 8 }));
const xs = stops => stops.map(stop => Math.round(stop.x * 100) / 100);

test('one stop per offset, the last after the last glyph', () => {
  assert.deepEqual(xs(previewCaretStops('Welt', line('Welt'), 12)), [100, 110, 120, 130, 138]);
});
test('a space at the end PDFium does not read back still moves the caret', () => {
  assert.deepEqual(xs(previewCaretStops('Welt  ', line('Welt'), 12)), [100, 110, 120, 130, 138, 141, 144]);
});
test('left-out spaces inside the line share the gap to the next glyph', () => {
  const glyphs = [...line('ab'), ...line('c', 150)];
  assert.deepEqual(xs(previewCaretStops('ab  c', glyphs, 12)), [100, 110, 118, 134, 150, 158]);
});
test('no-break spaces, ligature forms and unnamed glyphs count as the typed character', () => {
  assert.equal(previewCaretStops('a b', [{ character: 'a', x: 0, y: 0, right: 5 }, { character: '\u00a0', x: 6, y: 0, right: 8 }, { character: '', x: 9, y: 0, right: 14 }], 12)?.length, 4);
});
test('another text, missing or extra glyphs give no stops', () => {
  assert.equal(previewCaretStops('Welt', line('Wel'), 12), null);
  assert.equal(previewCaretStops('Welt', line('Weltall'), 12), null);
  assert.equal(previewCaretStops('Welt', line('Wald'), 12), null);
  assert.equal(previewCaretStops('Welt', [], 12), null);
});
test('a line that runs up the page (/Rotate 90): the caret goes up with it, also over spaces PDFium leaves out', () => {
  const glyphs = [['a', 100], ['b', 110], ['c', 140]].map(([character, y]) => ({ character, x: 50, y, advance: 8 }));
  const stops = previewCaretStops('ab c ', glyphs, 12, { x: 0, y: 1 });
  assert.deepEqual(stops.map(stop => [Math.round(stop.x * 100) / 100, Math.round(stop.y * 100) / 100]), [[50, 100], [50, 110], [50, 118], [50, 140], [50, 148], [50, 151]]);
});

// "ab", an empty line, "cde": the stop behind a line stands before its break.
const caret = turn => ({ lines: true, up: turn(0, -10), stops: [[0, 0], [5, 0], [10, 0], [0, 12], [0, 24], [5, 24], [10, 24], [15, 24]].map(([x, y]) => turn(x, y)) });
const level = (x, y) => ({ x, y }), upright = (x, y) => ({ x: y, y: -x });
for (const [name, turn] of [['level', level], ['turned', upright]]) {
  test(`one bar per selected line, ${name}`, () => {
    const bars = (from, to) => selectionBars(caret(turn), from, to).map(bar => [bar.from, bar.to]);
    assert.deepEqual(bars(0, 2), [[turn(0, 0), turn(10, 0)]]);
    assert.deepEqual(bars(1, 6), [[turn(5, 0), turn(10, 0)], [turn(0, 12), turn(3, 12)], [turn(0, 24), turn(10, 24)]]);
    assert.deepEqual(bars(0, 4), [[turn(0, 0), turn(10, 0)], [turn(0, 12), turn(3, 12)]], 'up to the start of the third line');
    assert.deepEqual(bars(2, 3), [[turn(10, 0), turn(13, 0)]], 'the break alone');
  });
}
test('a line that is not a frame keeps its one bar', () => {
  assert.deepEqual(selectionBars({ stops: [{ x: 0, y: 0 }, { x: 5, y: 3 }], up: { x: 0, y: -10 } }, 0, 1), [{ from: { x: 0, y: 0 }, to: { x: 5, y: 3 } }]);
});
