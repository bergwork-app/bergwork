import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tanks } from '../../../tools/js/games/tanks.js';

const three = new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(id,c,next){return id==='three'?{url:three,shortCircuit:true}:next(id,c);}});
const T=await import(three);
const {CrowdInk}=await import('../../../tools/js/games/crowd-ink.js');
const {BounceArt,ToyInstances}=await import('../../../tools/js/games/tanks-art.js');
const {paintToy}=await import('../../../tools/js/games/tanks-paint.js');
const {applyIbl}=await import('../../../tools/js/games/three-kit.js');
const {createShading}=await import('../../../tools/js/games/cel-shading.js');
hook.deregister();

test('the five painted pieces of Hazel share one surface and one outline, including recoil and turning wheels',async t=>{
  // The actual compressed toy and its authored animation tracks.
  const fetch=globalThis.fetch;
  globalThis.fetch=async url=>new Response(await readFile(new URL(url)));
  t.after(()=>{globalThis.fetch=fetch;});
  const art=new BounceArt(),s=tanks.create(0),p=s.player;
  const shading=createShading(),env={userData:{shading}};
  await art.prepare(s);
  const a=art.actor(p,new T.Scene());
  a.paint=paintToy(a);
  assert.ok(a.paint);
  applyIbl(a.paint.root,env,.7);
  shading.apply(a.paint.root,{outline:'skinned',all:true});
  const parts=[];
  a.model.traverse(o=>{if(o.isMesh)parts.push(o);});
  assert.equal(parts.length,5);
  const live=[];
  a.root.traverseVisible(o=>{if(o.isMesh)live.push(o);});
  assert.equal(live.length,2);
  const shader={...T.ShaderLib.standard,uniforms:{}};
  const paint=live[0];
  paint.material.onBeforeCompile(shader);
  assert.match(shader.vertexShader,/fwPose\[int\(fwPart\)\]/);
  const ink={...T.ShaderLib.basic,uniforms:{}};
  live[1].material.onBeforeCompile(ink);
  assert.match(ink.vertexShader,/fwNormal\[int\(fwPart\)\]\*smoothN/);
  const matrix=shader.uniforms.fwPose.value;
  assert.equal(matrix,ink.uniforms.fwPose.value);
  const attributes=paint.geometry.attributes;
  for(let i=0;i<4;i++) {
    s.t=2+i*.05;
    p.shotAt=2;p.aim=-1+i*.7;p.ang=i*.31;p.visualTravel+=.4;
    a.pose(p,s);
    let at=0;
    for(const [j,mesh] of parts.entries()) {
      assert.equal(attributes.fwPart.getX(at),j);
      const actual=new T.Vector3().fromBufferAttribute(attributes.position,at).applyMatrix4(matrix[j]).applyMatrix4(a.root.matrixWorld);
      const expected=new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,0).applyMatrix4(mesh.matrixWorld);
      assert.ok(actual.distanceTo(expected)<1e-5,mesh.name);
      at+=mesh.geometry.attributes.position.count;
    }
  }
  shading.release(a.root);shading.dispose();art.dispose();
});

test('ghost parts blend back to front for either camera while keeping the authored alpha',async t=>{
  const fetch=globalThis.fetch;
  globalThis.fetch=async url=>new Response(await readFile(new URL(url)));
  t.after(()=>{globalThis.fetch=fetch;});
  const art=new BounceArt(),s=tanks.create(42);
  await art.prepare(s);
  const p=s.tanks.find(tk=>tk.def?.ghost);
  const a=art.actor(p,new T.Scene());
  a.paint=paintToy(a);
  assert.ok(a.paint?.sort);
  const mesh=a.paint.root.children[0];
  const parts=[];
  a.model.traverse(o=>{if(o.isMesh)parts.push(o);});
  assert.equal(parts.length,5);
  assert.equal(mesh.material.transparent,true);
  assert.equal(mesh.material.depthWrite,false);
  const original=mesh.material;
  a.paint.finish(new CrowdInk());
  assert.equal(mesh.material.defines.LACQUER,1);
  assert.equal(mesh.material.uniforms.glow.value,original.emissive);
  assert.equal(mesh.material.depthWrite,false);
  assert.equal(mesh.material.transparent,true);
  const camera=new T.PerspectiveCamera(28,1,.1,100);
  for(let i=0;i<5;i++){
    s.t=i+.1;
    p.aim=i*1.6;
    a.pose(p,s);
    camera.position.set(i%2?-20:0,26,i%2?0:20);
    camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
    a.paint.sort(camera);
    assert.equal(original.opacity,s.ghostVisible(p)?.85:.085);
    assert.equal(mesh.material.uniforms.finishAlpha.value,original.opacity);
    const index=mesh.geometry.index;
    const depth=parts.map(o=>o.geometry.boundingSphere.center.clone().applyMatrix4(o.matrixWorld).project(camera).z);
    const far=[0,1,2,3,4].sort((a,b)=>depth[b]-depth[a]||parts[a].id-parts[b].id);
    let at=0;
    for(const k of far) {
      const part=parts[k];
      const offset=parts.slice(0,k).reduce((sum,m)=>sum+m.geometry.attributes.position.count,0);
      for(const src of part.geometry.index.array)assert.equal(index.array[at++],offset+src);
    }
    assert.equal(at,index.count);
    const version=index.version;
    a.paint.sort(camera);
    assert.equal(index.version,version);
  }
  art.dispose();
});

test('the five immutable slats in a destructible crate share one instance with identical vertex positions',async t=>{
  const fetch=globalThis.fetch;
  globalThis.fetch=async url=>new Response(await readFile(new URL(url)));
  t.after(()=>{globalThis.fetch=fetch;});
  const art=new BounceArt();
  t.after(()=>art.dispose());
  const template=await art.library.template('TIMBER_BREAK_WALL','lo');
  const batch=new ToyInstances(template,new T.Group(),4);
  t.after(()=>batch.dispose());
  assert.equal(batch.parts.length,1);
  const m=new T.Matrix4().makeRotationY(.044).scale(new T.Vector3(.64,.43,3.7)).setPosition(.5,0,2.5);
  batch.begin();batch.add(m);batch.end();
  const mesh=batch.parts[0].mesh,instance=new T.Matrix4();
  mesh.getMatrixAt(0,instance);
  template.scene.updateMatrixWorld(true);
  let count=0,n=0;
  template.scene.traverse(part=>{
    if(!part.isMesh)return;
    n++;
    const source=part.geometry.attributes.position;
    for(let i=0;i<source.count;i++) {
      const expected=new T.Vector3().fromBufferAttribute(source,i).applyMatrix4(part.matrixWorld).applyMatrix4(m);
      const actual=new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,count++).applyMatrix4(instance);
      assert.ok(actual.distanceTo(expected)<1e-5);
    }
  });
  assert.equal(n,5);
  assert.equal(count,mesh.geometry.attributes.position.count);
  batch.begin();batch.end();
  assert.equal(mesh.visible,false);
});
