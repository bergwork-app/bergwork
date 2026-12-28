import assert from 'node:assert/strict';
import test from 'node:test';

import { tintGroundIsDark } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

// Rückmeldung 2026-12-01 (toenung): a tight line's tint follows the ground under the line; a dark ground takes a light tint.
test('dark grounds: the dark fill of frame-grounds, black, a dark photo tone', () => {
  for (const color of ['rgb(31, 41, 51)', '#1f2933', 'rgb(0, 0, 0)', 'rgba(40, 30, 20, 0.9)', 'rgb(90 90 90)']) {
    assert.equal(tintGroundIsDark(color), true, color);
  }
});

test('light grounds keep today\'s tint: paper, orange fill, light grey', () => {
  for (const color of ['rgb(255, 255, 255)', '#ffffff', 'rgb(240, 160, 64)', 'rgb(200, 200, 200)', 'rgb(128, 128, 128)']) {
    assert.equal(tintGroundIsDark(color), false, color);
  }
});

test('an unreadable or mostly see-through sample counts as paper', () => {
  for (const color of ['', null, undefined, 'transparent', 'rgba(0, 0, 0, 0.2)', 'hsl(0 0% 0%)', 'rgb(a, b, c)']) {
    assert.equal(tintGroundIsDark(color), false, String(color));
  }
});
