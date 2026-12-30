import { test } from 'node:test';
import assert from 'node:assert/strict';
import { momo } from '../../../tools/js/games/momo.js';
import { ORDERS, JOBS } from '../../../tools/js/games/momo-trails.js';
import { RELICS } from '../../../tools/js/games/momo-trials.js';

function run(starter = 'glimmo', index = 0) {
  const s = momo.create(index, { starter });
  s.kit = 0;
  return s;
}
function advance(s, n) { for (let j = 0; j < n; j++) s.update(1 / 60); }
function at(s, p) { s.x = p.x; s.y = p.y; }
function sparring(s, x, y) {
  const e = s.spawnEnemy('zorbling', x, y, false);
  e.hp = e.maxHp = 500; e.spawnIn = 0;
  s.buildGrid();
  return e;
}

test('every arena has an authored order with reachable targets, including on the rim', () => {
  assert.equal(ORDERS.length, momo.levels.length);
  assert.deepEqual(new Set(ORDERS.join('')), new Set(Object.keys(JOBS)));
  for (const [i, order] of ORDERS.entries()) {
    const s = run('mossel', i);
    s.x = s.R - .6; s.y = 0;
    for (const code of order) {
      s.trials.work.start(s, code);
      for (const p of s.trials.work.event.targets) {
        assert.ok(Math.hypot(p.x, p.y) <= s.R - .5, i + code);
      }
    }
  }
});

test('a dash travels a fixed distance, respects the arena rim and can parry once', () => {
  const s = run(), t = s.trials;
  s.setMove(1, 0); s.key('Space', true);
  assert.equal(t.charges, 1);
  assert.equal(t.action(s, 'dash'), false);
  s.hurt(20, 0, 0); s.hurt(20, 0, 0);
  assert.equal(s.hp, 100); assert.equal(t.parries, 1);
  advance(s, 14);
  assert.ok(Math.abs(s.x - 4.32) < .02);
  s.x = s.R - 1;
  s.key('ShiftRight', true); advance(s, 14);
  assert.ok(s.x <= s.R - .6);
  assert.equal(t.charges, 0);
  assert.equal(t.action(s, 'dash'), false);
  advance(s, 111);
  assert.equal(t.charges, 1);
});

test('a dash can only hit the same enemy once and a relic freezes it until struck', () => {
  const s = run(), power = s.trials;
  const e = sparring(s, 0, 3.2);
  power.award(s, 'ice');
  power.action(s, 'dash');
  power.strike(s, e); power.strike(s, e);
  assert.equal(e.hp, 492);
  assert.ok(e.lockedUntil > s.t);
  s.damage(e, 10, 0, 0, false, 0);
  assert.equal(e.hp, 473.5);
  assert.equal(e.lockedUntil, 0);
});

test('all three nature powers affect play and spend the charge only once', () => {
  for (const starter of ['glimmo','plashling','mossel']) {
    const s = run(starter), t = s.trials;
    const e = sparring(s, 2, 2.5);
    assert.equal(t.action(s, 'gift'), false);
    t.energy = 100; s.hp = 75;
    s.dropGem(14, 14, 0, 1);
    s.key('KeyE', true);
    assert.equal(t.energy, 0);
    assert.equal(t.action(s, 'gift'), false);
    if (starter === 'plashling') assert.ok(s.gems.items[0].pull);
    for (let i=0; i<55; i++) { s.t += 1/60; t.update(s, 1/60); }
    assert.ok(e.hp < 500);
    if (starter === 'mossel') { assert.ok(s.hp > 75); assert.ok(e.rootedUntil > s.t); }
    if (starter === 'glimmo') assert.ok(t.meteors.count < 7);
    if (starter === 'plashling') assert.ok(e.kx < 0);
  }
});

test('relic cards wait for existing choices, complement one another and reset on retry', () => {
  const s = run(), t = s.trials;
  s.openChoice('level'); const first = s.choice;
  t.pending = 1; t.draftRelic(s);
  assert.equal(s.choice, first);
  s.pick(0);
  assert.equal(s.choice.reason, 'relic');
  assert.equal(s.choice.cards.length, 3);
  assert.equal(t.action(s, 'dash'), false);
  const w = s.weapons.length; s.pick(0);
  assert.equal(s.weapons.length, w);
  assert.equal(t.relicCount, 1);
  const next = t.cards(s);
  assert.ok(next[0].pact);
  t.award(s, next[0].id);
  assert.equal(t.pacts.size, 1);
  assert.equal(run().trials.relicCount, 0);
  for (const key of Object.keys(RELICS)) t.award(s, key);
  assert.equal(t.pacts.size, 6);
  assert.equal(t.capacity, 3);
});

test('gather, chase, dodge, escort, guard and release all pay one real card, no automatic award', () => {
  for (const code of Object.keys(JOBS)) {
    const s = run(), t = s.trials, w = t.work;
    w.start(s, code); const f = w.event;
    for (let j=0; j<1400 && w.event; j++) {
      s.t += 1/60;
      t.dashT = 0;
      if (code === 'P') {
        if (f.pulse && Math.abs(f.pulse.r - 4.6) < .7) t.dashT = .12;
      } else if (code === 'C') {
        s.x = f.light.x + (f.flag.x - f.light.x) * .32;
        s.y = f.light.y + (f.flag.y - f.light.y) * .32;
      } else if (code === 'H') {
        const e = f.targets[0]; s.kill(e);
      } else {
        at(s, f.target);
        if (code === 'F') s.kill(sparring(s, s.x, s.y));
        if (code === 'D' || code === 'J') {
          if (j === 0) { w.tick(s, 1/60, t); assert.equal(f.count, 0); }
          t.dashT = .1;
        }
      }
      w.tick(s, 1/60, t);
    }
    assert.equal(w.won, 1, code);
    assert.equal(t.pending, 1, code);
  }
  const s = run(), t = s.trials;
  t.work.start(s, 'L');
  s.t = t.work.event.end + 1;
  t.work.tick(s, 1/60, t);
  assert.equal(t.pending, 0);
});

test('boss seals resist attacks, open after a dash and cannot permanently block progress', () => {
  const s = run('mossel', 10), t = s.trials;
  s.spawnBoss(); const b = s.boss;
  b.spawnIn = 0; b.hp = b.maxHp * .6;
  t.seal(s);
  assert.equal(t.shards.length, 2);
  assert.ok(t.modify(s,b,10) < 10);
  for (const p of t.shards.slice()) {
    at(s,p); t.dashT = 0; t.action(s, 'dash'); t.dash(s,.015);
  }
  assert.equal(t.shards.length, 0);
  assert.equal(t.modify(s,b,10), 20);
  t.shatter = 0; b.hp = b.maxHp * .2;
  t.seal(s);
  assert.equal(t.shards.length, 3);
  s.t += 16; t.seal(s);
  assert.equal(t.shards.length, 0);
  assert.equal(t.modify(s,b,10), 10);
});

test('a guest breaks its hex, waits for you and ranks up without borrowing an enemy slot', () => {
  const s = run(), b = s.trials.friends;
  s.t = 6;
  const e = sparring(s, 3, 0);
  s.kill(e);
  assert.equal(s.freed.n, 0);
  assert.equal(b.guests.length, 1);
  assert.equal(b.team.length, 0);
  s.compactEnemies();
  const next = sparring(s, 5, 0);
  next.x = 9;
  assert.equal(b.guests[0].x, 3);
  s.t += 2;
  b.update(s, 1/60);
  assert.equal(b.guests[0].broken, true);
  at(s, b.guests[0]);
  b.update(s, 1/60);
  assert.equal(b.team[0].rank, 1);
  assert.equal(b.guests.length, 0);
  for (const rank of [2,3]) {
    s.t = b.next + 4;
    s.kill(sparring(s,s.x,s.y));
    s.t += 2;
    b.update(s, 1/60);
    assert.equal(b.team.length, 1);
    assert.equal(b.team[0].rank, rank);
  }
  assert.equal(s.freed.n, 2); // both visitors left after ranking up their friend
  s.t += 25;
  s.kill(sparring(s, s.x, s.y));
  assert.equal(b.guests.length, 0);
  assert.equal(s.freed.n, 3);
});

test('pick one of two friends, dash to leave a barrier and rally both with a dodge', () => {
  const s = run(), b = s.trials.friends;
  s.t = 7;
  s.kill(sparring(s, -3, 0));
  s.kill(s.spawnEnemy('klonkbot',4,0));
  s.t += 2;
  at(s,b.guests[1]); b.update(s,1/60);
  assert.equal(b.team[0].kind, 2);
  assert.equal(s.freed.n, 1);
  assert.equal(b.guests.length, 0);
  s.t = b.next;
  s.kill(sparring(s, 4, 0));
  s.t += 2; b.update(s,1/60);
  assert.equal(b.team.length, 2);
  const target = sparring(s, s.x, s.y+2);
  const far = sparring(s, s.x+3, s.y);
  s.setMove(1,0); assert.ok(s.trials.action(s,'dash'));
  assert.ok(b.fence);
  const shot = s.foeShots.spawn();
  Object.assign(shot, { x: s.x, y: s.y+1, r:.2 });
  for (const p of b.team) p.time = 10;
  s.t += .3;
  b.update(s,1/60);
  assert.equal(s.foeShots.n,0);
  assert.ok(target.hp<500);
  assert.equal(far.hp,500);
  s.hurt(10,0,0);
  assert.ok(b.team.every(p=>p.empowered));
  b.update(s,1/60);
  assert.ok(b.team.every(p=>!p.empowered));
  assert.equal(b.volley,2);
  s.t += 4; b.update(s,1/60);
  assert.equal(b.fence,null);
});

test('all seven regional companion skills hit, heal, guard or gather in the real arena', () => {
  for(const [kind,id] of ['zorbling','zipper','klonkbot','shield','spitter','blorb','buzzbot'].entries()){
    const s = run('mossel',43), b = s.trials.friends;
    s.t = 8; s.hp = 50; s.y = 0;
    s.kill(s.spawnEnemy(id,0,0));
    s.t += 2; b.update(s,1/60);
    const p = b.team[0];
    assert.equal(p.kind,kind);
    const e = sparring(s,1,1);
    const other = sparring(s,0,2);
    if(kind===3)Object.assign(s.foeShots.spawn(), {x:.7,y:1});
    if(kind===6)e.shield=5;
    b.act(s,p);
    if(kind===0)assert.ok(s.gems.items[0].pull);
    if(kind===1)assert.ok(other.hp<500);
    if(kind===2)assert.ok(e.rootedUntil>s.t);
    if(kind===3)assert.equal(s.trials.ward,1);
    if(kind===4)assert.ok(s.hp>50);
    if(kind===5)assert.equal(s.trials.fields[0].type,'ash');
    if(kind===6)assert.equal(e.shield,0);
    s.t += .4; s.trials.updateFields(s);
    assert.ok(e.hp < 500, id);
  }
});

test('party orders pause an arena, add flank shots or hold a real healing post',()=>{
  const s=run(),t=s.trials,f=t.friends;
  assert.equal(f.orders(s,true),false);
  s.t=7;
  s.kill(sparring(s,s.x,s.y));
  s.t+=2;f.update(s,1/60);
  assert.equal(f.team.length,1);
  const target=sparring(s,s.x+1.6,s.y);
  const now=s.t;
  s.key('KeyD',true);
  assert.ok(f.orders(s,true));
  assert.equal(s.intermission,true);
  advance(s,30);
  assert.equal(s.t,now);
  assert.equal(t.action(s,'dash'),false);
  assert.equal(f.command(s,'missing'),false);
  assert.ok(f.command(s,'flank'));
  assert.ok(!s.intermission);
  assert.ok(t.action(s,'dash'));
  assert.ok(target.hp<500);
  assert.equal(f.rays.length,1);
  assert.ok(!f.fence);
  assert.ok(f.orders(s,true));
  s.gen={x:s.x-.5,y:s.y,hp:72,max:100};
  assert.ok(f.command(s,'camp'));
  assert.equal(f.camp.x,s.gen.x);
  const pos=f.camp.x;
  s.hp=s.maxHp-10;
  const hp=s.hp;
  s.t+=1;f.update(s,.03);
  assert.ok(s.hp>hp && s.gen.hp>72);
  assert.ok(target.slow>0);
  s.x+=7;
  assert.equal(f.camp.x,pos);
  const deadline=f.nextPulse;
  f.orders(s,true);f.command(s,'camp');
  assert.equal(f.nextPulse,deadline);
  assert.equal(f.camp.x,s.x);
  f.orders(s,true);f.command(s,'follow');
  assert.equal(f.camp,null);
});

test('archive jammers can be captured with a dash or a sustained hold and turn into defenders', () => {
  const s=run('glimmo',3),t=s.trials,relay=t.siege;
  assert.ok(s.gen && relay);
  assert.equal(run().trials.siege, null);
  const tick=(n)=>{for(let i=0;i<n;i++){s.t+=1/60;relay.update(s,t,1/60);}};
  tick(60*24);
  assert.equal(relay.nodes.length,1);
  const p=relay.nodes[0];
  const before=s.gen.hp;
  tick(60*12);
  assert.ok(s.gen.hp<before,'left alone, the relay attacks the archive');
  at(s,p);tick(18);assert.ok(p.hold>0 && !p.friendly);
  at(s,s.gen);tick(90);assert.equal(p.hold,0);
  at(s,p);tick(76);
  assert.ok(p.friendly);
  const turned=s.gen.hp;
  tick(90);assert.ok(s.gen.hp>=turned && relay.captured===1);
  at(s,s.gen);tick(60*22);
  const next=relay.target(s);
  assert.ok(next && next!==p);
  at(s,next);t.dashT=.2;tick(1);
  assert.ok(next.friendly);
  assert.equal(relay.captured,2);
  assert.equal(relay.target(s),null);
  tick(60*21);
  assert.ok(!relay.nodes.includes(next),'captured defenders eventually burn out');
});
