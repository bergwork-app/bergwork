import { test } from 'node:test';
import assert from 'node:assert/strict';
import { momo } from '../../../tools/js/games/momo.js';

function setup(starter='glimmo') {
  const s = momo.create(0,{starter});
  const disc = s.trials.disc;
  const tick = () => { s.t += 1/60; disc.tick(s,1/60); };
  function until(done) {
    for (let i=0;i<200 && !done();i++) tick();
    assert.ok(done(), 'disc did not reach expected state, current phase '+disc.phase);
  }
  function foe(x,y=0,kind='zorbling') {
    const e = s.spawnEnemy(kind,s.x+x,s.y+y,false);
    e.hp = e.maxHp = 100;
    e.spawnIn = 0;
    s.buildGrid();
    return e;
  }
  function throwRight() {
    assert.ok(disc.press(s,7));
    disc.point(s,7,43,0);
    assert.ok(disc.release(s,7));
  }
  return {s,disc,tick,until,foe,throwRight};
}

test('a guard blocks the first contact, then the disc hits its back exactly once',()=>{
  const {s,disc,foe,until,throwRight} = setup();
  const e=foe(4,0,'shield'), shield=e.shield;
  throwRight();
  until(()=>disc.phase==='back');
  assert.equal(e.hp,100);
  assert.ok(e.shield<shield && e.shield>0);
  until(()=>disc.phase==='hand');
  assert.equal(e.hp,100-4.8);
  assert.equal(disc.targets,2);
  assert.ok(disc.catchable(s));
  until(()=>disc.phase==='idle');
  assert.ok(!disc.ready);
});

test('manual recall moves the blast and the return follows the player across the throw line',()=>{
  const {s,disc,foe,until,throwRight,tick} = setup();
  const missed = foe(3,2.1);
  throwRight();
  until(()=>disc.moved>5.8);
  assert.equal(missed.hp,100);
  disc.press(s,'key'); tick();
  assert.equal(disc.phase,'back');
  assert.ok(s.trials.pulses[0].x>5.8 && s.trials.pulses[0].x<6.55);
  s.y+=4;
  until(()=>disc.phase==='hand');
  assert.equal(missed.hp,100-4.8);
});

test('return pulls loose sparks and cuts hostile shots without autocollecting chests',()=>{
  const {s,disc,until,throwRight} = setup();
  throwRight();
  until(()=>disc.phase==='back');
  s.dropGem(7,s.y,3,0);
  const p = s.foeShots.spawn();
  Object.assign(p,{x:6,y:s.y,r:.26,life:5});
  const outside = s.foeShots.spawn();
  Object.assign(outside,{x:6,y:s.y-3,r:.26,life:5});
  until(()=>disc.phase==='hand');
  assert.equal(s.gems.n,1);
  assert.ok(s.gems.items[0].pull);
  assert.equal(s.choice,null);
  assert.equal(s.foeShots.n,1);
  assert.equal(s.foeShots.items[0],outside);
  assert.equal(disc.blocks,1);
});

test('manual catches and dash catches stack up to three ranks, repeated early presses lose the volley',()=>{
  const {s,disc,until,throwRight,foe,tick} = setup('mossel');
  const e=foe(6);
  e.hp=500;
  for(let i=0;i<4;i++){
    throwRight();
    const before=e.hp;
    until(()=>disc.catchable(s));
    assert.ok(Math.abs((before-e.hp)-2*(4.8+1.6*Math.min(3,i)))<1e-8);
    if(i===2){s.trials.dashT=.2;tick();s.trials.dashT=0;}
    else s.key('KeyQ',true);
    assert.equal(disc.combo,Math.min(i+1,3));
    assert.ok(disc.ready);
    s.key('KeyQ',false);
  }
  assert.equal(disc.catches,4);
  throwRight();
  until(()=>disc.phase==='back');
  for(let i=0;i<41 && disc.phase==='back';i++){disc.press(s,7);tick();}
  assert.equal(disc.catches,4);
  assert.equal(disc.combo,0);
  assert.ok(disc.cool>0);
});

test('Mossel binds a row and recovers, Plashling breaks its own ice and a boss is never struck twice per pass',()=>{
  {
    const {s,disc,foe,throwRight,until} = setup('mossel');
    const a=foe(4),b=foe(6); s.hp=52;
    throwRight();
    until(()=>disc.phase==='hand');
    assert.ok(a.rootedUntil>s.t && b.rootedUntil>s.t);
    assert.equal(s.hp,55);
  }
  {
    const {s,disc,foe,throwRight,until} = setup('plashling');
    const a=foe(5);
    const b=foe(8); b.boss=true; s.boss=b;
    throwRight();
    until(()=>disc.phase==='back');
    assert.ok(a.lockedUntil>s.t);
    until(()=>disc.phase==='hand');
    assert.equal(a.lockedUntil,0);
    assert.ok(Math.abs(a.hp-(100-4.8*2.85))<1e-8);
    assert.ok(Math.abs(b.hp-(100-4.8*2))<1e-8);
  }
});

test('keyboard, second finger and right drag preserve movement, cancel on a card or pause and respect the rim',()=>{
  const {s,disc,foe,until} = setup();
  s.pointer('down',8,20,{pointerType:'touch'});
  s.pointer('move',-22,20,{pointerType:'touch'});
  disc.press(s,12);
  disc.point(s,12,0,64);
  assert.ok(!disc.release(s,11));
  assert.equal(disc.dy,1);
  assert.ok(s.stick && s.stick.x===-22);
  s.cancelInput();
  assert.ok(!disc.release(s,12));
  s.key('KeyQ',true);
  s.openChoice('level');
  assert.ok(!disc.aim);
  s.pick(0);
  s.key('KeyQ',false);
  assert.equal(disc.throws,0);
  const a=foe(-5); a.spawnIn=0;
  s.key('KeyQ',true); s.key('KeyQ',false);
  assert.equal(disc.dx,-1);
  until(()=>disc.ready);
  s.x=s.R-1; s.y=0;
  s.unproj=(x,y)=>({x,y});
  const right={pointerType:'mouse',button:2};
  s.pointer('down',48,0,right);
  assert.ok(disc.aim && !s.mouse);
  assert.equal(disc.range,1);
  s.pointer('up',48,0,{...right,type:'pointercancel'});
  assert.equal(disc.throws,1);
  s.pointer('down',48,0,right);
  s.pointer('up',48,0,right);
  until(()=>disc.phase==='back');
  assert.ok(Math.abs(disc.x-s.R)<1e-8);
});

test('input through the campaign factory can throw and catch during a live fixed-step fight',()=>{
  const {s,disc,foe} = setup('mossel');
  const e=foe(5);
  s.key('KeyQ',true); s.key('KeyQ',false);
  for(let i=0;i<100 && !disc.catchable(s);i++)s.update(1/60);
  assert.ok(disc.catchable(s));
  s.key('KeyQ',true); s.key('KeyQ',false);
  assert.ok(e.hp<e.maxHp);
  assert.equal(disc.catches,1);
  assert.equal(s.result,null);
});
