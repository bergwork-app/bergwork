import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ResolutionBudget} from '../../../tools/js/games/frame-resolution.js';

function feed(budget, n, ms, live=true) {
  const changes=[];
  for(let i=0;i<n;i++)if(budget.sample(ms,live))changes.push(budget.scale);
  return changes;
}

test('brief load spikes do not soften the image, sustained misses step down twice',()=>{
  const b=new ResolutionBudget();
  for(let n=0;n<15;n++){
    assert.deepEqual(feed(b,4,43),[]);
    assert.deepEqual(feed(b,10,16),[]);
  }
  assert.deepEqual(feed(b,300,29),[.85,.7]);
  assert.deepEqual(feed(b,500,0),[]);
  assert.deepEqual(feed(b,500,1600),[]);
  assert.deepEqual(feed(b,1200,16),[.85,1]);
});

test('a fast display must show sustained recovery in seconds, and a failed upgrade backs off',()=>{
  const b=new ResolutionBudget();
  assert.deepEqual(feed(b,91,31),[.85]);
  assert.deepEqual(feed(b,920,8),[]);
  assert.deepEqual(feed(b,20,8),[1]);
  assert.deepEqual(feed(b,91,31),[.85]);
  assert.deepEqual(feed(b,900,16),[]);
  assert.deepEqual(feed(b,40,16),[1]);
});

test('baked scenes recover only at a natural boundary and only if still fast',()=>{
  const b=new ResolutionBudget();
  assert.deepEqual(feed(b,185,31),[.85,.7]);
  assert.deepEqual(feed(b,550,16,false),[]);
  assert.equal(b.scale,.7);
  assert.equal(b.recover(),true);
  assert.equal(b.scale,.85);
  assert.equal(b.recover(),false);
  assert.deepEqual(feed(b,550,16,false),[]);
  assert.deepEqual(feed(b,1,39,false),[]);
  assert.equal(b.recover(),false);
  assert.deepEqual(feed(b,30,16,false),[]);
  assert.equal(b.recover(),true);
  assert.equal(b.scale,1);
});
