import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:threeURL,shortCircuit:true}:next(s,c);}});
const T=await import(threeURL),{createWayfindingPlan}=await import('../../../tools/js/games/overworld-wayfinding.js');hook.deregister();

function camera(width,height,target){
 const span=11,c=new T.OrthographicCamera(-span/2*width/height,span/2*width/height,span/2,-span/2,.01,1000);c.position.copy(target).add(new T.Vector3(0,8,10));c.lookAt(target);c.updateMatrixWorld(true);return c;
}
test('cancelled public placement iterator cannot partially commit or overwrite its replacement',()=>{
 const root=new T.Group(),face=new T.Object3D();root.add(new T.Object3D(),face);root.position.set(-100,3,-100);face.position.set(0,.2,.14);
 const actions=[{action:{overview:true},root,face}],originalRoot=root.position.clone(),originalFace=face.position.clone();
 const old=createWayfindingPlan({actions,selected:new T.Vector3(),camera:camera(320,512,new T.Vector3()),width:320,height:512,unit:1,occluders:[]});
 assert.equal(old.next().done,false,'fixture must reach a cancellable yield before commit');
 assert.ok(root.position.equals(originalRoot),'root pose remains transactional while searching');assert.ok(face.position.equals(originalFace),'board pose remains transactional while searching');
 assert.equal(old.return().done,true);assert.equal(old.next().done,true);assert.ok(root.position.equals(originalRoot),'cancellation never applies the pending old pose');
 const target=new T.Vector3(2,0,-1),replacementCamera=camera(568,264,target),replacement=createWayfindingPlan({actions,selected:target,camera:replacementCamera,width:568,height:264,unit:1,occluders:[]});
 let result;do{result=replacement.next();assert.equal(old.next().done,true);}while(!result.done);
 assert.ok(result.value.posts.every(p=>p.placed),'a replacement remains usable after cancellation');
 const committed=root.position.clone(),committedFace=face.position.clone();old.next();assert.ok(root.position.equals(committed));assert.ok(face.position.equals(committedFace));
 root.updateMatrixWorld(true);const projected=face.getWorldPosition(new T.Vector3()).project(replacementCamera),x=(projected.x*.5+.5)*568,y=(-projected.y*.5+.5)*264;
 assert.ok(x-95/2>=18-1e-7&&x+95/2<=568-18+1e-7,'new physical board fits the replacement viewport horizontally');
 assert.ok(y-32/2>=110-1e-7&&y+32/2<=264-20+1e-7,'new physical board fits the replacement viewport vertically');
});
