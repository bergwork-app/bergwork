import test from 'node:test';
import assert from 'node:assert/strict';
import {createLoadingStatus, loadingBarHTML} from '../../../tools/js/games/loading-status.js';
function element(){
  const attrs=new Map(),classes=new Set(),listeners=new Map();
  return{hidden:false,textContent:'',style:{},classList:{add:c=>classes.add(c),remove:(...c)=>c.forEach(x=>classes.delete(x)),contains:c=>classes.has(c)},
    setAttribute:(n,v)=>attrs.set(n,String(v)),getAttribute:n=>attrs.get(n)??null,
    addEventListener:(n,f)=>listeners.set(n,f),click:()=>listeners.get('click')?.()};
}
function fixture(){const root=element(),bar=element(),fill=element(),caption=element(),retry=element();retry.hidden=true;root.hidden=true;return{root,bar,fill,caption,retry,status:createLoadingStatus({root,bar,fill,caption,retry})};}
const now=f=>Number(f.bar.getAttribute('aria-valuenow'));
test('bar is a determinate progressbar driven by bytes received over bytes expected',()=>{
 const f=fixture();f.status.begin('Sahrun');
 assert(!f.root.hidden);assert.equal(f.caption.textContent,'Sahrun');assert.equal(now(f),3);
 f.status.update({phase:'download',url:'a.glb',loaded:250,total:1000,done:false});const quarter=now(f);
 f.status.update({phase:'download',url:'a.glb',loaded:750,total:1000,done:false});const threeQuarters=now(f);
 assert(quarter>3&&threeQuarters>quarter&&threeQuarters<80,`${quarter} ${threeQuarters}`);
 f.status.update({phase:'download',url:'a.glb',loaded:1000,total:1000,done:true});assert(now(f)>=80&&now(f)<100,'finished download is not a finished scene');
 f.status.update({phase:'parse',done:true});const parsed=now(f);assert(parsed>=80&&parsed<100);
 assert.equal(f.fill.style.transform,`scaleX(${f.status.value})`);
});
test('value never moves backwards when a larger download appears later',()=>{
 const f=fixture();f.status.begin('Viridis');
 f.status.update({phase:'download',url:'a',loaded:900,total:1000,done:false});const before=now(f);
 f.status.update({phase:'download',url:'b',loaded:0,total:100000,done:false});assert.equal(now(f),before);
});
test('without byte totals the bar counts finished steps and never reaches 100 before finish',()=>{
 const f=fixture();f.status.begin('Fernhaven');let last=now(f);
 f.status.update({phase:'download',url:'a',loaded:2500,total:null,done:false});
 for(const phase of ['parse','bake','compile','prepare']){f.status.update({phase,done:true});assert(now(f)>=last);last=now(f);}
 assert(last>0&&last<100);
});
test('late events cannot revive a failed or finished bar; fail shows a Retry action and begin resets the scope',()=>{
 const f=fixture();let retries=0;f.status.begin('Tanks');
 f.status.fail('This level could not be loaded.',{action:()=>retries++});
 assert(!f.root.hidden&&f.bar.hidden&&!f.retry.hidden);assert.equal(f.retry.textContent,'Retry');assert.equal(f.caption.textContent,'This level could not be loaded.');
 f.status.update({phase:'download',url:'late',loaded:10,total:100,done:false});assert.equal(f.caption.textContent,'This level could not be loaded.');assert(f.bar.hidden);
 f.retry.click();assert.equal(retries,1);
 f.status.begin('Tanks');assert(!f.bar.hidden&&f.retry.hidden);assert(!f.root.classList.contains('is-error'));
 f.status.update({phase:'download',url:'retry',loaded:5,total:20,done:false});assert(now(f)>3);
 f.status.finish();assert(f.root.classList.contains('is-done'));assert.equal(now(f),100);
});
test('finish fades out then hides; finish on an error or idle bar hides at once',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture();f.status.begin('Momo');f.status.finish();assert(!f.root.hidden);t.mock.timers.tick(400);assert(f.root.hidden);
 f.status.begin('Momo');f.status.fail('x');f.status.finish();assert(f.root.hidden);
 f.status.finish();assert(f.root.hidden);
});
test('ensure keeps a running load and begin restarts it; markup is an accessible progressbar',()=>{
 const f=fixture();f.status.begin('A');f.status.update({phase:'download',url:'a',loaded:500,total:1000,done:false});const v=now(f);
 f.status.ensure('B');assert.equal(f.caption.textContent,'A');assert.equal(now(f),v);
 const html=loadingBarHTML();assert.match(html,/role="progressbar"/);assert.match(html,/aria-valuenow="0"/);assert.match(html,/>Retry</);assert.doesNotMatch(html,/<progress/);
});
test('small finished files of unknown size do not make the bar jump ahead of a large pending download',()=>{
 const f=fixture();f.status.begin('Momo');
 for(const url of ['catalog.json','layout.json'])f.status.update({phase:'download',url,loaded:900,total:null,done:true});
 assert(now(f)<30,`${now(f)}`);
 f.status.update({phase:'download',url:'region.glb',loaded:0,total:4000000,done:false});f.status.update({phase:'download',url:'region.glb',loaded:2000000,total:4000000,done:false});
 assert(now(f)>=40&&now(f)<80,`${now(f)}`);
});
