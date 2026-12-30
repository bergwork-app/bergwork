import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fernRangers, PATROLS } from '../../../tools/js/games/fern-rangers.js';
import { LEVELS } from '../../../tools/js/games/fern-rangers-levels.js';
import { MODULES, STOPS } from '../../../tools/js/games/fern-rangers-routes.js';

function encounter(type) {
  const index = PATROLS.findIndex(l => l.stops.some(t => t.type === type));
  const s = fernRangers.create(index);
  const c = s.convoy;
  const stop = c.stops.find(t => t.type === type);
  c.active = stop;
  return { s, c, stop, targets: stop.objects };
}
const shoot = (s, t) => s.hit(t, { dmg: 1e7, heft: 1 });

test('all twelve encounters and eight blueprints are reachable on real campaign roads', () => {
  const missions = new Set(), modules = new Set();
  assert.equal(PATROLS.length, 44);
  for (const [i, level] of PATROLS.entries()) {
    const s = fernRangers.create(i);
    assert.equal(s.L, level);
    const rig = s.convoy;
    assert.equal(level.length, LEVELS[i].length + level.stops.reduce((n, leg) => n + leg.length, 0));
    for (const e of s.ents) if (e.kind === 'gate') {
      assert.ok(MODULES[e.module]); modules.add(e.module);
    }
    for (const stop of rig.stops) {
      missions.add(stop.type);
      if (stop.type === 'rescue') assert.equal(stop.cage.kind, 'cage');
      if (stop.type === 'switch') assert.equal(stop.objects[0].laser.kind, 'laser');
      if (stop.type === 'rush') assert.ok(s.ents.some(e => e.wave === stop.wave));
      assert.ok(stop.d + stop.length < level.length);
    }
    assert.ok(LEVELS[i].events.filter(e => e.t === 'gate').every(e => !e.gates[0].module));
  }
  assert.deepEqual(missions, new Set(Object.keys(STOPS)));
  assert.deepEqual(modules, new Set(Object.keys(MODULES)));
  assert.equal(fernRangers.create(44).mode, 'sturmbastion');
});

test('roster queues complete waves and preserves every object through activation', () => {
  const { s, c } = encounter('train');
  const all = new Set(s.ents);
  c.advance(s);
  assert.ok(s.ents.length < all.size);
  for (const e of s.ents) if (e.wave >= 0)
    assert.ok(s.roster.every(t => t.wave !== e.wave || s.ents.includes(t)));
  s.pos = s.goal;
  c.advance(s); c.advance(s);
  assert.equal(s.ents.length, all.size);
  assert.deepEqual(new Set(s.ents), all);
});

test('forging one gate, taking its lane and building a Titan changes firing and damage', () => {
  const s = fernRangers.create(2);
  const rig = s.convoy, g = s.ents.find(e => e.kind === 'gate');
  s.hit(g, { dmg: rig.dps(s) * 2.5, heft: 1 });
  assert.equal(g.forged, true);
  s.pos = g.d; s.px = (g.x0 + g.x1) / 2;
  s.checkContacts();
  assert.equal(rig.modules[g.module], 2);
  assert.equal(rig.level, 1);
  rig.fit(s, 'R', 2);
  assert.equal(rig.level, 2);
  rig.fit(s, 'D');
  assert.equal(rig.level, 3);
  const n = s.n, armor = rig.armor;
  assert.equal(s.hurt(4, 'test'), false);
  assert.equal(s.n, n); assert.equal(rig.armor, armor - 1);
  s.key('KeyQ', true); s.key('KeyQ', true, { repeat: true });
  assert.equal(rig.focused, true);
  rig.charge = 100;
  s.key('KeyE', true);
  assert.ok(rig.boost > 0); assert.equal(rig.charge, 0);
  assert.equal(rig.ignite(s), false);
});

test('breaking the right dependencies closes the relay, powers up, and strips train armour', () => {
  const { s, c, targets: [relay] } = encounter('switch');
  shoot(s, relay);
  assert.equal(relay.laser.alive, false);
  assert.equal(c.medals, 1); assert.equal(c.charge, 100);
  const train = encounter('train'), [a, b, engine] = train.targets;
  train.c.powerUp(train.s, engine);
  train.s.hit(engine, { dmg: engine.hp });
  assert.ok(engine.alive);
  shoot(train.s, a); shoot(train.s, b);
  train.s.hit(engine, { dmg: engine.hp });
  assert.equal(engine.alive, false);
  assert.equal(train.c.modules.R, 1);
});

test('collecting two real beams opens the bridge, the opposite lane always remains safe', () => {
  for (const plan of ['build', 'detour', 'miss']) {
    const { s, c, targets, stop } = encounter('bridge');
    s.n = 20;
    if (plan === 'build') for (const beam of targets.slice(0, 2)) {
      s.pos = beam.d; s.px = beam.x; c.cross(s, beam);
    }
    const gap = targets.at(-1);
    s.px = (plan === 'detour' ? -1 : 1) * stop.side; s.pos = gap.d;
    c.cross(s, gap);
    assert.equal(s.n, plan === 'build' ? 27 : plan === 'miss' ? 16 : 20);
    assert.equal(c.armor, plan === 'detour' ? 1 : 0);
    assert.equal(c.planks, 0);
  }
});

test('splitter adds secondary shots at its physical location, never before it', () => {
  const { s, c, targets: [t] } = encounter('split');
  s.shots.add(t.x, t.d - .5, 10, 4, 1);
  c.throughPrism(s, s.shots, 0, t.d - .5, t.d - .01);
  assert.equal(s.shots.n, 1);
  c.throughPrism(s, s.shots, 0, t.d - .01, t.d + .2);
  assert.equal(s.shots.n, 3); assert.equal(s.shots.dmg[1], 7);
  assert.ok(s.shots.x[1] < t.x && s.shots.x[2] > t.x);
});

test('jackpot requires all three locks, raider can steal real cargo, the workshop takes only its crew', () => {
  const { s, c, targets } = encounter('cache');
  shoot(s, targets[0]); shoot(s, targets[1]);
  assert.equal(c.medals, 0);
  shoot(s, targets[2]); shoot(s, targets[2]);
  assert.equal(c.medals, 1); assert.equal(c.modules.A, 1);
  const raid = encounter('raid');
  raid.c.reward(raid.s, 6);
  raid.s.pos = raid.targets[0].d; raid.c.cross(raid.s, raid.targets[0]);
  assert.equal(raid.c.cargo, 2);
  const shop = encounter('bargain');
  shop.s.n = 12; shop.s.weapon = 1;
  shop.s.px = shop.targets[0].x; shop.s.pos = shop.targets[0].d;
  shop.c.cross(shop.s, shop.targets[0]);
  assert.equal(shop.s.n, 9); assert.equal(shop.s.weapon, 2);
});

test('the first blast sets off a timed chain reaction, a broken coil opens the boss core', () => {
  const { s, c, targets } = encounter('fuse');
  s.pos = targets[0].d - 6;
  shoot(s, targets[0]);
  assert.equal(targets[1].alive, true);
  for (let i = 0; i < 50; i++) c.update(s, 1 / 60);
  assert.ok(targets.every(t => !t.alive));
  const boss = fernRangers.create(10);
  const coil = boss.convoy.shields[0];
  shoot(boss, coil);
  assert.ok(boss.boss.coreOpen > 0);
});

test('the first gate gives one pair, with a reversible garage and a paused road', () => {
  const s = fernRangers.create(0), c = s.convoy, w = c.workshop;
  w.show(s);
  assert.equal(w.buy(s), false);
  assert.equal(w.select(s, 1), false);
  w.close(s);
  s.key('KeyD', true);
  c.gate(s, { module: 'F' }); c.gate(s, { module: 'A' });
  assert.equal(w.rack.filter(Boolean).length, 2);
  assert.equal(w.newParts, true);
  w.show(s);
  assert.ok(s.intermission);
  s.update(1 / 60);
  assert.equal(s.t, 0); assert.equal(s.keys.r, false);
  assert.equal(w.newParts, false);
  w.select(s, 3); w.select(s, 5);
  assert.equal(w.merged, 1);
  assert.equal(w.rack[5].rank, 2);
  w.select(s, 5); w.select(s, 1);
  assert.equal(w.rack[5], null);
  w.select(s, 1); w.recycle(s);
  assert.equal(c.cargo, 2);
  assert.ok(w.buy(s));
  assert.equal(w.buy(s), false);
  assert.equal(c.cargo, 0);
  assert.equal(w.rack[0].rank, 1);
  assert.equal(s.score, 0);
  w.undo(s); w.undo(s);
  assert.equal(w.rack[1].rank, 2);
  assert.equal(w.rack[0], null);
  assert.equal(w.crates, 0);
  assert.equal(c.cargo, 0);
  w.close(s);
  assert.equal(w.undo(s), false);
  assert.equal(s.intermission, false);
  assert.equal(w.select(s, 2), false);
  s.update(1 / 60);
  assert.ok(s.t > 0);
});

test('guns really shoot, batteries recharge and sentries intercept foam in their lane', () => {
  const s = fernRangers.create(0), c = s.convoy, w = c.workshop;
  const e = s.ents.find(o => o.kind === 'enemy');
  Object.assign(e, { x: 0, d: 10, hp: 10000 });
  s.ents = [e];
  w.starter();
  w.update(s, 1 / 60);
  assert.equal(e.hp, 10000);
  w.show(s);
  w.select(s, 3); w.select(s, 1);
  w.select(s, 5); w.select(s, 4);
  w.close(s);
  w.update(s, 1 / 60);
  assert.ok(e.hp < 10000);
  const hurt = e.hp;
  w.update(s, .36);
  assert.ok(e.hp < hurt);
  assert.equal(c.bolts[0].mount, 1);
  for (const type of ['ice', 'rocket']) {
    w.row[1] = 0;
    w.rack[1] = { type, rank: 2 };
    const hp = e.hp;
    w.update(s, 1 / 60);
    assert.ok(e.hp < hp);
    if (type === 'ice') assert.ok(e.frozen > 0);
  }
  w.rack[1] = { type: 'guard', rank: 1 };
  s.goo = [{ x: 0, d: 8, h: 1, alive: true }];
  const charge = c.charge;
  w.update(s, 4);
  assert.equal(s.goo[0].alive, false); assert.ok(c.charge > charge);
});

test('six adjacent gun pairs have distinct effects, a gap or a battery breaks the link',()=>{
  function crew(left,centre,right) {
    const s=fernRangers.create(0), c=s.convoy,w=c.workshop;
    const e=s.ents.find(o=>o.kind==='enemy');
    Object.assign(e,{x:0,d:10,hp:10000});
    const next={...e,d:11.4};
    s.ents=[e,next];
    w.starter();
    w.rack=[left,centre,right,null,null,null].map(type=>type?{type,rank:1}:null);
    // Only the middle gun is ready. This isolates the adjacent effects.
    w.row=[1,0,1];
    return {s,c,w,e,next,shoot:()=>w.update(s,1/60)};
  }
  const scatter=crew('rocket','dart','guard');
  const before=scatter.c.charge;
  scatter.shoot();
  assert.ok(scatter.next.hp<10000);
  assert.ok(scatter.c.charge>before);
  const a=crew(null,'dart',null),double=crew(null,'dart','ice');
  a.e.frozen=double.e.frozen=.5;
  a.shoot();double.shoot();
  assert.ok(Math.abs((10000-a.e.hp)*2-(10000-double.e.hp))<1e-8);
  const hail=crew(null,'rocket','ice');
  hail.shoot();
  assert.ok(hail.next.frozen>0);
  const counter=crew('rocket','guard','ice');
  counter.s.goo=[{x:0,d:8,h:1,alive:true}];
  counter.shoot();
  assert.equal(counter.c.armor,1);
  assert.equal(counter.w.row[0],0);
  const links=[scatter.w.link(0),scatter.w.link(1),double.w.link(1),hail.w.link(1),
    counter.w.link(0),counter.w.link(1)];
  assert.equal(new Set(links.map(l=>l.name)).size,6);
  counter.w.show(counter.s);
  counter.w.select(counter.s,1);counter.w.select(counter.s,4);
  assert.equal(counter.w.link(0),undefined);
  assert.equal(counter.w.link(1),undefined);
  assert.equal(counter.w.link(2),undefined);
  counter.w.undo(counter.s);
  assert.equal(counter.w.link(0),links[4]);
  assert.equal(counter.w.link(1),links[5]);
});

test('all four captains must bring both charged coils back to the boss, even at maximum damage', () => {
  for (const index of [10,21,32,43]) {
    const s = fernRangers.create(index), boss = s.boss, rig = s.convoy;
    const advance = frames => { for(let f=0;f<frames;f++)rig.update(s,1/60); };
    s.pos = boss.d - 16;
    shoot(s,boss);
    assert.ok(boss.alive && boss.hp >= boss.maxHp * 2/3 - 1e-8);
    for(const coil of rig.shields)shoot(s,coil);
    advance(180);
    assert.equal(rig.seals,2,'a parked squad cannot pick a side');
    shoot(s,boss);
    assert.ok(boss.alive);
    s.px=-1.9;advance(83);
    assert.equal(rig.seals,1);
    shoot(s,boss);
    assert.ok(boss.alive && Math.abs(boss.hp-boss.maxHp/3)<1e-8);
    s.px=1.9;advance(83);
    assert.equal(rig.seals,0);
    assert.equal(s.buffs.double>0 || boss.coreOpen>0,true);
    shoot(s,boss);assert.equal(boss.alive,false);
  }
});
