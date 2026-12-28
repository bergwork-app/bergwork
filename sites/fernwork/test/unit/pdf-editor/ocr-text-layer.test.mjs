import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { ocrTextLayerWords } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/text-layer.js';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';

const NOTO = new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf', import.meta.url);

const word = (text, x0, y0, x1, y1, confidence = 90) => ({ text, bbox: { x0, y0, x1, y1 }, confidence });
const line = (baselineY, words) => ({ baseline: { x0: 0, y0: baselineY, x1: 1000, y1: baselineY, has_baseline: true }, words });

test('every word of a line sits on the line baseline with one text height', () => {
  const data = {
    blocks: [{ paragraphs: [{ lines: [
      // "g" and "p" reach below the baseline, "im" has no ascender.
      line(120, [word('Bedrohung', 100, 100, 190, 128), word('im', 196, 106, 214, 120), word('Bereich', 220, 100, 280, 120)]),
    ] }] }],
  };
  const words = ocrTextLayerWords(data);
  assert.deepEqual(words.map(item => item.text), ['Bedrohung', 'im', 'Bereich']);
  assert.deepEqual(new Set(words.map(item => item.origin[1])), new Set([120]), 'one baseline for the whole line');
  assert.deepEqual(new Set(words.map(item => item.origin[1] - item.ascent[1])), new Set([20]), 'one text height');
  assert.deepEqual(words.map(item => [item.origin[0], item.baseline[0]]), [[100, 190], [196, 214], [220, 280]]);
});

test('words keep Tesseract block order: the left column before the right one', () => {
  const column = (x, label) => ({ paragraphs: [{ lines: [0, 1, 2].map(row => line(100 + row * 30, [
    word(`${label}${row}a`, x, 80 + row * 30, x + 60, 100 + row * 30),
    word(`${label}${row}b`, x + 70, 80 + row * 30, x + 130, 100 + row * 30),
  ])) }] });
  const words = ocrTextLayerWords({ blocks: [column(50, 'left'), column(400, 'right')] });
  assert.deepEqual(words.map(item => item.text), [
    'left0a', 'left0b', 'left1a', 'left1b', 'left2a', 'left2b',
    'right0a', 'right0b', 'right1a', 'right1b', 'right2a', 'right2b',
  ]);
});

test('lines of one paragraph share one text height despite their word mix', () => {
  // Line 1 is capitals/ascenders (top 20 above the baseline), line 2 mostly
  // x-height words (median top 15). Different sizes per line made pdftotext
  // split the paragraph into blocks and interleave the page's columns.
  const words = ocrTextLayerWords({ blocks: [{ paragraphs: [{ lines: [
    line(120, [word('Apples', 100, 100, 160, 124), word('grow', 166, 105, 200, 124), word('Hill', 206, 100, 230, 120)]),
    line(150, [word('once', 100, 135, 140, 150), word('more', 146, 135, 190, 150), word('the', 196, 131, 220, 150)]),
    line(180, [word('bakers', 100, 160, 150, 180), word('open', 156, 165, 190, 184), word('late', 196, 161, 226, 180)]),
    // A much taller line (a heading merged into the paragraph) keeps its size.
    line(240, [word('TITLE', 100, 200, 200, 240)]),
  ] }] }] });
  const heights = words.map(item => item.origin[1] - item.ascent[1]);
  assert.deepEqual(new Set(heights.slice(0, 9)), new Set([20]), 'one height for the paragraph lines');
  assert.equal(heights[9], 40);
});

test('speck-sized or unsure marks without letters are not written as text', () => {
  const words = ocrTextLayerWords({ blocks: [{ paragraphs: [{ lines: [line(120, [
    word('_', 290, 118, 292, 120, 73),
    word('und', 300, 104, 330, 120),
    word('–', 336, 110, 350, 113, 90),
    word(';', 360, 110, 368, 122, 20),
    word('Hilfe', 372, 100, 410, 120),
  ])] }] }] });
  assert.deepEqual(words.map(item => item.text), ['und', '–', 'Hilfe']);
});

test('flattened word output without blocks is grouped by line object', () => {
  const first = { baseline: { x0: 0, y0: 50, x1: 500, y1: 50, has_baseline: true } };
  const second = { baseline: { x0: 0, y0: 90, x1: 500, y1: 90, has_baseline: true } };
  const words = ocrTextLayerWords({ words: [
    { ...word('Hallo', 10, 30, 60, 50), line: first },
    { ...word('Welt', 70, 30, 110, 50), line: first },
    { ...word('zwei', 10, 75, 50, 90), line: second },
  ] });
  assert.deepEqual(words.map(item => [item.text, item.origin[1]]), [['Hallo', 50], ['Welt', 50], ['zwei', 90]]);
});

test('the OCR font is subset to the used glyphs with a tagged name', async () => {
  const full = new Uint8Array(await readFile(NOTO));
  const text = 'Größe Bedrohung: 25 % mehr – Straße';
  const codePoints = new Set([...text].map(char => char.codePointAt(0)));
  const { bytes, postScriptName, glyphCount } = subsetTrueTypeFont(full, codePoints);
  assert.match(postScriptName, /^[A-Z]{6}\+NotoSans-Regular$/u);
  assert.ok(bytes.byteLength < 20_000, `subset is ${bytes.byteLength} bytes`);
  assert.ok(glyphCount <= codePoints.size + 8, `kept ${glyphCount} glyphs`);
  // Whole-font checksum, table directory and cmap/hmtx must be consistent:
  // every kept character advances exactly like in the full font.
  let sum = 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    sum = (sum + (((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0)) >>> 0;
  }
  assert.equal(sum, 0xb1b0afba);
  const fullAdvance = createAdvanceMeasurer(full);
  const subsetAdvance = createAdvanceMeasurer(bytes);
  for (const char of new Set(text)) assert.equal(subsetAdvance(char), fullAdvance(char), `advance of ${char}`);
  assert.equal(subsetAdvance('Q'), subsetAdvance('\u0000'), 'dropped characters fall back to .notdef');
  const tables = new Set();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < view.getUint16(4); index += 1) {
    tables.add(String.fromCharCode(...bytes.subarray(12 + index * 16, 16 + index * 16)));
  }
  for (const tag of ['cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post', 'OS/2']) assert.ok(tables.has(tag), tag);
  for (const tag of ['GSUB', 'GPOS', 'GDEF']) assert.ok(!tables.has(tag), `${tag} is dropped`);
});
