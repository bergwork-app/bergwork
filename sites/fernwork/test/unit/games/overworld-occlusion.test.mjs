import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:three,shortCircuit:true}:next(s,c);}});
const T=await import(three),{blocksSight,segmentIntersectsBox}=await import('../../../tools/js/games/overworld-occlusion.js');hook.deregister();
test('segment broadphase rejects a box behind its endpoint and retains an origin inside',()=>{
 const ray=new T.Ray(new T.Vector3(),new T.Vector3(0,0,1));
 assert.equal(segmentIntersectsBox(ray,2,new T.Box3(new T.Vector3(-1,-1,3),new T.Vector3(1,1,4))),false);
 assert.equal(segmentIntersectsBox(ray,.1,new T.Box3(new T.Vector3(-1,-1,-1),new T.Vector3(1,1,4))),true);
});
test('cached exact occlusion agrees with Three raycasting for transforms, groups, sides, draw ranges and instances',()=>{
 let seed=17;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const materials=[T.FrontSide,T.BackSide,T.DoubleSide].map(side=>new T.MeshBasicMaterial({side})),meshes=[];
 for(const indexed of[true,false])for(const side of[0,1,2]){
  let g=new T.TorusKnotGeometry(1,.3,180,12);if(!indexed)g=g.toNonIndexed();
  const mesh=new T.Mesh(g,materials[side]);mesh.position.set(.3,-.2,.5);mesh.rotation.set(.3,.8,-.2);mesh.scale.set(1.3,.7,1.2);mesh.updateMatrixWorld(true);meshes.push(mesh);
 }
 const grouped=new T.Mesh(new T.BoxGeometry(2,2,2,8,8,8),[...materials,...materials]);grouped.geometry.setDrawRange(12,480);grouped.updateMatrixWorld(true);meshes.push(grouped);
 const instances=new T.InstancedMesh(new T.SphereGeometry(.5,12,8),materials[2],2);instances.setMatrixAt(0,new T.Matrix4().makeTranslation(-1,0,0));instances.setMatrixAt(1,new T.Matrix4().makeTranslation(1,0,0));instances.updateMatrixWorld(true);meshes.push(instances);
 const raycast=new T.Raycaster();let checked=0;
 for(const mesh of meshes)for(let i=0;i<240;i++){
  const origin=new T.Vector3((random()-.5)*6,(random()-.5)*6,(random()-.5)*6),direction=new T.Vector3((random()-.5)*2,(random()-.5)*2,(random()-.5)*2).sub(origin).normalize(),far=random()*6;
  raycast.set(origin,direction);raycast.far=far;const expected=raycast.intersectObject(mesh,false).length>0;
  assert.equal(blocksSight(mesh,raycast.ray,far),expected,`mesh ${meshes.indexOf(mesh)}, segment ${i}`);checked++;
 }
 assert.equal(checked,1920);
});
