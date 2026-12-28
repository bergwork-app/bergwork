import {expect,test,type Page} from '@playwright/test';
test.use({hasTouch:true,video:'off',launchOptions:{args:['--ozone-platform=headless','--enable-gpu','--ignore-gpu-blocklist','--use-angle=gl']}});

const URL_OF=(id:string)=>(process.env.FW_GAMES_PATH||'/tools/games.html')+'#'+id;
async function ready(page:Page,id:string){
 await page.waitForFunction(id=>{const ow=(window as any).__fwGames?.[id]?.overworld,v=(window as any).__owView,p=v?.wayfinding,r=v?.renderer.domElement.getBoundingClientRect();return ow?.loaded&&p?.complete&&p?.world===ow.world&&p?.selected===ow.selected&&Math.abs(p.width-r.width)<1&&Math.abs(p.height-r.height)<1;},id,{timeout:120000});
 await page.waitForTimeout(150);
}
/** Screen point of a 3D thing in the world (a level gate, the hero, a Fernling) under the perspective camera. */
async function scenePoint(page:Page,kind:'node'|'starter'|'hero',value:any){
 await page.waitForFunction(()=>{const v=(window as any).__owView,p=v?.wayfinding,r=v?.renderer.domElement.getBoundingClientRect();return p?.complete&&p?.world===v.world&&p?.selected===v.selected&&Math.abs(p.width-r.width)<1&&Math.abs(p.height-r.height)<1;},null,{timeout:120000});
 return page.evaluate(({kind,value})=>{
  const v=(window as any).__owView;
  const position=kind==='hero'?v.heroPosition:kind==='node'?v.targets.nodes.find((n:any)=>n.i===value)?.position:v.starters.find((n:any)=>n.id===value)?.position;
  if(!position)throw new Error(`Missing ${kind}: ${JSON.stringify(value)}`);
  const p=v.camera.position.clone().fromArray(position);if(kind==='starter'||kind==='hero')p.y+=.55;
  p.project(v.camera);const r=[...document.querySelectorAll('.gm-ow__canvas')].find((c:any)=>c.getBoundingClientRect().width>0)!.getBoundingClientRect();
  return{x:r.left+(p.x*.5+.5)*r.width,y:r.top+(-p.y*.5+.5)*r.height,stage:{x:r.x,y:r.y,w:r.width,h:r.height}};
 },{kind,value});
}
async function tap(page:Page,kind:'node'|'starter'|'hero',value:any){const p=await scenePoint(page,kind,value);await page.mouse.click(p.x,p.y);}
const game=(page:Page)=>page.locator('.gm-game:visible');
const compass=(page:Page)=>game(page).locator('.gm-ow__compass');
const unlockAll=(page:Page,id:string)=>page.evaluate(async id=>{const path=new URL('./js/games/profile.js',location.href).pathname,p=await import(path);for(let w=1;w<=4;w++){for(let n=1;n<=10;n++)p.game(id).stars[p.levelId(w,n)]=3;p.game(id).stars[p.levelId(w,'boss')]=3;}p.save();},id);

test.describe('The world map is one perspective scene with a real HUD',()=>{
 test.setTimeout(240000);
 test.beforeEach(async({page})=>{await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});});

 test('click starts, dragging does not, a locked region stays locked and returning keeps the selection',async({page})=>{
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  const p=await scenePoint(page,'node',0);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+80,p.y+15,{steps:8});await page.mouse.up();
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].screen)).toBe('menu');
  await page.keyboard.press('PageDown');expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.world)).toBe(0);
  await expect(game(page).locator('[data-ow="lock"]')).toBeVisible();
  await page.keyboard.press('Home');await expect(game(page).locator('[data-ow="lock"]')).toBeHidden();await page.waitForTimeout(900);await tap(page,'node',0);await page.waitForTimeout(1100);await tap(page,'node',0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames['fern-rangers'].screen),{timeout:120000}).toBe('play');
  await page.keyboard.press('Escape');await game(page).locator('[data-act="menu"]:visible').click();await ready(page,'fern-rangers');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.selected)).toBe(0);
  await page.evaluate(()=>location.hash='pips-tower');await ready(page,'pips-tower');await page.evaluate(()=>location.hash='fern-rangers');await ready(page,'fern-rangers');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.selected)).toBe(0);
 });

 test('the one large Play button at the bottom starts the selected level; nothing in the scene is a moving or START sign',async({page})=>{
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  const hud=await page.evaluate(()=>(window as any).__owView.hud);expect(hud.sign).toBe(0);expect(hud.hint).toBe(false);
  expect(await page.evaluate(()=>(window as any).__owView.targets.actions.length)).toBe(0);
  const play=game(page).locator('[data-ow="play"]');await expect(play).toBeVisible();
  const box=(await play.boundingBox())!,stage=(await page.locator('.gm-game:visible .gm-ow__canvas').boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);expect(box.y+box.height).toBeLessThanOrEqual(stage.y+stage.height-40);expect(box.y).toBeGreaterThan(stage.y+stage.height*.55);
  await play.click();await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames['fern-rangers'].screen),{timeout:120000}).toBe('play');
 });

 test('Sound and Overview are HUD buttons on screen, not 3D signs, and they work',async({page})=>{
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  const sound=game(page).locator('[data-ow="sound"]'),reset=game(page).locator('[data-ow="reset"]');
  await expect(sound).toBeVisible();await expect(reset).toBeVisible();
  const was=await sound.getAttribute('aria-pressed');await sound.click();expect(await sound.getAttribute('aria-pressed')).not.toBe(was);await sound.click();
  const near=await page.evaluate(()=>(window as any).__owView.distance);await reset.click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__owView.distance),{timeout:15000}).toBeGreaterThan(near*1.15);
 });

 test('the title card is one aligned block and the tap hint is gone',async({page})=>{
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  const card=(await game(page).locator('.gm-ow__world').boundingBox())!,kicker=(await game(page).locator('.gm-ow__world .gm-ow__kicker').boundingBox())!,line=(await game(page).locator('.gm-ow__world .gm-ow__context').boundingBox())!;
  expect(Math.abs(kicker.x-line.x)).toBeLessThan(1);expect(line.x).toBeGreaterThanOrEqual(card.x);expect(line.x+line.width).toBeLessThanOrEqual(card.x+card.width+1);
  expect(await game(page).locator('.gm-ow__hint').isVisible()).toBe(false);
  expect(await game(page).locator('.gm-ow__context').count()).toBe(1);
 });

 test('Arena Fernlings open directly and can be chosen repeatedly as real figures',async({page})=>{
  await page.goto(URL_OF('momo'));await ready(page,'momo');
  for(const id of ['mossel','plashling','glimmo','mossel']){await tap(page,'hero',null);await expect.poll(()=>page.evaluate(()=>(window as any).__owView.choosingStarter)).toBe(true);await tap(page,'starter',id);await expect.poll(()=>page.evaluate(()=>(window as any).__owView.choosingStarter)).toBe(false);}
  await expect.poll(()=>page.evaluate(()=>(window as any).__owView.hero),{timeout:30000}).toBe('MOSSEL');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('fw:games:starter:momo')!))).toBe('mossel');
 });

 test('Bonus and high levels stay real gates; the return trip uses the two held regions',async({page})=>{
  // Only the region returned to: the neighbours of the region on screen are prefetched at any time.
  let downloads=0;page.on('response',r=>{if(/environments\/sturmbastion\/.*\.glb/.test(r.url()))downloads++;});
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  await unlockAll(page,'fern-rangers');await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.refresh());
  // four regions unlocked at once: the clouds part in one pull-back before the stops can be tapped
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fw:games:fern-rangers:regions-revealed')||'[]').includes(4)&&!(window as any).__owView.worldView,null,{timeout:60000});
  await ready(page,'fern-rangers');
  const bonus=await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.selected);
  await tap(page,'node',bonus);await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames['fern-rangers'].screen),{timeout:120000}).toBe('play');
  await page.keyboard.press('Escape');await game(page).locator('[data-act="menu"]:visible').click();await ready(page,'fern-rangers');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.selected)).toBe(bonus);
  await page.keyboard.press('PageUp');await ready(page,'fern-rangers');
  const before=downloads;
  await compass(page).getByRole('button',{name:/Sturmbastion/}).click();await ready(page,'fern-rangers');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].overworld.world)).toBe(4);expect(downloads).toBe(before);
  expect(await page.evaluate(()=>(window as any).__owView.cachedRegions.length)).toBeLessThanOrEqual(2);
 });

 test('the camera is a perspective camera and zooming out is one continuous move to the world view and back',async({page})=>{
  await page.goto(URL_OF('fern-rangers'));await ready(page,'fern-rangers');
  expect(await page.evaluate(()=>(window as any).__owView.camera.isPerspectiveCamera)).toBe(true);
  const d0=await page.evaluate(()=>(window as any).__owView.distance);
  await compass(page).getByRole('button',{name:/world map/i}).click();
  const samples:number[]=[];for(let i=0;i<8;i++){await page.waitForTimeout(220);samples.push(await page.evaluate(()=>(window as any).__owView.distance));}
  expect(samples.at(-1)).toBeGreaterThan(d0*2);for(let i=1;i<samples.length;i++)expect(samples[i]).toBeGreaterThanOrEqual(samples[i-1]-0.01);
  expect(await page.evaluate(()=>(window as any).__owView.worldView)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(async()=>Math.abs(await page.evaluate(()=>(window as any).__owView.distance)-d0),{timeout:15000}).toBeLessThan(d0*.25);
 });

 test('the Pip phone map: the Overview button and the Play card are reachable by touch and the way back to the path works',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto(URL_OF('pips-tower'));await ready(page,'pips-tower');
  const before=await page.evaluate(()=>(window as any).__owView.distance),reset=game(page).locator('[data-ow="reset"]');
  const r=(await reset.boundingBox())!;expect(r.x).toBeGreaterThan(300);expect(r.x+r.width).toBeLessThan(390);expect(r.width).toBeGreaterThanOrEqual(36);
  const distance=()=>page.evaluate(()=>(window as any).__owView.distance);
  await reset.tap();await expect.poll(distance,{timeout:60000}).toBeGreaterThan(before*1.4);
  // The camera has arrived once two readings a while apart agree.
  await expect.poll(async()=>{const a=await distance();await page.waitForTimeout(300);return Math.abs(await distance()-a);},{timeout:60000}).toBeLessThan(.001);
  await page.screenshot({path:test.info().outputPath('overview-pip-390.png')});
  const node=await scenePoint(page,'node',0);await page.touchscreen.tap(node.x,node.y);
  await expect.poll(distance,{timeout:60000}).toBeLessThan(before*1.15);
  expect(await page.evaluate(()=>(window as any).__fwGames['pips-tower'].screen)).toBe('menu');
  const play=(await game(page).locator('[data-ow="play"]').boundingBox())!;expect(play.x).toBeGreaterThanOrEqual(0);expect(play.x+play.width).toBeLessThanOrEqual(390);expect(play.y+play.height).toBeLessThanOrEqual(844);
 });

 test('Pip travels by the compass and by the next-region button; going back is always there',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto(URL_OF('pips-tower'));await ready(page,'pips-tower');
  await unlockAll(page,'pips-tower');await page.evaluate(()=>(window as any).__fwGames['pips-tower'].overworld.refresh());
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fw:games:pips-tower:regions-revealed')||'[]').includes(3)&&!(window as any).__owView.worldView,null,{timeout:60000});
  await ready(page,'pips-tower');
  for(let i=0;i<3;i++){await page.keyboard.press('PageUp');await ready(page,'pips-tower');}
  await compass(page).getByRole('button',{name:/Sahrun/}).tap();await ready(page,'pips-tower');expect(await page.evaluate(()=>(window as any).__fwGames['pips-tower'].overworld.world)).toBe(1);
  await expect(compass(page).getByRole('button',{name:/Viridis/})).toBeVisible();
  await compass(page).getByRole('button',{name:/Viridis/}).tap();await ready(page,'pips-tower');expect(await page.evaluate(()=>(window as any).__fwGames['pips-tower'].overworld.world)).toBe(0);
  await game(page).locator('[data-ow="play"]').tap();await expect.poll(()=>page.evaluate(()=>(window as any).__fwGames['pips-tower'].screen)).toBe('play');
 });
});
