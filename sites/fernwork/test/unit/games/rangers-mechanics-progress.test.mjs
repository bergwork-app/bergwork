import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Profile from '../../../tools/js/games/profile.js';
import { gameProgress } from '../../../tools/js/games/core.js';
import { createRangersProgress, MAIN_ID, BONUS_ID } from '../../../tools/js/games/fern-rangers-sturmbastion-progress.js';
import { LEVELS } from '../../../tools/js/games/fern-rangers-levels.js';
import { STURMBASTION_LEVELS } from '../../../tools/js/games/fern-rangers-sturmbastion-levels.js';

const memory = new Map();
globalThis.localStorage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
const levels = [...LEVELS, ...STURMBASTION_LEVELS];
const results = [
  { won: false, stars: 0, score: 20, seconds: 18 },
  { won: true, stars: 2, score: 900, seconds: 30, stats: { kills: 25, rangers: 8 } },
  { won: true, stars: 1, score: 400, seconds: 40 },
  { won: true, stars: 3, score: 1200, seconds: 26, stats: { kills: 30, rangers: 12 } },
];

test('the bonus progress adapter preserves all 44 campaign unlock and reward transitions', () => {
  const run = factory => {
    Profile.resetProfile();
    const p = factory(), out = [];
    for (let index = 0; index < 44; index++) for (const result of results) {
      const reward = p.finish(index, result);
      const { bonusUnlocked, ...originalReward } = reward;
      out.push(structuredClone({
        key: { world: p.keys[index].world, n: p.keys[index].n, id: p.keys[index].id },
        reward: originalReward,
        stars: p.stars.slice(0, 44), best: p.best.slice(0, 44),
        open: LEVELS.map((_, i) => p.open(i)), worlds: [0, 1, 2, 3].map(w => p.worldOpen(w)),
        coins: Profile.profile().coins, stats: Profile.profile().stats, campaign: Profile.game(MAIN_ID),
      }));
    }
    return out;
  };
  assert.deepEqual(run(() => createRangersProgress(Profile, levels)), run(() => gameProgress(MAIN_ID, LEVELS)));
});

test('all eleven bonus levels unlock sequentially and preserve separate stars, best scores and saves', () => {
  Profile.resetProfile();
  const p = createRangersProgress(Profile, levels);
  assert.equal(p.open(44), false);
  Profile.game(MAIN_ID).stars['w4-boss'] = 1;
  const campaign = structuredClone(Profile.game(MAIN_ID));
  for (let index = 44; index < 55; index++) {
    assert.equal(p.open(index), true);
    if (index < 54) assert.equal(p.open(index + 1), false);
    assert.equal(p.finish(index, results[0]).firstClear, false);
    if (index < 54) assert.equal(p.open(index + 1), false, 'a loss never unlocks the next challenge');
    assert.equal(p.finish(index, results[1]).firstClear, true);
    assert.equal(p.finish(index, results[3]).firstClear, false);
    assert.equal(p.finish(index, results[2]).newStars, 0);
    assert.equal(p.star(index), 3);
    assert.equal(p.bestOf(index), 1200);
    assert.equal(p.keys[index].gameId, BONUS_ID);
  }
  assert.deepEqual(Profile.game(MAIN_ID), campaign);
  const saved = Profile.exportCode();
  Profile.resetProfile(); Profile.importCode(saved);
  for (let index = 44; index < 55; index++) {
    assert.equal(p.open(index), true);
    assert.equal(p.star(index), 3);
    assert.equal(p.bestOf(index), 1200);
  }
  assert.deepEqual(Profile.game(MAIN_ID), campaign);
});
