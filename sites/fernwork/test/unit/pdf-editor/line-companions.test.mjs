import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutPositionedRun } from '../../../../../packages/pdf-editor/src/pdf-editor/text/positioned-run-layout.js';
import { followingArea, followingPaths, inheritedCharacters, lineChange, mapLineSpan, movingParts }
  from '../../../../../packages/pdf-editor/src/pdf-editor/text/line-companions.js';

// Every letter is 5 wide at 10 pt, so character i stands at 5 * i.
const EM = 10;
const W = 5;
const line = (text, shifts = {}) => {
  let shift = 0;
  const along = Array.from(text).map((_, index) => { shift += shifts[index] || 0; return index * W + shift; });
  // What stands in a gap (a raised digit), as the worker reads it (occupiedGaps).
  const occupied = new Map(Object.entries(shifts).filter(([, gap]) => gap < EM * 0.6).map(([index, gap]) => [Number(index), gap]));
  return { text, along, across: along.map(() => 0), widths: along.map(() => W), fontSize: EM, occupied };
};
const change = (from, to, shifts) => {
  const run = line(from, shifts);
  return lineChange(run, layoutPositionedRun(run, to, () => W));
};
const under = (id, start, end, extra = {}) => ({ id, start, end, bottom: -1.5, top: -1, filled: true, behind: true, ...extra });
const only = (result, expected) => assert.deepEqual(result.map(({ kind, ...rest }) => rest), expected);

test('typed text continues what it replaces, else what stands before it', () => {
  assert.deepEqual(inheritedCharacters('ab', 'abX'), [0, 1, 1]);
  assert.deepEqual(inheritedCharacters('ab', 'Xab'), [0, 0, 1]);
  assert.deepEqual(inheritedCharacters('one two', 'one XYZ!'), [0, 1, 2, 3, 4, 4, 4, 4]);
});

test('an underline grows with its word, moves behind it and stays before it', () => {
  const longer = change('one two six', 'one twenty six');
  only(followingPaths(longer, [under('one', 0, 15), under('two', 20, 35), under('six', 40, 55)]), [
    { id: 'one', start: 0, end: 15 }, { id: 'two', start: 20, end: 50 }, { id: 'six', start: 55, end: 70 },
  ]);
  only(followingPaths(change('one two six', 'one t six'), [under('two', 20, 35), under('six', 40, 55)]), [
    { id: 'two', start: 20, end: 25 }, { id: 'six', start: 30, end: 45 },
  ]);
});

test('a line under the whole text keeps what it reaches beyond it', () => {
  only(followingPaths(change('one two', 'one two six'), [under('all', -1, 36)]), [{ id: 'all', start: -1, end: 56 }]);
});

test('the underline of a deleted word goes, its neighbours stay', () => {
  only(followingPaths(change('one two six', 'one six'), [under('two', 20, 35), under('six', 40, 55)]), [
    { id: 'two', removed: true }, { id: 'six', start: 20, end: 35 },
  ]);
});

test('behind a wide gap text and underline stay', () => {
  const columns = change('one two', 'oneX two', { 4: 30 });
  only(followingPaths(columns, [under('one', 0, 15), under('two', 50, 65)]), [
    { id: 'one', start: 0, end: 20 }, { id: 'two', start: 50, end: 65 },
  ]);
});

test('an underline drawn in pieces stays closed', () => {
  const pieces = [under('a', 0, 15), under('b', 15, 20), under('c', 20, 35)];
  only(followingPaths(change('one two', 'oneXX two'), pieces), [
    { id: 'a', start: 0, end: 25 }, { id: 'b', start: 25, end: 30 }, { id: 'c', start: 30, end: 45 },
  ]);
});

test('strike and marker follow, a box in front of the text or without fill does not', () => {
  const edit = change('one two', 'one twenty');
  assert.deepEqual(followingPaths(edit, [under('s', 20, 35, { bottom: 2.8, top: 3.3 })]),
    [{ id: 's', kind: 'strikeout', start: 20, end: 50 }]);
  const box = { bottom: -2.5, top: 9 };
  assert.deepEqual(followingPaths(edit, [under('m', 20, 35, box)]), [{ id: 'm', kind: 'marker', start: 20, end: 50 }]);
  only(followingPaths(edit, [under('m', 20, 35, { ...box, behind: false })]), []);
  only(followingPaths(edit, [under('m', 20, 35, { ...box, filled: false })]), []);
});

test('what is no part of the text stays', () => {
  const edit = change('one two', 'one twenty');
  const stays = (name, ...paths) => assert.deepEqual(followingPaths(edit, paths), [], name);
  stays('a rule across the page', under('rule', -20, 300));
  stays('a table rule longer than the text', under('rule', 0, 60));
  stays('a rule that ends inside a word far from its edge', under('rule', 0, 28.9 + 11));
  stays('the underline of the next line', under('next', 0, 35, { bottom: -13.5, top: -13 }));
  stays('the underline of the line above', under('above', 0, 35, { bottom: 10.5, top: 11 }));
  stays('a cell background taller than the line', under('cell', 0, 35, { bottom: -8, top: 16 }));
  stays('the bottom of a frame', under('bottom', 0, 35), { id: 'left', start: -0.4, end: 0.1, bottom: -1.5, top: 12 });
  stays('one piece of a longer rule', under('a', 0, 35), under('b', 35, 90));
});

test('a line to write on stays', () => {
  assert.deepEqual(followingPaths(change('Name ____', 'Names ____'), [under('blank', 25, 45)]), []);
  assert.deepEqual(followingPaths(change('Name ....', 'Names ....'), [under('blank', 25, 45)]), []);
});

test('an area over more than the line keeps its far end', () => {
  const edit = change('one two', 'one twenty');
  assert.deepEqual(mapLineSpan(edit, 20, 80), { start: 20, end: 80 });
  assert.deepEqual(mapLineSpan(edit, -40, 35), { start: -40, end: 50 });
  assert.equal(mapLineSpan(edit, 100, 120), null);
});

test('links, marks and buttons on the line follow, others do not', () => {
  const edit = change('one two six', 'one twenty six');
  const area = (start, end, bottom = -2, top = 8) => ({ start, end, bottom, top });
  assert.deepEqual(followingArea(edit, area(38, 57)), { start: 53, end: 72 });
  assert.equal(followingArea(edit, area(38, 57, -14, -4)), null, 'next line');
  assert.equal(followingArea(edit, area(38, 57, -30, 8)), null, 'a link over several lines');
  assert.deepEqual(followingArea(edit, area(19, 36), { tight: true }), { start: 19, end: 51 });
  assert.equal(followingArea(edit, area(38, 90), { tight: true }), null, 'a field to fill in');
});

test('an underline over several words or the whole line grows with any of them', () => {
  const edit = change('one two six ten', 'one twenty six ten');
  only(followingPaths(edit, [under('middle', 0, 55)]), [{ id: 'middle', start: 0, end: 70 }]);
  only(followingPaths(edit, [under('all', 0, 75)]), [{ id: 'all', start: 0, end: 90 }]);
});

test('of two links in a line the changed one grows and the one behind it only moves', () => {
  const edit = change('one two six', 'one twenty six');
  const at = (start, end) => followingArea(edit, { start, end, bottom: -2, top: 8 });
  assert.deepEqual(at(20, 35), { start: 20, end: 50 });
  assert.deepEqual(at(40, 55), { start: 55, end: 70 });
  assert.deepEqual(at(0, 15), { start: 0, end: 15 });
});

test('a mark over a part of the replaced word', () => {
  // Nothing of "two" is kept: the new word continues its first letter.
  const edit = change('one two six', 'one XXXXX six');
  assert.deepEqual(mapLineSpan(edit, 20, 25), { start: 20, end: 45 });
  assert.deepEqual(mapLineSpan(edit, 25, 35), { removed: true });
  // A mark that begins inside the word keeps what is left of its text.
  assert.deepEqual(mapLineSpan(edit, 25, 55), { start: 45, end: 65 });
});

test('a line that moves to stay centred or right-aligned takes its underline along', () => {
  const run = line('one two');
  const layout = layoutPositionedRun(run, 'one twenty', () => W);
  const shifted = by => ({ ...layout, along: layout.along.map(along => along + by) });
  only(followingPaths(lineChange(run, shifted(-15)), [under('two', 20, 35)]), [{ id: 'two', start: 5, end: 35 }]);
  only(followingPaths(lineChange(run, shifted(-7.5)), [under('all', 0, 35)]), [{ id: 'all', start: -7.5, end: 42.5 }]);
});

test('the parts behind a line: another font, a raised digit, the text after it; not the next column, line or a large initial', () => {
  const part = (id, start, end, extra = {}) => ({ id, start, end, across: 0, size: EM, text: id, ...extra });
  const longer = change('one', 'oneXX');
  const ids = (parts, by = longer) => movingParts(by, parts).map(item => item.part.id);
  const word = part('word', 20, 40);
  assert.deepEqual(movingParts(longer, [part('after', 45, 60), word]), [{ part: word, shift: 10 }, { part: part('after', 45, 60), shift: 10 }]);
  assert.deepEqual(ids([part('2', 15, 18, { across: 4, size: 6 }), word]), ['2', 'word']);
  // Of a small fraction both halves go.
  assert.deepEqual(ids([part('d', 16, 19, { across: 4, size: 7 }), part('dt', 16, 22, { across: -4, size: 7 }), part('g', 24, 30)]), ['d', 'dt', 'g']);
  // An italic letter leans over the next word; what stands in the line itself is no part behind it.
  assert.deepEqual(ids([part('lean', 13, 30)]), ['lean']);
  assert.deepEqual(ids([part('inside', 5, 12)]), []);
  assert.deepEqual(ids([part('column', 22.5, 40), word].slice(0, 1)), []);
  assert.deepEqual(ids([part('next line', 16, 40, { across: -12 }), part('same size, raised', 16, 40, { across: 3 })]), []);
  assert.deepEqual(ids([part('huge', 16, 60, { size: 30 })]), []);
  assert.deepEqual(ids([part('small print', 16, 60, { size: 4, across: 3 })]), []);
  assert.deepEqual(ids([part('שלום', 18, 40)]), []);
  assert.deepEqual(ids([word], change('one', 'two')), []);
});

test('a raised digit between the letters goes with the letter behind it, also when its word is deleted', () => {
  // "Hill , Ko": the digit stands in the gap before the comma.
  const digit = (start, extra = {}) => ({ id: '6', start, end: start + 3, across: 4, size: 6, text: '6', ...extra });
  const at = (text, part = digit(20.5)) => movingParts(change('Hill, Ko', text, { 4: 4 }), [part]).map(item => item.shift);
  assert.deepEqual(at('Hillside, Ko'), [20]);
  const typed = change('Hill, Ko', 'Hillside, Ko', { 4: 4 }).after.map(letter => letter.start);
  assert.deepEqual(typed.slice(3, 9), [15, 20, 25, 30, 35, 44], 'typed letters continue the word, the gap of the digit comes behind them');
  assert.deepEqual(at(', Ko'), [-20]);
  assert.deepEqual(at('Hill, Kog'), []);
  // What lies under a letter (a letter drawn twice) or before the line is no part between them.
  assert.deepEqual(at('Hillside, Ko', digit(6)), []);
  assert.deepEqual(at('Hillside, Ko', digit(-8)), []);
});

test('the distance to the parts behind is measured from the last letter, not from a space the line lost', () => {
  const word = { id: 'word', start: 20, end: 40, across: 0, size: EM, text: 'word' };
  const shift = (from, to) => movingParts(change(from, to), [word]).map(item => item.shift);
  assert.deepEqual(shift('one ', 'oneXX'), [10]);
  assert.deepEqual(shift('one ', 'oneXX '), [10]);
  // A space typed on is one the user wants to see.
  assert.deepEqual(shift('one', 'one '), [5]);
  assert.deepEqual(shift('one ', 'one'), []);
});

test('typed anew, a line has no place between its letters: raised digits go behind the new text, one after the other', () => {
  // "Hill , Ko , Bo ": a digit after each of the first two names, one more behind the line.
  const digit = (id, start) => ({ id, start, end: start + 3, across: 4, size: 6, text: id });
  const digits = [digit('5', 20.5), digit('1', 44.5), digit('13', 68.5)];
  const places = (text, parts = digits) => {
    const from = 'Hill, Ko, Bo';
    const by = change(from, text, { 4: 4, 8: 4 });
    const moved = new Map(movingParts(by, parts).map(({ part, shift }) => [part.id, shift]));
    return { end: by.after.at(-1)?.end, at: parts.map(part => part.start + (moved.get(part.id) || 0)) };
  };
  // No letter in common, and one with letters that are there by chance ("o", "l").
  for (const text of ['gut neu', 'all good now', 'x']) {
    const { end, at } = places(text);
    assert.ok(at[0] >= end && at[1] >= at[0] + 3 && at[2] >= at[1] + 3 && at[2] < end + 14, `${text}: ${end} | ${at}`);
  }
  // One word longer, the others keep their digits; the last word deleted: its digit follows, none lies on another.
  assert.deepEqual(places('Hillside, Ko, Bo').at, [40.5, 64.5, 88.5]);
  const cut = places('Hill, Ko');
  assert.equal(cut.at[0], 20.5);
  assert.ok(cut.at[1] >= cut.end - 0.5 && cut.at[2] >= cut.at[1] + 3 && cut.at[2] < cut.end + 12, `${cut.end} | ${cut.at}`);
  // Emptied, nothing says where they should go.
  assert.deepEqual(places('', digits).at, [20.5, 44.5, 68.5]);
});

test('the part behind tightly set letters does not run into another last letter', () => {
  // The "w" is wider than its place: "ith" begins inside it.
  const word = { id: 'ith', start: 13, end: 30, across: 0, size: EM, text: 'ith' };
  assert.deepEqual(movingParts(change('run', 'runs'), [word]).map(item => item.shift), [7]);
  assert.deepEqual(movingParts(change('run', 'ruun'), [word]).map(item => item.shift), [5]);
});

test('the space the field shows for a raised digit is no space typed: no gap opens before it', () => {
  // "INDOPACOM (13²)" (wikimedia National_Guard map): the first change of the line put a space between 13 and its digit.
  const digit = { id: '2', start: 20, end: 24, across: 4, size: 6, text: '2' };
  const places = (from, to) => {
    const by = change(from, to, { 4: 4 });
    return { letters: by.after.filter((_, index) => !by.blank[index]).map(letter => letter.start), digit: 20 + (movingParts(by, [digit])[0]?.shift || 0) };
  };
  assert.deepEqual(places('a(13)', 'a(13 )'), { letters: [0, 5, 10, 15, 24], digit: 20 });
  const longer = places('a(13)', 'abc(13)');
  assert.deepEqual(longer, { letters: [0, 5, 10, 15, 20, 25, 34], digit: 30 });
  assert.deepEqual(places('a(13)', 'abc(13 )'), longer, 'the same with the space');
  // A second space is one the user typed: that one opens a gap.
  assert.equal(places('a(13)', 'a(13  )').letters.at(-1), 29);
});
