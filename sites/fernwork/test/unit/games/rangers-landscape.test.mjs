import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(id,c,next){return id==='three'?{url:three,shortCircuit:true}:next(id,c);}});
const T=await import(three);
const {LandscapeStrip,roadWindow}=await import('../../../tools/js/games/fern-rangers-strip.js');
const {landscapeLight}=await import('../../../tools/js/games/fern-rangers-landlight.js');
const {landscapeColours}=await import('../../../tools/js/games/world/landscape-detail.js');
hook.deregister();

function stretch(empty=-1) {
  const parent=new T.Group();
  // Two different materials normally occupy the same interval. Put two
  // geometries in the slope bins to exercise non-zero index offsets.
  const bits=Array.from({length:16},(_,i)=>i===empty?[]:[0,1].map(side=>{
    const g=new T.PlaneGeometry(1,1);
    g.translate(side,0,-(i+.5)*16);
    g.setAttribute('color',g.attributes.position.clone());
    return g;
  }));
  return new LandscapeStrip(parent,bits,new T.MeshBasicMaterial(),16,256,'lane');
}
function drawn(strip) {
  const result=[];
  for(const part of strip.parts)if(part.visible) {
    const g=part.geometry,{start,count}=g.drawRange;
    assert.ok(start>=0&&count>0&&start+count<=g.index.count);
    assert.equal(start%12,0);assert.equal(count%12,0);
    for(let i=start;i<start+count;i+=12) {
      const first=g.attributes.position.getZ(g.index.getX(i));
      assert.equal(first,g.attributes.position.getZ(g.index.getX(i+6)));
      assert.equal(g.attributes.color.getZ(g.index.getX(i)),first);
      result.push(-first-part.position.z);
    }
  }
  return result;
}

test('nearby, intermediate and fogged trees meet exactly once at each boundary',()=>{
  const parent=new T.Group(),m=new T.MeshBasicMaterial();
  const batches=Array.from({length:16},(_,i)=>({
    matte:{empty:true},glow:{empty:true},
    hills:{geometry(){
      const g=new T.PlaneGeometry(1,1);
      g.translate(0,0,-8-i*16);
      g.setAttribute('color',g.attributes.position.clone());
      return g;
    }},
  }));
  const update=roadWindow(parent,batches,{matte:m},16,256,g=>g,g=>g);
  for(const a of [.55,1.5])for(const offset of [0,6,9,20,50,78,101,156,200,248,255.999]) {
    update(offset,a);
    const runs=[];
    for(const mesh of parent.children)if(mesh.visible) {
      const geo=mesh.geometry,{start,count}=geo.drawRange;
      for(let k=start;k<start+count;k+=6) {
        const d=-geo.attributes.position.getZ(geo.index.getX(k))-mesh.position.z-offset;
        assert.equal(mesh.name,d<25?'groves':d<66?'groves far':'groves horizon');
        runs.push(d);
      }
    }
    const target=Array.from({length:40},(_,i)=>(i-4)*16+8-offset).filter(x=>x>=(a<.79?5:-8)&&x<144);
    assert.deepEqual(runs,target);
  }
  for(const child of parent.children)child.geometry.dispose();
  m.dispose();
});

test('the 3D terrain never gains or loses a row at a lap or detail switch',()=>{
  const a=stretch(),b=stretch(4);
  assert.equal(a.parts[0].geometry.index,a.parts[1].geometry.index);
  assert.equal(a.parts[0].geometry.attributes.uv,a.parts[1].geometry.attributes.uv);
  const old=a.parts[0].geometry.index.array.slice();
  for(const start of [-8,5])for(const end of [25,35,148]){
    for(const offset of [0,.001,8,13,16,24,64,100,174,197,225,230,248,255.999,256,512]) {
      const target=Array.from({length:64},(_,i)=>(i-8+.5)*16)
        .filter(x=>x-offset>=start&&x-offset<end);
      a.update(offset,start,end);b.update(offset,start,end);
      assert.deepEqual(drawn(a),target);
      assert.deepEqual(drawn(b),target.filter(x=>((x+256)%256)!==72));
    }
  }
  assert.deepEqual(a.parts[0].geometry.index.array,old);
});

test('near and far layers form a single moving strip on either side of the join',()=>{
  const a=stretch(),b=stretch();
  for(let i=0;i<256;i+=.75){
    a.update(i,-8,35);b.update(i,35,148);
    const rows=[...drawn(a),...drawn(b)];
    assert.equal(new Set(rows).size,rows.length);
    for(let j=1;j<rows.length;j++)assert.equal(rows[j]-rows[j-1],16);
  }
});

test('a repeating track and the far slope join in texture space across region and shader reuse',t=>{
  const original=globalThis.document;
  t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
  const ctx={createRadialGradient:()=>({addColorStop(){}}),fillRect(){},scale(){}};
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  const grass=new T.MeshBasicMaterial({map:new T.Texture()});
  const first=landscapeLight(256,[]);
  first.apply(grass);
  const shader={...T.ShaderLib.basic,uniforms:{}};
  grass.onBeforeCompile(shader);
  const {uScroll,uForest,uStretch}=shader.uniforms;
  first.update(17.5);
  assert.equal(uScroll.value,17.5);
  assert.equal(uStretch.value.y*256,1);
  assert.equal(uStretch.value.z*256,26);
  assert.match(shader.vertexShader,/vMapUv=ground/);
  const map=uForest.value, next=landscapeLight(320,[]);
  next.apply(grass);
  // A parallel prepare can retire the previous scene after the new
  // material has attached. Keep the existing compiled program alive.
  first.dispose();
  next.update(18);
  assert.notEqual(uForest.value,map);assert.ok(uForest.value?.isTexture);
  assert.equal(uScroll.value,18);
  assert.equal(uStretch.value.z*320,32);
  next.dispose();
  assert.equal(uForest.value,null);
  grass.map.dispose();grass.dispose();
});

test('road and garden colours retain HDR values and dark greens in both buffers',()=>{
  const {attribute,values}=landscapeColours(2);
  const input=[1.144,0.06275,.004,0,.995,1.02];
  values.set(input);
  assert.equal(attribute.count,2);
  assert.equal(attribute.array.byteLength,typeof Float16Array==='function'?12:24);
  for(let i=0;i<2;i++) {
    const {x,y,z}=new T.Vector3().fromBufferAttribute(attribute,i);
    [x,y,z].forEach((v,j)=>assert.ok(Math.abs(v-input[3*i+j])<.0005));
  }
});
