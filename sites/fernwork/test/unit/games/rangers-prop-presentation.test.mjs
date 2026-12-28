import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {MINER_CAGE_SCALE,troopScale} from '../../../tools/js/games/fern-rangers-formation.js';
const source=await readFile(new URL('../../../tools/js/games/fern-rangers-props.js',import.meta.url),'utf8');
const fixture=JSON.parse(await readFile(new URL('../../fixtures/rangers-prop-sequences.json',import.meta.url),'utf8'));
const Class=new Function('MINER_CAGE_SCALE','troopScale','clamp','transform',source.slice(source.indexOf('export class RangerProps')).replace('export class','class')+';return RangerProps;')(MINER_CAGE_SCALE,troopScale,(v,a=0,b=1)=>Math.max(a,Math.min(b,v)),(...args)=>args);
for(const {kind,age,calls:expected} of fixture.cases)test(`${kind} at ${age}s preserves its timing and authored clearance through scale restoration`,()=>{
 const calls=[],r=Object.create(Class.prototype);r.put=(...args)=>calls.push(['prop',...args]);r.fx=[];r.art={batches:new Map(['MINER_HUMAN','MINER_HALFGROWN','MINER_DWARF'].map(id=>[id+':lo',{add:(...args)=>calls.push([id,...args])}])),troop:(...args)=>calls.push(['troop',...args])};
 const s={t:10+age,pos:100,throws:[],visualEvents:[{type:'reinforcement',time:10,d:110,x:1}]};
 if(kind==='cage')r.entity({kind:'cage',x:1,d:110,alive:age===0},s,10,age);else r.events(s);
 const target=structuredClone(expected);
 if(kind==='cage'){
  const k=MINER_CAGE_SCALE/.39,anchorX=1,anchorZ=-10;
  for(const call of target)if(call[0]==='prop')call[5].size*=k;
  else{const m=call[1];m[0]=anchorX+(m[0]-anchorX)*k;m[1]*=k;m[2]=anchorZ+(m[2]-anchorZ)*k;m[4]*=k;}
 }else if(kind==='pod'){
  const k=troopScale('HUMAN_LEGIONARY')/.39,anchorX=-4.8,anchorZ=-10;
  for(const call of target)if(call[0]==='prop'){call[3]*=k;call[5].size*=k;}
  else if(call[0]==='troop'){call[2]=anchorX+(call[2]-anchorX)*k;call[3]=anchorZ+(call[3]-anchorZ)*k;call[5].size*=k;call[5].y*=k;}
 }
 // Floating-point multiplication order may differ after changing physical units.
 const rounded=value=>JSON.parse(JSON.stringify(value,(_,x)=>typeof x==='number'?Math.round(x*1e10)/1e10:x));
 assert.deepEqual(rounded(calls),rounded(target));
 for(const c of calls)if(c[0]==='troop')assert.equal(c[5].size,troopScale('HUMAN_LEGIONARY'));

});
