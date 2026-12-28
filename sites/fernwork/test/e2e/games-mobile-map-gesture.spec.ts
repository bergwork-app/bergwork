import {expect,test} from '@playwright/test';
import {writeFileSync} from 'node:fs';
test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});

test('a real pinch can continue with one finger without jumping the map camera',async({page})=>{
 test.setTimeout(90000);
 await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#momo');await page.waitForFunction(()=>{const ow=(window as any).__fwGames?.momo?.overworld;return !!ow&&(ow.loaded===undefined||ow.loaded);});await page.waitForTimeout(1100);
 const canvas=page.locator('.gm-game[data-game="momo"] .gm-ow__canvas'),r=(await canvas.boundingBox())!,y=r.y+r.height*.55;
 await canvas.evaluate(el=>{(window as any).mapPointerEvents=[];for(const type of['pointerdown','pointermove','pointerup','pointercancel'])el.addEventListener(type,e=>(window as any).mapPointerEvents.push({type,id:(e as PointerEvent).pointerId,x:(e as PointerEvent).clientX,y:(e as PointerEvent).clientY}));});
 const cdp=await page.context().newCDPSession(page);
 const send=(type:'touchStart'|'touchMove'|'touchEnd',touchPoints:any[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
 await send('touchStart',[{x:r.x+100,y,id:1},{x:r.x+280,y,id:2}]);
 await send('touchMove',[{x:r.x+80,y,id:1},{x:r.x+300,y,id:2}]);await page.waitForTimeout(900);
 const before=await page.evaluate(()=>(window as any).__owView.camera.quaternion.toArray());
 // This browser uses Chromium's WebTouchEvent backend. End the second ID
 // explicitly; omitting it from touchMove does not release that contact.
 try{await send('touchEnd',[{x:r.x+300,y,id:2}]);}
 catch(error){
  // Chromium's alternative SyntheticPointerActions backend uses the active
  // contact list instead. Its protocol rejects explicit partial touchEnd.
  if(!String(error).includes('TouchEnd and TouchCancel must not have any touch points'))throw error;
  await send('touchMove',[{x:r.x+80,y,id:1}]);
 }
 await page.waitForTimeout(80);
 expect(await page.evaluate(()=>(window as any).mapPointerEvents.filter((e:any)=>e.type==='pointerup').length)).toBe(1);
 await send('touchMove',[{x:r.x+96,y,id:1}]);await page.waitForTimeout(900);
 const after=await page.evaluate(()=>(window as any).__owView.camera.quaternion.toArray());
 await send('touchEnd',[]);await cdp.detach();
 const events=await page.evaluate(()=>(window as any).mapPointerEvents);
 expect(events.filter((e:any)=>e.type==='pointerdown')).toHaveLength(2);expect(events.filter((e:any)=>e.type==='pointerup')).toHaveLength(2);
 const angle=2*Math.acos(Math.min(1,Math.abs(before.reduce((sum:number,n:number,i:number)=>sum+n*after[i],0))));
 writeFileSync(test.info().outputPath('gesture.json'),JSON.stringify({before,after,angle,events},null,2));
 await test.info().attach('gesture',{body:JSON.stringify({before,after,angle,events},null,2),contentType:'application/json'});
 await page.screenshot({path:test.info().outputPath('map-after-pinch-one-finger.png')});
 expect(angle,'the remaining finger must still move the camera, not silently lose its drag').toBeGreaterThan(.05);
 expect(angle,'sixteen pixels after lifting one finger should rotate about .096 radians, not jump').toBeLessThan(.13);
 expect(await page.evaluate(()=>(window as any).__fwGames.momo.screen)).toBe('menu');
});
