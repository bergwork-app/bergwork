import test from 'node:test';
import assert from 'node:assert/strict';
import { terrace, worldPalette } from '../../../tools/js/games/fern-rangers-terrain.js';

test('terraced slopes stay flat next to the road and never fall as the hill rises', () => {
  for (const world of ['meadow', 'dunes', 'frost', 'ember']) {
    assert.equal(terrace(world, 5, 3), 0);
    let last = -1;
    for (let h = 0; h < 12; h += 0.05) { const t = terrace(world, h, 20); assert.ok(t >= last - 1e-9, `${world} ${h}`); last = t; }
    assert.ok(Math.abs(terrace(world, 9, 30) - 9) < 2.2, 'a terrace stays near the hill it replaces');
  }
});

test('every themed world has a palette for terrain and risers', () => {
  for (const w of ['dunes', 'frost', 'ember']) { const p = worldPalette(w); assert.equal(p.riser.length, 3); assert.equal(p.a.length, 3); }
});
