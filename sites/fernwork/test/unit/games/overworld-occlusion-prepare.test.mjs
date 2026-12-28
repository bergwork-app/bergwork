import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const three=new URL('../../../tools/vendor/three-0.170.0/three.module.min.js',import.meta.url).href;
const hook=registerHooks({resolve(s,c,next){return s==='three'?{url:three,shortCircuit:true}:next(s,c);}});
const T=await import(three),{blocksSight,nearestSurface,prepareOcclusionGeometries}=await import('../../../tools/js/games/overworld-occlusion.js');hook.deregister();

function fixture(clock,count=15000){
  // Only the end of the index stream contains an obstruction. Publishing a
  // partial prefix would therefore incorrectly report an unobstructed ray.
  const geometry=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([100,-10,2,-1,-1,2,1,-1,2,0,1,2],3));
  class TimedIndex extends T.BufferAttribute{getX(i){clock.now+=.001;return super.getX(i);}}
  const indices=new Uint16Array(count);indices.set([1,2,3],count-3);geometry.setIndex(new TimedIndex(indices,1));
  const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({side:T.DoubleSide}));mesh.updateMatrixWorld(true);
  return{geometry,mesh,ray:new T.Ray(new T.Vector3(),new T.Vector3(0,0,1))};
}
function withClock(run){
  const previous=globalThis.performance,clock={now:0};
  globalThis.performance={now:()=>clock.now};
  try{return run(clock);}finally{globalThis.performance=previous;}
}

test('preparation budgets active work across next calls and excludes caller waiting from stats',()=>withClock(clock=>{
  const {geometry,mesh,ray}=fixture(clock),stats={buildMilliseconds:0,builds:0};
  const preparation=prepareOcclusionGeometries([geometry,geometry],stats);
  let steps=0,done=false;
  while(!done){
    const started=clock.now,result=preparation.next();steps++;
    assert.ok(clock.now-started<=4.4,'a step is bounded by 4 ms plus one 386-index block');
    done=result.done;
    if(!done){assert.equal(stats.builds,0,'unfinished geometry is not counted as completed');clock.now+=1000;}
  }
  assert.ok(steps>2,'fixture must actually require several slices');
  assert.equal(stats.builds,1,'duplicate and already cached geometry is prepared once');
  let reads=0;for(let start=0;start<15000;start+=384)reads+=Math.min(15000,start+386)-start;
  assert.ok(Math.abs(stats.buildMilliseconds-reads*.001)<1e-6,'only actual index-build work is charged');
  const queryStats={buildMilliseconds:0,builds:0};
  assert.equal(blocksSight(mesh,ray,3,queryStats),true);assert.equal(queryStats.builds,0,'finished cache is reused');
  const surface=nearestSurface(mesh,ray,3,{minNormalY:-1});assert.equal(surface.distance,2);
  const cachedStats={buildMilliseconds:0,builds:0};
  assert.equal(prepareOcclusionGeometries([geometry],cachedStats).next().done,true);
  assert.deepEqual(cachedStats,{buildMilliseconds:0,builds:0},'cache-only preparation performs no build work');
}));

test('aborting a partial preparation leaves synchronous exact queries safe',()=>withClock(clock=>{
  const {geometry,mesh,ray}=fixture(clock),prepStats={buildMilliseconds:0,builds:0};
  const preparation=prepareOcclusionGeometries([geometry],prepStats);
  assert.equal(preparation.next().done,false);preparation.return();assert.equal(prepStats.builds,0);
  const stats={buildMilliseconds:0,builds:0};assert.equal(blocksSight(mesh,ray,3,stats),true);
  assert.equal(stats.builds,1,'query builds a complete index rather than using the abandoned prefix');
}));

test('synchronous query during suspension publishes a complete index without duplicate preparation',()=>withClock(clock=>{
  const {geometry,mesh,ray}=fixture(clock),prepStats={buildMilliseconds:0,builds:0};
  const preparation=prepareOcclusionGeometries([geometry],prepStats);assert.equal(preparation.next().done,false);
  const stats={buildMilliseconds:0,builds:0};assert.equal(blocksSight(mesh,ray,3,stats),true);assert.equal(stats.builds,1);
  clock.now+=5000;assert.equal(preparation.next().done,true);assert.equal(prepStats.builds,0);
  assert.ok(prepStats.buildMilliseconds<5,'neither synchronous query work nor suspension is charged to preparation');
}));

test('multiple geometries share the per-next budget and publish independently',()=>withClock(clock=>{
  const first=fixture(clock,3000),second=fixture(clock,15000),stats={buildMilliseconds:0,builds:0};
  const preparation=prepareOcclusionGeometries([first.geometry,second.geometry],stats);
  assert.equal(preparation.next().done,false);assert.equal(stats.builds,1);
  assert.ok(clock.now<=4.4,'budget is shared across geometry boundaries');
  preparation.return();
  const firstStats={buildMilliseconds:0,builds:0},secondStats={buildMilliseconds:0,builds:0};
  assert.equal(blocksSight(first.mesh,first.ray,3,firstStats),true);assert.equal(firstStats.builds,0);
  assert.equal(blocksSight(second.mesh,second.ray,3,secondStats),true);assert.equal(secondStats.builds,1);
}));
