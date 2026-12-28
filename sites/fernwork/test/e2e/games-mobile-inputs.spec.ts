import {expect,test,type Page} from '@playwright/test';
import {writeFileSync} from 'node:fs';
test.use({viewport:{width:320,height:568},hasTouch:true,isMobile:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});
async function drag(page:Page,x:number,y:number,dx:number,dy:number,held?:()=>Promise<void>){
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
 await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx,y:y+dy,id:1}]});await page.waitForTimeout(300);if(held)await held();
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
}
for(const id of['momo','tanks','pips-tower'])test(`${id}: actual phone movement, release or pin taps survive portrait/landscape changes`,async({page})=>{
 test.setTimeout(90000);const samples:any[]=[];
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#'+id);await page.waitForFunction(id=>(window as any).__fwGames?.[id],id);
 for(const size of[{width:320,height:568},{width:568,height:320}]){
  await page.setViewportSize(size);await page.evaluate(async id=>{await (window as any).__fwGames[id].start(0);},id);await page.waitForTimeout(400);
  // Bounce deliberately freezes controls during its original 1.4 s countdown.
  if(id==='tanks')await page.waitForFunction(()=>{const s=(window as any).__fwGames.tanks.session;return s.t>=s.readyT;});
  // The rival rookie fires once it has seen Hazel for a moment; on a busy machine every test step lets the game run on, and
  // the round ended "Your tank was hit" before the shot was tried (Oracle 2026-12-19). This test is about the controls:
  // the rivals hold their fire (the bot in test/unit/games/tanks.test.mjs plays the fights).
  if(id==='tanks')await page.evaluate(()=>{for(const t of (window as any).__fwGames.tanks.session.tanks)if(t.team)t.cd=Infinity;});
  const game=page.locator(`.gm-game[data-game="${id}"]`),canvas=game.locator('.gm-canvas:not(.gm-canvas--gl)'),r=(await canvas.boundingBox())!;
  if(id==='pips-tower'){
   const p=await page.evaluate(()=>{const s=(window as any).__fwGames['pips-tower'].session,p=s.pins[0],l=s.layout;return{x:l.ox+(p.bx+p.dx*12)*l.s,y:l.oy+(p.by+p.dy*12)*l.s};});
   await page.touchscreen.tap(r.x+p.x,r.y+p.y);await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames['pips-tower'].session.pulled)).toBe(1);
  }else{
   const position=()=>page.evaluate(id=>{const s=(window as any).__fwGames[id].session,p=id==='tanks'?s.player:s;return{x:p.x,y:p.y,t:s.t,vx:s.vx,vy:s.vy,inX:s.inX,inY:s.inY,hp:s.hp,choice:s.choice,stick:s.stick,move:s.pad?.move,direction:id==='tanks'?s.readMove():null,worldRight:s.dirFn?.(1,0)};},id);
   const before=await position();let held:any;await drag(page,r.x+35,r.y+r.height-50,40,0,async()=>{held=await position();});const moved=await position();
   samples.push({size,before,held,moved});writeFileSync(test.info().outputPath('input-states.json'),JSON.stringify(samples,null,2));
   expect(Math.hypot(moved.x-before.x,moved.y-before.y)).toBeGreaterThan(.1);
   expect(await page.evaluate(id=>{const s=(window as any).__fwGames[id].session;return id==='momo'?s.stick===null:s.pad.move===null;},id)).toBe(true);
   // Arena has the same smooth deceleration as the original game. Test that
   // movement settles, not an abrupt velocity reset that would change mechanics.
   await page.waitForFunction(({id,t})=>(window as any).__fwGames[id].session.t>=t+.35,{id,t:moved.t});const settled=await position();
   await page.waitForFunction(({id,t})=>(window as any).__fwGames[id].session.t>=t+.25,{id,t:settled.t});const stopped=await position();Object.assign(samples.at(-1),{settled,stopped});writeFileSync(test.info().outputPath('input-states.json'),JSON.stringify(samples,null,2));expect(Math.hypot(stopped.x-settled.x,stopped.y-settled.y)).toBeLessThan(.1);
   if(id==='tanks'){
    const shots=await page.evaluate(()=>(window as any).__fwGames.tanks.session.shots);
    await drag(page,r.x+r.width*.62,r.y+r.height-55,0,-40);await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames.tanks.session.shots)).toBeGreaterThan(shots);
    const mine=await page.evaluate(()=>{const s=(window as any).__fwGames.tanks.session;return{...s.pad.btn,count:s.mines.length};});
    await page.touchscreen.tap(r.x+mine.x,r.y+mine.y);await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames.tanks.session.mines.length)).toBeGreaterThan(mine.count);
   }
  }
  await game.locator('.gm-hud [data-act="pause"]').tap();await expect(game.locator('.gm-pause')).toBeVisible();
  expect(await page.evaluate(()=>({x:scrollX,y:scrollY,overflow:document.documentElement.scrollWidth>innerWidth}))).toEqual({x:0,y:0,overflow:false});
 }
});
