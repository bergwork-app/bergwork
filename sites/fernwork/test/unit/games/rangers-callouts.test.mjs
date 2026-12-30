import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fernRangers} from '../../../tools/js/games/fern-rangers.js';
import {roadCalls,roadWidth} from '../../../tools/js/games/fern-rangers-callouts.js';
import {motorcadeBounds} from '../../../tools/js/games/fern-rangers-convoy-3d.js';

function context(width,height){
  const skip=()=>{};
  return {
    canvas:{width,height},ink:[],font:'12px sans-serif',
    beginPath:skip,moveTo:skip,lineTo:skip,arcTo:skip,closePath:skip,
    fill:skip,stroke:skip,strokeText:skip,fillRect:skip,
    measureText(text){return {width:Number(this.font.match(/(\d+)px/)[1])*.57*text.length};},
    fillText(text,x,y){this.ink.push({text,x,y,w:this.measureText(text).width});},
  };
}

test('the first open gate row takes priority over a crate behind it',()=>{
  const s=fernRangers.create(0),g=context(390,768);
  s.projFn=x=>({x:195+x*11,y:336,s:11});
  const gate={kind:'gate',alive:true,x0:-3,x1:0,d:30,op:'add',v:-15,module:'F'};
  const crate={kind:'crate',alive:true,d:42,x:-1.5,hp:12,weapon:2};
  s.ents=[crate,gate,{...gate,x0:0,x1:3,v:27,module:'D'}];
  s.drawLabels(g);
  assert.deepEqual(g.ink.map(m=>m.text),['−15','Flame','+27','Drill']);
  g.ink.length=0;
  s.pos=32;s.ents=[crate];
  s.drawLabels(g);
  assert.equal(g.ink[0].text,'12');
  assert.equal(g.ink[1].text,'FOSSIL REPEATER');
});

test('the latest gate reward never replaces or covers the strength number',()=>{
  const s=fernRangers.create(0);
  s.popup('+6',0,1.8,'#86efac',1.3);
  for(const w of [320,390,640,1280]){
    const view={w,h:w===640?360:752};
    for(const x of [44,w/2,w-44]){
      const g=context(w,view.h),y=view.h*.6;
      const badge={x,y,left:x-36,right:x+36,top:y-18,bottom:y+20};
      roadCalls(g,s,view,[],badge);
      assert.equal(g.ink.length,1);
      const a=g.ink[0];
      assert.equal(a.text,'+6');
      assert.ok(a.x+a.w/2<badge.left || a.x-a.w/2>badge.right);
      assert.ok(a.x-a.w/2>=0 && a.x+a.w/2<=w);
    }
  }
});

test('the vehicle and its wings also reserve space below the badge',()=>{
  const s=fernRangers.create(0),box={left:140,right:220,top:295,bottom:385};
  const project=(x,z,h)=>({x:180+x*48,y:370-z*25-h*54,s:48});
  motorcadeBounds(s,project,box);
  assert.equal(box.top,295);
  s.convoy.level=1;
  motorcadeBounds(s,project,box);
  const old=box.top;
  assert.ok(old<295);
  s.convoy.workshop.ready=true;
  s.convoy.workshop.rack[0]={rank:1};
  motorcadeBounds(s,project,box);
  assert.ok(box.left<118&&box.top<old);
});

test('gate measurements are reused per font, size, price and canvas',()=>{
  let calls=0;
  const g={measureText(v){calls++;return {width:v.length*7};}};
  for(let i=0;i<30;i++)assert.equal(roadWidth(g,'×8',23),14);
  assert.equal(calls,1);
  roadWidth(g,'×8',23,900);
  roadWidth(g,'×8',24);
  roadWidth(g,'×80',23);
  roadWidth({measureText:g.measureText},'×8',23);
  assert.equal(calls,5);
  g.font='';
  roadWidth(g,'×8',23,900,true);
  assert.match(g.font,/^900 23px/);
  assert.equal(calls,5);
});
