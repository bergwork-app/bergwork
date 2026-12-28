import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:three,shortCircuit:true}:next(s,c);}});
const T=await import(three),{fitRouteOverview,separateBadgeCenters}=await import('../../../tools/js/games/overworld-overview.js');hook.deregister();
test('overview plaques preserve separated positions and separate the reproduced neighbouring boss without mutating anchors',()=>{
 const anchors=[{x:268.655,y:163.369},{x:271.709,y:153.109},{x:325,y:221}],copy=structuredClone(anchors),result=separateBadgeCenters(anchors,24);
 assert.deepEqual(anchors,copy);assert.deepEqual(result[2],anchors[2]);assert.deepEqual(result[0],anchors[0]);assert(result[1].y<anchors[1].y);
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++)assert(Math.hypot(result[i].x-result[j].x,result[i].y-result[j].y)>=27-1e-8);
});
const layouts=['momo','pip','bounce','rangers'].flatMap(f=>['viridis','sahrun','hibern','vulkara'].map(r=>`${f}/${r}`)).concat('sturmbastion/sturmbastion');
for(const path of layouts)test(`${path}: route overview keeps every level plaque readable in both phone orientations`,()=>{
 const l=JSON.parse(readFileSync(new URL(`../../../tools/games-assets/fernworld/environments/${path}.layout.json`,import.meta.url))),target=new T.Vector3(...l.cameraTarget),points=l.nodePositions.map(p=>new T.Vector3(...p)),sphere=new T.Spherical().setFromVector3(new T.Vector3(...l.cameraPosition).sub(target));sphere.phi=T.MathUtils.clamp(sphere.phi,.22,1.36);
 for(const[width,height]of[[320,512],[568,264]]){
  const c=new T.OrthographicCamera(-width/height/2,width/height/2,.5,-.5,.01,10000);c.position.copy(target).add(new T.Vector3().setFromSpherical(sphere));c.lookAt(target);c.updateMatrixWorld(true);
  const fit=fitRouteOverview({camera:c,points,target,width,height,unit:1,span:1}),look=target.clone().add(new T.Vector3(fit.panX,0,fit.panZ));assert(Object.values(fit).every(Number.isFinite));
  c.position.copy(look).add(new T.Vector3().setFromSpherical(sphere));c.lookAt(look);c.top=fit.zoom/2;c.bottom=-c.top;c.right=c.top*width/height;c.left=-c.right;c.updateProjectionMatrix();c.updateMatrixWorld(true);
  const projected=points.map(p=>{const q=p.clone().add(new T.Vector3(0,1.65,0)).project(c);return{x:(q.x*.5+.5)*width,y:(-q.y*.5+.5)*height};}),spread=separateBadgeCenters(projected,24);
  for(const p of spread){assert(p.x-12>=8&&p.x+12<=width-8);assert(p.y-12>=(height<=400?64:98)&&p.y+12<=height-8);}
  for(let i=0;i<spread.length;i++)for(let j=i+1;j<spread.length;j++)assert(Math.hypot(spread[i].x-spread[j].x,spread[i].y-spread[j].y)>=27-1e-8);
 }
});
