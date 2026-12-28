import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {PipsTowerSession} from '../../../tools/js/games/pips-tower.js';
import {LEVELS} from '../../../tools/js/games/pips-tower-levels.js';

// Resolve the same vendored Three module as the browser's import map. No GPU.
const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:three,shortCircuit:true}:next(specifier,context);}});
const T=await import(three),{pinTransform,BX,BY}=await import('../../../tools/js/games/pips-tower-assets.js');
hook.deregister();
const bytes=readFileSync(new URL('../../../tools/games-assets/fernworld/interactives/PULL_PIN.hi.glb',import.meta.url));
const gltf=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)).toString());
function pinModel(){
  const nodes=gltf.nodes.map(n=>{const o=new T.Group();o.name=n.name||'';if(n.translation)o.position.fromArray(n.translation);if(n.rotation)o.quaternion.fromArray(n.rotation);if(n.scale)o.scale.fromArray(n.scale);if(n.matrix){o.matrix.fromArray(n.matrix);o.matrix.decompose(o.position,o.quaternion,o.scale);}return o;});
  gltf.nodes.forEach((n,i)=>n.children?.forEach(k=>nodes[i].add(nodes[k])));
  const root=new T.Group();gltf.scenes[gltf.scene||0].nodes.forEach(i=>root.add(nodes[i]));return root;
}

test('every authored pin presents its ring face to the phone camera while keeping both physical anchors',()=>{
  let checked=0;
  for(let level=0;level<LEVELS.length;level++)for(const original of new PipsTowerSession(level).pins)for(const off of[0,original.len/2]){
    const p={...original,off},before=JSON.stringify(p),root=pinModel();pinTransform(root,p);root.updateMatrixWorld(true);
    const normal=new T.Vector3(1,0,0).applyQuaternion(root.quaternion);
    assert(Math.abs(normal.z)>.999,`level ${level+1}, pin ${p.i}: ring is edge-on (${normal.z})`);
    const pull=root.getObjectByName('PullAxis').getWorldPosition(new T.Vector3());
    const tip=root.getObjectByName('PinTip').getWorldPosition(new T.Vector3());
    assert(pull.distanceTo(new T.Vector3(BX(p.bx+p.dx*(off+12)),BY(p.by+p.dy*(off+12)),0))<.001,'pull target remains B + 12');
    assert(tip.distanceTo(new T.Vector3(BX(p.ax+p.dx*off),BY(p.ay+p.dy*off),0))<.001,'shaft tip remains on the collision endpoint');
    assert.equal(JSON.stringify(p),before,'presentation cannot mutate the simulation');checked++;
  }
  assert(checked>200);
});
