import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MomoSession, ENEMY } from '../../../tools/js/games/momo.js';

test('pausing a walk clears steering drift on both axes before the next frame', () => {
  for (const input of ['keys', 'touch']) {
    const s = new MomoSession(0, { trials: true });
    if (input === 'keys') {
      s.key('KeyD', true);
      s.key('KeyW', true);
    } else {
      s.pointer('down', 80, 90, { pointerType: 'touch' });
      s.pointer('move', 120, 50, { pointerType: 'touch' });
    }
    for (let i = 0; i < 9; i++) s.update(1 / 60);
    assert.ok(s.vx > 0 && s.vy < 0);
    const parked = [s.x, s.y];
    s.cancelInput();
    const previousFrame = [s.px, s.py];
    for (let i = 0; i < 18; i++) s.update(1 / 60);
    assert.deepEqual([s.x, s.y], parked, input);
    assert.deepEqual(previousFrame, parked, input);
    s.key('KeyA', true);
    s.update(1 / 60);
    assert.ok(s.x < parked[0], input);
  }
});

test('pausing does not cancel ice, knockback or an active dash', () => {
  for (const effect of ['ice', 'hit', 'dash']) {
    const s = new MomoSession(0, { trials: true });
    s.key('KeyD', true);
    if (effect === 'ice') s.ice.push({ x: s.x, y: s.y, r: 3 });
    s.update(1 / 60);
    if (effect === 'hit') s.hurt(1, s.x, s.y + 1);
    if (effect === 'dash') s.key('Space', true);
    s.update(1 / 60);
    assert.ok(effect === 'ice' ? s.onIce : effect === 'hit' ? s.vy < 0 : s.trials.dashT > 0);
    const velocity = [s.vx, s.vy];
    s.cancelInput();
    assert.deepEqual([s.vx, s.vy], velocity, effect);
    assert.equal(s.keys.r, false);
  }
});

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
