import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PipsTowerSession } from '../../../tools/js/games/pips-tower.js';
import * as Profile from '../../../tools/js/games/profile.js';

function withHint(level, run) {
  const before = Profile.profile().upgrades['pip-hint'];
  Profile.profile().upgrades['pip-hint'] = level;
  try { run(); } finally {
    if (before === undefined) delete Profile.profile().upgrades['pip-hint'];
    else Profile.profile().upgrades['pip-hint'] = before;
  }
}

test('Pip workshop hint is locked until purchased and never available in a preview', () => {
  withHint(0, () => {
    const s = new PipsTowerSession(0);
    assert.equal(s.puzzleHintAvailable, false);
    assert.equal(s.takePuzzleHint(), null);
    assert.equal(s.puzzleHintUsed, false);
  });
  withHint(1, () => assert.equal(new PipsTowerSession(0, { preview: true }).puzzleHintAvailable, false));
});

test('Pip hint highlights the verified opening once without moving, scoring or pulling', () => {
  withHint(1, () => {
    const s = new PipsTowerSession(10), before = structuredClone(s.controls), score = s.score;
    assert.equal(s.puzzleHintAvailable, true);
    assert.match(s.takePuzzleHint(), /highlighted lever.*\(4\)/);
    assert.equal(s.hintControl, 3);
    assert.equal(s.pulled, 0);
    assert.equal(s.score, score);
    assert.deepEqual(s.controls, before);
    assert.equal(s.takePuzzleHint(), null);
    assert.equal(s.puzzleHintAvailable, false);
    s.pull(3);
    assert.equal(s.hintControl, -1);
    assert.equal(new PipsTowerSession(10).puzzleHintAvailable, true);
  });
});

test('Pip hint does not pretend to solve an altered vault, even after a plausible opening', () => {
  withHint(1, () => {
    for (const control of [0, 1]) {
      const s = new PipsTowerSession(0); s.pull(control);
      const pulls = s.pulled, score = s.score;
      assert.match(s.takePuzzleHint(), /Restart.*no guaranteed next move/);
      assert.equal(s.hintControl, -1); assert.equal(s.pulled, pulls); assert.equal(s.score, score);
      assert.equal(s.takePuzzleHint(), null);
    }
  });
});

test('Pip presentation death timestamp survives the result while the original physics time continues', () => {
  const s = new PipsTowerSession(3);
  s.t = 2; s.kill(s.enemies[0], 'lava');
  assert.equal(s.enemies[0].diedAt, 2);
  s.result = { won: true, stars: 3, score: s.score };
  s.update(1 / 60);
  assert.equal(s.enemies[0].diedAt, 2);
  assert.ok(s.t > 2);
  assert.equal(s.enemies[0].deathT, 0);
});

test('gold pickup feedback exposes the exact target without changing score or creating a popup', () => {
  const s = new PipsTowerSession(0);
  const gold = s.parts.filter(p => p.t === 'gem');
  for (const p of gold.slice(0, s.need)) s.collect(p);
  assert.equal(s.collected, s.need);
  assert.equal(s.score, s.need * 10);
  assert.equal(s.hud().progress, 1);
  assert.equal(s.hud().score, s.collected);
  assert.match(s.hud().label, new RegExp(`Goldziel ${s.need}`));
  assert.equal(s.coins.length, s.need, 'every collected coin still has a flight');
  assert.equal(s.popups.length, 0, 'the board stays visible when the target is reached');
  s.win();
  assert.match(s.result.reason, /Groschen/);
  assert.doesNotMatch(s.result.reason, /Fernstone/);
});
