import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeURL=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,next){return specifier==='three'?{url:threeURL,shortCircuit:true}:next(specifier,context);}});
// signboards, wallpaper and blocks paint on a 2D canvas; a recording stub is enough in node
const ctx2d=new Proxy({},{get:(t,k)=>k==='measureText'?(s=>({width:String(s).length*30})):(k in t?t[k]:()=>{}),set:(t,k,v)=>{t[k]=v;return true;}});
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>ctx2d})};
const T=await import(threeURL),{createArchipelago}=await import('../../../tools/js/games/world/archipelago.js'),{createCloudBank}=await import('../../../tools/js/games/world/cloud-bank.js'),{createSea}=await import('../../../tools/js/games/world/sea.js'),{STYLES,layoutOf}=await import('../../../tools/js/games/world/world-styles.js');
hook.deregister();

// the reduced region files cannot be fetched in node; the map must cope
console.error=()=>{};
const quiet=()=>()=>{};
const NAMES=['A','B','C','D','E'];
const make=(family='rangers',sea=null)=>{const style=STYLES[family],layout=layoutOf(style,false);return createArchipelago({layout,names:NAMES,keys:style.biomes.map((_,i)=>[family,'viridis']),style,sea});};

test('a cloud bank opens once, calls back once and can be closed again as a veil',()=>{
 const bank=createCloudBank({radius:30,seed:2});let done=0;
 assert.equal(bank.covered,true);
 bank.part(()=>done++,2000);assert.equal(bank.parting,true);
 bank.update(10);assert.equal(done,0);bank.update(11);assert.equal(done,0);assert.equal(bank.group.visible,true);
 bank.update(12.5);assert.equal(done,1);assert.equal(bank.covered,false);assert.equal(bank.group.visible,false);
 bank.update(13);assert.equal(done,1,'the callback does not repeat');
 bank.form(300);assert.equal(bank.covered,true);bank.update(20);bank.update(20.4);assert.equal(bank.mesh.material.opacity,1);
 let cut=0;bank.part(()=>cut++,0);assert.equal(cut,1,'reduced motion cuts');assert.equal(bank.covered,false);
 bank.dispose();
});

test('the sea keeps one shore layer per tile: clearing one restores what overlaps from another',()=>{
 const sea=createSea({x0:0,z0:0,x1:40,z1:40,texel:1}),data=sea.uniforms.uShore.value.image.data;
 sea.paint(new Uint8Array(100).fill(0),10,10,5,5,1);sea.paint(new Uint8Array(100).fill(40),10,10,10,10,1);
 const at=(x,z)=>data[z*40+x];
 assert.equal(at(7,7),0);assert.equal(at(12,12),0,'minimum of both layers where they overlap');assert.equal(at(17,17),40);
 sea.clear(5,5,10,10,1);
 assert.equal(at(7,7),255,'cleared');assert.equal(at(12,12),40,'the other tile shows again');assert.equal(at(17,17),40);
 sea.dispose();
});

test('locked regions sit under clouds, unlocked unseen ones too until revealed once, and a cloud part runs once',()=>{
 const restore=quiet(),a=make();
 a.setCurrent(0);
 a.setIsland(0,{open:true,revealed:true,stars:3,total:33});a.setIsland(1,{open:true,revealed:false,stars:0,total:33});a.setIsland(2,{open:false,revealed:false,stars:0,total:33});a.setIsland(3,{open:true,revealed:true,stars:1,total:33});
 const d=a.debug();
 assert.equal(d[0].cloud,false);assert.equal(d[1].cloud,true,'unlocked but unseen: still hidden');assert.equal(d[2].cloud,true);assert.equal(d[3].cloud,false);
 let seen=0;a.reveal(1,{done:()=>seen++});
 assert.equal(a.debug()[1].parting,true);
 a.setIsland(1,{open:true,revealed:true,stars:0,total:33});assert.equal(a.debug()[1].parting,true,'a state refresh does not interrupt the animation');
 a.update(5);a.update(8);assert.equal(seen,1);assert.equal(a.debug()[1].cloud,false);
 a.dispose();restore();
});

test('a veil is gone: veil() does nothing and the full region simply replaces its twin',()=>{
 const restore=quiet(),a=make();a.setIsland(1,{open:true,revealed:true,stars:0,total:33});
 assert.equal(a.veil(1),false);assert.equal(a.debug()[1].cloud,false);
 a.setFull(1,true);assert.equal(a.debug()[1].far,false);a.setFull(1,false);
 a.dispose();restore();
});

test('tapping picks the region whose signpost or slab is under a real perspective ray, never the excluded one',()=>{
 const restore=quiet(),a=make(),style=STYLES.rangers,layout=layoutOf(style,false),camera=new T.PerspectiveCamera(30,1.5,.5,4000);
 camera.position.set(190,170,190);camera.lookAt(40,0,-30);camera.updateMatrixWorld(true);
 a.setCurrent(0);for(let i=0;i<5;i++)a.setIsland(i,{open:i<2,revealed:true,stars:0,total:33});a.update(0,{showCurrent:true});a.group.updateMatrixWorld(true);
 const ray=new T.Raycaster(),at=(x,y,z)=>{const p=new T.Vector3(x,y,z).project(camera);ray.setFromCamera(new T.Vector2(p.x,p.y),camera);return ray;};
 layout.centers.forEach(([x,z],i)=>assert.equal(a.pick(at(x,3,z)),i,`region ${i}`));
 assert.equal(a.pick(at(layout.centers[2][0],3,layout.centers[2][1]),{except:2}),-1);
 assert.equal(a.pick(at(-300,0,300)),-1,'open sea');
 a.dispose();restore();
});

test('the signpost of the region under foot is hidden in the region view and shown in the world view; signposts stay where they stand',()=>{
 const restore=quiet(),a=make();a.setCurrent(1);
 a.update(0,{showCurrent:false});assert.equal(a.entries[1].sign.group.visible,false);assert.equal(a.entries[0].sign.group.visible,true);
 const before=a.entries[0].sign.group.position.clone();a.update(1,{showCurrent:true});assert.equal(a.entries[1].sign.group.visible,true);
 assert.ok(a.entries[0].sign.group.position.equals(before),'a sign never moves');
 a.dispose();restore();
});
