import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';

const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(id,c,next){return id==='three'?{url:three,shortCircuit:true}:next(id,c);}});
const T=await import(three);
const {ChannelLibrary}=await import('../../../tools/games-assets/fernworld/runtime/channel-library.js');
const {bakeCrowd}=await import('../../../tools/games-assets/fernworld/runtime/baked-crowd.js');
const {GameCrowd,poseBounds}=await import('../../../tools/js/games/crowd-motion.js');
const {CrowdInk}=await import('../../../tools/js/games/crowd-ink.js');
const {sharedPose,createShading}=await import('../../../tools/js/games/cel-shading.js');
const {shortEdges}=await import('../../../tools/js/games/skin-detail.js');
const {copySurface}=await import('../../../tools/js/games/still-surface.js');
const {EdgePass}=await import('../../../tools/js/games/edge-pass.js');
const {prepareShadows}=await import('../../../tools/js/games/momo-shadow.js');
const {ActorGroup,effectRanges}=await import('../../../tools/js/games/three-kit.js');
const {createEffectInstances,createEffectPool}=await import('../../../tools/games-assets/fernworld/effects.js');
hook.deregister();

async function asset(t,id,lod) {
  // Only geometry, weights and transforms are exercised in Node. Do not
  // ask for a DOM image decoder for the embedded albedo textures.
  const fetch=globalThis.fetch,load=T.TextureLoader.prototype.load;
  const previousSelf=globalThis.self;
  globalThis.self=globalThis;
  T.TextureLoader.prototype.load=(_url,done)=>done(new T.Texture());
  t.after(()=>{
    T.TextureLoader.prototype.load=load;
    if(previousSelf===undefined)delete globalThis.self;
    else globalThis.self=previousSelf;
  });
  globalThis.fetch=async url=>new Response(await readFile(new URL(url)));
  const library=new ChannelLibrary();
  t.after(()=>{globalThis.fetch=fetch;library.dispose();});
  const actor=await library.create(id,lod);
  t.after(()=>actor.release());
  return actor;
}

test('the compact palette still places real Mossel vertices inside every sampled pose bound',async t=>{
  const actor=await asset(t,'MOSSEL','far');
  const atlas=bakeCrowd(actor,{fps:24,clipNames:['Idle','Locomotion']});
  const crowd=new GameCrowd(atlas,20);
  t.after(()=>{crowd.dispose();atlas.dispose();});
  const balls=poseBounds(atlas);
  const x=new T.Vector3(),posed=new T.Vector3(),p=new T.Vector3(),m=new T.Matrix4();
  const part=atlas.parts[0],mesh=crowd.parts[0];
  const {position,skinWeight,skinIndex,fwPatch}=mesh.geometry.attributes;
  assert.ok(fwPatch);
  const shader={...T.ShaderLib.standard,uniforms:{}};
  [].concat(mesh.material)[0].onBeforeCompile(shader);
  const tex=shader.uniforms.fwPalette.value.image;
  for(let f=0;f<atlas.frames;f+=3) {
    for(let i=0;i<position.count;i+=5) {
      x.fromBufferAttribute(position,i);posed.set(0,0,0);
      for(let j=0;j<4;j++) {
        const w=skinWeight.getComponent(i,j);
        if(!w)continue;
        m.fromArray(part.data,16*(f*part.bones+skinIndex.getComponent(i,j)));
        posed.addScaledVector(p.copy(x).applyMatrix4(m),w);
      }
      const offset=4*(tex.width*f+fwPatch.getX(i)*3);
      for(let c=0;c<3;c++) {
        const k=offset+4*c;
        p.setComponent(c,x.x*tex.data[k]+x.y*tex.data[k+1]+x.z*tex.data[k+2]+tex.data[k+3]);
      }
      assert.ok(posed.distanceTo(p)<1e-5);
      assert.ok(balls[f].containsPoint(p));
    }
  }
  const sourceShader=mesh.material;
  const ink=new CrowdInk(true);
  ink.paint(crowd);
  assert.notEqual(mesh.material,sourceShader);
  assert.equal(mesh.material.uniforms.fwPalette.value,crowd.palettes[0]);
  assert.match(mesh.material.vertexShader,/fwMotion/);
  assert.match(mesh.material.fragmentShader,/gl_FrontFacing/);
  assert.equal(mesh.material.side,sourceShader.side);
  assert.equal(mesh.material.defines.GARDEN,1);
  crowd.setCount(3);crowd.flush();
  assert.deepEqual(crowd.motion.updateRanges,[{start:0,count:9}]);
  assert.deepEqual(mesh.instanceMatrix.updateRanges,[{start:0,count:48}]);
});

test('outline and shadow ranges on Glimmo never trim the colour mesh or its template',async t=>{
  const actor=await asset(t,'GLIMMO','hero');
  const shading=createShading('c',{compactContours:true});
  t.after(()=>{shading.release(actor.scene);shading.dispose();});
  const meshes=[];
  actor.scene.traverse(o=>{if(o.isSkinnedMesh){meshes.push(o);o.castShadow=true;}});
  const main=meshes.sort((a,b)=>b.geometry.index.count-a.geometry.index.count)[0];
  const full=main.geometry,indices=full.index.array.slice();
  shading.apply(actor.scene,{outline:'skinned',all:true});
  const hull=main.userData.hull,shape=hull.geometry;
  const contour=shape.userData.contour;
  assert.ok(contour?.far>0&&contour.far<indices.length);
  const camera=new T.PerspectiveCamera(36,1,.1,1000);
  const renderer={domElement:{height:720}};
  actor.scene.updateMatrixWorld(true);
  for(const [z,far] of [[1000,true],[.1,false],[1000,true]]) {
    camera.position.setFromMatrixPosition(main.matrixWorld);camera.position.z+=z;
    hull.onBeforeRender(renderer,actor.scene,camera);
    assert.deepEqual(shape.drawRange,far?{start:indices.length,count:contour.far}:{start:0,count:indices.length});
  }
  const restore=prepareShadows(actor);
  assert.notEqual(main.geometry,full);
  assert.equal(main.geometry.attributes.skinWeight,full.attributes.skinWeight);
  main.onBeforeShadow();
  assert.equal(main.geometry.drawRange.start,indices.length);
  assert.ok(main.geometry.drawRange.count<indices.length);
  main.onAfterShadow();
  assert.deepEqual(main.geometry.drawRange,{start:0,count:indices.length});
  restore();
  assert.equal(main.geometry,full);
  assert.deepEqual(full.index.array,indices);
});

test('one skin transform drives position and normals even on sparsely weighted vertices',()=>{
  const b=new T.Matrix4().makeRotationZ(.3).setPosition(3,4,-1);
  const inverse=b.clone().invert();
  const point=new T.Vector4(.3,.4,.7,1);
  const normal=new T.Vector4(0,1,0,0);
  const poses=[.1,.2,-.4,.15].map(k=>new T.Matrix4().makeRotationX(k).setPosition(0,2*k,3*k));
  for (const w of [[1,0,0,0],[.4,0,.6,0],[0,.8,0,.2],[.12,.15,.22,.51]]) {
    const weighted=new T.Matrix4().multiplyScalar(0);
    for(let i=0;i<4;i++)if(w[i]!==0)for(let k=0;k<16;k++)weighted.elements[k]+=poses[i].elements[k]*w[i];
    weighted.premultiply(inverse).multiply(b);
    for(const input of [point,normal]) {
      const expected=new T.Vector4(0,0,0,0),v=input.clone().applyMatrix4(b);
      for(let j=0;j<w.length;j++)expected.addScaledVector(v.clone().applyMatrix4(poses[j]),w[j]);
      expected.applyMatrix4(inverse);
      assert.ok(input.clone().applyMatrix4(weighted).sub(expected).length()<1e-12);
    }
  }
  for(const name of ['basic','standard','physical']) {
    const src=sharedPose(T.ShaderLib[name].vertexShader);
    assert.equal((src.match(/mat4 skinMatrix\s*=/g)??[]).length,1);
    for (const joint of 'yzw')assert.ok(src.includes('if(skinWeight.'+joint+'!=0.)'));
  }
  assert.equal(sharedPose('custom process'),'custom process');
});

test('formation light preserves alpha cutouts, eyes and team tints',()=>{
  const paint=new CrowdInk(),m=new T.MeshStandardMaterial({map:new T.Texture(),vertexColors:true});
  m.userData.extraCompile=shader=>{shader.uniforms.motion={value:7};};
  const cutout=m.clone();cutout.userData.extraCompile=m.userData.extraCompile;cutout.alphaTest=.5;
  assert.equal(paint.brush(cutout,true),cutout);
  const colour=paint.brush(m,true);
  assert.equal(colour.uniforms.albedo.value,m.map);
  assert.equal(colour.uniforms.motion.value,7);
  assert.equal(colour.defines.CLOTH,1);
  assert.match(colour.vertexShader,/instanceColor/);
  colour.dispose();cutout.dispose();m.map.dispose();
});

test('protection never drives the hit pose, relief preserves the skinned outline and the shadow',async()=>{
  const {impactPose,guardRadius,heroDepth}=await import('../../../tools/js/games/momo-motion.js');
  for(const iframes of [.31,.59,1,6]){
    assert.equal(impactPose({iframes,hurtFlash:0}),0);
    assert.ok(guardRadius(iframes)>=.8&&guardRadius(iframes)<=1.15);
  }
  assert.equal(impactPose({iframes:.45,hurtFlash:1}),1);
  assert.equal(impactPose({hurtFlash:.25}),0);
  const scene=new T.Group();
  const mat=new T.MeshStandardMaterial(),depth=new T.MeshDepthMaterial();
  const mesh=new T.Mesh(new T.BoxGeometry(),mat);mesh.customDepthMaterial=depth;scene.add(mesh);
  const calls=[];
  mat.onBeforeCompile=s=>{calls.push(s);s.vertexShader=sharedPose(s.vertexShader);};
  heroDepth(scene);heroDepth(scene);
  const out={vertexShader:T.ShaderLib.standard.vertexShader};
  mat.onBeforeCompile(out);
  assert.equal(calls.length,1);
  assert.match(out.vertexShader,/mat4 skinMatrix/);
  assert.equal((out.vertexShader.match(/gl_Position.z\+=/g)??[]).length,1);
  assert.equal(depth.onBeforeCompile,T.Material.prototype.onBeforeCompile);
  mesh.geometry.dispose();mat.dispose();depth.dispose();
});

test('small on-screen Glimmo, shadow, close-up and release use independent ranges of the live rig',async t=>{
  const actor=await asset(t,'GLIMMO','hero');
  let main;
  actor.scene.traverse(o=>{if(o.isSkinnedMesh){main=o;o.castShadow=true;}});
  actor.scene.updateMatrixWorld(true);
  const original=main.geometry, triangle=original.index.array.slice();
  const restore=prepareShadows(actor,{cells:64});
  const g=main.geometry;
  assert.notEqual(g,original);
  for(const key of ['position','skinIndex','skinWeight','uv','normal'])assert.equal(g.attributes[key],original.attributes[key]);
  const camera=new T.PerspectiveCamera(36,1,.1,2024);
  const centre=new T.Vector3().setFromMatrixPosition(main.matrixWorld);
  const draw=z=>{
    camera.position.copy(centre);camera.position.z+=z;
    camera.lookAt(centre);camera.updateMatrixWorld(true);
    main.onBeforeRender({domElement:{height:720}},actor.scene,camera);
    return {...g.drawRange};
  };
  const far=draw(1000);
  assert.ok(far.count>0 && far.count<triangle.length*.7);
  assert.ok(far.start>triangle.length);
  main.onBeforeShadow();
  assert.equal(g.drawRange.start,triangle.length);
  assert.equal(g.drawRange.start+g.drawRange.count,far.start);
  main.onAfterShadow();
  assert.deepEqual(draw(.2),{start:0,count:triangle.length});
  assert.deepEqual(draw(1000),far);
  for(const v of g.index.array)assert.ok(v<g.attributes.position.count);
  restore();
  assert.equal(original,main.geometry);
  assert.deepEqual(original.index.array,triangle);
});

test('folded seams, opposite joints and colour boundaries cannot merge',()=>{
  const geometry=new T.BufferGeometry();
  // No edge reaches another via an unrelated triangle. All candidate
  // ends sit inside one small cell, but each pair has a reason to stay.
  const positions=[],colors=[],joints=[],weights=[],normal=[],indices=[];
  function corner(x,y,c=0,id=0) {
    positions.push(x,y,0);colors.push(1,c,0);joints.push(id,0,0,0);
    weights.push(1,0,0,0);normal.push(0,0,1);indices.push(indices.length);
  }
  corner(0,0);corner(.001,0,1);corner(0,.8);
  corner(.1,.1);corner(.101,.1,0,1);corner(.9,.2);
  corner(.3,0);corner(.301,0);corner(.3,.54);
  corner(.3,0,1);corner(.301,0,1);corner(.7,.47,1);
  for(const [name,data,size] of [['position',positions,3],['normal',normal,3],['color',colors,3],
    ['skinIndex',joints,4],['skinWeight',weights,4]])geometry.setAttribute(name,new T.Float32BufferAttribute(data,size));
  geometry.setIndex(indices);
  assert.deepEqual(Array.from(shortEdges(geometry,10)),indices);
  geometry.dispose();
});

test('the hero marker follows the camera and leaves the shadow and translucent accents alone',async()=>{
  const {heroDepth}=await import('../../../tools/js/games/momo-motion.js');
  const root=new T.Group(),pass=new EdgePass({hero:true});
  const a=new T.MeshStandardMaterial(),glass=new T.MeshStandardMaterial({transparent:true});
  const geo=new T.BoxGeometry();
  root.add(new T.Mesh(geo,a),new T.Mesh(geo,glass));
  heroDepth(root,true);
  for(const m of [a,glass]){
    const shader={...T.ShaderLib.standard};
    m.onBeforeCompile(shader);
    assert.equal(shader.fragmentShader.includes('gl_FragColor.a=0.'),m===a);
  }
  const camera=new T.PerspectiveCamera(38,1.3,.1,120);
  camera.position.set(1,5,8);camera.lookAt(2,0,-1);camera.updateMatrixWorld(true);
  pass.track(new T.Vector3(2,0,-1),camera);
  assert.ok(Math.abs(pass.focus.x-.5)<1e-6&&Math.abs(pass.focus.y-.5)<1e-6);
  assert.ok(pass.focus.z>0&&pass.focus.w>pass.focus.z);
  a.dispose();glass.dispose();geo.dispose();pass.dispose();
});

test('the fast copy requires compatible attachments and returns the read binding even after an error',()=>{
  const surface=()=>({width:840,height:410,samples:0,depthTexture:{type:1,format:2},__webglFramebuffer:{}});
  const source=surface(),dest=surface(),bound=[];
  const gl={COLOR_BUFFER_BIT:2,DEPTH_BUFFER_BIT:4,READ_FRAMEBUFFER:5,NEAREST:6,
    bindFramebuffer(t,name){assert.equal(t,5);bound.push(name);},
    blitFramebuffer(...args){assert.deepEqual(args,[0,0,840,410,0,0,840,410,6,6]);},
  };
  const renderer={getRenderTarget:()=>dest,getContext:()=>gl,getScissorTest:()=>false,properties:{get:t=>t}};
  for(const bad of [{samples:4},{height:1},{depthTexture:null},{__webglFramebuffer:null}])
    assert.equal(copySurface(renderer,{...source,...bad},dest),false);
  assert.equal(bound.length,0);
  assert.equal(copySurface(renderer,source,dest),true);
  assert.deepEqual(bound,[source.__webglFramebuffer,dest.__webglFramebuffer]);
  gl.blitFramebuffer=()=>{throw Error('interrupted');};
  assert.throws(()=>copySurface(renderer,source,dest),/interrupted/);
  assert.equal(bound.at(-1),dest.__webglFramebuffer);
});

test('the compact poses retain the authored position, normal, UV seam and motion of a Spraycount',async t=>{
  const actor=await asset(t,'SPRAYCOUNT','far');
  const atlas=bakeCrowd(actor,{fps:24,clipNames:['Idle','Locomotion','Hit_Recover']});
  const crowd=new GameCrowd(atlas,20);
  t.after(()=>{crowd.dispose();atlas.dispose();});
  const part=atlas.parts[0],mesh=crowd.parts[0];
  const {position,normal,fwPatch,skinWeight,skinIndex,uv}=mesh.geometry.attributes;
  assert.ok(fwPatch);
  assert.equal(part.source.geometry.attributes.fwPatch,undefined);
  assert.deepEqual(uv.array,part.source.geometry.attributes.uv.array);
  const ink=new CrowdInk(true);
  ink.paint(crowd);
  const {data,width}=mesh.material.uniforms.fwPalette.value.image;
  assert.ok(data.byteLength<=40000*12*4);
  const m=new T.Matrix4(),r=new T.Matrix3();
  const x=new T.Vector3(),n=new T.Vector3(),px=new T.Vector3(),pn=new T.Vector3(),p=new T.Vector3();
  for(let f=0;f<atlas.frames;f+=7){
    for(let i=0;i<position.count;i+=3){
      x.fromBufferAttribute(position,i);n.fromBufferAttribute(normal,i);
      px.set(0,0,0);pn.set(0,0,0);
      for(let j=0;j<4;j++){
        const w=skinWeight.getComponent(i,j);
        if(!w)continue;
        m.fromArray(part.data,16*(f*part.bones+skinIndex.getComponent(i,j)));
        px.addScaledVector(p.copy(x).applyMatrix4(m),w);
        pn.addScaledVector(p.copy(n).applyMatrix3(r.setFromMatrix4(m)),w);
      }
      const at=4*(width*f+fwPatch.getX(i)*3);
      m.set(...data.subarray(at,at+12),0,0,0,1);
      assert.ok(p.copy(x).applyMatrix4(m).distanceTo(px)<1e-5);
      assert.ok(p.copy(n).applyMatrix3(r.setFromMatrix4(m)).distanceTo(pn)<1e-5);
    }
  }
});

test('inactive forms wake with their current parent transform and bones',()=>{
  const scene=new T.Scene(),group=new ActorGroup(),bone=new T.Bone();
  scene.matrixAutoUpdate=false;
  scene.add(group);group.add(bone);
  bone.position.y=3;
  group.position.x=2;
  scene.updateMatrixWorld();
  assert.equal(bone.matrixWorld.elements[12],2);
  group.visible=false;
  bone.position.y=4;
  group.position.x=7;
  scene.updateMatrixWorld();
  assert.equal(bone.matrixWorld.elements[12],2);
  group.visible=true;
  scene.updateMatrixWorld();
  assert.deepEqual(bone.matrixWorld.elements.slice(12,15),[7,4,0]);
});

test('both effect pools upload only the live particles after an empty frame',t=>{
  for(const manual of [true,false]){
    const scene=new T.Scene();
    const pool=(manual?createEffectInstances:createEffectPool)(T,scene,{capacity:128});
    const sync=effectRanges(pool,!manual);
    t.after(()=>pool.dispose());
    sync();
    assert.equal(pool.root.visible,false);
    if(manual){
      pool.begin();pool.add('spark_chain',new T.Matrix4(),1);pool.flush();
    }else{
      pool.emit('spark_chain',new T.Vector3(),new T.Vector3(0,0,1),1);
      pool.update(1/60);
    }
    sync();
    assert.equal(pool.root.visible,true);
    const active=pool.root.children.filter(m=>m.visible);
    assert.ok(active.length);
    for(const mesh of active){
      const params=mesh.geometry.attributes;
      const touched=[params.aOpacity,params.aShell,mesh.instanceMatrix];
      if(!manual)touched.push(mesh.instanceColor);
      for(const attr of touched){
        assert.deepEqual(attr.updateRanges,[{start:0,count:mesh.count*attr.itemSize}]);
        assert.ok(attr.version>0);
      }
    }
    pool.clear();sync();
    assert.equal(pool.root.visible,false);
  }
});
