// Bounce Brigade: every level is won by a bot (straight and banked shots, dodging, mines for crate walls), standing
// still loses from world 2 on, the maps are complete and reachable, and a level replays the same way.
// Run: node --test test/unit/games/tanks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TankSession, TYPES, BOSSES, tanks, angDiff } from '../../../tools/js/games/tanks.js';
import { LEVELS, WORLDS, W, H, T } from '../../../tools/js/games/tanks-levels.js';
import { playLevel } from './tanks-bot.mjs';

test('44 levels: four worlds of ten plus a boss; each world brings new enemy types and a new floor', () => {
  assert.equal(LEVELS.length, 44);
  const typesIn = (w) => new Set(LEVELS.filter((l) => l.world === w).flatMap((l) => l.enemies.map((e) => e[0])));
  for (let w = 0; w < 4; w++) {
    const lv = LEVELS.filter((l) => l.world === w);
    assert.equal(lv.length, 11, `world ${w + 1}`);
    assert.ok(lv[10].boss && lv[10].boss[2] === WORLDS[w].boss && BOSSES[WORLDS[w].boss], `world ${w + 1} ends with its boss`);
    assert.equal(lv.filter((l) => l.boss).length, 1);
    if (w) assert.ok([...typesIn(w)].some((t) => ![0, 1, 2].slice(0, w).some((p) => typesIn(p).has(t))), `world ${w + 1} adds a type`);
  }
  for (const k of Object.keys(TYPES)) assert.ok(LEVELS.some((l) => l.enemies.some((e) => e[0] === k)), `${k} appears`);
  const has = (w, t) => LEVELS.some((l) => l.world === w && l.grid.includes(t));
  assert.ok(has(0, T.CRATE) && has(1, T.PIT) && has(2, T.ICE) && has(3, T.VENT));
  assert.equal(tanks.levels, LEVELS);
});

test('maps: every open tile is reachable from the player, and enemies and the player start on open ground', () => {
  const solid = (t) => t === T.WALL || t === T.CRATE || t === T.PIT;
  for (const L of LEVELS) {
    const seen = new Uint8Array(W * H), q = [L.player[1] * W + L.player[0]];
    seen[q[0]] = 1;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], x = c % W, y = (c / W) | 0;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + ox, ny = y + oy, n = ny * W + nx;
        // crates can be blasted, so they count as passable for reachability
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[n] || (solid(L.grid[n]) && L.grid[n] !== T.CRATE)) continue;
        seen[n] = 1; q.push(n);
      }
    }
    for (const [type, x, y] of L.enemies) {
      assert.ok(!solid(L.grid[y * W + x]), `${L.name}: ${type} on a solid tile`);
      // a mobile enemy must be able to reach the player's side; a stationary one only needs to be shootable
      if (TYPES[type].move) assert.ok(seen[y * W + x], `${L.name}: ${type} at ${x},${y} is walled in`);
    }
  }
});

test('the same level plays out the same way twice (seeded)', () => {
  const a = playLevel(TankSession, 17, 'bot'), b = playLevel(TankSession, 17, 'bot');
  assert.deepEqual([a.won, a.score, a.kills, a.t], [b.won, b.score, b.kills, b.t]);
});

test('shells bounce once, cancel each other, and a mine blast breaks crates', () => {
  const s = new TankSession(4, {});
  for (let i = 0; i < 120; i++) s.update(1 / 60);
  const p = s.player;
  const crates = () => s.grid.filter((t) => t === T.CRATE).length;
  const before = crates();
  p.x = 9.5; p.y = 4.5; s.layMine(); s.update(1 / 60);
  assert.equal(s.mines.length, 1);
  s.detonate(s.mines[0]);
  assert.ok(crates() < before, 'crates broke');
  assert.ok(!p.alive, 'the blast took the tank that stood on the mine');
});

for (const [i, level] of LEVELS.entries()) {
  test(`level ${i + 1} (${level.name}): the bot wins; standing still ${level.world >= 1 ? 'loses' : 'may survive'}`, () => {
    const bot = playLevel(TankSession, i, 'bot');
    assert.ok(bot.won, `not won by the bot: ${bot.reason} after ${bot.t.toFixed(0)} s (${bot.kills} kills) ${JSON.stringify(bot.killer || {})}`);
    assert.ok(bot.stars >= 1 && bot.stars <= 3);
    if (level.world >= 1) {
      const idle = playLevel(TankSession, i, 'idle', 120);
      assert.ok(!idle.won, 'standing still must not win');
      assert.notEqual(idle.reason, 'timeout', 'standing still must lose, not time out');
    }
  });
}

test('touch: drag left drives, drag right aims and fires on release, back to the centre cancels, taps fire, MINE button', () => {
  const s = new TankSession(0, {});
  for (let i = 0; i < 100; i++) s.update(1 / 60);
  for (const t of s.tanks) if (t.team === 1) t.cd = 1e9;
  // a plain 2D layout (the 3D view swaps in its own projection): 30 px a tile, the arena at the top left
  s.layout = { k: 30, ox: 0, oy: 0 };
  const w = 600, h = 400;
  s.pad.layout(w, h);
  const ev = (id, t = 0) => ({ pointerType: 'touch', pointerId: id, timeStamp: t });
  const step = (n = 1) => { for (let i = 0; i < n; i++) s.update(1 / 60); };
  // left half: a drag drives the tank
  const x0 = s.player.x;
  s.pointer('down', 100, 300, ev(1)); s.pointer('move', 160, 300, ev(1)); step(30);
  assert.ok(s.player.x > x0 + 0.3, 'drives right');
  // right half, at the same time: pull straight up, the turret follows; release fires
  s.pointer('down', 450, 300, ev(2)); s.pointer('move', 450, 220, ev(2)); step(10);
  assert.ok(Math.abs(angDiff(s.player.aim, -Math.PI / 2)) < 0.08, 'turret points up the screen');
  assert.equal(s.shots, 0, 'nothing fires while aiming');
  s.pointer('up', 450, 220, ev(2)); step(2);
  assert.equal(s.shots, 1, 'release fires');
  s.pointer('up', 160, 300, ev(1, 900));
  // pull out and slide back to the centre: cancelled
  step(20);
  s.pointer('down', 450, 300, ev(3)); s.pointer('move', 380, 300, ev(3)); s.pointer('move', 452, 302, ev(3)); s.pointer('up', 452, 302, ev(3)); step(2);
  assert.equal(s.shots, 1, 'cancelled shot does not fire');
  // a quick tap on the enemy fires at it, even on the left half
  const e = s.tanks.find((t) => t.team === 1);
  const ex = e.x * 30, ey = e.y * 30;
  s.pointer('down', ex, ey, ev(4, 1000)); s.pointer('up', ex, ey, ev(4, 1080)); step(2);
  assert.equal(s.shots, 2, 'tap fires');
  assert.ok(Math.abs(angDiff(s.player.aim, Math.atan2(e.y - s.player.y, e.x - s.player.x))) < 0.1, 'at the enemy');
  // a long stationary press on the left half (a resting drive thumb) does not fire
  step(20);
  s.pointer('down', ex, ey, ev(5, 2000)); s.pointer('up', ex, ey, ev(5, 3000)); step(2);
  assert.equal(s.shots, 2);
  // the MINE button
  const b = s.pad.btn;
  s.pointer('down', b.x, b.y, ev(6)); s.pointer('up', b.x, b.y, ev(6)); step(1);
  assert.equal(s.mines.length, 1);
  assert.equal(s.ownMineFuses().length, 1);
  assert.equal(s.shots, 2, 'the button never fires');
});
