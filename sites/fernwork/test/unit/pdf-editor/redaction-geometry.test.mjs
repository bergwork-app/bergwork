import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findGlyphTextMatches,
  glyphsFromTextGlyphResult,
  rectsOverlap,
  redactionRemovedGlyphs,
  replaceQueryInText,
  snapRedactionRect,
  textContainsQuery,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/redaction-geometry.js';

// Tight glyph boxes as PDFium reports them for 12 pt Helvetica: capitals and
// ascenders reach ~8.7 pt above the baseline, descenders ~2.6 pt below.
const ASCENDERS = new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZbdfhklt']);
const DESCENDERS = new Set([...'gjpqy']);
function line(text, x, baseline, { size = 12, advance = 6.5 } = {}) {
  const glyphs = [];
  let cursor = x;
  for (const char of text) {
    if (char === ' ') {
      glyphs.push({ char, generated: false, hasBox: false, left: cursor, right: cursor + 3, bottom: baseline, top: baseline, originX: cursor, originY: baseline, size });
      cursor += 3.3;
      continue;
    }
    const top = baseline + (ASCENDERS.has(char) ? 0.72 : 0.52) * size;
    const bottom = baseline - (DESCENDERS.has(char) ? 0.22 : 0) * size;
    glyphs.push({ char, generated: false, hasBox: true, rotated: false, left: cursor + 0.3, right: cursor + advance - 0.3, bottom, top, originX: cursor, originY: baseline, size });
    cursor += advance;
  }
  glyphs.push({ char: '\r', generated: true, hasBox: false, left: cursor, right: cursor, bottom: baseline, top: baseline, originX: cursor, originY: baseline, size });
  glyphs.push({ char: '\n', generated: true, hasBox: false, left: cursor, right: cursor, bottom: baseline, top: baseline, originX: cursor, originY: baseline, size });
  return glyphs;
}

function page(lines) {
  return lines.flat().map((glyph, index) => ({ ...glyph, index }));
}

const textOf = glyphs => glyphs.map(glyph => glyph.char).join('');

test('a drawn rectangle that grazes neighbouring lines snaps to the covered line only', () => {
  // Solid 12 pt leading like the arXiv abstract: "performing ... through"
  // above, "less time to train" below. The user overshoots by 2 pt.
  const glyphs = page([
    line('performing models through', 100, 698.2),
    line('Transformer based entirely', 100, 686.2),
    line('less time to train', 100, 674.2),
  ]);
  const drawn = { left: 98, bottom: 686.2 - 2.64 - 2, right: 300, top: 686.2 + 8.64 + 2 };
  // Without snapping PDFium would delete descenders above and ascenders below.
  const unsnapped = redactionRemovedGlyphs(glyphs, drawn);
  assert.match(textOf(unsnapped), /pg/u);
  assert.match(textOf(unsnapped), /l/u);

  const snapped = snapRedactionRect(glyphs, drawn);
  assert.equal(snapped.lineCount, 1);
  const removed = redactionRemovedGlyphs(glyphs, snapped.rect);
  assert.equal(textOf(removed), 'Transformerbasedentirely');
  for (const glyph of glyphs.filter(item => item.hasBox && item.originY !== 686.2)) {
    assert.equal(rectsOverlap(glyph, snapped.rect), false, `neighbour glyph ${glyph.char} must stay`);
  }
});

test('a snapped line is covered at full line height even without ascenders or descenders', () => {
  const withLineBox = glyphs => glyphs.map(glyph => glyph.hasBox
    ? { ...glyph, lineBottom: glyph.originY - 0.207 * 12, lineTop: glyph.originY + 0.718 * 12 }
    : glyph);
  const glyphs = page([withLineBox(line('Header', 100, 720)), withLineBox(line('ace mouse ran', 100, 700)), withLineBox(line('Footer', 100, 680))]);
  const snapped = snapRedactionRect(glyphs, { left: 90, bottom: 699, right: 300, top: 706 });
  assert.equal(textOf(redactionRemovedGlyphs(glyphs, snapped.rect)), 'acemouseran');
  // Covers the font's ascent/descent band, not just the x-height ink.
  assert.ok(snapped.rect.top >= 700 + 0.718 * 12);
  assert.ok(snapped.rect.bottom <= 700 - 0.207 * 12);
});

test('a line needs at least half of its height covered to be snapped in', () => {
  const glyphs = page([line('Header line', 100, 700), line('Body words here', 100, 686)]);
  const barely = { left: 90, bottom: 700 + 6, right: 300, top: 720 };
  assert.equal(snapRedactionRect(glyphs, barely), null);
  const most = { left: 90, bottom: 700 + 2, right: 300, top: 720 };
  const snapped = snapRedactionRect(glyphs, most);
  assert.equal(snapped.lineCount, 1);
  assert.equal(textOf(redactionRemovedGlyphs(glyphs, snapped.rect)), 'Headerline');
});

test('only glyphs inside the drawn horizontal range are redacted, adjacent words survive', () => {
  const glyphs = page([line('Name: Erika Mustermann, Berlin', 100, 700)]);
  const erika = glyphs.filter(glyph => glyph.hasBox).slice(5, 20);
  const drawn = {
    left: erika[0].left - 2, right: erika.at(-1).right + 1.5,
    bottom: 697, top: 710,
  };
  const snapped = snapRedactionRect(glyphs, drawn);
  assert.equal(textOf(redactionRemovedGlyphs(glyphs, snapped.rect)), 'ErikaMustermann');
});

test('overlapping lines keep the neighbouring glyphs intact', () => {
  // Leading tighter than descender + ascender: the "g" above reaches into
  // the capital height of the line below.
  const glyphs = page([line('gg', 100, 700), line('Tl', 100, 690)]);
  const snapped = snapRedactionRect(glyphs, { left: 99, bottom: 689, right: 120, top: 699 });
  assert.equal(snapped.lineCount, 1);
  const removed = textOf(redactionRemovedGlyphs(glyphs, snapped.rect));
  assert.doesNotMatch(removed, /g/u);
  assert.equal(removed, 'Tl');
});

// Counter check of 27 December: a text box over a line of a scan. The mark shrank to a thin line over the word, or the match was dropped.
const OVER = { 'exactly over it': [12, 0], 'a third of a line higher': [12, 4], 'half a line higher': [12, 6], 'half a line lower': [12, -6], 'in large letters': [48, -12] };
for (const [name, [size, offset]] of Object.entries(OVER)) {
  test(`another line lies ${name}: the mark still covers the whole word, found or drawn`, () => {
    const glyphs = page([line('Akte Beispiel offen', 100, 700), line('MMMMMMMMMMMMMMMMMMMM', 98, 700 + offset, { size, advance: size / 2 })]);
    const word = glyphs.slice(5, 13);
    assert.equal(textOf(word), 'Beispiel');
    const [match, ...more] = findGlyphTextMatches(glyphs, 'Beispiel');
    assert.deepEqual([match.rects.length, more.length], [1, 0]);
    const drawn = snapRedactionRect(glyphs, { left: word[0].left - 1, right: word.at(-1).right + 1, bottom: 697, top: 709 });
    for (const rect of [match.rects[0], drawn.rect]) {
      assert.deepEqual(word.filter(glyph => !rectsOverlap(glyph, rect, 0.1)), []);
      // Not a thin line over it: a picture of the word under recognised text would stay readable.
      assert.ok(Math.min(rect.top, 708.64) - Math.max(rect.bottom, 697.36) >= 5.6, JSON.stringify(rect));
    }
  });
}

test('lines at their usual distance: the mark is as it was', () => {
  const glyphs = page([line('ganz oben', 100, 714), line('Akte Beispiel offen', 100, 700), line('ganz unten', 100, 686)]);
  const [{ rects: [rect] }] = findGlyphTextMatches(glyphs, 'Beispiel');
  assert.deepEqual(Object.fromEntries(Object.entries(rect).map(([side, value]) => [side, Math.round(value * 100) / 100])), { left: 128.85, bottom: 696.61, right: 181.75, top: 709.39 });
});

test('lines set solid, g and j over an umlaut: the letters of the other lines stay; under a scan the word goes as a whole', () => {
  // An umlaut reaches 0.93 em above its line.
  const tall = glyphs => glyphs.map(glyph => (/[ÄÜ]/u.test(glyph.char) ? { ...glyph, top: glyph.originY + 11.16 } : glyph));
  for (const word of ['Ärger', 'Übung']) {
    const glyphs = page([line('gjgjgjgjgjgj', 100, 712), tall(line(`${word} hier`, 100, 700)), line('Tlhkdb', 100, 688)]);
    assert.equal(textOf(redactionRemovedGlyphs(glyphs, findGlyphTextMatches(glyphs, word)[0].rects[0])), word);
    const [{ rects: [rect] }] = findGlyphTextMatches(glyphs.map(glyph => ({ ...glyph, pictured: true })), word);
    const letters = glyphs.filter(glyph => glyph.originY === 700).slice(0, word.length);
    assert.ok(rect.top >= 711.16 && rect.bottom <= Math.min(...letters.map(glyph => glyph.bottom)), JSON.stringify(rect));
  }
});

test('search finds case-insensitive and whole-word matches with one rectangle per line', () => {
  const glyphs = page([
    line('Die Übung beginnt', 100, 700),
    line('Übungsleiter und ÜBUNG', 100, 686),
  ]);
  const all = findGlyphTextMatches(glyphs, 'übung');
  assert.equal(all.length, 3);
  const words = findGlyphTextMatches(glyphs, 'übung', { wholeWord: true });
  assert.equal(words.length, 2);
  assert.equal(findGlyphTextMatches(glyphs, 'übung', { caseSensitive: true }).length, 0);
  for (const match of words) {
    assert.equal(match.rects.length, 1);
    assert.equal(textOf(redactionRemovedGlyphs(glyphs, match.rects[0])).toLowerCase(), 'übung');
  }
  // A phrase that wraps onto the next line yields a rectangle per line.
  const wrapped = findGlyphTextMatches(glyphs, 'beginnt Übungsleiter');
  assert.equal(wrapped.length, 1);
  assert.equal(wrapped[0].rects.length, 2);
  assert.equal(wrapped[0].before, 'Die Übung ');
});

test('worker glyph arrays convert into boxes, flags and characters', () => {
  const glyphs = glyphsFromTextGlyphResult({
    count: 2,
    codes: new Uint32Array([0x1f600, 0x20]),
    boxes: new Float32Array([1, 2, 3, 4, 0, 0, 0, 0]),
    origins: new Float32Array([1, 2, 3, 2]),
    sizes: new Float32Array([12, 12]),
    flags: new Uint8Array([2, 1 | 4]),
  });
  assert.equal(glyphs[0].char, '😀');
  assert.equal(glyphs[0].rotated, true);
  assert.equal(glyphs[0].hasBox, true);
  assert.equal(glyphs[1].generated, true);
  assert.equal(glyphs[1].hasBox, false);
});

test('bookmark, metadata and comment text replacement honours the same options', () => {
  assert.equal(textContainsQuery('Report for ACME GmbH', 'acme'), true);
  assert.equal(textContainsQuery('ACMEcorp', 'acme', { wholeWord: true }), false);
  assert.deepEqual(replaceQueryInText('ACME and acme', 'acme', '', { caseSensitive: true }), { text: 'ACME and ', count: 1 });
});

// The same word as a page may have it: how PDFium reads each was checked with real files (click test of 26 December).
test('a word is found in every spelling a reader takes for the same, and marked on each of its lines', () => {
  const glyphsOf = text => {
    let x = 0, y = 100;
    return [...text].map((char, index) => {
      const mark = /\p{M}/u.test(char), at = { index, char, left: mark ? x - 9 : x, right: mark ? x - 2 : x + 8, bottom: y, top: y + 10, originX: x, originY: y, size: 10, generated: /[\r\n]/u.test(char), rotated: false, hasBox: !/\s/u.test(char) };
      if (!mark) x += 10;
      if (char === '\n' || char === '\u0002') { x = 0; y -= 20; }
      return at;
    });
  };
  const lines = (text, query, options) => findGlyphTextMatches(glyphsOf(text), query, options).map(match => match.rects.length);
  for (const [text, query, expected] of [
    ['Quarz\u0002kelch', 'Quarzkelch', [2]], ['Quarz-\r\nkelch', 'Quarzkelch', [2]], ['Quarz-\r\nKelch', 'Quarz-Kelch', [2]], ['Quarz\u00adkelch', 'quarzkelch', [1]],
    ['Quarz\u00ad\r\nkelch', 'Quarzkelch', [2]], ['Zirku\u0308le', 'Zirküle', [1]], ['Zirküle', 'Zirku\u0308le', [1]], ['Ka\ufb03n', 'Kaffin', [1]], ['STRASSE', 'Straße', [1]],
    ['Quarz\u00a0Kelch', 'Quarz Kelch', [1]], ['Quarz\u2011Kelch', 'Quarz-Kelch', [1]], ['O\u2019Neill', "O'Neill", [1]],
    // A hyphen inside a line belongs to the word.
    ['Quarz-Kelch', 'QuarzKelch', []], ['Quarz - Kelch', 'Quarz-Kelch', []],
  ]) assert.deepEqual(lines(text, query), expected, `${JSON.stringify(text)} / ${query}`);
  assert.deepEqual(lines('Zirku\u0308le', 'zirküle', { caseSensitive: true }), []);
  assert.deepEqual(lines('Zirku\u0308le Zirku\u0308len', 'Zirküle', { wholeWord: true }), [1]);
  // The mark covers the whole word, its hyphen and its dots.
  const [match] = findGlyphTextMatches(glyphsOf('xx Quarz-\r\nkelch yy'), 'Quarzkelch');
  assert.equal(match.text, 'Quarz- kelch');
  assert.deepEqual([match.before, match.after], ['xx ', ' yy']);
  assert.equal(redactionRemovedGlyphs(glyphsOf('xx Quarz-\r\nkelch yy'), match.rects[0]).map(glyph => glyph.char).join(''), 'Quarz-');
});

test('an umlaut drawn as a letter with a dot sign over it is found, whichever comes first', () => {
  const glyph = (char, left) => ({ char, left, right: left + 8, bottom: 0, top: 10, originX: left, originY: 0, size: 10, generated: false, rotated: false, hasBox: true });
  for (const order of [['\u00a8', 'u'], ['u', '\u00a8']]) {
    const glyphs = [glyph('M', 0), glyph(order[0], 10), glyph(order[1], 10), glyph('l', 20), glyph('l', 30)];
    assert.equal(findGlyphTextMatches(glyphs, 'Müll').length, 1);
  }
  assert.equal(findGlyphTextMatches([glyph('M', 0), glyph('\u00a8', 10), glyph('u', 20)], 'Mü').length, 0, 'a sign beside the letter is a sign');
});

test('fields, comments and bookmarks are searched and scrubbed in the same spellings', () => {
  assert.equal(textContainsQuery('Mu\u0308ller', 'Müller'), true);
  assert.deepEqual(replaceQueryInText('Akte Mu\u0308ller und Mül\u00adler, 7', 'müller', ''), { text: 'Akte  und , 7', count: 2 });
  assert.deepEqual(replaceQueryInText('nichts', 'müller', ''), { text: 'nichts', count: 0 });
});
