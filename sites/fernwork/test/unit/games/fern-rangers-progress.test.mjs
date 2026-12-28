import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRangersProgress,BONUS_ID} from '../../../tools/js/games/fern-rangers-sturmbastion-progress.js';
import * as Profile from '../../../tools/js/games/profile.js';
import {LEVELS} from '../../../tools/js/games/fern-rangers-levels.js';
const memory=new Map();globalThis.localStorage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,String(value))};
const levels=[...LEVELS,...Array.from({length:11},(_,i)=>({world:4,mode:'sturmbastion',progressId:`sb-${String(i+1).padStart(2,'0')}`}))];
const win={won:true,stars:2,score:100,seconds:30};
test('new profiles lock bonus; original 44 progress keys are unchanged',()=>{
 Profile.resetProfile();const p=createRangersProgress(Profile,levels);
 assert.equal(p.keys.length,55);assert.equal(p.keys[0].id,'w1-01');assert.equal(p.keys[10].id,'w1-boss');assert.equal(p.keys[43].id,'w4-boss');assert.equal(p.keys[44].id,'sb-01');assert.equal(p.keys[54].id,'sb-11');
 assert.equal(p.worldOpen(4),false);assert.equal(p.open(44),false);assert.throws(()=>p.finish(44,win),/locked/);
 assert.ok(p.keys.every(k=>Number.isFinite(k.world)&& (k.n==='boss'||Number.isFinite(k.n))));
});
test('last main victory unlocks exactly once; bonus replay stays separate and survives save export',()=>{
 Profile.resetProfile();const p=createRangersProgress(Profile,levels);
 assert.equal(p.finish(43,win).bonusUnlocked,true);assert.equal(p.finish(43,win).bonusUnlocked,false);assert.equal(p.worldOpen(4),true);assert.equal(p.open(44),true);assert.equal(p.open(45),false);
 const mainBefore=JSON.stringify(Profile.game('fern-rangers'));p.finish(44,win);assert.equal(p.open(45),true);p.finish(44,{...win,stars:3});assert.equal(Profile.game(BONUS_ID).stars['sb-01'],3);assert.equal(JSON.stringify(Profile.game('fern-rangers')),mainBefore);
 const code=Profile.exportCode();Profile.resetProfile();Profile.importCode(code);assert.equal(p.worldOpen(4),true);assert.equal(p.star(44),3);assert.equal(Profile.game(BONUS_ID).unlockNotified,true);
});
test('existing complete profile opens without migration or duplicate notification',()=>{
 Profile.resetProfile();Profile.game('fern-rangers').stars['w4-boss']=1;Profile.save();const p=createRangersProgress(Profile,levels);
 assert.equal(p.open(44),true);assert.equal(p.finish(43,win).bonusUnlocked,false);assert.equal(p.open(54),false);assert.equal(p.open(-1),false);assert.equal(p.open(999),false);assert.equal(p.worldOpen(5),false);
});

test('bounded workshop upgrades add start strength and actual fire cadence, never bonus strength',async()=>{
 const{FernRangersSession}=await import('../../../tools/js/games/fern-rangers.js');const{SturmbastionSession}=await import('../../../tools/js/games/fern-rangers-sturmbastion.js');
 Profile.resetProfile();const base=new FernRangersSession(0),bonus=new SturmbastionSession(0);assert.equal(base.n,LEVELS[0].start.soldiers);assert.equal(base.rateMul,1);
 Profile.profile().upgrades['rangers-squad']=3;Profile.profile().upgrades['rangers-rate']=3;
 const boosted=new FernRangersSession(0),bonusBoosted=new SturmbastionSession(0);assert.equal(boosted.n,base.n+3);assert.equal(boosted.rateMul,1.15);assert.equal(bonusBoosted.reserve,bonus.reserve);assert.equal(bonusBoosted.L.emitEvery,bonus.L.emitEvery);
 // Same squad isolates the cadence effect from extra shooters.
 boosted.n=base.n;for(let i=0;i<600;i++){base.fire(1/60);boosted.fire(1/60);}assert.ok(boosted.shots.n>base.shots.n);
 Profile.profile().upgrades['rangers-squad']=99;Profile.profile().upgrades['rangers-rate']=99;const capped=new FernRangersSession(0);assert.equal(capped.n,base.n+3);assert.equal(capped.rateMul,1.15);Profile.resetProfile();
});
