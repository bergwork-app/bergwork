import {expect,test} from '@playwright/test';
test.use({launchOptions:{args:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});
for(const id of ['fern-rangers','momo'])test(`${id}: releasing a direction during pause cannot keep moving after resume`,async({page})=>{
 test.setTimeout(90000);
 await page.addInitScript(()=>localStorage.setItem('oo-cookie-dismissed-v1','1'));
 await page.goto('/tools/games.html#'+id);
 await page.waitForFunction(id=>(window as any).__fwGames?.[id],id);
 // Entry is diagnostic; the behaviour under test uses the real keyboard path.
 await page.evaluate(async id=>{const g=(window as any).__fwGames[id];await g.start(0);g.closeHelp();},id);
 await page.keyboard.down('KeyD');await page.waitForTimeout(150);
 await page.keyboard.press('Escape');
 await expect.poll(()=>page.evaluate(id=>(window as any).__fwGames[id].screen,id)).toBe('pause');
 await page.keyboard.up('KeyD');
 const parked=await page.evaluate(id=>{const s=(window as any).__fwGames[id].session;return id==='momo'?s.x:s.px;},id);
 await page.keyboard.press('Escape');await page.waitForTimeout(300);
 const resumed=await page.evaluate(id=>{const g=(window as any).__fwGames[id],s=g.session;return{screen:g.screen,x:id==='momo'?s.x:s.px};},id);
 expect(resumed.screen).toBe('play');expect(Math.abs(resumed.x-parked)).toBeLessThan(.06);
});
