import test from 'node:test';
import assert from 'node:assert/strict';
import {hubProgress} from '../../../tools/js/games/hub-progress-view.js';

test('Rangers includes the separately stored Sturmbastion without changing either profile',()=>{
 const campaign={stars:Object.fromEntries(Array.from({length:44},(_,i)=>[`campaign-${i}`,3]))},bonus={stars:Object.fromEntries(Array.from({length:11},(_,i)=>[`bonus-${i}`,3]))},before=JSON.stringify([campaign,bonus]);
 assert.deepEqual(hubProgress('fern-rangers',campaign,bonus),{stars:165,cleared:55,levels:55,maxStars:165});assert.equal(JSON.stringify([campaign,bonus]),before);
 assert.deepEqual(hubProgress('fern-rangers',campaign),{stars:132,cleared:44,levels:55,maxStars:165});
});

test('the other games retain their 44-level campaign totals',()=>{
 for(const id of['pips-tower','momo','tanks'])assert.deepEqual(hubProgress(id,{stars:{one:3,two:1}},{stars:{bonus:3}}),{stars:4,cleared:2,levels:44,maxStars:132});
});
