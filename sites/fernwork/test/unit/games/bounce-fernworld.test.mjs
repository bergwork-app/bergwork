import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {TankSession} from '../../../tools/js/games/tanks.js';
import {LEVELS} from '../../../tools/js/games/tanks-levels.js';
const signature=levels=>createHash('sha256').update(JSON.stringify(levels.map(({seed,world,grid,enemies,player,boss,par,vents})=>({seed,world,grid:[...grid],enemies,player,boss,par,vents})))).digest('hex');
test('Fernworld presentation preserves all 44 original layouts, seeds, spawns and par values',()=>{
 assert.equal(signature(LEVELS),'5dfd4b7f6872e360d37ed2c4d72870e624106336b0fb289893966ae1f4fab436');
});
test('optional live muzzle presentation cannot change launch physics or shot counts',()=>{
 const a=new TankSession(0),b=new TankSession(0);b.visualMuzzle=()=>({x:23,y:4,z:12});
 const shot=s=>s.fireShell(s.player,-Math.PI/2,6.2,1);
 const sa=shot(a),sb=shot(b);
 for(const k of ['x','y','vx','vy','speed','bounces','owner','team','age','alive'])assert.equal(sa[k],sb[k],k);
 assert.deepEqual(sb.renderFrom,{x:23,y:4,z:12});assert.equal(a.shots,b.shots);
});
test('a wall bounce cancels the cosmetic muzzle join immediately',()=>{
 const s=new TankSession(0);s.visualMuzzle=()=>({x:0,y:1,z:0});s.player.x=.1;s.player.y=.5;
 const sh=s.fireShell(s.player,Math.PI,6.2,1);assert.ok(sh);assert.equal(sh.renderFrom,null);assert.ok(sh.vx>0);
});
test('wheel travel follows signed post-collision movement and holds against walls',()=>{
 const s=new TankSession(0),p=s.player;p.x=5;p.y=5;p.ang=0;
 s.drive(p,-1,0,3,8,1/60);assert.ok(p.visualTravel<0,'reverse turns wheels backwards');
 p.x=.36;p.y=.5;p.vx=-3;p.vy=0;const phase=p.visualTravel;
 s.drive(p,-1,0,3,8,1/60);assert.ok(Math.abs(p.visualTravel-phase)<1e-8,'blocked wheels hold');
});
test('toy hit and disable timestamps are presentation only; Ganter threshold is unchanged',()=>{
 const s=new TankSession(10),b=s.boss;s.t=6;s.hitTank(b,{});assert.equal(b.hitAt,6);assert.equal(b.hp,11);
 b.hp=6;b.armour=0;s.updateBoss(b,1/60);assert.equal(b.spawned,2);assert.deepEqual(s.tanks.slice(-2).map(t=>t.type),['rookie','scout']);
 b.hp=1;s.hitTank(b,{});assert.equal(b.disabledAt,6);assert.equal(b.alive,false);
});
test('leaving play cancels held keys, touch sticks and queued attacks before resume',()=>{
 const s=new TankSession(0);s.key('KeyD',true);s.fire();s.layMine();
 s.pad.move={id:1,x0:10,y0:10,x:60,y:10};s.pad.aim={id:2,x0:70,y0:20,x:100,y:20,out:true};
 s.cancelInput();
 assert.deepEqual(s.keys,{u:false,d:false,l:false,r:false});
 assert.equal(s.pad.move,null);assert.equal(s.pad.aim,null);
 assert.equal(s.fireQueued,false);assert.equal(s.mineQueued,false);
 assert.deepEqual(s.readMove(),{x:0,y:0});
});
