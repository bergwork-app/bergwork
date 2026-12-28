// Momo's Last Stand: every level is won by a simple bot (walk away from the nearest enemies, step out of marked
// hazards, pick the first card), standing still loses the later worlds, the data is complete and runs replay the same.
// Run: node --test test/unit/games/momo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MomoSession, WEAPONS, PASSIVES, EVOLUTIONS, BOSSES, momo } from '../../../tools/js/games/momo.js';
import { LEVELS, WORLDS } from '../../../tools/js/games/momo-levels.js';
import { playLevel } from './momo-bot.mjs';

test('44 levels: four worlds of ten plus a boss, 2–4 minutes each, every goal type', () => {
  assert.equal(LEVELS.length, 44);
  for (let w = 0; w < 4; w++) {
    const lv = LEVELS.filter((l) => l.world === w);
    assert.equal(lv.length, 11, `world ${w + 1}`);
    assert.equal(lv.filter((l) => l.boss).length, 1, `world ${w + 1} has one boss`);
    assert.ok(lv[10].boss && lv[10].goal === 'boss' && BOSSES[lv[10].boss], `world ${w + 1} ends with its boss`);
  }
  for (const l of LEVELS) if (l.goal === 'survive' || l.goal === 'defend') assert.ok(l.time >= 100 && l.time <= 240, `${l.name}: ${l.time} s`);
  for (const goal of ['survive', 'defend', 'elites', 'boss']) assert.ok(LEVELS.some((l) => l.goal === goal), goal);
  assert.deepEqual(WORLDS.map((w) => w.feature), [null, 'storm', 'ice', 'lava']);
  assert.equal(momo.hero, 'GLIMMO');
  assert.deepEqual(momo.starters.map(s => s.id), ['glimmo','mossel','plashling']);
  assert.equal(momo.levels, LEVELS);
});

test('loadout: at least five weapons, five passives, two evolutions that each pair a weapon with a passive', () => {
  assert.ok(Object.keys(WEAPONS).length >= 5);
  assert.ok(Object.keys(PASSIVES).length >= 5);
  assert.ok(Object.keys(EVOLUTIONS).length >= 2);
  for (const [w, e] of Object.entries(EVOLUTIONS)) { assert.ok(WEAPONS[w], w); assert.ok(PASSIVES[e.with], e.with); }
});

test('cards: a maxed weapon and its maxed partner passive offer the evolution first', () => {
  const s = new MomoSession(0, {});
  const w = s.weapon('blaster'); w.lv = 5; s.passives.overclock = 5;
  const cards = s.makeCards();
  assert.equal(cards[0].type, 'evo');
  assert.equal(cards[0].name, EVOLUTIONS.blaster.name);
  s.openChoice('level'); s.choice.t = 1; s.pick(0);
  assert.ok(s.weapon('blaster').evo);
});

test('the same level plays out the same way twice (seeded)', () => {
  const a = playLevel(MomoSession, 12, 'bot'), b = playLevel(MomoSession, 12, 'bot');
  assert.deepEqual([a.won, a.score, a.kills, a.t], [b.won, b.score, b.kills, b.t]);
});

test('newer worlds bring new enemy kinds and harder numbers', () => {
  const kinds = (w) => new Set(LEVELS.filter((l) => l.world === w).flatMap((l) => Object.keys(l.mix)));
  for (let w = 1; w < 4; w++) assert.ok(kinds(w).size > kinds(w - 1).size, `world ${w + 1} adds enemies`);
  assert.ok(LEVELS[42].hp > LEVELS[0].hp * 1.5 && LEVELS[42].rate[1] > LEVELS[0].rate[1] * 1.5);
});

const idleLosses = [];
for (const [i, level] of LEVELS.entries()) {
  test(`level ${i + 1} (${level.name}): the bot wins; standing still ${level.world >= 2 || level.boss ? 'loses' : 'is allowed to win'}`, () => {
    const bot = playLevel(MomoSession, i, 'bot');
    assert.ok(bot.won, `not won by the bot: ${bot.reason} after ${bot.t.toFixed(0)} s (hp ${bot.hp.toFixed(0)}, ${bot.loadout})`);
    assert.ok(bot.stars >= 1 && bot.stars <= 3);
    const idle = playLevel(MomoSession, i, 'idle');
    if (!idle.won) idleLosses.push(i);
    if (level.world >= 2 || level.boss) assert.ok(!idle.won, 'standing still wins this level');
  });
}
test('standing still loses most levels', () => {
  assert.ok(idleLosses.length >= LEVELS.length / 2, `idle loses only ${idleLosses.length} of ${LEVELS.length}`);
});
