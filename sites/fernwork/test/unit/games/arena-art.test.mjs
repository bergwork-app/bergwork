import test from 'node:test';import assert from 'node:assert/strict';
import {BIOMES,PLAZA_RADIUS,pathDistance,gardenCenters,ringRadius} from '../../../tools/js/games/world/arena-layout.js';
test('all four native biomes have distinct authored plants, borders and grounded material palettes',()=>{
 assert.equal(new Set(BIOMES.map(b=>b.name)).size,4);assert.equal(new Set(BIOMES.map(b=>b.stone)).size,4);
 for(const b of BIOMES){assert.equal(b.plants.length,4);assert.equal(b.edge.length,3);assert(b.plants.every(id=>id.startsWith('meadow_')));assert(b.edge.every(id=>id.startsWith('woodland_')||id.startsWith('fw_')));}
});
test('the starting garden surrounds a finite plaza and remains present while following the player around the arena',()=>{
 assert(PLAZA_RADIUS>3&&PLAZA_RADIUS<4.5);
 for(const R of [21,22,23]){const centers=gardenCenters(R);assert.equal(centers.length,12);assert(centers.filter(c=>Math.hypot(c.x,c.z)<8).length===4);assert(centers.every(c=>Math.hypot(c.x,c.z)>PLAZA_RADIUS+c.radius&&Math.hypot(c.x,c.z)+c.radius<R));}
});
test('the continuous garden circuit and four routes provide quiet movement corridors',()=>{
 for(const R of [21,22,23])for(let k=0;k<96;k++){const a=k/96*Math.PI*2,r=ringRadius(a,R);assert(pathDistance(Math.cos(a)*r,Math.sin(a)*r,R)<1e-10);}
 for(let side=0;side<4;side++)for(let u=4;u<22;u+=.5){const a=.36+side*Math.PI/2,v=Math.sin(u*.28+side)*.33;assert(pathDistance(Math.cos(a)*u-Math.sin(a)*v,Math.sin(a)*u+Math.cos(a)*v,22)<1e-10);}
});
