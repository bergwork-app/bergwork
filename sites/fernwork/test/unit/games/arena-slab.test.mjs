import test from 'node:test';import assert from 'node:assert/strict';import {registerHooks}from'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
const THREE=await import(threeURL),{slabGeometry,slabGround,slabRadius,islandLayout,SLAB_PAD,SLAB_PALETTE}=await import('../../../tools/js/games/world/arena-slab.js'),{SCENE_MODELS,tangent}=await import('../../../tools/js/games/world/arena-scenes.js');hook.deregister();

test('the slab rim is finite, closed, tapers to a tip and its triangles face outwards and upwards',()=>{
 for(let world=0;world<4;world++){
  const R=22,S=R+SLAB_PAD,g=slabGeometry(world,S,{seed:world+1}),P=g.attributes.position,N=g.attributes.normal,C=g.attributes.color;
  assert(P.array.every(Number.isFinite)&&N.array.every(Number.isFinite)&&C.array.every(Number.isFinite));
  g.computeBoundingBox();assert(g.boundingBox.min.y<-8,'a deep cliff, not a plate');assert(g.boundingBox.max.y>.05&&g.boundingBox.max.y<.2,'a lip that rises only slightly above the ground');
  let up=0,out=0,down=0,sides=0;
  for(let i=0;i<g.index.count;i+=3){const a=g.index.getX(i),b=g.index.getX(i+1),c=g.index.getX(i+2),ab=new THREE.Vector3(P.getX(b)-P.getX(a),P.getY(b)-P.getY(a),P.getZ(b)-P.getZ(a)),ac=new THREE.Vector3(P.getX(c)-P.getX(a),P.getY(c)-P.getY(a),P.getZ(c)-P.getZ(a)),n=ab.cross(ac);if(n.lengthSq()<1e-12)continue;n.normalize();const mx=(P.getX(a)+P.getX(b)+P.getX(c))/3,mz=(P.getZ(a)+P.getZ(b)+P.getZ(c))/3,radial=Math.hypot(mx,mz)||1;
   if(n.y>.5)up++;else if(n.y<-.5)down++;else{sides++;if(n.x*mx/radial+n.z*mz/radial>0)out++;}}
  assert(up>100&&sides>100);assert(sides-out<=2,'every steep triangle faces away from the axis (a rare sliver at the tip excepted)');assert(down>0&&down<up*3,'only the tapering underside faces down');
  g.dispose();
 }
});

test('the playfield disc covers the plaza and field up to the lip with up-facing triangles and world-scale uvs',()=>{
 const S=33,g=slabGround(S,{seed:1}),P=g.attributes.position,UV=g.attributes.uv;
 for(let i=0;i<g.index.count;i+=3){const a=g.index.getX(i),b=g.index.getX(i+1),c=g.index.getX(i+2),area=(P.getX(b)-P.getX(a))*(P.getZ(c)-P.getZ(a))-(P.getZ(b)-P.getZ(a))*(P.getX(c)-P.getX(a));assert(area<=1e-9,'counter-clockwise from above means negative z-cross here: up-facing');}
 for(let j=0;j<P.count;j+=97){assert(Math.abs(UV.getX(j)-(P.getX(j)/160+.5))<1e-6);assert(Math.hypot(P.getX(j),P.getZ(j))<=slabRadius(Math.atan2(P.getZ(j),P.getX(j)),S,1)-1.39||j<128);}
 let far=0;for(let j=0;j<P.count;j++)far=Math.max(far,Math.hypot(P.getX(j),P.getZ(j)));assert(far>S*.8,'covers all the playable radius');g.dispose();
});

test('the camera side of the slab is trimmed so the rim shows in front of the field, islets stay clear of the slab',()=>{
 const S=32;assert(slabRadius(Math.PI/2,S)<slabRadius(-Math.PI/2,S)-2);
 for(let world=0;world<4;world++){const isles=islandLayout(world,S,world+1);assert(isles.length>=6);for(const i of isles)assert(Math.hypot(i.x,i.z)-i.radius>S*1.1&&i.y<-2);
  for(let a=0;a<isles.length;a++)for(let b=a+1;b<isles.length;b++)assert(Math.hypot(isles[a].x-isles[b].x,isles[a].z-isles[b].z)>isles[a].radius+isles[b].radius,'islets do not overlap');}
});

test('every scene model is an authored Fernworld id and each region has its own slab palette',()=>{
 assert(SCENE_MODELS.every(id=>/^(fw_|woodland_|meadow_)/.test(id)));assert.equal(new Set(SCENE_MODELS).size,SCENE_MODELS.length);
 assert.equal(new Set(SLAB_PALETTE.map(p=>p.lip)).size,4);assert.equal(new Set(SLAB_PALETTE.map(p=>p.rock[0])).size,4);assert(Math.abs(tangent(0)+Math.PI/2)<1e-12);
});
