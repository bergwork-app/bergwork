import assert from 'node:assert/strict';
import test from 'node:test';
import { keptAdvances, keptIncrements, keptLineOf, validKeptLine } from '../../../../../packages/pdf-editor/src/pdf-editor/text/kept-line.js';

// "ab cd" at 10 pt, letters 5 wide; b is kerned 0.4 to the left, the word gap is no glyph but 6 pt wide (justified).
const run = { text: 'ab cd', along: [40, 44.6, 49.6, 55.6, 60.6], widths: [5, 5, 0, 5, 5], fontSize: 10, characterSpacing: 0 };
const line = keptLineOf(run, { spaceWidth: 0 });
/** The advances of `text` set in one face with letters `width` wide (a space 2.5), as the writers use them. */
const set = (text, { width = 5, sameStyle = () => true, size = 10, start = 0, whole = text, of = line } = {}) => {
  const glyphs = [...text].map((letter, index) => ({ cluster: index, advance: (letter === ' ' ? 2.5 : width) * size / 10, fontSize: size, sameStyle: sameStyle(index) }));
  const more = keptIncrements(of, keptAdvances(of, whole), glyphs, text, start);
  return glyphs.map((glyph, index) => Math.round((glyph.advance + more[index]) * 1000) / 1000);
};

test('the letters of the line keep their distances, a gap without a space glyph too', () => {
  assert.deepEqual(line.along, [0, 4.6, 9.6, 15.6, 20.6, 25.6]);
  assert.deepEqual(set('ab cd'), [4.6, 5, 6, 5, 5]);
  assert.deepEqual(set('ab cd', { size: 20 }), [9.2, 10, 12, 10, 10], 'twice the size');
});

test('a word made bold gets its own widths; the rest and the gaps stay', () => {
  const glyphs = [...'ab cd'].map((letter, index) => ({ cluster: index, advance: letter === ' ' ? 2.5 : index < 2 ? 6 : 5, fontSize: 10, sameStyle: index >= 2 }));
  const more = keptIncrements(line, keptAdvances(line, 'ab cd'), glyphs, 'ab cd');
  assert.deepEqual(glyphs.map((glyph, index) => Math.round((glyph.advance + more[index]) * 1000) / 1000), [5.6, 6, 6, 5, 5]);
});

test('a line typed below with Enter has usual word gaps, the first line stays', () => {
  const whole = 'ab cd\nef gh';
  assert.deepEqual(set('ab cd', { whole }), [4.6, 5, 6, 5, 5]);
  assert.deepEqual(set('ef gh', { whole, start: 6 }), [5, 5, line.space, 5, 5]);
  assert.equal(line.space, 3.5, 'not the stretched gap');
});

test('a space typed into the line is as wide as the gaps of the line, stretched or spaced', () => {
  assert.deepEqual(set('ab x cd'), [4.6, 5, 6, 5, 6, 5, 5]);
  assert.deepEqual(set('xy ab cd'), [5, 5, 6, 4.6, 5, 6, 5, 5]);
  assert.equal(validKeptLine({ ...line, gap: NaN }), false);
  assert.equal(validKeptLine({ ...line, gap: undefined }), true, 'a file saved before has none');
});

test('letters of the line are found again behind a change, a letter spacing is taken over', () => {
  assert.deepEqual(set('abx cd'), [4.6, 5, 5, 6, 5, 5]);
  const spaced = keptLineOf({ text: 'abcd', along: [0, 6, 12, 18], widths: [5, 5, 5, 5], fontSize: 10, characterSpacing: 1 }, { spaceWidth: 2.5 });
  assert.deepEqual(set('abcdx y', { of: spaced }), [6, 6, 6, 6, 6, 3.5, 6]);
});

test('a stand-in of other widths keeps the words in place, its letters evenly apart; another typeface has its own widths', () => {
  assert.deepEqual(set('ab cd', { width: 5.001 }), [4.6, 5, 6, 5, 5]);
  assert.deepEqual(set('ab cd', { width: 5.3 }), [4.8, 4.8, 6, 5, 5]);
  assert.deepEqual(set('ab cd', { width: 7 }), [6.6, 7, 6, 7, 7]);
});

test('a ligature moves on as its letters did', () => {
  const more = keptIncrements(line, keptAdvances(line, 'ab cd'), [{ cluster: 0, advance: 9.9, fontSize: 10, sameStyle: true },
    { cluster: 2, advance: 2.5, fontSize: 10, sameStyle: true }], 'ab ');
  assert.deepEqual(more.map(value => Math.round((value) * 1000) / 1000), [-0.3, 3.5]);
});

test('a line inside a scaled Form, and lines that are not kept', () => {
  assert.deepEqual(keptLineOf(run, { pageScale: 2 }).along, line.along.map(value => value * 2));
  for (const text of ['ab\ncd', 'ab\tcd', 'אב גד']) assert.equal(keptLineOf({ ...run, text }), null);
  assert.equal(keptLineOf(null), null);
  assert.equal(validKeptLine({ ...line, along: [0, 1] }), false, 'a Block from a file may hold anything');
  assert.equal(validKeptLine({ ...line, along: [0, 5, NaN, 10, 15, 20] }), false);
});

// issue7878.pdf: every letter placed by itself, 7 pt apart, and no widths for the font, so each counts as 12 pt. In another font the
// line was as short as a word, its letters over each other.
test('a file with wrong widths for its font: another font gets its own widths, not minus the difference', () => {
  const text = 'ABCD EF';
  const run = { text, along: Array.from(text, (_, index) => index * 7), widths: Array.from(text, () => 12), fontSize: 12, characterSpacing: -5 };
  const line = keptLineOf(run);
  assert.equal(line.letter, 0);
  const advance = 8.5; // a face too far apart to be set on the old places
  const increments = keptIncrements(line, keptAdvances(line, text), Array.from(text, (_, cluster) => ({ cluster, advance, fontSize: 12, sameStyle: true })), text);
  Array.from(text).forEach((letter, index) => { if (letter !== ' ') assert.ok(Math.abs(increments[index]) < 0.01 || index === text.length - 1, `${letter} at ${index}: ${increments[index]}`); });
  // Real letter spacing, wide or a little tight, stays the line's.
  for (const spacing of [3, -1]) assert.equal(keptLineOf({ ...run, along: Array.from(text, (_, index) => index * (12 + spacing)), characterSpacing: spacing }).letter, spacing);
});
