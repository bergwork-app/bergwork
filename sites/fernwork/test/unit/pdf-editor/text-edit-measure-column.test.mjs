import assert from 'node:assert/strict';
import test from 'node:test';
import { judgeLine, LIMITS, textOperations } from '../../support/text-edit-measure.mjs';

// The measurement of text edits (pdf-real-text-edit.spec.ts, text-matrix): a column behind a wide gap, like the dots and
// the page number of a table of contents, may stay where it is, as a whole; a mix of staying and moving is a fault, and
// so is text that runs into the column.

const blank = { w: 400, h: 40, g: new Uint8Array(16000).fill(255), scale: 1, ox: 0, oy: 0 };
const glyph = (text, x) => ({ text, gid: '5', font: 'F', x, y: 20, em: 10, level: true, size: 10, adv: 0.5, color: '0', visible: true });
// "ab cd" and, 15 pt behind it, the column "ef".
const place = { a: 0, b: 5, c: 13, d: 18, e: 38, f: 43 };
const line = moves => Object.entries(place).map(([text, x]) => glyph(text, x + (moves[text] || 0)));
const judge = (moves, typed) => judgeLine({ oldText: 'ab cd ef', newText: `${typed}ab cd ef`, oldLine: line({}),
  newGlyphs: [...[...typed].map((text, index) => glyph(text, index * 5)), ...line(moves)],
  edits: [{ oldFrom: 0, oldTo: 0, newFrom: 0, newTo: typed.length }], before: blank, after: blank, popplerBefore: blank, popplerAfter: blank, box: { y0: 10, y1: 22 } });
const by = (words, column) => ({ a: words, b: words, c: words, d: words, e: column, f: column });

test('the column stays or moves along, as a whole', () => {
  const stays = judge(by(5, 0), 'x');
  assert.ok(stays.checks.abstaende.ok);
  assert.deepEqual([stays.info.spalte_bleibt, stays.info.nur_durch_spalte], [1, true], 'and it is counted');
  const moves = judge(by(5, 5), 'x');
  assert.ok(moves.checks.abstaende.ok);
  assert.equal(moves.info.spalte_bleibt, undefined);
});

test('a column that moves by some other amount, or only in part, is a fault', () => {
  assert.equal(judge(by(5, 2), 'x').checks.abstaende.ok, false);
  assert.equal(judge({ ...by(5, 0), f: 5 }, 'x').checks.abstaende.ok, false);
  assert.equal(judge({ ...by(5, 5), c: 0, d: 0, e: 0, f: 0 }, 'x').checks.abstaende.ok, false, 'an ordinary word gap holds nothing');
});

test('text that grows into the column: it gives way by just that much, over it is an overlap', () => {
  // Four letters move the words by 20 pt; 2.5 pt stay free when the column moves by 7.5.
  assert.ok(judge(by(20, 7.5), 'xxxx').checks.abstaende.ok);
  const over = judge(by(20, 0), 'xxxx');
  assert.equal(over.checks.ueberlappung.ok, false);
  assert.ok(LIMITS.columnGap === 0.75, 'the same width as POSITIONED_RUN_WIDE_GAP_EM');
});

test('the case that grows into the column is asked only where there is one', () => {
  const word = (text, x0, x1) => ({ text, x0, x1, y0: 10, y1: 20 });
  const names = words => textOperations({ words, word: 0 }).map(item => item.name);
  assert.ok(names([word('Intersection', 0, 60), word('7', 90, 95)]).includes('in_die_spalte'));
  assert.ok(!names([word('Intersection', 0, 60), word('number', 63, 90)]).includes('in_die_spalte'));
  const long = textOperations({ words: [word('Intersection', 0, 60), word('7', 90, 95)], word: 0 }).find(item => item.name === 'in_die_spalte');
  assert.ok((long.put.length - 'Intersection'.length) * 5 > 30, 'long enough to reach it');
});

test('a letter is of the wrong height only when all of its kind are, not when the next one leans into it', () => {
  // Upright strokes 5 high unless `high` says otherwise, 4 px per pt; `lean`: ink of the next letter above its end.
  const picture = letters => {
    const image = { w: 1600, h: 160, g: new Uint8Array(256000).fill(255), scale: 4, ox: 0, oy: 0 };
    const ink = (x0, x1, y0, y1) => { for (let y = Math.round(y0 * 4); y < y1 * 4; y += 1) for (let x = Math.round(x0 * 4); x < x1 * 4; x += 1) image.g[y * image.w + x] = 0; };
    letters.forEach(({ high = 5, lean = 0 }, index) => { ink(index * 5 + 1, index * 5 + 2.5, 20 - high, 20); if (lean) ink(index * 5 + 4, index * 5 + 4.5, 20 - lean, 20); });
    return image;
  };
  const row = text => [...text].map((letter, index) => glyph(letter, index * 5));
  const judgeHeight = (old, now, typed) => {
    const oldLine = row('nenen');
    const [before, after] = [picture(old), picture(now)];
    return judgeLine({ oldText: 'nenen', newText: typed, oldLine, newGlyphs: row(typed), edits: [{ oldFrom: 0, oldTo: 5, newFrom: 0, newTo: typed.length }],
      before, after, popplerBefore: before, popplerAfter: after, box: { y0: 10, y1: 22 } }).checks.hoehe_neue_zeichen;
  };
  const five = Array(5).fill({});
  assert.equal(judgeHeight(five, Array(6).fill({}), 'nnneee').ok, true);
  assert.equal(judgeHeight(five, [{ lean: 7 }, { lean: 7 }, {}, { lean: 7 }, { lean: 7 }, {}], 'nnneee').ok, true, 'neighbours lean into most of them');
  assert.equal(judgeHeight(five, Array(6).fill({ high: 7 }), 'nnneee').ok, false, 'all of them too high');
});
