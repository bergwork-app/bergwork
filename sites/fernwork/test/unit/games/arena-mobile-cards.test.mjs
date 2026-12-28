import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MomoSession} from '../../../tools/js/games/momo.js';

// No renderer/GPU needed: the real card draw establishes the touch hitboxes.
const context=()=>new Proxy({measureText:text=>({width:String(text).length*7})},{get:(o,k)=>k in o?o[k]:()=>{},set:(o,k,v)=>(o[k]=v,true)});
for(const [w,h] of [[320,424],[360,584],[390,788],[568,264],[667,319],[844,334]]) {
  test(`arena choices are fully reachable at ${w}×${h}`,()=>{
    const s=new MomoSession(0);s.openChoice('level');s.choice.t=1;
    s.drawCards(context(),{w,h,keyboard:false});
    assert.equal(s.cardRects.length,3);
    for(const [i,r] of s.cardRects.entries()){
      assert(r.x>=8&&r.y>=60,`card ${i+1} overlaps a screen edge or the HUD`);
      assert(r.x+r.w<=w-8,`card ${i+1} overflows horizontally`);
      assert(r.y+r.h<=h-8,`card ${i+1} overflows vertically: ${r.y+r.h}>${h-8}`);
      assert(r.w>=140&&r.h>=90,'card must retain a readable and tappable area');
    }
    for(let i=0;i<3;i++){
      const run=new MomoSession(0);run.openChoice('level');run.choice.t=1;run.drawCards(context(),{w,h,keyboard:false});
      const card=run.choice.cards[i],r=run.cardRects[i];run.pointer('down',r.x+r.w/2,r.y+r.h/2,{pointerType:'touch'});
      assert.equal(run.choice,null,`card ${i+1} can be selected`);
      if(card.type==='weapon')assert.equal(run.weapon(card.id).lv,card.lv);
      else if(card.type==='passive')assert.equal(run.passives[card.id],card.lv);
    }
  });
}
