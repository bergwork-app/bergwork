import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SturmbastionSession } from '../../../tools/js/games/fern-rangers-sturmbastion.js';
import { STURMBASTION_LEVELS } from '../../../tools/js/games/fern-rangers-sturmbastion-levels.js';

test('the core stays shielded on the exact frame that the final enemy wave appears', () => {
  const s = new SturmbastionSession(0, { level: {
    ...STURMBASTION_LEVELS[0], reserve: 0, gates: [],
    waves: [{ at: 1 / 60, strength: 100, x: 0 }],
  } });
  s.add(1, 0, s.L.length - .01, 50);
  s.update(1 / 60);
  assert.equal(s.enemyMass, 100);
  assert.equal(s.coreShielded, true);
  assert.equal(s.core, s.L.core, 'newly spawned defenders protect the core immediately');
  assert.equal(s.n, 50, 'the attacking company waits at the core instead of disappearing');
  assert.equal(s.result, null, 'waiting at a protected core must not exhaust the run');
});
