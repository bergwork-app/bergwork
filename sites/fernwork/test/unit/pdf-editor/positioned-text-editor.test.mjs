import assert from 'node:assert/strict';
import test from 'node:test';
import {
  positionedEditorGlyphs,
  runNeedsPositionedEditor,
  wordRangeAt,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/positioned-text-editor.js';

// "AB: CD" at 10 pt, the space advancing over a 40 pt gap; every glyph 5 pt,
// the space 2.5 pt. Origin at PDF (100, 700) on an A4 page.
const layout = () => ({
  text: 'AB: CD',
  along: [0, 5, 10, 15, 57.5, 62.5],
  across: [0, 0, 0, 0, 0, 0],
  widths: [5, 5, 5, 2.5, 5, 5],
  fontSize: 10,
  characterSpacing: 0,
  wordSpacing: 0,
  origin: { x: 100, y: 700 },
  axis: { x: 1, y: 0 },
  fitsOneObject: false,
  sampleWidths: { A: 5, B: 5, C: 5, D: 5, X: 5, ':': 5, ' ': 2.5, '(': 5, ')': 5 },
});
const frame = { zoom: 2, boxX: 90, boxY: 130, viewBox: [0, 0, 595, 842] };

test('the positioned editor is used where a textarea cannot reproduce the run', () => {
  assert.equal(runNeedsPositionedEditor(layout()), true);
  const plain = { ...layout(), along: [0, 5, 10, 15, 17.5, 22.5], fitsOneObject: true };
  assert.equal(runNeedsPositionedEditor(plain), false);
  // Same metrics in the preview face: the textarea stays.
  assert.equal(runNeedsPositionedEditor(plain, character => plain.sampleWidths[character]), false);
  // A preview face 10 % wider per glyph would drift: paint the glyphs instead.
  assert.equal(runNeedsPositionedEditor(plain, character => plain.sampleWidths[character] * 1.1), true);
  // Uniform letter spacing is a positioned layout for a textarea, too.
  assert.equal(runNeedsPositionedEditor({ ...plain, characterSpacing: 0.5 }), true);
  // Rotated runs keep the textarea.
  assert.equal(runNeedsPositionedEditor({ ...layout(), axis: { x: 0, y: 1 } }), false);
});

test('glyphs, caret and hit testing use the committed positions in editor pixels', () => {
  const editor = positionedEditorGlyphs(layout(), 'AB: CD (X)', frame);
  // Display x of the origin = 100; box at 90 → 10 pt → 20 px.
  assert.deepEqual(editor.glyphs.map(glyph => glyph.x), [20, 30, 40, 50, 135, 145, 155, 160, 170, 180]);
  // Baseline: display y = 842 - 700 = 142, box top 130 → 12 pt → 24 px.
  assert.equal(editor.baseline, 24);
  assert.ok(editor.glyphs.every(glyph => glyph.y === 24));
  assert.equal(editor.fontSize, 20);
  // Caret before C sits at C, after the last glyph at its advance end.
  assert.equal(editor.caretX(4), 135);
  assert.equal(editor.caretX(10), 190);
  // A click in the gap's right half lands before C.
  assert.equal(editor.offsetAt(120), 4);
  // In the gap's left half: after the space.
  assert.equal(editor.offsetAt(60), 4);
  assert.equal(editor.offsetAt(500), 10);
});

test('UTF-16 offsets map to code points for caret placement', () => {
  const run = { ...layout(), text: 'A😀 CD', along: [0, 5, 15, 57.5, 62.5], across: [0, 0, 0, 0, 0],
    widths: [5, 10, 2.5, 5, 5], sampleWidths: { ...layout().sampleWidths, '😀': 10 } };
  const editor = positionedEditorGlyphs(run, 'A😀 CD', frame);
  assert.deepEqual(editor.glyphs.map(glyph => glyph.offset), [0, 1, 3, 4, 5]);
  // Offset 3 (after the surrogate pair) is the space.
  assert.equal(editor.caretX(3), editor.glyphs[2].x);
  assert.equal(editor.offsetAt(editor.glyphs[3].x + 1), 4);
});

test('double-click selects the word under the pointer', () => {
  assert.deepEqual(wordRangeAt('Reg.-Bez.: Übungsort', 13), [11, 20]);
  assert.deepEqual(wordRangeAt('Reg.-Bez.: Übungsort', 1), [0, 3]);
  assert.deepEqual(wordRangeAt('a  b', 2), [2, 3]);
});
