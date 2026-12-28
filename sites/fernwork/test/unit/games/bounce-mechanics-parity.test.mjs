// Behavioural baseline from before the Fernworld port. A bot merely winning is not parity:
// retain every physics frame, including AI state, invulnerability, reinforcements and shell paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TankSession, BOSSES, TYPES } from '../../../tools/js/games/tanks.js';
import { LEVELS } from '../../../tools/js/games/tanks-levels.js';
import { playLevel } from './tanks-bot.mjs';

const baseline = JSON.parse(readFileSync(new URL('./bounce-mechanics-baseline.json', import.meta.url)));
// These fields only select/animate art; never exclude HP, radius, timers, phase or projectile coordinates.
const presentation = new Set(['name', 'model', 'hint', 'visualTravel', 'shotAt', 'hitAt', 'mineAt',
  'disabledAt', 'underAt', 'surfaceAt', 'shotSerial', 'renderFrom']);
function canonical(value) {
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value)
    .filter(key => !presentation.has(key)).sort().map(key => [key, canonical(value[key])]));
  return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value;
}
const fields = ['t', 'score', 'kills', 'shots', 'grid', 'rev', 'tanks', 'shells', 'mines', 'warn',
  'vents', 'result', 'total', 'killer', 'dist', 'distT'];
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

test('pre-port maps, seeds, par times and all enemy/boss balance values remain unchanged', () => {
  assert.equal(digest(LEVELS), baseline.levelsDigest);
  assert.equal(digest(BOSSES), baseline.bossesDigest);
  assert.equal(digest(TYPES), baseline.typesDigest);
});

for (const trace of baseline.traces) test(`pre-port frame parity: level ${trace.index + 1}, ${trace.mode}`, () => {
  const hash = createHash('sha256');
  let frames = 0;
  const result = playLevel(TankSession, trace.index, trace.mode, 240, session => {
    hash.update(JSON.stringify(canonical(Object.fromEntries(fields.map(key => [key, session[key]])))));
    frames++;
    session.events.length = 0;
  });
  assert.equal(frames, trace.frames, 'same duration in simulation frames');
  assert.equal(hash.digest('hex'), trace.digest, 'every physics state matches the immutable pre-port trace');
  assert.deepEqual([result.t, result.shots, result.kills], [trace.t, trace.shots, trace.kills]);
});
