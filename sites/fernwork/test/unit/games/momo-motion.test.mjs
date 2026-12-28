import test from 'node:test';
import assert from 'node:assert/strict';
import {MomoSession} from '../../../tools/js/games/momo.js';
const run=()=>{const s=new MomoSession(0);s.kit=0;s.x=s.y=0;return s;};
test('a freed Fernling completes recoil and recovery before escaping, and remains until beyond the arena',()=>{
 const s=run(),e=s.spawnEnemy('zorbling',2,2,false);e.spawnIn=0;e.kx=3;s.kill(e);
 const f=s.freed.items[0];s.updateFx(.25);assert(f.x>2,'winning hit keeps its recoil');
 const x=f.x,y=f.y;s.updateFx(.5);assert(Math.hypot(f.x-x,f.y-y)<.5,'recovery is planted');
 for(let i=0;i<210;i++)s.updateFx(1/60);
 assert.equal(s.freed.n,1,'no timeout disappearance in the courtyard');
 for(let i=0;i<1200&&s.freed.n;i++)s.updateFx(1/60);
 assert.equal(s.freed.n,0,'bounded pool eventually releases off-field actors');
});
test('enemy stride follows real displacement and stops when a ranged enemy plants its feet',()=>{
 const s=run(),e=s.spawnEnemy('spitter',5,0,false);e.spawnIn=0;e.shootT=9;s.buildGrid();
 s.updateEnemies(.1);assert.equal(e.stride,0,'ranged enemy inside its holding distance stands still');
 e.x=9;s.buildGrid();s.updateEnemies(.1);assert(e.stride>0,'travel advances the gait');
});

test('visible heading takes a bounded shortest turn even when auto-aim flips behind the player',async()=>{
 const {followHeading,strideTime,castTrack,STRIDE_METRES}=await import('../../../tools/js/games/momo-motion.js');
 const a=followHeading(0,Math.PI,1/60);assert(Math.abs(a)<=7/60);assert(Math.abs(a)<.2);
 assert(Math.abs(followHeading(Math.PI-.02,-Math.PI+.02,.1)-(Math.PI+.02))<1e-8);
 assert.equal(strideTime('GLIMMO',0,1),0);assert.equal(strideTime('GLIMMO',STRIDE_METRES.GLIMMO,1),1);
 assert(!castTrack('fore_L_paw.quaternion'));assert(!castTrack('root.position'));assert(castTrack('head.quaternion'));
 assert(!castTrack('leg_L_paw.quaternion'),'upright forms keep their planted-foot gait under an upper-body cast');assert(castTrack('arm_L_upper.quaternion'));
});

test('upright forms run a planted-foot gait: one cycle is 2.6 leg lengths, so STRIDE_NATIVE of each biped matches its rig',async()=>{
 const {STRIDE_NATIVE,STRIDE_METRES}=await import('../../../tools/js/games/momo-motion.js');const BIPEDS=['EMBERWARD','GROVEPRINCE','SPRAYCOUNT'];
 const legs={EMBERWARD:.627,GROVEPRINCE:.695,SPRAYCOUNT:.323};
 for(const id of BIPEDS)assert(Math.abs(STRIDE_NATIVE[id]/legs[id]-2.6)<.05,id);
 for(const id of BIPEDS)assert(STRIDE_METRES[id]<STRIDE_NATIVE[id]*2,id);
});

test('victory releases the complete live crowd in its existing slots when the release pool is full',()=>{
 const s=run();for(let i=0;i<70;i++){const e=s.spawnEnemy('zorbling',4,4,false);s.kill(e);}s.compactEnemies();assert.equal(s.freed.n,70);
 for(let i=0;i<100;i++)s.spawnEnemy('zorbling',5,5,false);s.win();assert.equal(s.en.n,100);assert(s.en.items.slice(0,s.en.n).every(e=>e.dead&&e.freedAt===s.time));
});

test('one complete rapid wave can recover without truncation; off-camera exits release presentation slots',()=>{
 const s=run();for(let i=0;i<280;i++){const e=s.spawnEnemy('zorbling',4,4,false);s.kill(e);}s.compactEnemies();assert.equal(s.freed.n,280);
 s.updateFx(1.7);for(let i=0;i<s.freed.n;i++)s.freed.items[i].visible=false;s.updateFx(.21);assert.equal(s.freed.n,0);
});

test('Fernling display scale follows visual mass: every stage heavier, species of one stage equal, wild below the hero',async()=>{
 const {NATIVE_MASS,PLAYER_SCALE,ENEMY_SCALE,WILD_RATIO,STAGE_FACTOR}=await import('../../../tools/js/games/momo-scale.js'),{STARTERS}=await import('../../../tools/js/games/fernling-canon.js');
 const mass=(table,id)=>NATIVE_MASS[id]*table[id]**3;
 for(const line of Object.values(STARTERS)){const [a,b,c]=line.models.map(id=>mass(PLAYER_SCALE,id));assert(Math.abs(b/a-STAGE_FACTOR)<1e-9&&Math.abs(c/b-STAGE_FACTOR)<1e-9,line.id);}
 for(let stage=0;stage<3;stage++){const m=Object.values(STARTERS).map(l=>mass(PLAYER_SCALE,l.models[stage]));assert(Math.max(...m)/Math.min(...m)<1.001,`stage ${stage}`);}
 for(const line of Object.values(STARTERS))for(const id of line.models)assert(Math.abs(ENEMY_SCALE[id]/PLAYER_SCALE[id]-WILD_RATIO)<1e-9,id);
 assert(Number.isFinite(ENEMY_SCALE.GUSTGLIDER)&&ENEMY_SCALE.GUSTGLIDER>0);
});
