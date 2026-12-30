import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reorderOpaqueTriangles} from '../../../tools/js/games/crowd-faces.js';

test('opaque faces retain group ranges, repeated corners, winding and unused tails',()=>{
  const geometry={attributes:{position:{count:11}},groups:[{start:0,count:12},{start:12,count:6}],
    index:{array:new Uint16Array([
      0,1,2, 4,5,6, 2,1,3, 5,6,6,
      6,5,4, 9,7,8,
      0,8,10
    ])}};
  const stats=reorderOpaqueTriangles(geometry);
  assert.equal(geometry.index.needsUpdate,true);
  assert.deepEqual([...geometry.index.array],[
    0,1,2, 2,1,3, 4,5,6, 5,6,6,
    6,5,4, 9,7,8,
    0,8,10
  ]);
  assert.equal(typeof Object.getOwnPropertyDescriptor(stats,'before').get,'function');
  assert.deepEqual(stats.before,{16:11,24:11,32:11});
  assert.deepEqual(stats.after,stats.before);
  assert.equal(stats.after,stats.after);
});

test('each disconnected triangle fan stays intact across a cache eviction',()=>{
  const original=[];
  for(let base=0;base<128;base+=4)original.push(base,base+1,base+2);
  for(let base=0;base<128;base+=4)original.push(base+1,base+3,base+2);
  const geometry={attributes:{position:{count:128}},groups:[],index:{array:Uint32Array.from(original)}};
  const stats=reorderOpaqueTriangles(geometry);
  assert.equal(stats.before[32],192);
  assert.equal(stats.after[16],128);
  const tris=a=>Array.from({length:a.length/3},(_,i)=>a.slice(i*3,i*3+3).join()).sort();
  assert.deepEqual(tris(geometry.index.array),tris(original));
  assert.deepEqual(reorderOpaqueTriangles({}),{indexed:false});
});
