import test from 'node:test';
import assert from 'node:assert/strict';
import { tanks, TYPES } from '../../../tools/js/games/tanks.js';
import { LEVELS, W, H, T } from '../../../tools/js/games/tanks-levels.js';
import { TRICKSHOT, TRICKSHOT_ID } from '../../../tools/js/games/tanks-trickshot-levels.js';
import { gameProgress } from '../../../tools/js/games/core.js';
import { tournamentProgress } from '../../../tools/js/games/hub-progress-view.js';
import * as Profile from '../../../tools/js/games/profile.js';

function setup(i) {
  const s = tanks.create(i, { cup:TRICKSHOT_ID });
  const piece = kind => s.cup.pieces.find(p => p.kind === kind);
  return { s, c:s.cup, piece };
}

test('Classic and Trickshot are distinct 44-board cups with isolated stars, bests and keys after import', () => {
  const storage = new Map();
  globalThis.localStorage = { getItem:k => storage.get(k) ?? null, setItem:(k,v) => storage.set(k,v) };
  Profile.resetProfile();
  const classic = gameProgress('tanks', LEVELS), cup = gameProgress(TRICKSHOT_ID, TRICKSHOT);
  assert.equal(LEVELS.length,44);
  assert.equal(TRICKSHOT.length,44);
  assert.deepEqual(classic.keys,cup.keys);
  const win = { won:true,stars:3,score:500 };
  classic.finish(0,win);
  assert.equal(cup.open(1),false);
  cup.finish(0,{ ...win, stars:1, score:70 });
  assert.equal(cup.open(1),true);
  const code = Profile.exportCode();
  Profile.resetProfile(); Profile.importCode(code);
  assert.equal(classic.star(0),3); assert.equal(cup.star(0),1);
  assert.equal(classic.bestOf(0),500); assert.equal(cup.bestOf(0),70);
  assert.deepEqual(tournamentProgress(Profile.game('tanks'), Profile.game(TRICKSHOT_ID)),
    { levels:88, maxStars:264, stars:4, cleared:2 });
});

test('each board is unique, with reachable objectives and working pairs of doors, switches and hoops', () => {
  const plans = new Set(), modes = new Set();
  for (const [i,L] of TRICKSHOT.entries()) {
    const {s,c,piece} = setup(i);
    assert.equal(tanks.create(i).L, LEVELS[i]);
    assert.ok(!tanks.create(i).cup);
    assert.equal(L.world,Math.floor(i/11));
    assert.equal(!!L.boss,i%11===10);
    assert.ok(L.player && (L.boss || L.enemies.length));
    const key = Array.from(L.grid).join('') + L.pieces.map(p => p.key+p.cell).join('');
    plans.add(key); modes.add(L.mode);
    if (piece('portal')) assert.equal(c.hoops.length,2);
    if (piece('vault')) assert.ok(piece('bank'));
    if (piece('door') || piece('bridge')) assert.ok(piece('switch'));
    if (['race','salvo','banks','hold'].includes(L.mode)) assert.ok(c.total > 0);
    // Expand the reachable area each time an accessible switch unlocks
    // new terrain. Crates can be blasted. A timed door will open by itself.
    const start = L.player[0] + L.player[1]*W;
    let seen, count = -1;
    const opened = new Set(['shutter']);
    do {
      count = opened.size;
      seen = new Set([start]);
      for (const cell of seen) {
        const p = c.cells[cell];
        if (p?.kind === 'switch') {opened.add('door');opened.add('bridge');}
        if (p?.kind === 'bank') opened.add('vault');
        if (p?.kind === 'portal') seen.add(p.to);
        for (const next of [cell-W,cell+W,cell+1,cell-1]) {
          if (next < 0 || next >= W*H || Math.abs(next%W-cell%W)>1 || seen.has(next)) continue;
          if ((s.grid[next] === T.PIT || s.grid[next] === T.WALL) && !opened.has(c.cells[next]?.kind)) continue;
          seen.add(next);
        }
      }
    } while (count !== opened.size);
    for (const p of c.pieces) if (['hill','bell','flag','star','portal'].includes(p.kind))
      assert.ok(seen.has(p.cell), L.name + ' ' + p.kind);
    for (const [type,x,y] of L.enemies) if (TYPES[type].move)
      assert.ok(seen.has(y*W+x),L.name + ' ' + type);
  }
  assert.equal(plans.size,44);
  assert.equal(modes.size,6);
});

test('first shot at the brass key opens the actual collision grid and never changes Classic', () => {
  const {s,c,piece} = setup(0);
  const key = piece('switch'), door = piece('door'), before = LEVELS[0].grid.slice();
  assert.equal(s.grid[door.cell],T.WALL);
  const a = Math.atan2(key.y-s.player.y,key.x-s.player.x);
  const trace = s.aimTrace(s.player,a,1);
  assert.equal(trace.hit.x,key.x);
  assert.equal(key.used,false);
  const b = s.fireShell(s.player,a,6.2,1);
  for (let i=0;i<100 && b.alive;i++) s.moveShell(b,1/60);
  assert.ok(key.used); assert.equal(s.grid[door.cell],T.FLOOR);
  assert.equal(s.player.live,0); assert.ok(s.rev > 0);
  assert.ok(c.tricks); assert.deepEqual(LEVELS[0].grid,before);
});

test('a bank or mine opens blue doors, the star score requires a rebound', () => {
  const {s,c,piece} = setup(1);
  const key = piece('bank'), door = piece('vault');
  c.contact(s,key,{banks:0});
  assert.equal(key.used,false);
  s.blast(key.x,key.y,1.25);
  assert.equal(s.grid[door.cell],T.FLOOR);
  const stars = setup(29), target = stars.piece('star');
  stars.c.contact(stars.s,target,{banks:0});
  assert.equal(stars.c.count,0);
  stars.c.contact(stars.s,target,{banks:1});
  assert.equal(stars.c.count,1); assert.equal(stars.c.shield,1);
});

test('a portal carries shells and tanks without looping back and the aim line predicts the changed path', () => {
  const {s,c} = setup(11);
  const [a,b] = c.hoops;
  const line = s.aimTrace(s.player,0,1);
  assert.equal(line.hit.type,'rookie');
  const ball = s.fireShell(s.player,0,6.2,1);
  for (let i=0;i<100 && ball.alive;i++) s.moveShell(ball,1/60);
  assert.equal(ball.hops,1); assert.equal(line.hit.alive,false);
  s.player.x = a.x; s.player.y = a.y; c.floor(s,s.player,1/60);
  assert.equal(s.player.x,b.x);
  s.t += 1; c.floor(s,s.player,1/60);
  assert.equal(s.player.x,b.x);
});

test('races, hold and salvo can be won without clearing rival tanks', () => {
  const race = setup(3);
  for (const p of race.c.pieces) if (p.kind === 'flag') {
    race.s.player.x = p.x; race.s.player.y = p.y; race.c.floor(race.s,race.s.player,1/60);
  }
  assert.ok(race.c.done(race.s));
  const ring = setup(6), [p,e] = ring.s.tanks, hill = ring.c.hill;
  p.x=e.x=hill.x; p.y=e.y=hill.y;
  ring.c.update(ring.s,1);
  assert.equal(ring.c.count,0);
  e.x=1; e.y=1;
  for(let i=0;i<7;i++) ring.c.update(ring.s,1);
  assert.ok(ring.c.done(ring.s));
  const salvo = setup(5);
  const bells = salvo.c.pieces.filter(p => p.kind === 'bell').sort((a,b) => +a.key - +b.key);
  salvo.c.contact(salvo.s,bells[2],{banks:1});
  assert.equal(salvo.c.count,0);
  for (const bell of bells) salvo.c.contact(salvo.s,bell,{banks:0});
  assert.ok(salvo.c.done(salvo.s));
});

test('shutters wait for a tank to clear, a short fuse reaches adjacent drums and crates', () => {
  const {s,c} = setup(23);
  const gate = c.shutters[0];
  c.doors(s); assert.equal(s.grid[gate.cell],T.FLOOR);
  s.player.x = gate.x; s.player.y = gate.y;
  c.doors(s); assert.equal(s.grid[gate.cell],T.FLOOR);
  s.player.x = 1.5; c.doors(s); assert.equal(s.grid[gate.cell],T.WALL);
  const chain = setup(2);
  chain.c.contact(chain.s,chain.c.drums[0],{banks:0});
  for (let i=0;i<80;i++) chain.c.update(chain.s,1/60);
  assert.ok(chain.c.drums.every(p=>p.used)); assert.ok(chain.s.rev > 0);
});

test('guide and moving shell agree on shallow banks, mirrors, portals, and muzzle contacts', () => {
  let compared = 0, reflections = 0;
  for (const i of [0,11,12,16,23,29,30]) {
    const {c}=setup(i);
    for(const piece of c.pieces){
      if(!['portal','bell','star','slash','backslash','switch','drum','bank'].includes(piece.kind))continue;
      for(const delta of [-.038,0,.031]){
        const {s}=setup(i), p=s.player;
        const a=Math.atan2(piece.y-p.y,piece.x-p.x)+delta;
        const line=s.aimTrace(p,a,1);
        if (!line.hit) continue;
        const expected=line.hit.piece ?? line.hit;
        let live;
        const contact=s.cup.contact.bind(s.cup),hit=s.hitTank.bind(s);
        s.cup.contact=(session,point,...rest)=>{live=point;contact(session,point,...rest);};
        s.hitTank=(tank,...rest)=>{live=tank;hit(tank,...rest);};
        const shot=s.fireShell(p,a,6.2,1);
        for(let j=0;j<270 && shot?.alive;j++) s.moveShell(shot,1/60);
        assert.equal(live,expected,s.L.name+' '+piece.kind+' '+delta);
        compared++;
        if(line.bounceAt>=0)reflections++;
      }
    }
  }
  assert.ok(compared >= 10);
  assert.ok(reflections >= 1);
});
