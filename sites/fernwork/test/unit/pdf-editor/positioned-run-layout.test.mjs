import assert from 'node:assert/strict';
import test from 'node:test';
import { observedWordGap,
  alignRunCharacters,
  alignRunEdit,
  estimateRunSpacing,
  layoutPositionedRun,
  positionedRunCaretAlong,
  positionedRunCaretIndex,
  segmentPositionedRun,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/positioned-run-layout.js';

// Monospace-ish test metrics: every glyph 5 pt wide, space 2.5 pt, 10 pt font.
const width = character => (character === ' ' ? 2.5 : 5);
const FONT = 10;
const close = (actual, expected, message) => {
  assert.equal(actual.length, expected.length, `${message}: length`);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9,
    `${message}: [${index}] ${value} != ${expected[index]}`));
};

function natural(text, start = 0, spacing = 0) {
  const along = [];
  let x = start;
  for (const character of Array.from(text)) {
    along.push(x);
    x += width(character) + spacing;
  }
  return along;
}

function sourceRun(text, along) {
  const characters = Array.from(text);
  return {
    text,
    along,
    across: characters.map(() => 0),
    widths: characters.map(width),
    fontSize: FONT,
  };
}

// "AB: CD" where the space advances over a 40 pt gap (a run of spaces that
// PDFium reports as one, or a TJ gap): A=0 B=5 :=10 ' '=15 C=57.5 D=62.5.
const gapRun = () => sourceRun('AB: CD', [0, 5, 10, 15, 57.5, 62.5]);

test('an unchanged run keeps every origin', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: CD', width);
  close(layout.along, [0, 5, 10, 15, 57.5, 62.5], 'unchanged');
});

test('appending after a gap keeps the gap and lays out the new text naturally', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: CD (X)', width);
  close(layout.along, [0, 5, 10, 15, 57.5, 62.5, 67.5, 70, 75, 80], 'appended');
});

test('replacing the value keeps it in its column', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: XYZ', width);
  close(layout.along, [0, 5, 10, 15, 57.5, 62.5, 67.5], 'value');
});

test('a longer label keeps the value column: the wide gap absorbs the growth', () => {
  const layout = layoutPositionedRun(gapRun(), 'ABXX: CD', width);
  // Label grows by 10 pt; the gap after the space shrinks, C and D stay.
  close(layout.along, [0, 5, 10, 15, 20, 25, 57.5, 62.5], 'label');
  const shorter = layoutPositionedRun(gapRun(), 'A: CD', width);
  close(shorter.along, [0, 5, 10, 57.5, 62.5], 'shorter label');
});

test('a gap that cannot absorb the growth moves the column by the rest only', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB' + 'X'.repeat(10) + ': CD', width);
  // 50 pt of growth, 40 pt of gap beyond the space: the column moves 10 pt.
  assert.ok(Math.abs(layout.along.at(-2) - 67.5) < 1e-9);
});

test('a TJ gap without a space keeps its width after a replaced character', () => {
  // "AB" with a 20 pt kern between A and B.
  const run = sourceRun('AB', [0, 25]);
  const layout = layoutPositionedRun(run, 'CB', width);
  // Narrow kerns are no tab stop; B keeps the 20 pt residual after C.
  close(layout.along, [0, 25], 'kerned');
  const inserted = layoutPositionedRun(sourceRun('AB', [0, 6]), 'AXB', width);
  close(inserted.along, [0, 6, 11], 'inserted before B');
});

test('an insertion at the caret before a column character starts at that character', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: XCD', width);
  close(layout.along, [0, 5, 10, 15, 57.5, 62.5, 67.5], 'insert before C');
});

test('uniform Tc/Tw are recognised and extend to new text; a single gap is not word spacing', () => {
  const spaced = sourceRun('ab cd', natural('ab cd', 0, 1));
  const spacing = estimateRunSpacing(spaced.text, spaced.along, spaced.widths, FONT);
  assert.ok(Math.abs(spacing.characterSpacing - 1) < 1e-9);
  assert.equal(spacing.wordSpacing, 0);
  const layout = layoutPositionedRun({ ...spaced, ...spacing }, 'ab cde', width);
  close(layout.along, natural('ab cde', 0, 1), 'tracked');
  const gap = gapRun();
  assert.deepEqual(estimateRunSpacing(gap.text, gap.along, gap.widths, FONT), { characterSpacing: 0, wordSpacing: 0 });
});

test('segments break where the written object cannot reach the next origin', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: CD (X)', width);
  const segments = segmentPositionedRun(layout.text, layout.along, layout.across, width, FONT);
  assert.deepEqual(segments.map(segment => [segment.text, segment.along]), [['AB: ', 0], ['CD (X)', 57.5]]);
  const plain = segmentPositionedRun('plain text', natural('plain text'), Array(10).fill(0), width, FONT);
  assert.equal(plain.length, 1);
});

test('whitespace-only pieces stay with the text before them', () => {
  const text = 'A  B';
  const along = [0, 5, 30, 60];
  const segments = segmentPositionedRun(text, along, [0, 0, 0, 0], width, FONT);
  assert.deepEqual(segments.map(segment => segment.text), ['A  ', 'B']);
});

test('alignment synthesises spaces the native run does not report and skips extra native spaces', () => {
  const glyphs = [{ text: 'A', along: 0, across: 0 }, { text: 'B', along: 9, across: 0 }];
  const aligned = alignRunCharacters('A B', glyphs, width);
  close(aligned.along, [0, 5, 9], 'synthesised');
  const extra = alignRunCharacters('AB', [
    { text: 'A', along: 0, across: 0 }, { text: ' ', along: 5, across: 0 }, { text: 'B', along: 9, across: 0 },
  ], width);
  close(extra.along, [0, 9], 'skipped');
  assert.equal(alignRunCharacters('AC', glyphs, width), null);
});

test('caret slots follow the positioned glyphs', () => {
  const layout = layoutPositionedRun(gapRun(), 'AB: CD', width);
  assert.equal(positionedRunCaretIndex(layout.along, layout.advances, 56), 4);
  assert.equal(positionedRunCaretIndex(layout.along, layout.advances, 60), 5);
  assert.equal(positionedRunCaretIndex(layout.along, layout.advances, 99), 6);
  assert.equal(positionedRunCaretAlong(layout.along, layout.advances, 4), 57.5);
  assert.equal(positionedRunCaretAlong(layout.along, layout.advances, 6), 67.5);
});

test('two edited places in one line: the label grows, the value gets a suffix, the column stays', () => {
  const layout = layoutPositionedRun(gapRun(), 'ABX: CD (X)', width);
  // X inserted after B (5 pt growth absorbed by the gap); C and D in place.
  close(layout.along, [0, 5, 10, 15, 20, 57.5, 62.5, 67.5, 70, 75, 80], 'two hunks');
});

test('alignRunEdit: a line that ends with a space keeps its last word when the word before it changes', () => {
  const kept = (source, target) => alignRunEdit(Array.from(source), Array.from(target))
    .filter(operation => operation.kind === 'keep').map(operation => source[operation.source]).join('');
  assert.equal(kept('Haus 27', 'Übergröße 5 € 27'), ' 27');
  assert.equal(kept('Haus 27 ', 'Übergröße 5 € 27'), ' 27');
  const operations = alignRunEdit(Array.from('ab  '), Array.from('ab '));
  assert.deepEqual(operations.map(operation => operation.kind), ['keep', 'keep', 'keep', 'remove']);
  assert.equal(operations.at(-1).source, 3);
});

test('the edit script keeps characters around separate edits', () => {
  const ops = alignRunEdit(Array.from('abcdef'), Array.from('aXcdeYf'));
  assert.equal(ops.map(op => op.kind[0]).join(''), 'krikkkik');
  const kept = ops.filter(op => op.kind === 'keep').map(op => op.source);
  assert.deepEqual(kept, [0, 2, 3, 4, 5]);
  assert.deepEqual(ops.filter(op => op.kind === 'insert').map(op => op.target), [1, 5]);
});

test('the dots that lead to a page number are no word gap', () => {
  // At 10 pt: letters 5 wide, words 3 apart, dots 6 apart, wide gaps before the dots and the number.
  const text = 'ab cd . . . . 7';
  const along = [0, 5, 10, 13, 18, 23, 33, 36, 42, 45, 51, 54, 60, 63, 73];
  const widths = [...text].map(character => (character === ' ' ? 0 : character === '.' ? 3 : 5));
  assert.equal(observedWordGap(text, along, widths, 10), 3);
});

test('a wide gap that is a space of its own keeps the column behind it, however often the line changes', () => {
  // The space is only the distance to the next letter (`gaps`), as wide as that.
  const source = { text: 'ab: cd', along: [0, 5, 10, 13, 40, 45], across: [0, 0, 0, 0, 0, 0], widths: [5, 5, 3, 27, 5, 5], fontSize: 10, gaps: [3] };
  const width = character => (character === ' ' ? 0 : character === ':' ? 3 : 5);
  assert.deepEqual(layoutPositionedRun(source, 'Xab: cd', width).along.slice(-2), [40, 45]);
  assert.deepEqual(layoutPositionedRun(source, 'b: cd', width).along.slice(-2), [40, 45]);
  // Never into the value: a quarter em stays free.
  const long = layoutPositionedRun(source, 'XXXXXXXXab: cd', width).along;
  assert.ok(long.at(-2) - (long.at(-4) + 3) >= 2.5 - 1e-9);
});
