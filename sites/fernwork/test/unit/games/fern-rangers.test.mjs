// Fern Rangers: the 44 levels form four worlds of ten plus a boss, the bot wins every level without ever losing a
// Ranger to a hazard (all hazards are telegraphed and avoidable), standing still loses every level after the first,
// difficulty rises, the pacing holds (time to react, no empty walks) and the firing mechanics work as designed.
// Run: npm run test:games
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FernRangersSession, ENEMY, BOSSES, LANES_MAX, VOLLEY_MAX } from '../../../tools/js/games/fern-rangers.js';
import { LEVELS } from '../../../tools/js/games/fern-rangers-levels.js';
import { playLevel } from './fern-rangers-bot.mjs';
import { auditLevel } from './fern-rangers-timing.mjs';

/**
 * Pacing limits (seconds) for every level, played by the bot: `end` from the last alien to the finish, `gap` the
 * longest stretch without an alien in view, `lead` from coming into view to the first attack, `charge` from starting
 * to run to reaching the squad, `first` the earliest attack in a level.
 */
const LIMITS = { end: 2, gap: 5, lead: 4, charge: 2.5, first: 4 };

const HAZARD = /barricade|laser|geyser|goo|shell|drill|frost breath|beam|barrel/i;

test('four worlds of ten levels and a boss', () => {
  assert.equal(LEVELS.length, 44);
  for (let w = 0; w < 4; w++) {
    const list = LEVELS.filter((l) => l.world === w);
    assert.equal(list.length, 11, `world ${w + 1}`);
    assert.ok(list[10].boss, `world ${w + 1} ends with its boss`);
    assert.ok(list.slice(0, 10).every((l) => !l.boss));
    const boss = list[10].events.find((e) => e.t === 'boss');
    assert.ok(boss && BOSSES[boss.kind], `world ${w + 1} boss`);
  }
  for (const L of LEVELS) for (const e of L.events) if (e.t === 'wave') assert.ok(ENEMY[e.kind], `${L.name}: unknown enemy ${e.kind}`);
});

test('the bot wins every level with at least two stars and never walks into a hazard', () => {
  LEVELS.forEach((level, i) => {
    const bot = playLevel(FernRangersSession, i, 'bot');
    assert.ok(bot.won, `level ${i + 1} (${level.name}) not won by the bot: ${bot.reason}`);
    assert.ok(bot.stars >= 2, `level ${i + 1} (${level.name}): the bot only gets ${bot.stars} star(s)`);
    const hazards = bot.hurt.filter((h) => HAZARD.test(h.reason));
    assert.deepEqual(hazards, [], `level ${i + 1} (${level.name}): unavoidable hazard losses`);
  });
});

test('standing still loses every level after the first', () => {
  const won = LEVELS.map((level, i) => (i > 0 && playLevel(FernRangersSession, i, 'idle').won ? level.name : null)).filter(Boolean);
  assert.deepEqual(won, []);
});

test('difficulty rises: later worlds bring more enemy health and new kinds of trouble', () => {
  const hp = (L) => L.events.filter((e) => e.t === 'wave').reduce((n, e) => n + e.n * ENEMY[e.kind].hp * (e.hp || 1), 0);
  const worldHp = [0, 1, 2, 3].map((w) => LEVELS.filter((l) => l.world === w && !l.boss).reduce((a, l) => a + hp(l), 0));
  for (let w = 1; w < 4; w++) assert.ok(worldHp[w] > worldHp[w - 1], `world ${w + 1} is not harder than world ${w}`);
  const kinds = (w) => new Set(LEVELS.filter((l) => l.world === w).flatMap((l) => l.events.map((e) => (e.t === 'wave' ? e.kind : e.t === 'pickup' ? e.type : e.t))));
  for (let w = 1; w < 4; w++) {
    const before = new Set([...Array(w).keys()].flatMap((k) => [...kinds(k)]));
    const fresh = [...kinds(w)].filter((k) => !before.has(k));
    assert.ok(fresh.length >= 3, `world ${w + 1} adds only ${fresh.join(', ')}`);
  }
});

// ── pacing (fern-rangers-timing.mjs): aliens come into view in good time, waves come one after another, and every
// level ends with action instead of an empty walk to the finish ──
test('pacing: time to react, no long empty stretches, no empty walk to the finish', () => {
  const problems = [];
  LEVELS.forEach((level, i) => {
    const a = auditLevel(FernRangersSession, i);
    const tag = `level ${i + 1} (${level.name})`;
    if (!a.won) { problems.push(`${tag}: not won by the bot`); return; }
    // the last alien goes down (or through) at most 2 s before the finish
    if (a.end > LIMITS.end) problems.push(`${tag}: ${a.end} s without aliens before the finish`);
    // between the first and the last alien there is never a long stretch with none in view
    if (a.maxGap > LIMITS.gap) problems.push(`${tag}: ${a.maxGap} s without aliens in view`);
    for (const w of a.waves) {
      if (w.contact == null) continue;
      const ev = level.events.filter((e) => e.t === 'wave')[w.wave];
      // from coming into view to reaching the squad, and from starting to run to reaching it (finish guards stand
      // in view all along and only lunge at the end)
      if (w.lead < LIMITS.lead) problems.push(`${tag}: wave ${w.wave + 1} attacks ${w.lead} s after coming into view`);
      if (!ev.hold && w.charge < LIMITS.charge) problems.push(`${tag}: wave ${w.wave + 1} reaches the squad ${w.charge} s after it starts to run`);
      if (w.contact < LIMITS.first) problems.push(`${tag}: first attack at ${w.contact.toFixed(1)} s`);
    }
  });
  assert.deepEqual(problems, []);
});

/** A tiny level for mechanics tests. */
const testLevel = (events, o = {}) => ({ name: 'Test', world: 0, theme: 'meadow', speed: 6, length: 200, start: { soldiers: 10, weapon: 2, grenades: 0 }, stars: [1, 2], events, ...o });
const run = (s, seconds, each) => { for (let i = 0; i < seconds * 60 && !s.result; i++) { each?.(s); s.update(1 / 60); } };

test('bullets fly through gates: they charge the gates that can be shot up and hit the aliens behind', () => {
  const L = testLevel([
    { t: 'gate', d: 30, gates: [{ x0: -3, x1: 0, op: 'add', v: -5 }, { x0: 0, x1: 3, op: 'mul', v: 2 }] },
    { t: 'wave', d: 44, kind: 'klonk', n: 4, x0: -1, x1: 1, cols: 4, hp: 3 },
  ]);
  const s = new FernRangersSession(0, { level: L });
  const foes = s.ents.filter((e) => e.kind === 'enemy');
  const hp0 = foes.reduce((a, e) => a + e.hp, 0);
  run(s, 3);
  assert.ok(s.pos < 30, 'the squad has not reached the gate yet');
  assert.ok(foes.reduce((a, e) => a + Math.max(0, e.hp), 0) < hp0 * 0.9, 'the aliens behind the gate took hits');
  const minus = s.ents.find((e) => e.kind === 'gate' && e.op === 'add');
  assert.ok(minus.v > -5, `the minus gate was shot up (${minus.v})`);
});

test('firepower grows with the squad: more tracers up to LANES_MAX, then heavier ones, damage per second linear', () => {
  const dps = (n) => {
    const L = testLevel([{ t: 'barrel', d: 20, x: 0, hp: 1e9 }], { start: { soldiers: n, weapon: 2, grenades: 0 }, speed: 0.001 });
    const s = new FernRangersSession(0, { level: L });
    const barrel = s.ents.find((e) => e.kind === 'barrel');
    s.px = s.tx = 0;
    // count what reaches the barrel; every tracer is steered into it
    const hit = s.hit.bind(s); let dmg = 0; s.hit = (e, b) => { if (e === barrel) { dmg += b.dmg; return; } return hit(e, b); };
    run(s, 1);
    const lanes = s.lanes, heft = s.heft;
    dmg = 0; run(s, 4, (q) => { for (let i = 0; i < q.shots.n; i++) q.shots.x[i] = 0; });
    return { lanes, heft, dps: dmg / 4 };
  };
  const a = dps(6), b = dps(24), c = dps(96);
  assert.equal(a.lanes, 6); assert.equal(b.lanes, LANES_MAX); assert.equal(c.lanes, LANES_MAX);
  assert.ok(c.heft > b.heft * 3.5, 'beyond LANES_MAX every tracer carries more');
  assert.ok(Math.abs(b.dps / a.dps - 4) < 0.4 && Math.abs(c.dps / b.dps - 4) < 0.4, `damage per second is linear in the squad (${a.dps.toFixed(1)}, ${b.dps.toFixed(1)}, ${c.dps.toFixed(1)})`);
});

test('shots in the air stay bounded in the worst case (huge squad, top weapon, many fire-rate gates, turret)', () => {
  const L = testLevel([], { start: { soldiers: 500, weapon: 4, grenades: 0 } });
  const s = new FernRangersSession(0, { level: L });
  s.rateMul = 8; s.buffs.turret = 99;
  let most = 0;
  run(s, 3, (q) => { most = Math.max(most, q.shots.n); });
  // LANES_MAX tracers × VOLLEY_MAX volleys a second × 0.74 s of flight, plus the turret
  assert.ok(most <= LANES_MAX * VOLLEY_MAX * 0.8 + 10, `${most} shots in the air`);
  assert.ok(most >= LANES_MAX * VOLLEY_MAX * 0.6, `${most} shots in the air`);
});

test('waves charge in turn: the next one waits in formation while the one before it is still far off', () => {
  const L = testLevel([
    { t: 'wave', d: 60, kind: 'klonk', n: 3, x0: -1, x1: 1, cols: 3, hp: 50 },
    { t: 'wave', d: 75, kind: 'zorbling', n: 3, x0: -1, x1: 1, cols: 3, hp: 50 },
  ], { start: { soldiers: 1, weapon: 0, grenades: 0 } });
  const s = new FernRangersSession(0, { level: L });
  const w1 = s.ents.filter((e) => e.wave === 0), w2 = s.ents.filter((e) => e.wave === 1);
  run(s, 1.2);
  assert.ok(w1.every((e) => !e.active) && w2.every((e) => !e.active), 'nothing charges right after GO!');
  run(s, 3);
  assert.ok(w1.every((e) => e.active), 'the first wave charges');
  assert.ok(w2.every((e) => !e.active), 'the second waits while the first is still far off');
  run(s, 3, () => {});
  assert.ok(w2.every((e) => e.active || !e.alive), 'then the second follows');
});
