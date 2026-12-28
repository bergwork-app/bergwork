import assert from 'node:assert/strict';
import test from 'node:test';

import { colorContrastRatio } from '../../tools/js/utilities-core.js';

test('computes QR color contrast using WCAG relative luminance', () => {
  assert.equal(colorContrastRatio('#000000', '#ffffff'), 21);
  assert.ok(colorContrastRatio('#777777', '#ffffff') < 4.5);
});
