import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:threeURL,shortCircuit:true}:next(s,c);}});
const T=await import(threeURL),{placeWayfinding}=await import('../../../tools/js/games/overworld-wayfinding.js');hook.deregister();

test('a physical sign can use a clear interior gap when screen edges and preferred X are occluded',()=>{
 const width=568,height=264,span=11,scale=height/span;
 const camera=new T.OrthographicCamera(-span/2*width/height,span/2*width/height,span/2,-span/2,.01,1000);camera.position.set(0,8,10);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
 const scenery=new T.Group();
 // Thin physical foreground strips leave a broad usable interior. They happen
 // to obstruct the left/right margins and the preferred left-hand location.
 for(const screenX of[65.5,502.5,113.6]){
  const caster=new T.Raycaster();caster.setFromCamera(new T.Vector2(screenX/width*2-1,0),camera);
  const mesh=new T.Mesh(new T.PlaneGeometry(3/scale,40),new T.MeshBasicMaterial({side:T.DoubleSide}));mesh.quaternion.copy(camera.quaternion);mesh.position.copy(caster.ray.at(2,new T.Vector3()));scenery.add(mesh);
 }
 scenery.updateMatrixWorld(true);
 // Independent feasibility witness, fixed in advance: no projected solver hook
 // or modified implementation supplies this point or its expected visibility.
 const witness={x:250,y:180},caster=new T.Raycaster();
 assert.ok(witness.x-95/2>=18&&witness.x+95/2<=width-18);
 assert.ok(witness.y-32/2>=110&&witness.y+32/2<=height-20);
 caster.setFromCamera(new T.Vector2(witness.x/width*2-1,1-witness.y/height*2),camera);
 const center=caster.ray.intersectPlane(new T.Plane(new T.Vector3(0,1,0),-1.1),new T.Vector3());assert.ok(center);
 const right=new T.Vector3(1,0,0).applyQuaternion(camera.quaternion),up=new T.Vector3(0,1,0).applyQuaternion(camera.quaternion);
 for(const x of[-.45,-.225,0,.225,.45])for(const y of[-.28,0,.28]){
  const point=center.clone().addScaledVector(right,95/scale*x).addScaledVector(up,32/scale*y);caster.setFromCamera(point.clone().project(camera),camera);caster.far=caster.ray.origin.distanceTo(point)-.03;
  assert.equal(caster.intersectObject(scenery,true).length,0,'the original Three-Raycaster must see the entire witness text band unobstructed');
 }
 const root=new T.Group(),face=new T.Object3D();root.add(new T.Object3D(),face);
 const result=placeWayfinding({actions:[{action:{overview:true},root,face}],selected:new T.Vector3(),camera,width,height,unit:1,occluders:[scenery]});
 assert.equal(result.posts.length,1);assert.equal(result.posts[0].placed,true,'a feasible interior must not be skipped because all margin/preference probes are blocked');assert.equal(result.posts[0].blocked,0);
 root.updateMatrixWorld(true);const placed=face.getWorldPosition(new T.Vector3());
 for(const x of[-.45,-.225,0,.225,.45])for(const y of[-.28,0,.28]){
  const point=placed.clone().addScaledVector(right,face.scale.x*x).addScaledVector(up,face.scale.y*y);caster.setFromCamera(point.clone().project(camera),camera);caster.far=caster.ray.origin.distanceTo(point)-.03;
  assert.equal(caster.intersectObject(scenery,true).length,0,'the chosen physical sign must also clear the unchanged real scenery');
 }
 scenery.traverse(n=>{n.geometry?.dispose();n.material?.dispose();});
});
