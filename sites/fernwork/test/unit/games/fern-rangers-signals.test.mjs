import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fernRangers} from '../../../tools/js/games/fern-rangers.js';
import {STURMBASTION_LEVELS} from '../../../tools/js/games/fern-rangers-sturmbastion-levels.js';

function start(options={}) {
  const level={...STURMBASTION_LEVELS[0],waves:[{at:90,x:0,strength:1}],emitEvery:200,
    gates:[],...options};
  return fernRangers.create(44,{level});
}
function step(s,n) {for(let k=0;k<n;k++)s.update(1/60);}

test('set a course with the sender, then steer away while a reinforcement crosses the switch',()=>{
  const s=start({gates:[{x:2,z:17,width:1,op:'add',v:3}]});
  const group=s.add(1,-2,12.76,1);
  s.px=s.tx=2;
  assert.ok(s.key('Digit1',true));
  assert.equal(s.beacon.charge,0);
  s.tx=-3;
  step(s,35);
  assert.ok(group.x<.1&&group.x>-.2);
  step(s,42);
  assert.equal(group.x,2);
  assert.equal(group.n,4);
  assert.equal(s.beacon.charge,1);
  assert.ok(s.px<-2.9);
  assert.equal(s.beacon.fire(s,0),false);
  assert.equal(s.beacon.charge,1);
});

test('one echo per crossing, no double dipping while the shield is up',()=>{
  const s=start({gates:[{x:0,z:30,width:3,op:'add',v:6}]});
  s.beacon.charge=60;
  const a=s.add(1,0,29,2);
  const ahead=s.add(1,-3,35,5);
  assert.ok(s.beacon.fire(s,2));
  step(s,150);
  assert.equal(a.n,16);
  assert.equal(ahead.n,5);
  assert.equal(s.beacon.copies,8);
  assert.equal(s.reinforcements,14);
  assert.equal(s.n,21);
  assert.equal(s.beacon.charge,17);
  step(s,300);
  assert.equal(s.n,21);
  assert.equal(s.beacon.copies,8);
  assert.ok(s.coreShielded);
});

test('the ice pulse slows only active machines and spends no charge between waves',()=>{
  const s=start();
  s.beacon.charge=60;
  assert.equal(s.beacon.fire(s,1),false);
  assert.equal(s.beacon.charge,60);
  const e=s.add(-1,2.4,28,2),a=s.add(1,0,2,1);
  step(s,1);
  assert.ok(s.beacon.fire(s,1));
  assert.equal(s.beacon.fire(s,1),false);
  assert.equal(s.beacon.charge,38);
  step(s,180);
  assert.ok(e.z>26);
  assert.ok(a.z>12);
  step(s,160);
  assert.ok(e.z<21);
  s.key('KeyD',true);
  s.cancelInput();
  assert.ok(!s.keys.r);
});
