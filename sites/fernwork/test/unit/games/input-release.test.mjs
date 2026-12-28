import test from 'node:test';
import assert from 'node:assert/strict';
import {FernRangersSession} from '../../../tools/js/games/fern-rangers.js';
import {MomoSession} from '../../../tools/js/games/momo.js';
test('Rangers cancels held steering and a pending touch drag before pause/help',()=>{
 const s=new FernRangersSession(0);s.px=.4;s.tx=2;s.key('KeyD',true);s.drag={x0:20,tx0:1};
 s.cancelInput();assert.equal(s.keyDir,0);assert.equal(s.tx,s.px);assert.equal(s.drag,null);assert.equal(s.keys.r,false);
});
test('Fernling cancels every keyboard and pointer source when controls lose focus',()=>{
 const s=new MomoSession(0);s.key('KeyW',true);s.key('KeyD',true);s.stick={x0:0,y0:0,x:50,y:50};s.mouse={x:200,y:300};
 s.cancelInput();assert.deepEqual(s.keys,{u:false,d:false,l:false,r:false});assert.equal(s.stick,null);assert.equal(s.mouse,null);
});
