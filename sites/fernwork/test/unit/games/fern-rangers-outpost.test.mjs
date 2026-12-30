import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fernRangers} from '../../../tools/js/games/fern-rangers.js';
import {forceAfter, OUTPOSTS, scout} from '../../../tools/js/games/fern-rangers-outpost.js';
import * as Profile from '../../../tools/js/games/profile.js';

function setup(i=0){
  const s=fernRangers.create(i);
  const c=s.convoy,w=c.workshop,p=c.outpost;
  c.gate(s,{module:'F'});
  assert.ok(p.show(s));
  return {s,c,w,p};
}

// These are tower choices, independent of the in-game hint.
const routes = [
  '122 3113 1221 1313 1133 12213 12211 11333 121212 33322 113313',
  '23112 21121 112223 121221 121221 332223 113311 113333 111133 233222 1133331',
  '333444 242424 332223 1321313 1443334 3411144 1414414 3442222 1233223 11331322 11333311',
  '2211211 44131411 13111333 31311133 22141124 42224244 11411444 112414222 233443344 224224411 2322231133',
].join(' ').split(' ');

test('player inputs and the scout independently reach the optimal gold rescue in all 44 outposts',()=>{
  assert.equal(OUTPOSTS.length,44);
  assert.equal(new Set(OUTPOSTS.map(p=>JSON.stringify(p.towers))).size,44);
  for(const [i,route] of routes.entries()){
    const {s,p}=setup(i);
    const plan=p.plan;
    assert.ok(plan.goal<plan.gold && plan.limit<=10);
    for(const tower of plan.towers) {
      assert.ok(tower.length<=4);
      for(const r of tower){
        assert.ok(['guard','-','x','/','k'].includes(r.op));
        assert.ok(r.size>0 && r.growth>=0);
      }
    }
    const result=scout(plan,p.state);
    assert.equal(result.force,plan.gold,'ceiling of '+i);
    for(const lane of route)assert.equal(p.climb(s,+lane-1),true,'gold route '+i);
    assert.ok(p.gold && p.rescued);
    assert.equal(p.state.force,plan.gold);
    assert.ok(p.rewind(true));
    for(let n=0;n<plan.limit&&!p.gold;n++){
      p.clue();
      assert.ok(p.cue>=0 && p.climb(s,p.cue),'scouting route '+i);
    }
    assert.ok(p.gold);
  }
});

test('scouts train at the real move count, tolls round down and a failed climb is reversible',()=>{
  assert.equal(forceAfter({size:2,growth:0,op:'/'},0,7),3);
  assert.equal(forceAfter({size:7,growth:0,op:'-'},0,7),0);
  const {s,p,w}=setup(11);
  const force=p.next(0);
  assert.ok(p.climb(s,2));
  assert.equal(p.next(0),force+8+2);
  assert.ok(p.rewind());
  assert.equal(p.next(0),force);
  assert.ok(!p.dispatch(s,'wing'));
  const first=setup();
  assert.ok(!first.p.climb(first.s,1));
  assert.equal(first.p.left,3);
  for(const lane of [2,0,1])first.p.climb(first.s,lane);
  assert.equal(first.p.left,0);
  assert.ok(!first.p.rescued);
  first.p.clue();
  assert.equal(first.p.cue,-1);
  assert.ok(first.p.rewind());
  assert.ok(w.open);
});

test('a biplane emits three independent live impacts, earlier workshop undo keeps the new cargo',()=>{
  const {s,c,p,w}=setup();
  c.cargo=4;
  assert.ok(w.buy(s));
  assert.equal(c.cargo,2);
  for(const i of [0,1,1])assert.ok(p.climb(s,i));
  const before=s.grenades;
  assert.ok(p.dispatch(s,'wing'));
  assert.ok(!p.dispatch(s,'lift'));
  assert.ok(!p.show(s));
  assert.equal(s.grenades,before+3);
  assert.ok(w.undo(s));
  assert.equal(c.cargo,6);
  w.close(s);
  s.throwGrenade();
  const impacts=s.throws.map(t=>[t.tx,t.td]);
  assert.equal(impacts.length,3);
  assert.equal(new Set(impacts.map(p=>p.join('/'))).size,3);
  s.updateThrows(.48);assert.equal(s.throws.length,2);
  s.updateThrows(.2);assert.equal(s.throws.length,1);
  s.updateThrows(.21);assert.equal(s.throws.length,0);
});

test('airship recruits at gates after a normal rescue, outpost time does not consume firing or level time',()=>{
  const {s,p,w,c}=setup(),n=s.n;
  for(const i of [0,1,0])assert.ok(p.climb(s,i));
  assert.ok(!p.gold && p.rescued);
  s.update(1/60);
  assert.equal(s.t,0);
  assert.ok(p.dispatch(s,'lift'));
  assert.equal(c.armor,2);
  assert.equal(s.n,n+4);
  w.close(s);
  c.gate(s,{module:'V'});
  assert.equal(s.n,n+6);
  assert.equal(fernRangers.create(0,{challenge:true}).convoy.outpost,null);
  assert.equal(fernRangers.create(0,{preview:true}).convoy.outpost,null);
});

test('gold requires winning the patrol and stays in the journal through a profile round trip',()=>{
  const progress=fernRangers.createProgress(Profile,fernRangers.levels);
  const {s,c,p}=setup();
  for(const i of [0,1,1])p.climb(s,i);
  p.dispatch(s,'lift');
  function finish(won){
    s.result={won,reason:'',score:40,stars:won?3:0,stats:{}};
    c.summary(s);
    progress.finish(0,s.result);
  }
  finish(false);
  assert.ok(!Profile.game('fern-rangers').pennants);
  finish(true);
  const saved=Profile.exportCode();
  Profile.game('fern-rangers').pennants={};
  Profile.importCode(saved);
  assert.ok(fernRangers.keepsake(0,Profile.game('fern-rangers')).earned);
  assert.equal(fernRangers.keepsake(44,Profile.game('fern-rangers')),undefined);
  assert.ok(!Profile.game('fern-rangers-sturmbastion').pennants);
});
