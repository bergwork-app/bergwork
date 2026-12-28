import {expect,test,type Page} from '@playwright/test';
// The world-view flight is over when the camera blend has snapped onto its target (overworld.js snaps within 0.003). It
// moves per drawn frame: with software WebGL on a full machine it was at 0.995 after 15 s, so this waits as long as a trip.
const worldFlightDone=(page:Page)=>expect.poll(()=>page.evaluate(()=>(window as any).__owView.worldK),{timeout:90000}).toBe(1);
test.use({video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});

const GAME='fern-rangers';
async function open(page:Page,id=GAME){
 await page.goto((process.env.FW_GAMES_PATH||'/tools/games.html')+'#'+id);
 await page.waitForFunction(id=>(window as any).__fwGames?.[id]?.overworld?.loaded,id,{timeout:120000});
 await page.waitForFunction(n=>(window as any).__owView?.archipelago?.length===n,id===GAME?5:4,{timeout:60000});
}
/** Worlds 1..finished are cleared (so island `finished` is open), and the first `seen` islands count as already revealed. */
async function progress(page:Page,finished:number,seen:number){
 await page.evaluate(async([finished,seen])=>{const path='/tools/js/games/profile.js',p=await import(path),g=p.game('fern-rangers');g.stars={};
  for(let w=1;w<=finished;w++){for(let n=1;n<=10;n++)g.stars[p.levelId(w,n)]=3;g.stars[p.levelId(w,'boss')]=3;}
  p.save();localStorage.setItem('fw:games:fern-rangers:regions-revealed',JSON.stringify([...Array(seen).keys()]));},[finished,seen]);
 await page.reload();await open(page);
}
const state=(page:Page)=>page.evaluate(()=>{const o=(window as any).__fwGames['fern-rangers'].overworld,v=(window as any).__owView;return{world:o.world,loaded:o.loaded,worldView:v.worldView,islands:v.archipelago};});
async function islandPoint(page:Page,i:number){
 return page.evaluate(i=>{const v=(window as any).__owView,a=v.archipelago[i],q=v.camera.position.clone().set(a.x,a.level+3,a.z).project(v.camera),r=document.querySelector<HTMLCanvasElement>('.gm-ow__canvas')!.getBoundingClientRect();
  return{x:r.left+(q.x*.5+.5)*r.width,y:r.top+(-q.y*.5+.5)*r.height};},i);
}
const compass=(page:Page)=>page.locator('.gm-game:visible .gm-ow__compass');

test.describe('One connected world map',()=>{
 test.setTimeout(240000);
 test.beforeEach(async({page})=>{await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});});

 test('the region bar is gone in every game but stays for screen readers, and every game has its compass',async({page})=>{
  for(const id of ['fern-rangers','pips-tower','momo','tanks']){
   await open(page,id);
   const bar=page.locator('.gm-game:visible .gm-ow__journey');
   await expect(bar).toHaveCount(1);expect(await bar.evaluate(el=>el.classList.contains('gm-ow__sr')&&el.getBoundingClientRect().width<=2)).toBe(true);
   await expect(bar.getByRole('button',{name:/Sahrun, locked/})).toHaveCount(1);
   await expect(page.locator('.gm-game:visible .gm-ow__compass')).toBeVisible();
   await expect(page.locator('.gm-game:visible .gm-ow__compass').getByRole('button',{name:/world map/i})).toBeVisible();
  }
 });

 test('on every island both neighbours and the world map are one tap away, and the world map always shows the way back',async({page})=>{
  await open(page);await progress(page,2,3);
  for(const [index,names] of [[0,['Sahrun']],[1,['Viridis','Hibern']],[2,['Sahrun','Vulkara']]] as const){
   await page.locator(`.gm-game:visible [data-ow="journey"] [data-region="${index}"]`).evaluate(el=>(el as HTMLElement).click());
   await expect.poll(async()=>{const s=await state(page);return s.world===index&&s.loaded;},{timeout:90000}).toBe(true);
   await expect(compass(page)).toBeVisible();
   for(const n of names)await expect(compass(page).getByRole('button',{name:new RegExp(n)})).toBeVisible();
   await expect(compass(page).getByRole('button',{name:/world map/i})).toBeVisible();
  }
  await compass(page).getByRole('button',{name:/world map/i}).click();
  await expect.poll(async()=>(await state(page)).worldView).toBe(true);
  const back=compass(page).getByRole('button',{name:/Back to Hibern/});await expect(back).toBeVisible();
  await page.keyboard.press('Escape');await expect.poll(async()=>(await state(page)).worldView).toBe(false);
  await page.keyboard.press('w');await expect.poll(async()=>(await state(page)).worldView).toBe(true);await back.click();
  await expect.poll(async()=>(await state(page)).worldView).toBe(false);expect((await state(page)).world).toBe(2);
 });

 test('tapping a neighbouring island in the world map sails there, a locked island says what unlocks it, PageUp and Home still work',async({page})=>{
  await open(page);await progress(page,2,3);
  expect((await state(page)).world).toBe(2);
  await compass(page).getByRole('button',{name:/world map/i}).click();
  await expect.poll(async()=>(await state(page)).worldView).toBe(true);await worldFlightDone(page);
  const names=await page.evaluate(()=>(window as any).__owView.archipelago.map((a:any)=>({name:a.name,label:a.label})));
  expect(names.every((n:any)=>n.label)).toBe(true);
  const locked=await islandPoint(page,3);await page.mouse.click(locked.x,locked.y);
  await expect(page.locator('.gm-game:visible [data-ow="lock"]')).toBeVisible();await expect(page.locator('.gm-game:visible [data-ow="lock"]')).toContainText(/World 3 boss/);
  expect((await state(page)).world).toBe(2);expect((await state(page)).worldView).toBe(true);
  const neighbour=await islandPoint(page,1);await page.mouse.click(neighbour.x,neighbour.y);
  await expect.poll(async()=>{const s=await state(page);return s.world===1&&s.loaded&&!s.worldView;},{timeout:90000}).toBe(true);
  await page.keyboard.press('PageUp');await expect.poll(async()=>{const s=await state(page);return s.world===0&&s.loaded;},{timeout:90000}).toBe(true);
  await page.keyboard.press('Home');await page.waitForTimeout(1200);expect((await state(page)).worldView).toBe(false);
 });

 test('regions are joined by real bridges and signposts: tapping either travels, and the world map shows one connected scene',async({page})=>{
  await open(page);await progress(page,2,3);
  expect((await state(page)).world).toBe(2);
  const joins=await page.evaluate(()=>(window as any).__owView.joins);expect(joins.length).toBe(4);
  await compass(page).getByRole('button',{name:/world map/i}).click();
  await expect.poll(async()=>(await state(page)).worldView).toBe(true);await worldFlightDone(page);
  const at=(p:{x:number,y:number,z:number})=>page.evaluate(p=>{const v=(window as any).__owView,q=v.camera.position.clone().set(p.x,p.y,p.z).project(v.camera),r=document.querySelector<HTMLCanvasElement>('.gm-ow__canvas')!.getBoundingClientRect();return{x:r.left+(q.x*.5+.5)*r.width,y:r.top+(-q.y*.5+.5)*r.height};},p);
  const link=await at(joins.find((j:any)=>j.a===1&&j.b===2));await page.mouse.click(link.x,link.y);
  await expect.poll(async()=>{const s=await state(page);return s.world===1&&s.loaded&&!s.worldView;},{timeout:90000}).toBe(true);
  await compass(page).getByRole('button',{name:/world map/i}).click();await expect.poll(async()=>(await state(page)).worldView).toBe(true);await worldFlightDone(page);
  const signs=await page.evaluate(()=>(window as any).__owView.archipelago.map((a:any)=>({sign:a.sign,visible:a.signVisible})));expect(signs.every((s:any)=>s.visible)).toBe(true);
  const sign=await at({x:signs[0].sign[0],y:signs[0].sign[1],z:signs[0].sign[2]});await page.mouse.click(sign.x,sign.y);
  await expect.poll(async()=>{const s=await state(page);return s.world===0&&s.loaded&&!s.worldView;},{timeout:90000}).toBe(true);
 });

 test('locked islands lie under clouds; an island unlocked since the last visit shows its clouds parting once and that is remembered',async({page})=>{
  await open(page);
  let s=await state(page);expect(s.islands.slice(1).every((i:any)=>i.cloud&&!i.silhouette)).toBe(true);
  await progress(page,1,1);
  await expect.poll(async()=>JSON.parse(await page.evaluate(()=>localStorage.getItem('fw:games:fern-rangers:regions-revealed')||'[]')),{timeout:60000}).toContain(1);
  await expect.poll(async()=>(await state(page)).islands[1].cloud,{timeout:30000}).toBe(false);
  await expect.poll(async()=>(await state(page)).worldView,{timeout:30000}).toBe(false);
  await page.reload();await open(page);await page.waitForTimeout(2500);
  s=await state(page);expect(s.world).toBe(1);expect(s.worldView).toBe(false);expect(s.islands[1].cloud).toBe(false);
 });

 test('with reduced motion the clouds are removed without a camera flight',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await open(page);await progress(page,1,1);
  await expect.poll(async()=>JSON.parse(await page.evaluate(()=>localStorage.getItem('fw:games:fern-rangers:regions-revealed')||'[]')),{timeout:60000}).toContain(1);
  expect((await state(page)).worldView).toBe(false);expect((await state(page)).islands[1].cloud).toBe(false);
 });

 test.describe('phone portrait',()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  test('the island compass and the world map fit and are reachable by touch',async({page})=>{
   await open(page);await progress(page,2,3);
   const box=await compass(page).boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(390);expect(box!.y+box!.height).toBeLessThanOrEqual(844);
   await compass(page).getByRole('button',{name:/world map/i}).tap();
   await expect.poll(async()=>(await state(page)).worldView).toBe(true);await worldFlightDone(page);
   const points=await Promise.all([0,1,2,3,4].map(i=>islandPoint(page,i)));
   for(const p of points){expect(p.x).toBeGreaterThan(0);expect(p.x).toBeLessThan(390);expect(p.y).toBeGreaterThan(60);expect(p.y).toBeLessThan(800);}
   await page.touchscreen.tap(points[1].x,points[1].y);
   await expect.poll(async()=>{const s=await state(page);return s.world===1&&s.loaded&&!s.worldView;},{timeout:90000}).toBe(true);
  });
 });
});
