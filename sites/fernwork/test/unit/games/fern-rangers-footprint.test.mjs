import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FernRangersSession} from '../../../tools/js/games/fern-rangers.js';
import {LEVELS} from '../../../tools/js/games/fern-rangers-levels.js';
let layout;
try {layout=await import('../../../tools/js/games/fern-rangers-formation.js');} catch(e) {if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const source=await readFile(new URL('../../../tools/js/games/fern-rangers-3d.js',import.meta.url),'utf8');
const start=source.indexOf('  drawSquad(s) {'),end=source.indexOf('  drawEntities(s)',start);
const method=source.slice(start,end).trim();
// Execute the actual render method with draw sinks, not a copy of its packing.
const draw=new Function('s','campaignFormation',method.slice(method.indexOf('{')+1,method.lastIndexOf('}')));
for(const n of [15,28,45,90])for(const tight of [false,true])test(`visible squad ${n}/${tight?'narrow':'wide'} keeps separated body cores inside the road and contact front`,()=>{
 const s=new FernRangersSession(0,{level:{...LEVELS[0],events:tight?[{t:'fork',d:0,x:0,len:100}]:[]}});s.n=n;s.syncSlots(true);s.px=s.tx=tight?-1.6:0;s.pos=10;
 if(tight)for(let i=0;i<120;i++)s.update(1/60);
 const rendered=[];const view={art:{troop:(i,x,z,t,o)=>rendered.push({i,x:x-s.px,z,scale:o?.size||1})},bubble:{visible:false},native:{turret(){}}};
 draw.call(view,s,layout?.campaignFormation);
 const front=Math.max(...rendered.map(p=>-p.z));
 assert.ok(front<=Math.max(.5,...s.slots.map(p=>p.z))+.001,`front ${front}m exceeds the real simulated slot front`);
 assert.ok(front<=s.radius*.75+.05,`front ${front}m exceeds the contact envelope`);
 assert.ok(rendered.every(p=>Math.abs(p.x)<=s.radius+.001));
 if(layout){const places=view.troopPlaces;assert.ok(places.length>=Math.min(n,15));for(const p of places){assert.ok(p.front<=Math.max(.5,...s.slots.map(v=>v.z))+.001);assert.ok(p.core.back>=-Math.max(s.radius,...s.slots.map(v=>-v.z))-.001);assert.ok(s.px+p.left>=-3.01&&s.px+p.right<=3.01,`silhouette leaves road at ${p.i}`);for(const q of places)if(p!==q)assert.ok(p.core.right<=q.core.left+.001||q.core.right<=p.core.left+.001||p.core.front<=q.core.back+.001||q.core.front<=p.core.back+.001,`body-core overlap ${p.i}/${q.i}`);}}
});
test('visible strength grows with logical strength and survives a squeeze without identity swaps',()=>{
 let before=0;
 for(const n of [15,28,45,90]){const s=new FernRangersSession(0,{level:{...LEVELS[0],events:[]}});s.n=n;s.syncSlots(true);const wide=layout.campaignFormation(s);s.squeeze=1;const narrow=layout.campaignFormation(s);assert.ok(wide.length>before);before=wide.length;assert.deepEqual(wide.map(p=>p.i),narrow.map(p=>p.i));assert.ok(wide.some(p=>p.i===0));if(n>=18)assert.ok(wide.some(p=>p.i===17));}
});
test('beam heads stay on simulation coordinates and only connect their tails to posed muzzles',()=>{
 for(const distance of [.5,.8,1.5,2.5,9,34]){const muzzle={mx:.3,my:.4,mz:.8};const {head,tail}=layout.shotSegment(.5,distance,muzzle,1);assert.deepEqual(head,{x:.5,y:.42,z:-distance});assert.ok(Math.hypot(head.x-tail.x,head.y-tail.y,head.z-tail.z)<=1.40001);if(distance===.5)assert.deepEqual(tail,{x:.3,y:.4,z:.8});}
});
test('posed profile dimensions retain delivered native geometry and canonical Giant proportion',async()=>{
 for(const id of ['CAPTAIN_HAZEL','HUMAN_LEGIONARY','HALFGROWN_LEGIONARY','GIANT_LEGIONARY']){const data=JSON.parse(await readFile(new URL(`../../../tools/games-assets/fernworld/models/${id}.lo.json`,import.meta.url),'utf8'));for(let axis=0;axis<3;axis++){assert.ok(layout.TROOP_PROFILES[id].min[axis]<=Math.min(...data.groups.map(g=>g.bmin[axis]))+.0002);assert.ok(layout.TROOP_PROFILES[id].max[axis]>=Math.max(...data.groups.map(g=>g.bmax[axis]))-.0002);}}
 assert.ok(layout.TROOP_PROFILES.GIANT_LEGIONARY.max[1]/layout.TROOP_PROFILES.HUMAN_LEGIONARY.max[1]>1.99);
});

test('no backwards beam is drawn while the simulated head is still behind its real front-rank muzzle',()=>{const origin={mx:0,my:.4,mz:-2.4};assert.equal(layout.shotSegment(0,.5,origin).visible,false);assert.equal(layout.shotSegment(0,2.5,origin).visible,true);});
test('strength badge clears bodies and gate decisions while staying attached to its company',()=>{
 const badge=layout.placeSquadBadge({x:215,bodyTop:520,bodyBounds:{left:180,right:250,top:520,bottom:580},width:66,height:45,viewWidth:430,viewHeight:800,obstacles:[{left:180,right:250,top:460,bottom:500}]});
 assert.ok(badge.x+33<=180||badge.x-33>=250||badge.y+22.5<=520||badge.y-22.5>=580);
 assert.ok(badge.x+33<=180||badge.x-33>=250||badge.y+22.5<=460||badge.y-22.5>=500);
 assert.ok(badge.y-22.5>=72);assert.ok(badge.connector);assert.ok(Math.hypot(badge.x-215,badge.y-520)<100);
});
