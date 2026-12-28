// A highlight whose lines overlap is drawn as one area (highlight-area.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { overlappingHighlightPicture, quadsOverlap, uprightQuads } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/highlight-area.js';

const quad = (left, bottom, right, top) => [left, top, right, top, left, bottom, right, bottom];
const mark = quads => ({ quadPoints: quads.flat(), color: [0.33, 1, 0.74], opacity: 0.8, blendMode: 'Multiply', rect: [0, 0, 100, 100] });

test('lines that overlap become one path with one fill, blended and as strong as before', () => {
  const bytes = overlappingHighlightPicture(mark([quad(10, 10, 90, 24), quad(10, 22, 90, 36), quad(80, 30, 88, 40)]));
  const text = Buffer.from(bytes).toString('latin1');
  assert.equal(text.match(/ m /g).length, 3);
  assert.equal(text.match(/^f$/gmu).length, 1);
  assert.doesNotMatch(text, / h f/u);
  assert.match(text, /\/BM \/Multiply \/CA 0\.8 \/ca 0\.8/u);
  assert.match(text, /0\.33 1 0\.74 rg/u);
});

test('every line runs the same way round, whatever the order of its points: none cuts a hole into another', () => {
  const turnedRound = [90, 22, 10, 22, 90, 36, 10, 36];
  const text = Buffer.from(overlappingHighlightPicture(mark([quad(10, 10, 90, 24), turnedRound]))).toString('latin1');
  assert.match(text, /10 10 m 90 10 l 90 24 l 10 24 l h/u);
  assert.match(text, /10 22 m 90 22 l 90 36 l 10 36 l h/u);
});

test('lines side by side, touching, turned or empty stay with the picture PDFium draws', () => {
  assert.equal(overlappingHighlightPicture(mark([quad(10, 10, 90, 22), quad(10, 24, 90, 36)])), null);
  assert.equal(overlappingHighlightPicture(mark([quad(10, 10, 90, 22), quad(10, 22, 90, 34)])), null);
  assert.equal(overlappingHighlightPicture(mark([quad(10, 10, 50, 24), quad(50, 10, 90, 24)])), null);
  assert.equal(overlappingHighlightPicture(mark([[10, 20, 80, 40, 14, 8, 84, 28], quad(10, 10, 90, 24)])), null);
  assert.equal(overlappingHighlightPicture(mark([quad(10, 10, 90, 24), [10, 12, 10, 12, 10, 12, 10, 12]])), null);
  assert.equal(overlappingHighlightPicture({ ...mark([quad(10, 10, 90, 24), quad(10, 22, 90, 36)]), color: null }), null);
});

test('two columns: lines of one height in different columns do not count as overlapping', () => {
  assert.equal(quadsOverlap(uprightQuads([...quad(10, 10, 40, 24), ...quad(60, 12, 90, 26), ...quad(10, 30, 40, 44)])), false);
  assert.equal(quadsOverlap(uprightQuads([...quad(10, 10, 40, 24), ...quad(60, 12, 90, 26), ...quad(60, 25, 90, 39)])), true);
});
