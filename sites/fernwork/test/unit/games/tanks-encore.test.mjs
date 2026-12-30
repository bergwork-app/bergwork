import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TankSession,TYPES,tanks} from '../../../tools/js/games/tanks.js';
import {LEVELS,WORLDS,W,H,T} from '../../../tools/js/games/tanks-levels.js';
import {ENCORE,ENCORE_ID} from '../../../tools/js/games/tanks-encore.js';
import {medalGoal} from '../../../tools/js/games/expedition-medals.js';
import {tournamentProgress} from '../../../tools/js/games/hub-progress-view.js';
import {playLevel} from './tanks-bot.mjs';

test('Encore adds 44 new Classic layouts, open from end to end before blasting any crates',()=>{
  const boards=new Set(LEVELS.map(L=>L.grid.join('')));
  const contracts=new Set(),types=new Set();
  assert.equal(ENCORE.length,44);
  assert.equal(tanks.cups.find(c=>c.id===ENCORE_ID).levels,ENCORE);
  for(const [i,L] of ENCORE.entries()){
    const s=tanks.create(i,{cup:ENCORE_ID});
    assert.equal(s.cup,undefined);
    assert.ok(s.encore);
    assert.equal(s.L,L);
    assert.equal(L.world,Math.floor(i/11));
    assert.equal(!!L.boss,i%11===10);
    assert.equal(boards.has(L.grid.join('')),false,L.name);
    boards.add(L.grid.join(''));
    contracts.add(L.encore.test);
    const start=L.player[0]+L.player[1]*W,seen=new Set([start]);
    const solid=t=>t===T.WALL||t===T.PIT||t===T.CRATE;
    for(const k of seen)for(const d of [1,-1,W,-W]){
      const cell=k+d;
      if(cell<0||cell>=W*H||Math.abs(k%W-cell%W)>1||solid(L.grid[cell]))continue;
      seen.add(cell);
    }
    assert.equal(seen.size,L.grid.filter(c=>!solid(c)).length,L.name);
    for(const [type,x,y] of L.enemies){
      assert.ok(seen.has(x+y*W),L.name);
      assert.ok(Math.hypot(L.player[0]-x,L.player[1]-y)>=4.35,L.name);
      types.add(type);
    }
    if(L.boss){
      const [x,y,b]=L.boss;
      assert.equal(b,WORLDS[L.world].boss);
      for(const dx of [-1,0])for(const dy of [-1,0])assert.equal(L.grid[x+dx+(y+dy)*W],T.FLOOR);
    }
    if(L.encore.test==='open')assert.ok(L.grid.filter(v=>v===T.CRATE).length>=3);
  }
  assert.equal(contracts.size,7);
  assert.deepEqual(types,new Set(Object.keys(TYPES)));
  assert.deepEqual(tournamentProgress({stars:{a:3}},undefined,'tanks',{stars:{b:2}}),
    {stars:5,maxStars:396,cleared:2,levels:132});
});

function round(kind) {
  const i=ENCORE.findIndex(l=>l.encore.test===kind);
  const s=new TankSession(i,{cup:ENCORE_ID});
  const medal=medalGoal(ENCORE_ID,s.L);
  return [s,()=>medal.met(s)];
}

test('style awards observe Classic combat without changing the win or the star clock',()=>{
  const [clean,noMine]=round('clear');
  assert.equal(noMine(),true);
  clean.layMineAt(clean.tanks[1]);assert.equal(noMine(),true);
  clean.layMineAt(clean.player);assert.equal(noMine(),false);
  const [ambush,killed]=round('ambush');
  const target=ambush.tanks[1];
  ambush.layMineAt(ambush.player);
  Object.assign(ambush.mines[0],{x:target.x,y:target.y});
  ambush.detonate(ambush.mines[0]);
  assert.ok(killed());
  const [pair,double]=round('pair');
  pair.hitTank(pair.tanks[1],{});assert.equal(double(),false);
  pair.t+=4.01;pair.hitTank(pair.tanks[2],{});assert.equal(double(),false);
  pair.t+=3;pair.hitTank(pair.tanks[3],{});assert.equal(double(),true);
  const [home,returned]=round('home');
  assert.equal(returned(),false);
  home.player.x+=5;home.encore.drive(home);
  assert.equal(returned(),false);
  home.player.x-=4;assert.equal(returned(),true);
  const [s,sprint]=round('par');
  s.t=s.encore.deadline;
  s.end(true);
  s.update(5);
  assert.ok(sprint());
  assert.equal(s.result.stars,3);
  const [late,timed]=round('par');
  late.t=late.encore.deadline+.1;
  late.end(true);
  assert.equal(timed(),false);
  assert.equal(late.result.stars,3);
  const [bank,ricochet]=round('bank');
  bank.hitTank(bank.tanks[1],{owner:bank.player.id,bounces:1});
  assert.equal(ricochet(),false);
  bank.hitTank(bank.tanks[2],{owner:bank.player.id,bounces:0});
  assert.equal(ricochet(),true);
  const [drill,clearance]=round('open');
  assert.equal(clearance(),false);
  drill.blast(9.5,4.5,1.7,{own:true});
  assert.equal(clearance(),true);
});

// Same bot as the original cup. Delay the first charge on the sand boss
// and open to the right on the last table. These are ordinary movement
// inputs. No HP, opponents, physics, timing or randomness is overridden.
class ReturnMatch extends TankSession {
  constructor(i) {
    super(i,{cup:ENCORE_ID});
    if(i===21||i===43) {
      this.setMove(i===43?1:0,0);
      for(let f=0;f<84+(i===43?28:12);f++)this.update(1/60);
      this.setMove(null);
    }
  }
}

for(const [i,l] of ENCORE.entries()){
  test('Encore '+(i+1)+' · '+l.name+' can be won with Classic controls',()=>{
    const r=playLevel(ReturnMatch,i,'bot',l.par+1);
    assert.ok(r.won,r.reason);
    assert.equal(r.stars,3);
  });
}
