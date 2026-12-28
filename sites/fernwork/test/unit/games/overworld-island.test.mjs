import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
globalThis.fetch=async url=>({ok:true,json:async()=>JSON.parse(readFileSync(new URL(url)))});
const T=await import(threeURL),{island,BIOME_OF}=await import('../../../tools/js/games/world/island-terrain.js'),{createSea,SEA_Y}=await import('../../../tools/js/games/world/sea.js');hook.deregister();

/** A 24 x 20 m diorama slab, ground at 0.4 m, optionally with a harbour: a water strip that reaches the western edge. */
function fakeRegion({harbour=false}={}){
 const root=new T.Group(),colored=(g,r,gr,b)=>{const n=g.attributes.position.count,c=new Float32Array(n*3);for(let i=0;i<n;i++)c.set([r,gr,b],i*3);g.setAttribute('color',new T.BufferAttribute(c,3));return g;};
 const matte=new T.MeshStandardMaterial({vertexColors:true});matte.name='matte';
 const slab=(w,d,x,z)=>{const g=colored(new T.BoxGeometry(w,1.2,d),.3,.6,.2),m=new T.Mesh(g,matte);m.position.set(x,-.2,z);root.add(m);};
 if(harbour){slab(24,7,0,-6.5);slab(24,7,0,6.5);slab(16,6,4,0);
  const wm=new T.MeshStandardMaterial({vertexColors:true});wm.name='water';const wg=colored(new T.PlaneGeometry(8,6),.1,.4,.6);wg.rotateX(-Math.PI/2);const w=new T.Mesh(wg,wm);w.position.set(-8,SEA_Y,0);root.add(w);}
 else slab(24,20,0,0);
 root.updateMatrixWorld(true);
 return{root,unitScale:1,bounds:new T.Box3().setFromObject(root).translate(new T.Vector3(0,0,0)),cameraPosition:new T.Vector3(20,20,20),cameraTarget:new T.Vector3(0,0,0)};
}
const fakeSea=()=>{const log={painted:0,cleared:0,tile:null};return{log,paint(tile){log.painted++;log.tile=tile;},clear(){log.cleared++;}};};
const positions=world=>{const out=[];world.root.traverse(o=>{if(o.isMesh)out.push(o.geometry.attributes.position.array.slice());});return out;};

test('the island builds around an untouched region: rim height, terraces, shore texture, props out of the water, full release',async()=>{
 const world=fakeRegion(),before=positions(world),sea=fakeSea(),made=island(world,{biome:'meadow',sea});
 assert.equal(made.group.scale.x,1);
 await made.ready;
 assert(made.state.ready,'build completes');assert.equal(sea.log.painted,1);
 assert.deepEqual(positions(world),before,'the authored region is never modified');
 const terrain=made.group.children.find(n=>n.name==='IslandTerrain');assert(terrain&&terrain.geometry.index.count>3000);
 const pos=terrain.geometry.attributes.position;for(let i=0;i<pos.count;i++)assert(Number.isFinite(pos.getY(i)));
 // no hard seam: right outside the rim the land is at the rim's height (0.4), never a step against the region
 for(const [x,z] of [[12.9,0],[-12.9,4],[3,10.9],[-6,-10.9]]){const h=made.heightAt(x,z);assert(h>.25&&h<.55,`rim height at ${x},${z}: ${h}`);}
 // under the region nothing rises above its ground
 for(const [x,z] of [[0,0],[-5,3],[6,-4]])assert(made.heightAt(x,z)<SEA_Y,'terrain stays below the region ground under it');
 // plateaus further out are higher than the rim somewhere on the island, and the far sea floor is below the sea
 let max=0;for(let x=-40;x<40;x+=1)for(let z=-40;z<40;z+=1)max=Math.max(max,made.heightAt(x,z)??0);assert(max>1.5,`terraces rise (${max})`);
 assert(made.heightAt(-44,-40)===null||made.heightAt(-44,-40)<SEA_Y,'open water beyond the island');
 // shore texture: 0 on land, 255 far from land
 const tile=sea.log.tile;assert(tile.includes(0)&&tile.includes(255)&&tile.every(v=>v>=0&&v<=255));
 // props never stand in the water
 made.group.traverse(o=>{if(!o.isInstancedMesh)return;const m=new T.Matrix4(),p=new T.Vector3();for(let i=0;i<o.count;i++){o.getMatrixAt(i,m);p.setFromMatrixPosition(m);assert(p.y>SEA_Y-.05,`prop at ${p.y}`);}});
 const owned=new Set();made.group.traverse(n=>{if(n.name==='IslandTerrain')owned.add(n.geometry);if(n.material)owned.add(n.material);});
 const released=new Set();for(const r of owned)r.addEventListener('dispose',()=>released.add(r));
 made.release();assert.equal(made.group.parent,null);assert.equal(released.size,owned.size,'release frees the terrain geometry and every material (model geometry belongs to the shared cache)');assert.equal(sea.log.cleared,1,'release clears its shore tile');
});

test('a harbour on the region edge continues as a channel into the sea and every biome builds',async()=>{
 const world=fakeRegion({harbour:true}),made=island(world,{biome:'stone',harbour:true,sea:fakeSea()});await made.ready;
 assert(made.heightAt(-12.8,0)<SEA_Y-.3,`channel at the harbour mouth: ${made.heightAt(-12.8,0)}`);
 assert(made.heightAt(-12.8,9)>SEA_Y+.1,'banks beside the mouth stay dry');
 made.release();
 for(const biome of new Set(BIOME_OF)){const m=island(fakeRegion(),{biome,sea:fakeSea()});await m.ready;assert(m.state.ready,biome);m.release();}
});

test('the sea is one level and one shader for the plane and any region water that adopts it',()=>{
 const sea=createSea(),a=sea.material(),b=sea.material();
 assert.equal(sea.mesh.position.y,SEA_Y);assert(a.polygonOffset,'region water wins the depth tie against the plane');
 assert.equal(a.toneMapped,false);const shader={uniforms:{},vertexShader:'#include <common>\n#include <project_vertex>',fragmentShader:'#include <common>\n#include <opaque_fragment>'};
 a.onBeforeCompile(shader);assert.equal(shader.uniforms.uTime,sea.uniforms.uTime,'uniforms are shared');assert(/uShore/.test(shader.fragmentShader));
 sea.paint(new Uint8Array(16).fill(0),4,4,0,0,1);sea.update(3,new T.Vector3(10,0,5));assert.equal(sea.uniforms.uTime.value,3);assert.equal(sea.mesh.position.x,10);
 sea.dispose();assert(b);
});
