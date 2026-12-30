import test from 'node:test';
import assert from 'node:assert/strict';
import { momo, MomoSession } from '../../../tools/js/games/momo.js';
import { WATCHES, NIGHT } from '../../../tools/js/games/momo-night.js';
import * as Profile from '../../../tools/js/games/profile.js';

function night(index=0) {
  const s=momo.create(index,{challenge:true});
  s.kit=0;
  return s;
}
function cross(s) {
  s.t=s.night.end+.1;
  s.checkGoal();
  const c=s.choice;
  assert.equal(c?.reason,'watch');
  assert.equal(new Set(c.cards.map(x=>x.id)).size,3);
  assert.equal(c.cards[0].risk,1);
  assert.equal(c.cards[1].risk,2);
  return c.cards;
}

test('two watches, a guardian and a clean exit on each island, with isolated records',()=>{
  Profile.resetProfile();
  for(let i=0;i<4;i++) {
    const s=night(i*11), n=s.night;
    assert.equal(s.L.world,i);assert.equal(s.L.goal,'boss');
    assert.equal(n.round,1);
    assert.ok(!s.bossDue&&!s.boss);
    const first=cross(s)[0];s.pick(0);
    assert.equal(n.round,2);assert.equal(n.current,first.id);
    if(first.boon==='relic') {
      assert.equal(s.choice.reason,'relic');
      s.pick(0);
    }
    assert.ok(cross(s).every(c=>c.id!==first.id));
    s.pick(0);
    while(s.choice)s.pick(0);
    assert.ok(s.boss && n.guardian);
    const old=s.boss;
    s.kill(s.boss);s.compactEnemies();
    assert.notEqual(s.boss,old);
    s.spawnEnemy(s.mixKeys[0],4,0,false);
    assert.ok(s.boss.dead);
    s.t=n.dawnAt+.05;
    s.checkGoal();
    assert.equal(s.choice.reason,'watch');
    const before=s.score;
    s.pick(2);
    assert.ok(n.banked && s.result.won);
    assert.equal(s.result.score,Math.round(before*1.25));
    assert.equal(s.result.stats.watches,3);
    assert.equal(NIGHT.saved(Profile,s,s.result.score),s.score);
    assert.equal(NIGHT.saved(Profile,s,1),s.score);
    assert.equal(Profile.game('momo').nights[i].bosses,1);
    assert.equal(Profile.starsTotal('momo'),0);
  }
  assert.ok(!momo.create(0).night);
  assert.ok(!new MomoSession(10).night);
});

test('each danger creates real telegraphs, projectiles or encounters without mutating level definitions',()=>{
  const base=structuredClone(momo.levels[10]);
  for(let i=0;i<WATCHES.length;i++){
    const s=night(), n=s.night;
    n.current=i;
    n.threat(s);
    assert.ok(s.en.n+s.haz.n+s.foeShots.n>0,WATCHES[i][0]);
    for(const h of s.haz.items.slice(0,s.haz.n))assert.ok(h.warn>=1);
    assert.deepEqual(momo.levels[10],base);
  }
});

test('an overlapping level-up cannot swallow the guardian exit and staying carries the build',()=>{
  const s=night(),n=s.night;
  n.current=4;n.round=2;
  s.trials.award(s,'comet');
  n.start(s);
  s.kill(s.boss);s.compactEnemies();s.t=n.dawnAt+.1;s.openChoice('level');s.checkGoal();
  assert.equal(s.choice.reason,'level');
  s.pick(0);s.checkGoal();assert.equal(s.choice.reason,'watch');
  s.pick(1);
  assert.equal(n.round,4);assert.ok(s.trials.relics.comet);
  assert.ok(!s.result&&!s.boss);
  s.hp=0;s.checkGoal();
  assert.equal(s.result.won,false);
  assert.equal(n.cleared,1);
});

test('a normal shield pickup cannot erase the extra shields earned at night',()=>{
  const s=night(),t=s.trials;
  t.ward=2;
  s.night.take(s,{id:1,boon:'shield',risk:1});
  assert.equal(t.ward,4);
  t.award(s,'ward');
  assert.equal(t.ward,4);
  t.award(s,'mirror');
  t.action(s,'dash'); t.parry(s);
  assert.equal(t.ward,4);
  t.ward=0;
  t.parried=false;t.parry(s);
  assert.equal(t.ward,1);
});
