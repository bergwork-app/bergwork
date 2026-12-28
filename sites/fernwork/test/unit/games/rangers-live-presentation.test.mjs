import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {FernRangersSession} from '../../../tools/js/games/fern-rangers.js';
import {troopScale,TROOP_PROFILES,LIVE_TROOP_HEIGHT,campaignFormation,MINER_CAGE_SCALE} from '../../../tools/js/games/fern-rangers-formation.js';
const fixture=JSON.parse(await readFile(new URL('../../fixtures/rangers-live-presentation.json',import.meta.url)));
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
const T=await import(threeURL),{legionaryMotion,LIVE_WALK}=await import('../../../tools/js/games/fern-rangers-motion.js'),{RangersArt}=await import('../../../tools/js/games/fern-rangers-art.js'),{GLTFLoader}=await import('../../../tools/games-assets/fernworld/vendor/GLTFLoader.js'),{MeshoptDecoder}=await import('../../../tools/games-assets/fernworld/vendor/meshopt_decoder.module.js'),{ChannelLibrary}=await import('../../../tools/games-assets/fernworld/runtime/channel-library.js');hook.deregister();
const roles={CAPTAIN_HAZEL:'RANGER_BUNNY',HUMAN_LEGIONARY:'RANGER_FOX',HALFGROWN_LEGIONARY:'RANGER_HEDGEHOG',DUCK_LEGIONARY:'RANGER_RACCOON',GIANT_LEGIONARY:'RANGER_BUNNY'};
for(const [id,live] of Object.entries(roles))test(`${id} has the live role height, without global prop scaling`,()=>{
 const source=fixture.models[live],height=(source.max[1]-source.min[1])*fixture.modelScale;
 assert.ok(Math.abs(LIVE_TROOP_HEIGHT[id]-height)<1e-8);
 const actual=(TROOP_PROFILES[id].max[1]-TROOP_PROFILES[id].min[1])*troopScale(id);
 assert.ok(actual/height>.92&&actual/height<1.03,'small perspective correction, never the old .39 shrink');
 assert.ok(Math.abs(MINER_CAGE_SCALE*fixture.captive.minerHumanStandingHeight-fixture.captive.liveStandingHeight)<1e-12,'cage size follows its separate live captive role');
});
for(const id of Object.keys(roles))test(`${id} retargets live cadence, opposite limbs and body-only bob`,()=>{
 const parts=['body','recoil','legL','legR','armL','armR'].map(ch=>({ch,pivot:ch==='body'?[0,0,0]:[.1,.4,.03],mat:'matte',geometry:new T.BoxGeometry(.1,.1,.1)}));
 const template=legionaryMotion(id,parts),mixer=new T.AnimationMixer(template.scene);
 assert.equal(LIVE_WALK.angularSpeed,fixture.walk.angularSpeed);
 for(const name of ['Walk','Idle','WalkFire']){
  const clip=template.animations.find(c=>c.name===name);assert.ok(Math.abs(clip.duration-2*Math.PI/fixture.walk.angularSpeed)<1e-12);
  const action=mixer.clipAction(clip).setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play();
  for(const step of [0,8,16,24,32,40,48,56]){
   action.paused=false;action.time=clip.duration*step/64;mixer.update(0);
   const phase=step*Math.PI/32,swing=name==='Idle'?fixture.walk.idleSwing:1,s=Math.sin(phase)*swing;
   for(const [channel,expected]of[['legL',s*.7],['legR',-s*.7],['armL',0],['armR',0]]){
    const q=template.scene.getObjectByName(channel).quaternion;assert.ok(Math.abs(new T.Euler().setFromQuaternion(q).x-expected)<1e-6,`${channel} at ${step}`);
   }
   assert.deepEqual(template.scene.position.toArray(),[0,0,0],'root never hops');
   assert.ok(Math.abs(template.scene.getObjectByName('legL').position.y-.4)<1e-7,'foot pivot stays planted');
   const body=template.scene.getObjectByName('body').position.y*troopScale(id);
   assert.ok(Math.abs(body-Math.abs(s)*fixture.walk.bodyBobWorld)<1e-7);
  }mixer.stopAllAction();
 }
 for(const p of parts)p.geometry.dispose();for(const m of template.ownedMaterials)m.dispose();mixer.uncacheRoot(template.scene);
});
test('the live crowd already interleaves full arm/head bounds; new torsos stay separated',()=>{
 const s=new FernRangersSession(0);s.n=15;s.syncSlots(true);
 const rects=s.slots.map((p,i)=>{const b=fixture.models[Object.values(roles).slice(0,4)[i%4]],k=fixture.modelScale;return{left:p.x-b.max[0]*k,right:p.x-b.min[0]*k,back:p.z-b.max[2]*k,front:p.z-b.min[2]*k};});
 const overlaps=(a,b)=>a.left<b.right&&b.left<a.right&&a.back<b.front&&b.back<a.front;
 assert.ok(rects.some((p,i)=>rects.slice(i+1).some(q=>overlaps(p,q))),'full-mesh no-overlap was not a live invariant');
 for(let n=1;n<=90;n++){
  s.n=n;s.syncSlots(true);s.formationSqueeze=0;const wide=campaignFormation(s);s.formationSqueeze=1;const narrow=campaignFormation(s);
  assert.deepEqual(wide.map(p=>p.i),narrow.map(p=>p.i));assert.equal(wide[0].i,0);
  for(let i=0;i<narrow.length;i++)for(const q of narrow.slice(i+1))assert.ok(!overlaps(narrow[i].core,q.core));
 }
});

test('actual draw adapter keeps the live slot phases, idle threshold and firing weights',()=>{
 for(const [i,id]of [[0,'CAPTAIN_HAZEL'],[1,'DUCK_LEGIONARY'],[2,'HUMAN_LEGIONARY'],[3,'HALFGROWN_LEGIONARY'],[17,'GIANT_LEGIONARY']])for(const speed of[0,.5,.501,6]){
  const calls=[],art={batches:new Map([[id+':lo',{add:(...args)=>calls.push(args)}]]),shadows:{add(){}}};
  RangersArt.prototype.troop.call(art,i,0,0,1.25,{speed,size:troopScale(id),firing:.3});
  assert.equal(calls[0][1],speed>.5?'Walk':'Idle');assert.ok(Math.abs(calls[0][2]-(1.25+i*1.7/11))<1e-12);assert.equal(calls[0][3].blend,.3);
 }
});

test('posed muzzle follows the same enlarged and ice-leaned root as its visible weapon',()=>{
 const matrix=new T.Matrix4(),atlasData=new Float32Array(16);matrix.toArray(atlasData);
 const socket=new T.Vector3(.2,.8,.3),b={n:1,muzzleSocket:{bone:0,local:socket},batch:{motion:{array:new Float32Array([0,0,0])}},atlas:{parts:[{data:atlasData}],rigidNodes:1},add:m=>matrix.copy(m)};
 const art={batches:new Map([['CAPTAIN_HAZEL:lo',b]]),shadows:{add(){}}};
 const actual=RangersArt.prototype.troop.call(art,0,.7,-1,.5,{size:troopScale('CAPTAIN_HAZEL'),lean:.2,yaw:Math.PI});
 assert.ok(actual.distanceTo(socket.clone().applyMatrix4(matrix))<1e-9);
});

test('all four delivered live Rangers have rigid armed recoil groups, not swinging arm channels',()=>{
 for(const model of Object.values(fixture.models))assert.deepEqual(model.channels,['body','legL','legR','recoil']);
 assert.equal(LIVE_WALK.armAmplitude,0);
});
test('all seven authored cages fit the road at the restored common captive scale',async()=>{
 const {LEVELS}=await import('../../../tools/js/games/fern-rangers-levels.js');
 const cages=LEVELS.flatMap(l=>l.events.filter(e=>e.t==='cage'));assert.equal(cages.length,7);
 for(const cage of cages)assert.ok(Math.abs(cage.x)+fixture.captive.nativeCageWidth*MINER_CAGE_SCALE/2<fixture.captive.roadHalfWidth);
});

for(const id of ['CAPTAIN_HAZEL','DUCK_LEGIONARY'])test(`${id} real delivered arm hierarchy applies body bob and muzzle recoil exactly once`,async()=>{
 const library=new ChannelLibrary();let source;
 if(id==='DUCK_LEGIONARY'){
  const data=await readFile(new URL(`../../../tools/games-assets/fernworld/articulated/${id}.lo.glb`,import.meta.url));
  source=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
 }else{
  library.definition=async()=>({entry:{pipeline:'channel-mesh-v1',files:{'lo.json':new URL(`../../../tools/games-assets/fernworld/models/${id}.lo.json`,import.meta.url)}}});
  library.json=async file=>JSON.parse(await readFile(file,'utf8'));
  source=await library.model(id,'lo');
 }
 const template=legionaryMotion(id,source),scene=template.scene,body=scene.getObjectByName('body'),arm=scene.getObjectByName('armR');
 assert.equal(body.parent,arm.parent,'actual delivered arms are siblings, not children of the bobbing body');
 scene.updateMatrixWorld(true);const bodyRest=body.getWorldPosition(new T.Vector3()),armRest=arm.getWorldPosition(new T.Vector3());
 const bindMuzzle=new T.Vector3(...TROOP_PROFILES[id].muzzle),localMuzzle=bindMuzzle.clone().applyMatrix4(arm.matrixWorld.clone().invert());
 const mixer=new T.AnimationMixer(scene),size=troopScale(id);
 for(const fire of[false,true]){
  const clip=template.animations.find(c=>c.name===(fire?'WalkFire':'Walk'));mixer.stopAllAction();
  const action=mixer.clipAction(clip).reset().setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play();action.time=clip.duration/4;mixer.update(0);scene.updateMatrixWorld(true);
  const bob=.044/size,bodyPosition=body.getWorldPosition(new T.Vector3()),armPosition=arm.getWorldPosition(new T.Vector3()),muzzle=localMuzzle.clone().applyMatrix4(arm.matrixWorld);
  assert.ok(Math.abs(bodyPosition.y-bodyRest.y-bob)<1e-6);
  assert.ok(Math.abs(armPosition.y-armRest.y-bob)<1e-6,'no doubled inherited body bob');
  assert.ok(Math.abs((muzzle.y-bindMuzzle.y)*size-.044)<1e-6);
  assert.ok(Math.abs((muzzle.z-bindMuzzle.z)*size-(fire?.066:0))<1e-6);
 }
 mixer.stopAllAction();mixer.uncacheRoot(scene);for(const m of template.ownedMaterials)m.dispose();library.dispose();
});
