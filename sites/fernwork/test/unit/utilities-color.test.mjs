import assert from 'node:assert/strict';
import test from 'node:test';

import { formatHexColor, parseHexColor } from '../../tools/js/utilities-core.js';

test('parses short and long hex colors without losing alpha', () => {
  assert.deepEqual(parseHexColor('#3698'), { r: 51, g: 102, b: 153, a: 136 / 255 });
  assert.deepEqual(parseHexColor('#33669980'), { r: 51, g: 102, b: 153, a: 128 / 255 });
  assert.equal(parseHexColor('#xyz'), null);
});

test('formats opaque colors as six digits and alpha colors as eight', () => {
  assert.equal(formatHexColor({ r: 51, g: 102, b: 153, a: 1 }), '#336699');
  assert.equal(formatHexColor({ r: 51, g: 102, b: 153, a: 0.5 }), '#33669980');
});
