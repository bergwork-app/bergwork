import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fontProgramIdentity } from '../../../../../packages/pdf-editor/src/pdf-editor/text/font-program-identity.js';

test('font identity comes from the actual sfnt family and face tables', () => {
  const regular = fontProgramIdentity(readFileSync(new URL('../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)));
  const italic = fontProgramIdentity(readFileSync(new URL('../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Italic.ttf', import.meta.url)));
  const boldItalic = fontProgramIdentity(readFileSync(new URL('../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-BoldItalic.ttf', import.meta.url)));
  assert.deepEqual(regular, { family: 'Liberation Sans', weight: '400', style: 'normal' });
  assert.deepEqual(italic, { family: 'Liberation Sans', weight: '400', style: 'italic' });
  assert.deepEqual(boldItalic, { family: 'Liberation Sans', weight: '700', style: 'italic' });
});

test('font identity rejects truncated programs instead of trusting file names', () => {
  assert.throws(() => fontProgramIdentity(new Uint8Array([0, 1, 0, 0])), /truncated/u);
});
