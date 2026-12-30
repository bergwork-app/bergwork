import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYWAYS } from '../../../tools/js/games/pips-keyways.js';
import { Keyway, keyway, route, slide, stateKey } from '../../../tools/js/games/pips-keyway.js';
import { pipsTower, PipsTowerSession } from '../../../tools/js/games/pips-tower.js';
import { game, resetProfile } from '../../../tools/js/games/profile.js';

test('each physical vault has a different solvable lock and an optional full route', () => {
  resetProfile();
  assert.equal(KEYWAYS.length, pipsTower.levels.length);
  assert.equal(new Set(KEYWAYS.map(plan => plan.rows.join(''))).size, KEYWAYS.length);
  const lengths = [];
  for (const [i, plan] of KEYWAYS.entries()) {
    const k = new Keyway(plan), first = route(k.board), bonus = route(k.board, k.state, true);
    assert.ok(first && bonus, plan.name);
    assert.ok(bonus.steps.length > first.steps.length, plan.name);
    assert.deepEqual([plan.par,plan.fullPar],[first.steps.length,bonus.steps.length],plan.name);
    lengths.push(first.steps.length);
    if (i >= 2) {
      assert.ok(plan.pin >= 0 && plan.pin < pipsTower.levels[i].pins.length, plan.name);
      assert.ok(pipsTower.levels[i].solution.some(([p]) => p === plan.pin), plan.name);
    }
    const before = structuredClone(k.state);
    for (const step of bonus.steps) assert.ok(k.move(+step), plan.name);
    assert.ok(k.won && k.treat, plan.name);
    assert.equal(k.record.full, bonus.steps.length);
    while (k.history.length) k.undo();
    assert.deepEqual(k.state, before, plan.name);
    for (const step of first.steps) k.move(+step);
    assert.ok(k.won && !k.treat, plan.name);
    assert.deepEqual(k.record, { best: first.steps.length, full: bonus.steps.length });
  }
  for (let i = 11; i < lengths.length; i += 11) {
    const sum = j => lengths.slice(j, j + 11).reduce((a, b) => a + b);
    assert.ok(sum(i) > sum(i - 11));
  }
  assert.ok(lengths.slice(-4).every(n => n >= 14));
});

test('walls, a portal loop and open pits reject an entire ride without consuming a tooth', () => {
  for (const layout of ['@#*+E', '@*_+E', '0@*0+E']) {
    const b = keyway([layout]), start = stateKey(b.initial);
    assert.equal(slide(b, b.initial, 1), null);
    assert.equal(stateKey(b.initial), start);
  }
});

test('a lock suspends the tower, unlocks only its pin and stays open on retries', () => {
  resetProfile();
  const s = pipsTower.create(3, {}), pin = s.lock.plan.pin;
  assert.equal(s.pull(pin), false);
  assert.equal(s.intermission, true);
  assert.equal(s.pull(0), false);
  s.update(1 / 60);
  assert.equal(s.t, 0);
  assert.equal(s.pulled, 0);
  for (const d of route(s.lock.board).steps) s.slide(+d);
  assert.ok(s.lock.won);
  s.lock.active = false;
  assert.ok(s.pull(pin));
  assert.equal(s.pulled, 1);
  assert.equal(game('pips-tower').keyways[3].best, s.lock.history.length);
  const retry = pipsTower.create(3, {});
  assert.ok(retry.pull(pin));
  assert.equal(pipsTower.create(2, {}).lock.open, false);
  assert.deepEqual(game('pips-tower').stars, {});
});

test('rewind restores the connected physical state and deterministic continuation', () => {
  resetProfile();
  for (const index of [2, 16, 29, 43]) {
    const s = pipsTower.create(index, {}), ref = new PipsTowerSession(index);
    for (let j = 0; j < 5; j++) { s.update(1 / 60); ref.update(1 / 60); }
    const pin = s.pins.findIndex(p => p.i !== s.lock.plan.pin);
    assert.ok(s.pull(pin));
    for (let j = 0; j < 45; j++) s.update(1 / 60);
    assert.ok(s.rewind());
    assert.equal(s.controls[pin], s.pins[pin]);
    if (s.chief) assert.equal(s.chief, s.enemies.at(-1));
    for (let j = 0; j < 3; j++) { s.update(1 / 60); ref.update(1 / 60); }
    for (const k of ['t', 'pins', 'levers', 'doors', 'plates', 'parts', 'rocks', 'hero', 'enemies', 'pending', 'collected']) {
      assert.deepEqual(s[k], ref[k], k);
    }
    assert.equal(s.rewind(), false);
  }
});

test('Biscuit can follow hints around the bone detour and replay the direct route',()=>{
  const plan=KEYWAYS[2], k=new Keyway(plan);
  assert.equal(k.par,2);
  k.seekBone=true;
  assert.equal(k.par,4);
  for(let n=4;n>0;n--){
    const clue=k.clue();
    assert.equal(clue.left,n);
    assert.ok(k.move(clue.dir));
    assert.deepEqual(k.trace,clue.path);
  }
  assert.ok(k.treat&&k.won);assert.equal(k.clue(),null);
  k.enter();assert.equal(k.seekBone,false);
  assert.equal(k.clue().left,2);
  assert.equal(k.record.full,4);
  const retry=new Keyway(plan,{best:2});
  assert.equal(retry.seekBone,true);
  assert.equal(retry.clue().left,4);
});
