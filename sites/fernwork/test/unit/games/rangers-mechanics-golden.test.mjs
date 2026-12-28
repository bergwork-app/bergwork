import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { FernRangersSession } from '../../../tools/js/games/fern-rangers.js';
import { LEVELS } from '../../../tools/js/games/fern-rangers-levels.js';
import { profile } from '../../../tools/js/games/profile.js';
import * as bot from './fern-rangers-bot.mjs';
import { numericCampaignRecipes, replayCampaign } from './rangers-mechanics-replay-lib.mjs';

const fixture = JSON.parse(await readFile(new URL('../../fixtures/rangers-mechanics-preport.json', import.meta.url), 'utf8'));

test('all 44 campaigns retain pre-port mechanics under bot, idle and fixed sweep inputs', { timeout: 300_000 }, () => {
  profile().upgrades = {};
  assert.equal(createHash('sha256').update(numericCampaignRecipes(LEVELS)).digest('hex'), fixture.recipesHash);
  assert.equal(fixture.rows.length, 132);
  for (const { index, strategy, expected } of fixture.rows) {
    assert.deepEqual(replayCampaign(FernRangersSession, index, strategy, bot), expected,
      `level ${index + 1}, ${strategy}: combat state or outcome differs from pre-port ${fixture.baselineCommit}`);
  }
});
