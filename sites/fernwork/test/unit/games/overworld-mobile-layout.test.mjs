import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:three,shortCircuit:true}:next(specifier,context);}});
const T=await import(three),{placeWayfinding}=await import('../../../tools/js/games/overworld-wayfinding.js');hook.deregister();
const layouts=['momo','pip','bounce','rangers'].flatMap(family=>['viridis','sahrun','hibern','vulkara'].map(region=>`${family}/${region}`)).concat('sturmbastion/sturmbastion');
for(const path of layouts)test(`wayfinding has bounded ground candidates at both ends of ${path}`,()=>{
 const layout=JSON.parse(readFileSync(new URL(`../../../tools/games-assets/fernworld/environments/${path}.layout.json`,import.meta.url)));
 for(const [width,height]of[[320,512],[568,264],[788,334]])for(const index of[0,10]){
  // Projection-only guard: actual scenery occlusion is checked by the browser matrix.
  const selected=new T.Vector3().fromArray(layout.nodePositions[index]),target=selected.clone();
  if(path.startsWith('pip/')&&index===0&&width/height<.9)target.lerp(new T.Vector3().fromArray(layout.nodePositions[1]),.35);
  target.y=selected.y+(width/height<.9?1.57:.77);
  const spherical=new T.Spherical().setFromVector3(new T.Vector3().fromArray(layout.cameraPosition).sub(new T.Vector3().fromArray(layout.cameraTarget)));
  spherical.phi=T.MathUtils.clamp(spherical.phi,.22,1.36);
  const span=Math.max(5.5,Math.min(width/height<.9?(path.startsWith('pip/')?12:16):11,height/42));
  const camera=new T.OrthographicCamera(-span/2*width/height,span/2*width/height,span/2,-span/2,.01,10000);camera.position.copy(target).add(new T.Vector3().setFromSpherical(spherical));camera.lookAt(target);camera.updateMatrixWorld(true);
  const actions=[{overview:true},{sound:true},{region:0},{region:2}].map(action=>{const root=new T.Group(),pole=new T.Object3D(),face=new T.Object3D();face.scale.set(1.9,.64,1);root.add(pole,face);root.position.set(-1000,0,-1000);return{action,root,face};});
  const report=placeWayfinding({actions,selected,camera,width,height,unit:1,occluders:[]});
  assert(report.posts.every(p=>p.placed),`${width}×${height}, stop ${index}: no candidate ${JSON.stringify(report.posts)}`);
  for(const a of actions){const p=a.root.position.clone().add(a.face.position).project(camera),x=(p.x*.5+.5)*width,y=(-p.y*.5+.5)*height,w=a.face.scale.x/span*height,h=a.face.scale.y/span*height;assert(x-w/2>=17&&x+w/2<=width-17&&y-h/2>=(height<=400?75:109)&&y+h/2<=height-(height>400?47:19),`${width}×${height}, stop ${index}: outside safe area`);}
 }
});
