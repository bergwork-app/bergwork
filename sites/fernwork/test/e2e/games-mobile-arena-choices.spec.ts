import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});

test('earned arena choices remain readable and every card can be tapped after phone rotation',async({page})=>{
 test.setTimeout(180000);
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 const bot=readFileSync(new URL('../unit/games/momo-bot.mjs',import.meta.url),'utf8');
 await page.route('**/__arena-mobile-bot.mjs',route=>route.fulfill({contentType:'text/javascript',body:bot}));
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');await page.waitForFunction(()=>(window as any).__fwGames?.momo);
 const game=page.locator('.gm-game[data-game="momo"]');
 for(const [index,size]of [{width:568,height:320},{width:844,height:390},{width:320,height:480}].entries()){
  await page.setViewportSize({width:390,height:844});await page.evaluate(async()=>{await (window as any).__fwGames.momo.start(0);});
  const earned=await page.evaluate(async()=>{
   const path='/__arena-mobile-bot.mjs',{botMove}=await import(path),s=(window as any).__fwGames.momo.session;
   for(let i=0;i<120*60&&!s.choice&&!s.result;i++){const m=botMove(s);s.setMove(m.x,m.y);s.update(1/60);}
   s.setMove(null,null);return{level:s.level,reason:s.choice?.reason,kills:s.kills,autoPick:s.autoPick};
  });
  expect(earned.level).toBeGreaterThan(1);expect(earned.kills).toBeGreaterThan(0);expect(earned.reason).toBe('level');expect(earned.autoPick).toBe(false);
  await page.setViewportSize(size);await page.waitForTimeout(600);
  await expect(game.locator('.gm-hint')).toBeHidden();
  await expect(game.locator('.gm-tip')).toBeHidden();
  const data=await page.evaluate(()=>{
   const s=(window as any).__fwGames.momo.session,canvas=document.querySelector('.gm-game[data-game="momo"] .gm-canvas:not(.gm-canvas--gl)')!,r=canvas.getBoundingClientRect();
   return{stage:{x:r.x,y:r.y,w:r.width,h:r.height},cards:s.cardRects.map((p:any)=>({...p})),choices:s.choice.cards.map((c:any)=>({id:c.id,type:c.type,lv:c.lv}))};
  });
  for(const r of data.cards){expect(r.x).toBeGreaterThanOrEqual(8);expect(r.y).toBeGreaterThanOrEqual(60);expect(r.x+r.w).toBeLessThanOrEqual(data.stage.w-8);expect(r.y+r.h).toBeLessThanOrEqual(data.stage.h-8);expect(r.w).toBeGreaterThanOrEqual(140);expect(r.h).toBeGreaterThanOrEqual(90);}
  await page.screenshot({path:test.info().outputPath(`earned-choice-${size.width}x${size.height}.png`)});
  const chosen=data.cards[index],card=data.choices[index];
  await page.touchscreen.tap(data.stage.x+chosen.x+chosen.w/2,data.stage.y+chosen.y+chosen.h/2);
  await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames.momo.session.choice===null)).toBe(true);
  expect(await page.evaluate(c=>{const s=(window as any).__fwGames.momo.session;return c.type==='weapon'?s.weapon(c.id).lv:s.passives[c.id];},card)).toBe(card.lv);
  await game.locator('.gm-hud [data-act="pause"]').tap();await expect(game.locator('.gm-pause')).toBeVisible();
 }
});

test('the first touch instruction starts after a workshop card, even after a long selection',async({page})=>{
 test.setTimeout(90000);
 const override=process.env.FW_CHOICE_HINT_CORE;if(override)await page.route('**/js/games/core.js*',route=>route.fulfill({contentType:'text/javascript',body:readFileSync(override,'utf8')}));
 await page.addInitScript(()=>{
  localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');
  localStorage.setItem('fw:games:profile:v1',JSON.stringify({v:1,coins:0,games:{},upgrades:{'momo-card':1}}));
 });
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');await page.waitForFunction(()=>(window as any).__fwGames?.momo);
 await page.evaluate(async()=>{await (window as any).__fwGames.momo.start(0);});
 expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.choice.reason)).toBe('workshop');
 const game=page.locator('.gm-game[data-game="momo"]');await page.waitForTimeout(4000);await expect(game.locator('.gm-hint')).toBeHidden();await expect(game.locator('.gm-tip')).toBeHidden();
 const point=await page.evaluate(()=>{const s=(window as any).__fwGames.momo.session,a=s.cardRects[0],r=document.querySelector('.gm-game[data-game="momo"] .gm-canvas:not(.gm-canvas--gl)')!.getBoundingClientRect();return{x:r.x+a.x+a.w/2,y:r.y+a.y+a.h/2};});
 await page.touchscreen.tap(point.x,point.y);await expect(game.locator('.gm-hint')).toBeVisible();await expect(game.locator('.gm-hint')).toContainText('Drag with one finger');
 await page.screenshot({path:test.info().outputPath('touch-hint-after-workshop-choice.png')});
 await page.waitForTimeout(3500);await expect(game.locator('.gm-hint')).toBeHidden();
});

test('a delayed start-kit choice preserves the already visible instruction during a long selection',async({page})=>{
 test.setTimeout(90000);
 const override=process.env.FW_DELAYED_CHOICE_CORE;if(override)await page.route('**/js/games/core.js*',route=>route.fulfill({contentType:'text/javascript',body:readFileSync(override,'utf8')}));
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');await page.waitForFunction(()=>(window as any).__fwGames?.momo);
 await page.evaluate(async()=>{await (window as any).__fwGames.momo.start(11);});
 const game=page.locator('.gm-game[data-game="momo"]'),hint=game.locator('.gm-hint');await expect(hint).toBeVisible();const instruction=await hint.textContent();
 await page.waitForFunction(()=>(window as any).__fwGames.momo.session.choice?.reason==='kit');
 await page.waitForTimeout(4000);await expect(hint).toBeHidden();await expect(game.locator('.gm-tip')).toBeHidden();
 const p=await page.evaluate(()=>{const s=(window as any).__fwGames.momo.session,a=s.cardRects[0],r=document.querySelector('.gm-game[data-game="momo"] .gm-canvas:not(.gm-canvas--gl)')!.getBoundingClientRect();return{x:r.x+a.x+a.w/2,y:r.y+a.y+a.h/2};});
 await page.touchscreen.tap(p.x,p.y);await expect(hint).toBeVisible();await expect(hint).toHaveText(instruction!);
 await page.screenshot({path:test.info().outputPath('instruction-after-delayed-start-kit.png')});
 await page.waitForTimeout(3500);await expect(hint).toBeHidden();
});
