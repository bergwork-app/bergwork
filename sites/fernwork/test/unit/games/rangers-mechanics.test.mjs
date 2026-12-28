import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FernRangersSession} from '../../../tools/js/games/fern-rangers.js';
import {campaignFormation} from '../../../tools/js/games/fern-rangers-formation.js';
import {profile} from '../../../tools/js/games/profile.js';
import {playLevel} from './fern-rangers-bot.mjs';
profile().upgrades={};
const fixture=events=>({name:'mechanics',world:0,theme:'meadow',speed:6,length:200,start:{soldiers:35,weapon:2,grenades:0},stars:[1,2],events});
test('a fork regroups the displayed squad without narrowing the combat radius or firing lanes',()=>{
 const s=new FernRangersSession(0,{level:fixture([{t:'fork',d:0,len:100,x:0}])});s.px=s.tx=-1.6;
 const wide=campaignFormation(s);for(let f=0;f<120;f++)s.update(1/60);
 assert.equal(s.radius,s.fullRadius,'cosmetic regrouping must not alter collision width or shot spread');
 const narrow=campaignFormation(s),width=places=>Math.max(...places.map(p=>p.right))-Math.min(...places.map(p=>p.left));
 assert.ok(width(narrow)<width(wide)-.3,'the required visible regrouping remains');
 assert.deepEqual(narrow.map(p=>p.i),wide.map(p=>p.i));
});
test('a defeated splitting Hulk preserves the previous physical child spawn distance',()=>{
 const s=new FernRangersSession(0,{level:fixture([{t:'wave',d:20,kind:'blorb',n:1,x0:0,x1:0,cols:1,hp:1,split:true}])});
 const parent=s.ents.find(e=>e.type==='blorb'),start=parent.d,damage=parent.hp+20;
 s.hit(parent,{dmg:damage,heft:1});
 const children=s.ents.filter(e=>e.type==='zorbling');assert.equal(children.length,2);
 for(const child of children)assert.ok(Math.abs(child.d-(start+.06*damage/4))<1e-12,'the original hit impulse remains part of the child spawn, even when the disabled hull stays in place');
});
test('original fork campaigns retain their seeded bot outcomes with a fresh profile',()=>{
 const expected={27:{n:293,stars:3,score:9020,kills:129},30:{n:393,stars:3,score:11610,kills:137}};
 for(const [index,contract] of Object.entries(expected)){const result=playLevel(FernRangersSession,Number(index));assert.equal(result.won,true);for(const [key,value]of Object.entries(contract))assert.equal(result[key],value,`level ${Number(index)+1} ${key}`);}
});
