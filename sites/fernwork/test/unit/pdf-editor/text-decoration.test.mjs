import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  textDecorationMetrics,
  textDecorationSegments,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/text-decoration.js';

const noto = new Uint8Array(await readFile(new URL(
  '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf',
  import.meta.url,
)));

test('decoration metrics read OpenType post values and retain deterministic fallbacks', () => {
  const measured = textDecorationMetrics(noto, 20);
  assert.ok(measured.thickness > 0 && measured.thickness < 4);
  assert.ok(measured.underlinePosition < 0);
  assert.equal(measured.strikePosition, 6);
  assert.deepEqual(textDecorationMetrics(null, 20), {
    underlinePosition: -2, strikePosition: 6, thickness: 1,
  });
});
test('positioned decorated runs become colored baseline-relative rectangles', () => {
  const segments = textDecorationSegments([
    { x: 10, baselineY: 40, advance: 30, fontSize: 20, color: '#12345680',
      lineIndex: 0, fontIndex: 0, decoration: { underline: true, strike: true } },
    { x: 40, baselineY: 40, advance: 12, fontSize: 20, color: '#12345680',
      lineIndex: 0, fontIndex: 0, decoration: { underline: true, strike: false } },
  ], [{ bytes: null }]);
  assert.deepEqual(segments, [
    { kind: 'underline', x: 10, y: 37, width: 30, height: 1, color: '#12345680', lineIndex: 0 },
    { kind: 'strike', x: 10, y: 45.5, width: 30, height: 1, color: '#12345680', lineIndex: 0 },
    { kind: 'underline', x: 40, y: 37, width: 12, height: 1, color: '#12345680', lineIndex: 0 },
  ]);
});
