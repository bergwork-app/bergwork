import {expect,test,type Page} from '@playwright/test';
import {writeFileSync} from 'node:fs';
test.use({viewport:{width:320,height:568},hasTouch:true,isMobile:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});
async function ready(page:Page){await page.waitForFunction(()=>{const v=(window as any).__owView,p=v?.wayfinding,r=v?.renderer.domElement.getBoundingClientRect();return p?.complete&&p.world===v.world&&p.selected===v.selected&&p.width===r.width&&p.height===r.height;},{},{timeout:60000});}
test.beforeEach(async({page})=>{await page.addInitScript(()=>{const stars:Record<string,number>={};for(let w=1;w<=4;w++){for(let n=1;n<=10;n++)stars[`w${w}-${String(n).padStart(2,'0')}`]=3;stars[`w${w}-boss`]=3;}localStorage.setItem('fw:games:profile:v1',JSON.stringify({v:1,coins:0,games:{momo:{stars,best:{},plays:0,seconds:0}}}));localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});});

test('resize and region change cancel an unfinished map plan before it can apply stale positions',async({page})=>{
 test.setTimeout(120000);await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');
 await page.waitForFunction(()=>{const p=(window as any).__owView?.wayfinding;return p&&!p.complete&&p.workCpuMilliseconds>0;});
 await page.setViewportSize({width:568,height:320});await ready(page);
 let p=await page.evaluate(()=>(window as any).__owView.wayfinding);expect(p.width).toBe(568);expect(p.height).toBe(264);expect(p.canceled.length).toBeGreaterThan(0);expect(p.posts.every((p:any)=>p.placed&&p.blocked===0)).toBe(true);
 await page.keyboard.press('PageUp');await page.waitForFunction(()=>{const v=(window as any).__owView,p=v.wayfinding;return v.world===2&&!p.complete&&p.workCpuMilliseconds>0;});
 await page.keyboard.press('PageUp');await ready(page);p=await page.evaluate(()=>(window as any).__owView.wayfinding);expect(p.world).toBe(1);expect(p.selected).toBe(11);expect(p.canceled.some((p:any)=>p.world===2)).toBe(true);expect(p.posts.every((p:any)=>p.placed&&p.blocked===0)).toBe(true);
 writeFileSync(test.info().outputPath('canceled-plans.json'),JSON.stringify(p,null,2));
});
