import test from 'node:test';
import assert from 'node:assert/strict';
import { tanks } from '../../../tools/js/games/tanks.js';
import { T } from '../../../tools/js/games/tanks-levels.js';
import { COURTS, DUEL, FUEL } from '../../../tools/js/games/tanks-duel.js';

const step=s=>s.update(1/60);
function plain() {
  const s=tanks.create(0,{challenge:true});
  s.grid.fill(T.FLOOR);
  Object.assign(s.tanks[0],{x:3.5,y:5.5});
  Object.assign(s.tanks[1],{x:15.5,y:5.5});
  s.duel.ready(s);
  return s;
}
function volley(s,x,y) {
  s.setAim(x,y);
  s.fire();
  step(s);
  assert.ok(s.duel.fired);
  for(let i=0;i<580 && !s.intermission && !s.result;i++)step(s);
  assert.ok(s.intermission || s.result, 'volley released the controls');
  assert.equal(s.shells.length,0);
}

test('all eight tables rotate onto themselves, are unranked and stop on the transfer card',()=>{
  assert.equal(new Set(COURTS.map(c=>c.tiles)).size,8);
  assert.ok(DUEL.unranked);
  for(const c of COURTS) {
    const s=tanks.create(c.index,{challenge:true});
    assert.equal(s.L,c);
    assert.deepEqual([...c.tiles].reverse().map(v=>v==='P'?'r':v==='r'?'P':v).join(''),c.tiles);
    assert.equal(s.tanks.length,2);
    assert.deepEqual(s.tanks.map(p=>p.hp),[5,5]);
    const t=s.t;
    s.key('KeyD',true);
    s.key('Space',true);
    step(s);
    assert.ok(s.intermission);
    assert.equal(s.t,t);
    s.duel.ready(s);
    assert.ok(!s.intermission);
    step(s);
    assert.ok(!s.keys.r && !s.duel.fired);
    volley(s,10.05,4);
    assert.equal(s.duel.seat,1);
    assert.equal(s.player,s.tanks[1]);
    assert.ok(!s.aimAt && !s.mineQueued && !s.fireQueued);
  }
});

test('each seat gets four tiles and a separate supply of special ammo',()=>{
  const s=plain();
  const x=s.player.x;
  s.key('KeyD',true);
  for(let i=0;i<160;i++)step(s);
  assert.ok(Math.abs(s.player.x-x-FUEL)<.001);
  assert.equal(s.duel.fuel,0);
  s.grid[5*20+10]=T.CRATE;
  s.key('Digit2',true);
  assert.equal(s.aimTrace(s.player,0).hit,s.tanks[1]);
  assert.equal(s.grid[5*20+10],T.CRATE);
  volley(s,16,5.5);
  assert.equal(s.grid[5*20+10],T.FLOOR);
  assert.equal(s.tanks[1].hp,4);
  assert.deepEqual(s.duel.stock.map(seat=>seat[1]),[false,true]);
  assert.deepEqual(s.tanks.map(p=>p.team),[1,0]);
  assert.equal(s.duel.turn,2);
  s.duel.ready(s);
  assert.equal(s.duel.fuel,FUEL);
  assert.ok(!s.keys.r);
  s.key('KeyE',true);
  step(s);
  assert.equal(s.duel.round,1);
  volley(s,1,5.5);
  assert.equal(s.tanks[0].hp,4);
  s.duel.ready(s);
  s.key('Digit2',true);
  assert.equal(s.duel.round,0);
  s.key('KeyE',true);
  step(s);
  assert.equal(s.duel.round,2);
  s.setAim(15.5,5.5);
  s.fire();step(s);
  assert.equal(s.shells.length,3);
  assert.equal(s.duel.stock[0][2],false);
});

test('preview agrees with reflected fire, including hitting yourself and the double bank crown',()=>{
  for (const [ammo,x,y,target,damage] of [[0,0,5.5,0,2],[0,15.5,-5.5,1,2],[3,15.5,-18.5,1,3]]) {
    const s=plain();
    s.duel.equip(s,ammo);
    const trace=s.aimTrace(s.player,Math.atan2(y-5.5,x-3.5));
    assert.equal(trace.hit,s.tanks[target]);
    assert.equal(trace.self,target===0);
    volley(s,x,y);
    assert.equal(s.tanks[target].hp,5-damage);
  }
});

test('sudden death finishes the game without scoring any campaign stars',()=>{
  const s=plain();
  s.duel.turn=19;
  volley(s,15.5,5.5);
  assert.equal(DUEL.result(s),'Mint wins!');
  assert.equal(s.result.stars,0);
  assert.equal(s.duel.turn,19);
  assert.equal(s.tanks[1].hp,0);
  assert.equal(s.tanks[1].alive,false);
});
