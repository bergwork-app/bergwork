import test from 'node:test';import assert from 'node:assert/strict';import {registerHooks}from'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
const THREE=await import(threeURL),{clipStoneSurface}=await import('../../../tools/js/games/world/arena-mesh.js');hook.deregister();

test('a plaza boundary is a closed circle rather than a stepped grid; original authored data stays untouched',()=>{
 const source=new THREE.PlaneGeometry(3,3);source.rotateX(-Math.PI/2);source.setAttribute('color',new THREE.Float32BufferAttribute(Array(source.attributes.position.count*3).fill(.6),3));
 const before=source.attributes.position.array.slice(),radius=.75,sides=48,cut=clipStoneSurface(source,new THREE.Matrix4(),{radius,sides});
 assert.deepEqual(source.attributes.position.array,before);const p=cut.attributes.position,n=cut.attributes.normal,c=cut.attributes.color;assert(p.count>6);let area=0;
 for(let i=0;i<p.count;i++){assert(Math.hypot(p.getX(i),p.getZ(i))<=radius+1e-6);assert(Math.abs(n.getY(i)-1)<1e-6);assert(Math.abs(c.getX(i)-.6)<1e-6);}
 for(let i=0;i<p.count;i+=3)area+=Math.abs((p.getX(i+1)-p.getX(i))*(p.getZ(i+2)-p.getZ(i))-(p.getZ(i+1)-p.getZ(i))*(p.getX(i+2)-p.getX(i)))/2;
 assert(Math.abs(area-sides/2*radius**2*Math.sin(Math.PI*2/sides))<1e-6,'all clipped triangles cover the plaza without cracks or overlaps');source.dispose();cut.dispose();
});
test('stepping stones retain finite normals and complete colour channels after rotation and translation',()=>{
 const source=new THREE.BoxGeometry(2,.1,2);source.setAttribute('color',new THREE.Float32BufferAttribute(Array(source.attributes.position.count*3).fill(.5),3));
 const matrix=new THREE.Matrix4().makeRotationY(.35);matrix.setPosition(3,0,-2);const cut=clipStoneSurface(source,matrix,{x:3,z:-2,radius:.3,sides:9});
 for(const name of ['position','normal','color'])assert(cut.attributes[name].array.every(Number.isFinite));assert(cut.attributes.position.count>0);for(let i=0;i<cut.attributes.position.count;i++)assert(Math.hypot(cut.attributes.position.getX(i)-3,cut.attributes.position.getZ(i)+2)<=.3+1e-6);source.dispose();cut.dispose();
});
