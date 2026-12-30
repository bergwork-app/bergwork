import test from 'node:test';
import assert from 'node:assert/strict';
import { fernRangers, WEAPONS } from '../../../tools/js/games/fern-rangers.js';
import { RUNS, RALLY, DOORS } from '../../../tools/js/games/fern-rangers-rally.js';
import { MODULES } from '../../../tools/js/games/fern-rangers-routes.js';

function setup(world=0) {
  const s=fernRangers.create(RALLY.index(world),{challenge:true});
  // Start at the end of the road. The locks still use the real supply,
  // collision grid, timed volleys, bullet pool and workshop.
  s.pos=s.goal-10; s.ents.length=0; s.n=45; s.weapon=WEAPONS.length-1;
  s.syncSlots(true);
  s.convoy.focused=true;
  s.update(1/60);
  return s;
}

test('the selected island gets its own graded vault approach and record',()=>{
  const data={};
  const profile={game:()=>data,save:()=>{}};
  for(let i=0;i<4;i++) {
    const s=fernRangers.create(RALLY.index(i),{challenge:true});
    assert.equal(s.L,RUNS[i]);
    assert.equal(s.world,i);
    assert.ok(s.ents.every(e=>e.kind!=='gate'||MODULES[e.module]));
    assert.equal(s.ents.filter(e=>e.kind==='gate').length,8);
    assert.ok(!fernRangers.create(RALLY.index(i),{}).challenge);
    RALLY.saved(profile,s,101+i);
    assert.equal(RALLY.saved(profile,s,30),101+i);
  }
  assert.equal(Object.keys(data.rallies).length,4);
  assert.equal(RALLY.index(4),33);
  assert.ok(!data.stars);
});

test('fire opens the first lock. Both simulation clocks stop until the player chooses',()=>{
  const s=setup();
  assert.equal(s.rally.phase,'fire');
  for(let i=0;i<150&&!s.intermission;i++)s.update(1/60);
  assert.equal(s.rally.opened,1);
  assert.ok(s.intermission);
  const t=s.t;
  s.update(1);
  assert.equal(s.t,t);
  assert.equal(s.rally.phase,'offer');
  s.rally.choose(s,true);
  assert.ok(!s.intermission && s.result.won);
  assert.equal(s.result.score,2*s.rally.base);
});

test('missing a moving lock returns the base score. A new door has fresh targets',()=>{
  const s=setup(1);
  const r=s.rally;
  s.hit(r.locks[0],{dmg:10000});
  r.update(s,1/60);
  r.choose(s,false);
  assert.ok(!s.intermission);
  assert.equal(r.locks[0].hp,Math.ceil(DOORS[1][0]*s.L.scale));
  const x=r.locks[0].x;
  r.update(s,.75);
  assert.notEqual(r.locks[0].x,x);
  r.update(s,7);
  assert.equal(s.result.won,false);
  assert.equal(s.result.score,r.base);
});

test('the eighth door secures all points, with no further choice or campaign reward',()=>{
  const s=setup(3),r=s.rally;
  for(let i=0;i<DOORS.length;i++){
    assert.equal(r.locks.length,DOORS[i][2]);
    for(const t of r.locks)s.hit(t,{dmg:20000});
    r.update(s,1/60);
    assert.equal(r.opened,i+1);
    if(i<DOORS.length-1)r.choose(s,false);
  }
  assert.ok(r.complete&&r.banked&&s.result.won);
  assert.equal(s.result.score,r.base*40);
  assert.equal(s.result.stars,3);
  assert.ok(!s.intermission);
});
