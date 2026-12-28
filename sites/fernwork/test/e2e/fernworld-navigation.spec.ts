import {expect,test} from '@playwright/test';

test('returning to the current region cancels a slower pending region',async({page})=>{
 test.setTimeout(120000);let release!:()=>void;const gate=new Promise<void>(r=>{release=r});let requested=false;
 await page.route('**/environments/rangers/sahrun.glb',async route=>{requested=true;await gate;await route.continue();});
 await page.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));
 await page.goto('/tools/games.html#fern-rangers');
 await page.waitForFunction(()=>(window as any).__fwGames?.['fern-rangers']?.overworld?.loaded,null,{timeout:90000});
 await page.evaluate(async()=>{const path='/tools/js/games/profile.js',p=await import(path);for(let n=1;n<=10;n++)p.game('fern-rangers').stars[p.levelId(1,n)]=3;p.game('fern-rangers').stars[p.levelId(1,'boss')]=3;p.save();(window as any).__fwGames['fern-rangers'].overworld.refresh();});
 try{
  await page.keyboard.press('PageDown');await expect.poll(()=>requested).toBe(true);
  await page.keyboard.press('PageUp');expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.world)).toBe(0);
  release();await page.waitForTimeout(700);
  expect(await page.evaluate(()=>(window as any).__owView.region.region)).toBe('viridis');expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.loaded)).toBe(true);
 }finally{release();}
});
