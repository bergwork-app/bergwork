import test from 'node:test';
import assert from 'node:assert/strict';
import {MomoSession,WEAPONS,MOMO_R,momo} from '../../../tools/js/games/momo.js';
import {profile} from '../../../tools/js/games/profile.js';
import {STARTERS,SLOTS,moveEffect,NATURES} from '../../../tools/js/games/fernling-canon.js';
import {EFFECTS} from '../../../tools/games-assets/fernworld/effects.js';
const run=(starter='glimmo',level=0)=>{const s=new MomoSession(level,{starter});s.kit=0;s.x=s.y=0;return s;};
const target=s=>{const e=s.spawnEnemy('zorbling',3,0,false);e.spawnIn=0;e.hp=e.maxHp=10000;s.buildGrid();return e;};
test('starter selection has three canonical nine-form paths; both evolutions are monotonic and reset per run',()=>{
 assert.deepEqual(momo.starters.map(s=>s.id),['glimmo','mossel','plashling']);
 for(const id of Object.keys(STARTERS)){
  const s=run(id);assert.equal(s.model,STARTERS[id].models[0]);s.level=5;s.evolve();assert.equal(s.model,STARTERS[id].models[1]);assert.equal(s.maxHp,120);assert.equal(s.damageScale,1.12);
  s.hp=41;s.level=10;s.evolve();s.evolve();assert.equal(s.model,STARTERS[id].models[2]);assert.equal(s.maxHp,140);assert.equal(s.hp,61);assert.equal(s.damageScale,1.24);assert.equal(MOMO_R,.42);
  const r=run(id);assert.equal(r.stage,0);assert.equal(r.maxHp,100);assert.equal(r.fossil,null);
 }
 const s=run('mossel');s.collect({kind:0,v:10000});assert.equal(s.stage,2);assert.equal(s.maxHp,140);
});
test('every real attacking pool keeps its starter nature and level-damage multiplier',()=>{
 for(const id of Object.keys(STARTERS))for(const slot of SLOTS){
  const s=run(id);s.weapons=[];const w=s.addWeapon(slot);w.lv=5;w.evo=true;w.t=0;s.level=10;s.evolve();target(s);s.updateWeapons(.1);
  const pool=slot==='mines'?s.mines:slot==='zap'?s.bolts:slot==='drones'?null:s.shots;
  assert.equal(EFFECTS[moveEffect(w)].nature,s.nature);
  if(pool){assert(pool.n>0,`${id}/${slot} spawned`);for(let i=0;i<pool.n;i++){const a=pool.items[i];assert.equal(a.nature,s.nature);assert.equal(a.weaponUid,w.uid);assert.equal(a.combo,true);assert.equal(a.stage,2);assert.equal(a.damageScale,1.24);assert.equal(EFFECTS[a.move].nature,s.nature);if(a.dmg)assert.equal(a.dmg,WEAPONS[slot].dmg[5]*1.24);}}
 }
});
test('own and foreign same-slot moves keep separate upgrades, phases, cooldown identities and four-slot cap',()=>{
 const s=run();s.weapons=[];const own=s.addWeapon('drones');assert(s.grantFossil('tide','drones'));const foreign=s.weapon('tide:drones');
 assert.notEqual(own,foreign);assert.equal(s.weapon('drones'),own);assert.equal(s.grantFossil('green','blaster'),false);
 s.updateWeapons(.1);assert.equal(own.phase,.26);assert.equal(foreign.phase,.26);assert.notEqual(own.index,foreign.index);
 s.addWeapon('blaster');s.addWeapon('zap');assert.equal(s.addWeapon('mines'),null);assert.equal(s.weapons.length,4);
 own.lv=5;s.passives.magnet=5;const card=s.makeCards().find(c=>c.uid===own.uid);assert.equal(card.type,'evo');s.choice={cards:[card]};s.pick(0);assert(own.evo);assert.equal(foreign.evo,false);
});
test('fossil trap uses its own combo snapshot after own mines are upgraded',()=>{
 const s=run(),native=s.addWeapon('mines');s.grantFossil('tide','mines');const foreign=s.weapon('tide:mines');native.t=100;foreign.t=0;s.weapons[0].t=100;s.updateWeapons(.1);
 assert.equal(s.mines.n,1);const mine=s.mines.items[0];assert.equal(mine.nature,'tide');assert.equal(mine.combo,false);native.evo=true;mine.arm=0;
 const e=target(s);e.x=e.y=0;s.buildGrid();s.updateMines(.1);assert.equal(e.slow,0);assert.equal(s.mines.n,0);
});
test('returning arcs preserve nature through ID refresh and recycled shot objects are overwritten',()=>{
 const s=run('mossel');s.weapons=[];const own=s.addWeapon('wrench');s.grantFossil('tide','wrench');const foreign=s.weapon('tide:wrench');own.t=100;foreign.t=0;target(s);s.updateWeapons(.1);
 const arc=s.shots.items[0],id=arc.id;arc.speed=.001;s.updateShots(.1);assert.notEqual(arc.id,id);assert.equal(arc.nature,'tide');assert.equal(arc.move,'return_wave');
 s.shots.n=0;s.weapons=[];const shot=s.addWeapon('blaster');shot.t=0;s.updateWeapons(.1);assert.equal(s.shots.items[0],arc);assert.equal(arc.nature,'green');assert.equal(arc.foreign,false);assert.equal(arc.combo,false);assert.equal(arc.move,'seed_shot');
});
test('all foreign nature offers have actual effect recipes and are deterministic and temporary',()=>{
 const a=run('plashling'),b=run('plashling');a.level=b.level=8;
 const ca=a.makeCards(),cb=b.makeCards();assert.deepEqual(ca,cb);
 for(const nature of NATURES)if(nature!=='tide')for(const slot of SLOTS){const s=run('plashling');assert(s.grantFossil(nature,slot));const w=s.weapons.at(-1);assert.equal(EFFECTS[moveEffect(w)].nature,nature);}
});
test('freed creatures flee alive while reinforcements preserve local combat pressure',()=>{
 const s=run('glimmo',24),e=s.spawnEnemy('blorb',1,1,false);e.spawnIn=0;s.kill(e);assert.equal(s.freed.n,1);const freed=s.freed.items[0];assert.equal(freed.age,0);assert.equal(s.corpses,undefined);
 const fresh=s.en.items.slice(0,s.en.n).filter(x=>x!==e);assert.equal(fresh.length,2);for(const z of fresh){assert(Math.abs(Math.hypot(z.x-e.x,z.y-e.y)-.5)<1e-12);assert.equal(z.spawnIn,0);}
 s.updateFx(1.4);assert.equal(Math.hypot(freed.x,freed.y),Math.SQRT2);s.updateFx(.4);assert(Math.hypot(freed.x,freed.y)>Math.SQRT2);assert(freed.life>0);
});
test('four boss results preserve IDs and reserve time for living capture/stabilization',()=>{
 for(const [i,seconds]of [[10,3.3],[21,5.2],[32,3.3],[43,4.6]]){const s=run('glimmo',i);s.spawnBoss();s.boss.spawnIn=0;s.kill(s.boss);s.checkGoal();assert(s.result.won);assert.equal(s.settlementSeconds,seconds);assert.equal(s.boss.defeatedAt,s.time);assert.equal(s.haz.n,0);}
});

test('permanent momo-card offers one deterministic own-nature choice before movement without granting XP or evolution',()=>{
 const upgrades=profile().upgrades,old=upgrades['momo-card'];
 try{
  upgrades['momo-card']=0;assert.equal(new MomoSession(0,{starter:'mossel'}).choice,null);
  upgrades['momo-card']=1;
  const a=new MomoSession(0,{starter:'mossel'}),b=new MomoSession(0,{starter:'mossel'});
  assert.equal(a.choice.reason,'workshop');assert.deepEqual(a.choice.cards,b.choice.cards);
  for(const c of a.choice.cards){assert.notEqual(c.type,'fossil');if(c.nature)assert.equal(c.nature,'green');}
  const x=a.x,y=a.y;a.setMove(1,0);a.update(.2);assert.equal(a.x,x);assert.equal(a.y,y);assert.equal(a.t,0);
  a.pick(0);assert.equal(a.choice,null);assert.equal(a.level,1);assert.equal(a.stage,0);assert.equal(a.xp,0);a.update(.2);assert(a.x>x);assert.equal(a.choice,null);
  assert.equal(new MomoSession(0,{starter:'mossel',preview:true}).choice,null);
  upgrades['momo-card']=99;assert.equal(new MomoSession(0,{starter:'mossel'}).choice.reason,'workshop');
 }finally{if(old===undefined)delete upgrades['momo-card'];else upgrades['momo-card']=old;}
});
