import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MomoSession, ENEMY } from '../../../tools/js/games/momo.js';

// Reproduces the pre-port combat contract: clearing a Blorb in worlds 3/4
// leaves two immediate nearby threats. The freed original is only a visual.
for (const level of [22, 33]) test(`level ${level + 1}: reinforcements preserve the original local pressure`, () => {
  const s = new MomoSession(level, {});
  s.x = -4; s.y = -3;
  const e = s.spawnEnemy('blorb', 2, 3, false);
  e.face = 0.7; e.spawnIn = 0;
  const kills = s.kills, score = s.score, spawned = s.spawned;
  s.kill(e);
  const children = s.en.items.slice(0,s.en.n).filter(z => z !== e && !z.dead);
  assert.equal(children.length, ENEMY.blorb.split);
  children.forEach((z,k) => {
    const a = e.face + (k ? 1.6 : -1.6);
    assert.ok(Math.abs(z.x - (e.x + Math.sin(a) * .5)) < 1e-12, 'reinforcements must arrive at the cleared enemy, not at the arena edge');
    assert.ok(Math.abs(z.y - (e.y + Math.cos(a) * .5)) < 1e-12);
    assert.equal(z.spawnIn, 0, 'reinforcements must be active immediately');
    assert.ok(Math.abs(z.kx - Math.sin(a) * 4) < 1e-12);
    assert.ok(Math.abs(z.ky - Math.cos(a) * 4) < 1e-12);
  });
  assert.equal(s.kills, kills + 1);
  assert.equal(s.score, score + e.score);
  assert.equal(s.spawned, spawned + 2);
  assert.equal(s.freed.n, 1, 'the original Fernling still visibly recovers');
  assert.equal(s.freed.items[0].x, e.x);
  assert.equal(s.freed.items[0].y, e.y);
  s.compactEnemies();
  assert.equal(s.en.n, 2, 'the freed original is no longer a combat enemy');
});

for (const level of [0, 11]) test(`level ${level + 1}: early worlds do not gain extra reinforcements`, () => {
  const s = new MomoSession(level, {}), e = s.spawnEnemy('blorb', 2, 3, false);
  s.kill(e);
  assert.equal(s.en.items.slice(0,s.en.n).filter(z => !z.dead).length, 0);
});
