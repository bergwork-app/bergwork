import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:threeURL,shortCircuit:true}:next(s,c);}});
const T=await import(threeURL),{blocksSight,nearestSurface}=await import('../../../tools/js/games/overworld-occlusion.js'),{GLTFLoader}=await import('../../../tools/games-assets/fernworld/vendor/GLTFLoader.js'),{MeshoptDecoder}=await import('../../../tools/games-assets/fernworld/vendor/meshopt_decoder.module.js');hook.deregister();
const root=new URL('../../../tools/games-assets/fernworld/environments/',import.meta.url);

function parity(mesh,ray,far,label){
 const caster=new T.Raycaster(ray.origin,ray.direction,0,far),hits=caster.intersectObject(mesh,false);
 const expected=hits.length>0,actual=blocksSight(mesh,ray,far);
 assert.equal(actual,expected,`${label}; ${mesh.name||'mesh'}; far=${far}; origin=${ray.origin.toArray()}; direction=${ray.direction.toArray()}; nearest=${hits[0]?.distance}; false clear=${expected&&!actual}`);
 return expected;
}

// GL accepts a triangle stream beginning at any vertex/index offset. This is a
// renderer contract, independent of how the acceleration partitions geometry.
for(const indexed of[false,true])for(const scope of['drawRange','material group'])test(`${indexed?'indexed':'nonindexed'} ${scope} beginning at offset 1 preserves a triangle spanning a cache block`,()=>{
 const positions=new Float32Array(390*3);for(let i=0;i<390;i++)positions.set([100,-10,2],i*3);
 positions.set([-1,-1,2],382*3);positions.set([1,-1,2],383*3);positions.set([0,1,2],384*3);
 const geometry=new T.BufferGeometry().setAttribute('position',new T.BufferAttribute(positions,3));if(indexed)geometry.setIndex(Array.from({length:390},(_,i)=>i));
 const material=new T.MeshBasicMaterial({side:T.DoubleSide});
 if(scope==='drawRange')geometry.setDrawRange(1,387);else geometry.addGroup(1,387,0);
 const mesh=new T.Mesh(geometry,scope==='material group'?[material]:material);mesh.updateMatrixWorld(true);
 const ray=new T.Ray(new T.Vector3(),new T.Vector3(0,0,1));assert.equal(new T.Raycaster(ray.origin,ray.direction,0,3).intersectObject(mesh,false).length,1,'independent oracle must see the complete drawn triangle');
 parity(mesh,ray,3,scope);
});

test('nested nonuniform transforms and rays originating inside the bound preserve endpoint and material-side semantics',()=>{
 const geometry=new T.BoxGeometry(2,2,2),parent=new T.Group(),mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({side:T.DoubleSide}));parent.position.set(4,-2,3);parent.rotation.set(.37,-.51,.19);parent.scale.set(2.3,.4,1.7);mesh.rotation.set(-.42,.63,.27);mesh.scale.set(.7,1.9,1.1);parent.add(mesh);parent.updateMatrixWorld(true);
 for(const side of[T.FrontSide,T.BackSide,T.DoubleSide]){
  mesh.material.side=side;
  for(const localOrigin of[new T.Vector3(0,0,0),new T.Vector3(0,0,5),new T.Vector3(.2,-.3,-5)]){
   const origin=mesh.localToWorld(localOrigin.clone()),target=mesh.localToWorld(new T.Vector3(.1,.2,0)),ray=new T.Ray(origin,target.sub(origin).normalize()),caster=new T.Raycaster(ray.origin,ray.direction,0,100),hit=caster.intersectObject(mesh,false)[0];
   parity(mesh,ray,100,`side ${side}, full ray`);
   if(hit){parity(mesh,ray,Math.max(0,hit.distance-1e-5),`side ${side}, sign in front`);parity(mesh,ray,hit.distance+1e-5,`side ${side}, sign behind`);}
  }
 }
});

for(const path of ['momo/viridis','pip/hibern','rangers/viridis'])test(`delivered ${path} GLB agrees with Three for authored camera/stop rays, ground probes and hit-distance cuts`,async()=>{
 const bytes=await readFile(new URL(`${path}.glb`,root)),layout=JSON.parse(await readFile(new URL(`${path}.layout.json`,root),'utf8'));
 const {scene}=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');scene.updateMatrixWorld(true);
 const meshes=[];scene.traverseVisible(n=>{if(n.isMesh)meshes.push(n);});assert.ok(meshes.length>0);
 const origin=new T.Vector3().fromArray(layout.cameraPosition),rays=[];
 for(const stop of layout.nodePositions)for(const height of[.5,1.1,2.2])for(const offset of[-.7,0,.7]){
  const point=new T.Vector3().fromArray(stop).add(new T.Vector3(offset,height,0));rays.push({ray:new T.Ray(origin.clone(),point.clone().sub(origin).normalize()),far:origin.distanceTo(point)-.03});
 }
 const bounds=new T.Box3().setFromObject(scene);
 for(let x=0;x<5;x++)for(let z=0;z<5;z++){
  const start=new T.Vector3(T.MathUtils.lerp(bounds.min.x,bounds.max.x,(x+.5)/5),bounds.max.y+2,T.MathUtils.lerp(bounds.min.z,bounds.max.z,(z+.5)/5));rays.push({ray:new T.Ray(start,new T.Vector3(0,-1,0)),far:bounds.max.y-bounds.min.y+4});
 }
 rays.push({ray:new T.Ray(new T.Vector3(0,bounds.max.y+5,0),new T.Vector3(0,1,0)),far:20});
 let blocked=0,clear=0,cuts=0;
 for(const [i,{ray,far}]of rays.entries())for(const mesh of meshes){
  parity(mesh,ray,far,`${path}, authored segment ${i}`)?blocked++:clear++;
  if(cuts<12){const hit=new T.Raycaster(ray.origin,ray.direction,0,far).intersectObject(mesh,false)[0];if(hit){parity(mesh,ray,Math.max(0,hit.distance-1e-4),`${path}, endpoint before surface`);parity(mesh,ray,hit.distance+1e-4,`${path}, endpoint beyond surface`);cuts++;}}
 }
 assert.ok(blocked>0,'must exercise actual authored obstructions');assert.ok(clear>0,'must exercise open sightlines');assert.ok(cuts>0,'must exercise distances on either side of actual surfaces');
 console.info(`authored occlusion ${path}: ${meshes.length} real meshes, ${blocked} blocked / ${clear} clear, ${cuts*2} surface endpoint checks`);
 scene.traverse(n=>{n.geometry?.dispose();for(const m of Array.isArray(n.material)?n.material:n.material?[n.material]:[])m.dispose();});
});

// Independent oracle: original Three performs every intersection and sorting.
// Filter only the public terrain contract, using geometric face normals in world space.
function surfaceOracle(mesh,ray,far,{minNormalY=.55,accept=null}={}){
 for(const h of new T.Raycaster(ray.origin,ray.direction,0,far).intersectObject(mesh,false)){
  const material=Array.isArray(mesh.material)?mesh.material[h.face.materialIndex]:mesh.material;if(!material?.visible)continue;
  const matrix=mesh.matrixWorld.clone();if(h.instanceId!==undefined){const instance=new T.Matrix4();mesh.getMatrixAt(h.instanceId,instance);matrix.multiply(instance);}
  const normal=h.face.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(matrix));
  if(normal.y<minNormalY||(accept&&!accept(h.point,normal)))continue;
  return{point:h.point.clone(),normal,distance:h.distance};
 }
 return null;
}
function surfaceParity(mesh,ray,far,options,label){
 const expected=surfaceOracle(mesh,ray,far,options),actual=nearestSurface(mesh,ray,far,options);
 if(!expected){assert.equal(actual,null,`${label}: no permitted terrain`);return false;}
 assert.ok(actual,`${label}: missing terrain at ${expected.point.toArray()}`);
 const epsilon=1e-7*Math.max(1,expected.distance);
 assert.ok(actual.point.distanceTo(expected.point)<epsilon,`${label}: world point ${actual.point.toArray()} != ${expected.point.toArray()}`);
 assert.ok(Math.abs(actual.distance-expected.distance)<epsilon,`${label}: distance ${actual.distance} != ${expected.distance}`);
 assert.ok(actual.normal.distanceTo(expected.normal)<1e-7,`${label}: world normal ${actual.normal.toArray()} != ${expected.normal.toArray()}`);
 return true;
}
function layeredTerrain(){
 const positions=[],geometry=new T.BufferGeometry(),materials=[];
 // Intentionally store the lower floor first: nearest cannot mean first triangle.
 for(const [height,tilt]of [[0,-Math.PI/2],[4,-Math.PI/6],[2,-Math.PI/2],[6,Math.PI/2]]){
  const plane=new T.PlaneGeometry(12,12).toNonIndexed().rotateX(tilt).translate(0,height,0),data=plane.attributes.position.array,start=positions.length/3;
  positions.push(...data);geometry.addGroup(start,data.length/3,materials.length);materials.push(new T.MeshBasicMaterial({side:T.DoubleSide}));plane.dispose();
 }
 geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));return new T.Mesh(geometry,materials);
}

test('nearest terrain skips a ceiling, steep face and rejected upper platform, respecting groups, sides and DrawRange',()=>{
 const mesh=layeredTerrain();mesh.updateMatrixWorld(true);const ray=new T.Ray(new T.Vector3(0,10,0),new T.Vector3(0,-1,0));
 for(const side of[T.FrontSide,T.BackSide,T.DoubleSide]){
  for(const material of mesh.material)material.side=side;
  for(const options of[{}, {minNormalY:.4}, {minNormalY:-1}, {accept:(p,n)=>p.y<1&&n.y>.9}])surfaceParity(mesh,ray,20,options,`layered side ${side}`);
 }
 for(const material of mesh.material)material.side=T.DoubleSide;
 assert.equal(nearestSurface(mesh,ray,20).point.y,2);assert.equal(nearestSurface(mesh,ray,20,{accept:p=>p.y<1}).point.y,0);
 surfaceParity(mesh,ray,7.99999,{},'segment ends before upper floor');surfaceParity(mesh,ray,8.00001,{},'segment ends beyond upper floor');
 mesh.material[2].visible=false;surfaceParity(mesh,ray,20,{},'hidden upper material');assert.equal(nearestSurface(mesh,ray,20).point.y,0);
 mesh.geometry.setDrawRange(12,6);surfaceParity(mesh,ray,20,{},'only hidden material in DrawRange');mesh.material[2].visible=true;surfaceParity(mesh,ray,20,{},'visible upper DrawRange');
});

test('nearest terrain returns inverse-transpose world normals under nested nonuniform scale and rotation',()=>{
 const parent=new T.Group(),mesh=layeredTerrain();parent.position.set(5,-3,7);parent.rotation.set(.12,.47,-.21);parent.scale.set(1.8,.45,2.6);mesh.rotation.set(-.27,.31,.19);mesh.scale.set(.7,2.1,1.3);parent.add(mesh);parent.updateMatrixWorld(true);
 const center=mesh.localToWorld(new T.Vector3(0,2,0)),origin=center.clone().add(new T.Vector3(.13,25,.19)),ray=new T.Ray(origin,center.clone().sub(origin).normalize());
 for(const options of[{}, {minNormalY:.8}, {minNormalY:-1}, {accept:p=>p.y<center.y-.1}])surfaceParity(mesh,ray,80,options,'nested world-normal filter');
 const actual=surfaceOracle(mesh,ray,80,{});assert.ok(actual,'test must exercise a nontrivial eligible tilted surface');assert.ok(actual.normal.distanceTo(new T.Vector3(0,1,0))>.01);
 surfaceParity(mesh,ray,actual.distance-1e-5,{},'transformed endpoint before');surfaceParity(mesh,ray,actual.distance+1e-5,{},'transformed endpoint beyond');
});

for(const [path,transformed]of [['momo/viridis',false],['pip/hibern',true],['rangers/viridis',true]])test(`nearest real ${path} terrain point, distance and normal match Three${transformed?' under nonuniform world transform':''}`,async()=>{
 const bytes=await readFile(new URL(`${path}.glb`,root)),layout=JSON.parse(await readFile(new URL(`${path}.layout.json`,root),'utf8'));
 const {scene}=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
 if(transformed){scene.position.set(3,-1,-4);scene.rotation.set(.17,.39,-.11);scene.scale.set(.65,1.7,1.25);}scene.updateMatrixWorld(true);
 const meshes=[];scene.traverseVisible(n=>{if(n.isMesh)meshes.push(n);});const bounds=new T.Box3().setFromObject(scene),rays=[];
 for(const stop of layout.nodePositions)for(const [dx,dz]of [[0,0],[.37,.23],[-.31,-.29]]){
  const point=new T.Vector3().fromArray(stop).add(new T.Vector3(dx,0,dz)).applyMatrix4(scene.matrixWorld),origin=new T.Vector3(point.x,bounds.max.y+3,point.z);rays.push(new T.Ray(origin,new T.Vector3(0,-1,0)));
 }
 for(let x=0;x<5;x++)for(let z=0;z<5;z++)rays.push(new T.Ray(new T.Vector3(T.MathUtils.lerp(bounds.min.x,bounds.max.x,(x+.43)/5),bounds.max.y+3,T.MathUtils.lerp(bounds.min.z,bounds.max.z,(z+.37)/5)),new T.Vector3(0,-1,0)));
 const far=bounds.max.y-bounds.min.y+6;let surfaces=0,absent=0,cutoffs=0;
 for(const [i,ray]of rays.entries())for(const mesh of meshes){
  const options=i%3===0?{accept:p=>p.y<bounds.max.y-1}:{};
  surfaceParity(mesh,ray,far,options,`${path} ground segment ${i}`)?surfaces++:absent++;
  if(cutoffs<8){const h=surfaceOracle(mesh,ray,far,options);if(h){surfaceParity(mesh,ray,h.distance-1e-4,options,`${path} before ground`);surfaceParity(mesh,ray,h.distance+1e-4,options,`${path} beyond ground`);cutoffs++;}}
 }
 assert.ok(surfaces>0,'must exercise real terrain');assert.ok(absent>0,'must exercise missing/non-upward terrain');assert.equal(cutoffs,8);
 console.info(`nearest authored ${path}: ${surfaces} eligible / ${absent} absent, ${cutoffs*2} endpoint checks, transformed=${transformed}`);
});
