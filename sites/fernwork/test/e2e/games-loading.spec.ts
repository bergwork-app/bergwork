import {expect,test,type Page} from '@playwright/test';

async function fixture(page:Page) {
 await page.route('**/__games-loading-probe',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/tools/games.css"><style>html,body{margin:0;height:100%}#host{width:100%;height:100%;display:flex;flex-direction:column}</style><div id="host"></div><script type="module">
 import {mountGame} from '/tools/js/games/core.js';
 localStorage.clear();localStorage.setItem('fw:games:sound','false');
 window.pending=[];window.prepared=null;window.mismatches=[];window.created=[];
 const game={id:'loading-probe',title:'Load test',tagline:'',howTo:'',levels:[{name:'One'},{name:'Two'}],starters:[{id:'a',label:'A'},{id:'b',label:'B'}],view3d:async()=>({create:()=>({resize(){},prepare(s){return new Promise((resolve,reject)=>pending.push({s,resolve:()=>{window.prepared=s;resolve()},reject}))},render(s){if(s!==window.prepared)mismatches.push(s.id)}})}),create(i,env){const s={id:created.length,level:i,starter:env.starter,ticks:0,settlementSeconds:0,result:null,update(){this.ticks++},render(){},hud(){return{}},key(){},pointer(){}};created.push(s);return s;}};
 window.controller=mountGame(document.querySelector('#host'),game);controller.activate();window.probe=window.__fwGames['loading-probe'];
 </script>`}));
 await page.goto('/__games-loading-probe');await page.waitForFunction(()=>!!(window as any).probe);
}
const run=(page:Page,level:number)=>page.evaluate(i=>{void(window as any).probe.start(i);},level);
const resolveNext=(page:Page)=>page.evaluate(()=>{(window as any).pending.shift().resolve();});
test('late preparation cannot replace a newer level or restart a hidden game; failures can retry',async({page})=>{
 await fixture(page);await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);
 expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('loading');expect(await page.evaluate(()=>(window as any).probe.session.ticks)).toBe(0);
 await run(page,1);await resolveNext(page);await page.waitForFunction(()=>(window as any).pending[0]?.s.level===1);
 expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('loading');await resolveNext(page);await page.waitForFunction(()=>(window as any).probe.screen==='play');expect(await page.evaluate(()=>(window as any).probe.level)).toBe(1);
 await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);await page.locator('.gm-loading [data-act=menu]').click();await resolveNext(page);await page.waitForTimeout(100);expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('menu');
 await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);await page.evaluate(()=>(window as any).controller.deactivate());
 expect(await page.evaluate(()=>(window as any).probe.session)).toBeNull();
 await resolveNext(page);await page.waitForTimeout(100);
 expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('menu');
 expect(await page.evaluate(()=>(window as any).probe.session)).toBeNull();expect(await page.evaluate(()=>document.body.classList.contains('gm-playing'))).toBe(false);
 await page.evaluate(()=>(window as any).controller.activate());await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);await page.evaluate(()=>(window as any).pending.shift().reject(new Error('deliberate fixture failure')));const retry=page.locator('.gm-loading').getByRole('button',{name:'Retry'});await expect(retry).toBeVisible();
 await retry.click();await page.waitForFunction(()=>(window as any).pending.length===1);await resolveNext(page);await page.waitForFunction(()=>(window as any).probe.screen==='play');expect(await page.evaluate(()=>(window as any).mismatches)).toEqual([]);
});
test('result waits for its authored settlement and readiness; retry preserves the chosen starter',async({page})=>{
 await fixture(page);await page.locator('[data-ref=starter]').selectOption('b');await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);await resolveNext(page);await page.waitForFunction(()=>(window as any).probe.screen==='play');
 await page.evaluate(()=>{const s=(window as any).probe.session;s.settlementSeconds=1.6;s.resultReady=false;s.result={won:true,stars:3,score:100};});await page.waitForTimeout(1900);expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('play');
 await page.evaluate(()=>(window as any).probe.session.resultReady=true);await page.waitForFunction(()=>(window as any).probe.screen==='result');await page.locator('[data-act=retry]').click();await page.waitForFunction(()=>(window as any).pending.length===1);await resolveNext(page);await page.waitForFunction(()=>(window as any).probe.screen==='play');expect(await page.evaluate(()=>(window as any).probe.session.starter)).toBe('b');
});

test('pausing does not consume the authored completion animation time',async({page})=>{
 await fixture(page);await run(page,0);await page.waitForFunction(()=>(window as any).pending.length===1);await resolveNext(page);await page.waitForFunction(()=>(window as any).probe.screen==='play');
 await page.evaluate(()=>{const s=(window as any).probe.session;s.ticks=0;s.settlementSeconds=1.5;s.result={won:true,stars:3,score:100};});await page.waitForTimeout(150);await page.locator('[data-act=pause]').click();
 await page.waitForTimeout(1700);await page.locator('[data-act=resume]').click();await page.waitForTimeout(250);expect(await page.evaluate(()=>(window as any).probe.screen)).toBe('play');
 await page.waitForFunction(()=>(window as any).probe.screen==='result');expect(await page.evaluate(()=>(window as any).probe.session.ticks/60)).toBeGreaterThanOrEqual(1.5);
});
