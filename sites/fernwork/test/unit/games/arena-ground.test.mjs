import test from 'node:test';import assert from 'node:assert/strict';import {registerHooks}from'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
const THREE=await import(threeURL),{frillGeometry,GROUND_PALETTE}=await import('../../../tools/js/games/world/arena-ground.js');hook.deregister();

test('the prop-foot frill is a flat, upward-facing scalloped disc inside its unit radius with lighter blade tips',()=>{
 const g=frillGeometry(),P=g.attributes.position,C=g.attributes.color;
 assert(P.array.every(Number.isFinite));
 let up=0,down=0,tips=0;
 for(let i=0;i<g.index.count;i+=3){const a=g.index.getX(i),b=g.index.getX(i+1),c=g.index.getX(i+2),ab=new THREE.Vector3(P.getX(b)-P.getX(a),0,P.getZ(b)-P.getZ(a)),ac=new THREE.Vector3(P.getX(c)-P.getX(a),0,P.getZ(c)-P.getZ(a));if(ab.cross(ac).y>0)up++;else down++;}
 assert.equal(down,0,'every triangle faces upwards');assert(up>20);
 for(let i=1;i<P.count;i++){assert(Math.hypot(P.getX(i),P.getZ(i))<=1.0001);if(C.getX(i)>1)tips++;}
 assert.equal(tips,(P.count-1)/2);assert(P.getY(1)<0.02,'frill stays flat on the ground');
});
test('every region has its own band palette',()=>{assert.equal(GROUND_PALETTE.length,4);assert.equal(new Set(GROUND_PALETTE.map(p=>p.light)).size,4);});
