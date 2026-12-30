import {expect,test,type Page,type Locator} from '@playwright/test';
test.use({viewport:{width:568,height:320},hasTouch:true,isMobile:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});

async function reachable(button:Locator,clip:Locator){
 const a=await button.boundingBox(),b=await clip.boundingBox();expect(a).not.toBeNull();expect(b).not.toBeNull();
 expect(a!.x).toBeGreaterThanOrEqual(b!.x);expect(a!.y).toBeGreaterThanOrEqual(b!.y);
 expect(a!.x+a!.width).toBeLessThanOrEqual(b!.x+b!.width+1);expect(a!.y+a!.height).toBeLessThanOrEqual(b!.y+b!.height+1);
 expect(await button.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
}
async function swipe(page:Page,clip:Locator,direction=1){
 const r=(await clip.boundingBox())!,x=r.x+r.width*.65,from=r.y+r.height*(direction>0?.83:.24),to=r.y+r.height*(direction>0?.24:.83);
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:from,id:1}]});
 for(let i=1;i<=10;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:from+(to-from)*i/10,id:1}]});await page.waitForTimeout(18);}
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();await page.waitForTimeout(150);
}
async function swipeToEnd(page:Page,clip:Locator,button:Locator){
 for(let i=0;i<12;i++){
  const a=(await button.boundingBox())!,b=(await clip.boundingBox())!;
  if(a.y>=b.y&&a.y+a.height<=b.y+b.height)break;
  await swipe(page,clip);
 }
 await reachable(button,clip);
}

// Only the instructions scroll. Both ways out stay in view, even on a short phone.
async function readHelp(page:Page,help:Locator){
 const body=help.locator('.gm-help__body'),done=help.locator('.gm-help__done'),close=help.locator('.gm-help__close');
 await reachable(close,help);await reachable(done,help);
 expect(await body.evaluate(e=>e.scrollTop)).toBe(0);
 await swipe(page,body);
 expect(await body.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
 await swipeToEnd(page,body,help.locator('.gm-help__rules .gm-help__row').last());
 await reachable(close,help);await reachable(done,help);
 expect(await help.evaluate(e=>e.scrollTop)).toBe(0);
}

for(const id of['momo','pips-tower','tanks'])test(`${id}: phone pause controls and diagnostic result/help panels support real touch scrolling`,async({page})=>{
 test.setTimeout(150000);
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#'+id);await page.waitForFunction(id=>(window as any).__fwGames?.[id],id);
 const game=page.locator(`.gm-game[data-game="${id}"]`),stage=game.locator('.gm-stage');
 for(const size of[{width:568,height:320},{width:320,height:480}]){
  await page.setViewportSize(size);await page.evaluate(async id=>{await (window as any).__fwGames[id].start(0);},id);
  await game.locator('.gm-hud [data-act="pause"]').tap();const pause=game.locator('.gm-pause');await expect(pause).toBeVisible();
  // Test bounds before Playwright can auto-scroll a target into view.
  for(const action of['resume','restart','help','sound','menu'])await reachable(pause.locator(`[data-act="${action}"]`),stage);
  await page.screenshot({path:test.info().outputPath(`pause-${id}-${size.width}x${size.height}.png`)});
  const sound=pause.locator('[data-act="sound"]'),before=await sound.getAttribute('aria-pressed');await sound.tap();await expect(sound).toHaveAttribute('aria-pressed',before==='true'?'false':'true');
  await pause.locator('[data-act="help"]').tap();const help=game.locator('.gm-help');await expect(help).toBeVisible();
  await readHelp(page,help);
  await page.screenshot({path:test.info().outputPath(`help-scrolled-${id}-${size.width}x${size.height}.png`)});
  await help.locator('.gm-help__done').tap();await expect(help).toBeHidden();await expect(pause).toBeVisible();
  await pause.locator('[data-act="restart"]').tap();await expect.poll(()=>page.evaluate(id=>(window as any).__fwGames[id].screen,id)).toBe('play');
  await game.locator('.gm-hud [data-act="pause"]').tap();await pause.locator('[data-act="resume"]').tap();
  await expect.poll(()=>page.evaluate(id=>(window as any).__fwGames[id].screen,id)).toBe('play');
  // Diagnostic terminal state isolates shared result layout, not game solvability.
  await page.evaluate(id=>(window as any).__fwGames[id].finish({won:true,stars:3,score:1000,reason:'Leben 100 %, 100 % der Schar befreit (★★ Leben 40 %, ★★★ zusätzlich 70 % befreit).'}),id);
  const result=game.locator('.gm-result');await expect(result).toBeVisible();await reachable(result.locator('.gm-title'),result);
  const overflowing=await result.evaluate(e=>e.scrollHeight>e.clientHeight);
  if(overflowing)await swipe(page,result);
  await swipeToEnd(page,result,result.locator('[data-act="menu"]'));if(overflowing)expect(await result.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
  await page.screenshot({path:test.info().outputPath(`result-scrolled-${id}-${size.width}x${size.height}.png`)});
  await result.locator('[data-act="menu"]').tap();await expect.poll(()=>page.evaluate(id=>(window as any).__fwGames[id].screen,id)).toBe('menu');
  expect(await page.evaluate(()=>({x:scrollX,y:scrollY,overflow:document.documentElement.scrollWidth>innerWidth}))).toEqual({x:0,y:0,overflow:false});
 }
});

test('help opened from active play scrolls with touch without advancing the game',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');await page.waitForFunction(()=>(window as any).__fwGames?.momo);
 await page.evaluate(async()=>{await (window as any).__fwGames.momo.start(0);});
 const game=page.locator('.gm-game[data-game="momo"]'),help=game.locator('.gm-help');
 await game.locator('.gm-hud [data-act="help"]').tap();await expect(help).toBeVisible();
 expect(await page.evaluate(()=>(window as any).__fwGames.momo.screen)).toBe('play');
 const time=await page.evaluate(()=>(window as any).__fwGames.momo.session.t);
 await readHelp(page,help);
 expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.t)).toBe(time);
 await page.screenshot({path:test.info().outputPath('help-from-play-scrolled.png')});
 await help.locator('.gm-help__done').tap();await expect(help).toBeHidden();
 await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames.momo.session.t)).toBeGreaterThan(time);
});
