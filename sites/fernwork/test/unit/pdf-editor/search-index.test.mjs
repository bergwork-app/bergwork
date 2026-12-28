import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPageSearchIndex,
  findSearchMatches,
  normalizeSearchQuery,
  searchMatchRects,
  searchRectBounds,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/search-index.js';

// A horizontal text item: top-left corner (x, y), advance w, height h.
const item = (str, x, y, w, h = 10, extra = {}) => ({ str, qx: x, qy: y, inline: w, block: h, angle: 0, ...extra });

test('a hit inside a long line is highlighted on the matched characters only', () => {
  const line = 'hat heute für die Feuerwehrenfeier Karten gedruckt';
  const index = buildPageSearchIndex([item(line, 100, 50, line.length * 5)]);
  const [match, ...rest] = findSearchMatches(index, normalizeSearchQuery('Feuerwehren'));
  assert.equal(rest.length, 0);
  const [rect] = searchMatchRects(index, match);
  const start = line.indexOf('Feuerwehren');
  assert.equal(rect.x, 100 + start * 5);
  assert.equal(rect.w, 'Feuerwehren'.length * 5);
  assert.ok(rect.w < line.length * 5 / 3, 'the highlight must not span the whole line');
  assert.equal(rect.y, 50);
  assert.equal(rect.h, 10);
});

test('search is case-insensitive and folds ß, umlaut compositions and ligatures', () => {
  const index = buildPageSearchIndex([
    item('Das Römische Straßenbild', 0, 0, 200),
    item('Gru\u0308ße aus der O\ufb03ce', 0, 20, 200),
  ]);
  assert.equal(findSearchMatches(index, normalizeSearchQuery('STRASSENBILD')).length, 1);
  assert.equal(findSearchMatches(index, normalizeSearchQuery('straßenbild')).length, 1);
  assert.equal(findSearchMatches(index, normalizeSearchQuery('römische')).length, 1);
  assert.equal(findSearchMatches(index, normalizeSearchQuery('RÖMISCHE')).length, 1);
  assert.equal(findSearchMatches(index, normalizeSearchQuery('grüße')).length, 1, 'decomposed ü matches composed ü');
  assert.equal(findSearchMatches(index, normalizeSearchQuery('office')).length, 1, 'ffi ligature matches its letters');
  assert.equal(findSearchMatches(index, normalizeSearchQuery('romische')).length, 0, 'umlauts stay significant');
  const [match] = findSearchMatches(index, normalizeSearchQuery('grüße'));
  assert.deepEqual(match.segments, [{ itemIndex: 1, from: 0, to: 6 }], 'ranges point at source characters');
});

test('per-glyph items (Chrome/Skia Type 3) join into words and one rect per line', () => {
  const glyphs = [];
  let x = 10;
  for (const char of 'der Fleißigen Kinder') {
    if (char === ' ') { x += 3; continue; }
    glyphs.push(item(char, x, 100, 5));
    x += 5;
  }
  const index = buildPageSearchIndex(glyphs);
  assert.equal(index.text, 'der fleissigen kinder');
  const matches = findSearchMatches(index, normalizeSearchQuery('Fleißigen Kinder'));
  assert.equal(matches.length, 1);
  const rects = searchMatchRects(index, matches[0]);
  assert.equal(rects.length, 1);
  assert.equal(rects[0].x, 10 + 3 * 5 + 3);
  assert.equal(rects[0].w, 'Fleißigen'.length * 5 + 3 + 'Kinder'.length * 5);
});

test('a phrase across a line break gets one rect per line and hyphenation is joined', () => {
  const index = buildPageSearchIndex([
    item('Die Halle der Feuerweh-', 0, 0, 110),
    item('ren und der fleißigen', 0, 12, 105),
    item('Gäste', 0, 24, 25),
  ]);
  const feuerwehren = findSearchMatches(index, normalizeSearchQuery('Feuerwehren'));
  assert.equal(feuerwehren.length, 1);
  assert.equal(searchMatchRects(index, feuerwehren[0]).length, 2);
  const phrase = findSearchMatches(index, normalizeSearchQuery('fleißigen   gäste'));
  assert.equal(phrase.length, 1);
  const rects = searchMatchRects(index, phrase[0]);
  assert.equal(rects.length, 2);
  assert.deepEqual(searchRectBounds(rects), { x: 0, y: 12, w: 105, h: 22 });
});

test('rotated text keeps its highlight on the text axis', () => {
  const index = buildPageSearchIndex([item('abcdefghij', 50, 50, 100, 10, { angle: Math.PI / 2 })]);
  const [match] = findSearchMatches(index, 'fgh');
  const [rect] = searchMatchRects(index, match);
  assert.ok(Math.abs(rect.angle - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(rect.x - 50) < 1e-9);
  assert.ok(Math.abs(rect.y - 100) < 1e-9);
  assert.ok(Math.abs(rect.w - 30) < 1e-9);
});

test('uses the supplied glyph fractions and reports every occurrence', () => {
  const index = buildPageSearchIndex([item('aa aa aa', 0, 0, 80)]);
  const matches = findSearchMatches(index, 'aa');
  assert.equal(matches.length, 3);
  const [rect] = searchMatchRects(index, matches[1], () => [0.5, 0.75]);
  assert.equal(rect.x, 40);
  assert.equal(rect.w, 20);
});

test('a query without hits and an empty query return no matches', () => {
  const index = buildPageSearchIndex([item('Hello', 0, 0, 30)]);
  assert.deepEqual(findSearchMatches(index, normalizeSearchQuery('xyz')), []);
  assert.deepEqual(findSearchMatches(index, normalizeSearchQuery('   ')), []);
});
