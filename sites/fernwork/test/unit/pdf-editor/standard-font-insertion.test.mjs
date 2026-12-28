import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function inferStandardFontName(');
const end = source.indexOf('function canLikelyReuseSourceFont(', start);
assert.ok(start >= 0 && end > start);
const infer = new Function(`${source.slice(start, end)}; return inferStandardFontName;`)();

test('new text frame insertion preserves every explicit Base14 face', () => {
  for (const fontName of [
    'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
    'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
    'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic',
    'Symbol', 'ZapfDingbats',
  ]) assert.equal(infer({ fontName }), fontName);
});

test('explicit formatting wins over an old insertion face; PDF.js aliases are not face names', () => {
  assert.equal(infer({ fontName: 'Helvetica', fontKey: 'times', fontWeight: '700', fontStyle: 'italic' }), 'Times-BoldItalic');
  assert.equal(infer({ fontName: 'g_d0_f1', sourceFontName: 'Courier-Oblique' }), 'Courier-Oblique');
});
