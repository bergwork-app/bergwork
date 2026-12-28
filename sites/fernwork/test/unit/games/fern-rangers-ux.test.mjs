import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FernRangersSession} from '../../../tools/js/games/fern-rangers.js';
import {LEVELS} from '../../../tools/js/games/fern-rangers-levels.js';
import {campaignFormation} from '../../../tools/js/games/fern-rangers-formation.js';
const make=events=>new FernRangersSession(0,{level:{...LEVELS[0],events}});
test('boss clearance timestamps each defeated machine and retains its destruction event',()=>{
 const s=make([{t:'boss',kind:'tank',d:20,hp:1},{t:'wave',kind:'zorbling',n:1,d:25,x0:0,x1:0}]);s.t=7;
 const minion=s.ents.find(e=>e.type==='zorbling');s.hit(s.boss,{dmg:100,heft:1});
 assert.equal(minion.disabledAt,7);assert.ok(s.visualEvents.some(v=>v.entity===minion&&v.type==='machine-disabled'));
});
test('contact disables a machine once, with a progressing destruction timeline',()=>{
 const s=make([{t:'wave',kind:'zorbling',n:1,d:0,x0:0,x1:0}]);s.t=3;const e=s.ents[0];e.active=true;e.d=.01;e.x=0;
 s.checkContacts();assert.equal(e.alive,false);assert.equal(e.disabledAt,3);assert.ok(s.visualEvents.some(v=>v.entity===e));
});
test('a fork keeps the squad squeezed throughout its whole narrow passage',()=>{
 const s=make([{t:'fork',d:0,x:0,len:30}]);s.n=45;s.syncSlots(true);s.px=s.tx=-1.6;s.pos=10;
 for(let i=0;i<60;i++)s.update(1/60);
 assert.ok(s.formationSqueeze>.99);
 assert.ok(campaignFormation(s).every(p=>p.core.left>=-1.15&&p.core.right<=1.15));
 assert.equal(s.radius,s.fullRadius,'visual regrouping must preserve the combat footprint');
});
test('lethal fire leaves the broken machine at impact rather than teleporting it out of view',()=>{
 const s=make([{t:'wave',kind:'zorbling',n:1,d:8,x0:0,x1:0}]);const e=s.ents[0],impact=e.d;
 s.hit(e,{dmg:1000,heft:10});assert.equal(e.alive,false);assert.equal(e.d,impact);
});
test('near fork scenery leaves the formation and gate sightline clear while distant scenery remains',async()=>{
 const source=await readFile(new URL('../../../tools/js/games/fern-rangers-3d.js',import.meta.url),'utf8');
 const start=source.indexOf('  drawRoadside(s) {'),end=source.indexOf('  drawSquad(s)',start),method=source.slice(start,end);
 const draw=new Function('s','FAR','ROAD','LOW_GPU',method.slice(method.indexOf('{')+1,method.lastIndexOf('}')));
 const sample=(events,pos=100)=>{const calls=[];draw.call({roadside:{begin(){},end(){},add:(...args)=>calls.push(args)},farProps:null,grass:null},{pos,themeName:'frost',L:{events}},92,3,false);return calls;};
 const recipe=[{t:'fork',d:90,len:30}],normal=sample([]),fork=sample(recipe);
 assert.ok(normal.some(p=>p[2]>-18),'fixture includes foreground scenery');
 assert.ok(fork.every(p=>p[2]<-18),'no near tree, drift or crystal obscures the compact squad');
 assert.deepEqual(fork,normal.filter(p=>p[2]<-40),'distant authored detail is preserved');
 const treeWorldPositions=pos=>sample(recipe,pos).filter(p=>p[0]===0).map(p=>Math.round(pos-p[2]-1));
 for(const pos of [50,70,100,125,145])assert.ok(treeWorldPositions(pos).every(d=>d<72||d>138),'the cleared interval never changes when the camera approaches or leaves');
});
