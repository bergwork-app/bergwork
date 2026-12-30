import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pipsTower} from '../../../tools/js/games/pips-tower.js';
import {CLOCKWORK} from '../../../tools/js/games/pips-clockwork-levels.js';
import {mechanism,clockRoute,clockStep,clockKey,movement,placed} from '../../../tools/js/games/pips-clockwork.js';

const play = i => pipsTower.create(i,{cup:'pips-clockwork'});
const run = s => {
  for(let n=0;n<150&&s.clock.film;n++)s.update(1/60);
  assert.ok(!s.clock.film);
};

test('both courses are independent and every Clockwork solution can be played through the live controls',()=>{
  assert.equal(CLOCKWORK.length,44);
  assert.equal(new Set(CLOCKWORK.map(l=>l.clockwork.rows.join(''))).size,44);
  assert.equal(pipsTower.cups[1].levels,CLOCKWORK);
  assert.ok(pipsTower.create(0,{}).lock);
  const lengths=[],seen=new Set();
  for(const [index,l] of CLOCKWORK.entries()){
    const s=play(index),c=s.clock,b=c.b;
    assert.equal(s.L,l);
    assert.deepEqual([...new Set(b.initial.at)],b.initial.at);
    assert.deepEqual([...new Set(b.goal)],b.goal);
    assert.equal(l.world,Math.floor(index/11));
    assert.equal(l.boss,index%11===10);
    for(const t of b.tiles)seen.add(t.kind);
    for(const at of b.initial.at)assert.equal(movement(b.tiles[at],0,0),null);
    const route=clockRoute(b);
    assert.equal(route?.steps?.length,c.par,l.name);
    lengths.push(c.par);
    for(const key of route.steps){
      assert.ok(s.key('Digit'+key,true));
      run(s);
      for(const [i,t] of c.stones.entries()){
        assert.ok(Number.isFinite(t.x+t.y+t.z));
        assert.ok(c.state.at[i]<b.size || c.state.at[i]===b.size+b.goal[i]);
      }
    }
    assert.ok(placed(b,c.state));
    assert.equal(s.result?.won,true,l.name);
    assert.equal(s.result?.stars,3);
    assert.equal(s.hud().progress,1);
    assert.equal(s.rewind(),false);
  }
  assert.deepEqual(seen,new Set(['air','bar','ramp','fork','glass','rocker','trip','warp']));
  const total=i=>lengths.slice(i,i+11).reduce((a,b)=>a+b,0);
  for(let i=11;i<44;i+=11) assert.ok(total(i)>total(i-11));
});

test('wrong socket, mid-drop undo, retry and an idle board are reversible',()=>{
  const s=play(0), c=s.clock, first=clockKey(c.state);
  for(let i=0;i<100;i++)s.update(1/60);
  assert.ok(s.sleeping);
  assert.equal(s.pull(3),false);
  assert.equal(s.pull(0),true);
  assert.ok(!s.sleeping);
  for(let i=0;i<13;i++)s.update(1/60);
  assert.ok(c.film);
  assert.equal(s.rewind(),true);
  assert.equal(s.pulled,0);assert.equal(clockKey(c.state),first);
  s.pull(0);run(s);
  for(let i=0;i<60;i++)s.update(1/60);
  assert.equal(s.result?.won,false);
  assert.ok(s.rewind());
  assert.equal(clockKey(c.state),first);
  assert.equal(s.pending,null);
  s.pull(1);s.pull(0);run(s);
  assert.equal(s.result?.stars,3);
});

test('trips, shutters, rockers and pipes act between beats and do not mutate a snapshot',()=>{
  const b=mechanism({rows:['.A.B.','.>.<.','..*..','.....'],start:[1,3],goal:[3,1]});
  const first=structuredClone(b.initial);
  const r=clockStep(b,b.initial,1);
  assert.equal(r.nuts,1);
  assert.deepEqual(clockStep(b,r,0).at,[23,21]);
  assert.deepEqual(b.initial,first);
  const trip=play(25).clock.b;
  assert.equal(clockStep(trip,trip.initial,0).bits,3);
  const white=play(33).clock.b;
  assert.equal(clockStep(white,white.initial,1).bits,18);
  const pipe=play(22).clock.b;
  assert.equal(clockStep(pipe,pipe.initial,0).at[0]%5,3);
});
