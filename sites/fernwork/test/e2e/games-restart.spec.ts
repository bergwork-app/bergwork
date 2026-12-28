import {expect, test, type Page} from '@playwright/test';

// Also usable against a packaged/live subpath via PW_BASE_URL and FW_GAMES_PATH.
const gamesPath = process.env.FW_GAMES_PATH || '/tools/games.html';
test.use({hasTouch:true});
const ready = (page: Page, id: string) => page.waitForFunction(id => (window as any).__fwGames?.[id]?.screen === 'play', id);

async function controlledGame(page: Page, baseURL: string) {
  const target = new URL(gamesPath, baseURL), probe = new URL('./__restart_probe__', target);
  await page.route(probe.href, route => route.fulfill({contentType: 'text/html', body: `<!doctype html>
  <link rel="stylesheet" href="${new URL('../assets/kit/tokens.css', target)}"><link rel="stylesheet" href="${new URL('../assets/kit/components.css', target)}"><link rel="stylesheet" href="${new URL('./games.css', target)}">
  <style>html,body{margin:0;height:100%}#host{display:flex;height:100%}</style><div id="host"></div><script type="module">
  import {mountGame} from '${new URL('./js/games/core.js', target)}';
  localStorage.setItem('fw:games:profile:v1',JSON.stringify({v:1,coins:37,games:{'restart-probe':{stars:{'w1-01':2},best:{'w1-01':40},plays:1,seconds:5}}}));
  window.pending=[];window.created=[];window.prefetches=0;
  const game={id:'restart-probe',title:'Restart probe',levels:[{name:'One'},{name:'Two'}],starters:[{id:'a',label:'A'},{id:'b',label:'B'}],
  view3d:async()=>({create:()=>({resize(){},render(){},prefetch(){window.prefetches++},prepare(s){return new Promise(resolve=>pending.push({s,resolve}))}})}),
  create(index,env){const s={index,starter:env.starter,held:false,t:0,result:null,key(code,down){this.held=down;return true},pointer(){},cancelInput(){this.held=false},update(dt){this.t+=dt},render(){},hud(){return {score:0}}};if(!env.preview)created.push(s);return s;}};
  mountGame(document.querySelector('#host'),game).activate();window.probe=window.__fwGames['restart-probe'];
  </script>`}));
  await page.goto(probe.href);await page.waitForFunction(() => (window as any).probe);
}

const completePreparation = async (page: Page) => {
  await page.waitForFunction(() => (window as any).pending.length === 1);
  await page.evaluate(() => (window as any).pending.shift().resolve());
  await ready(page, 'restart-probe');
};

test('HUD restart resets input, preserves the level/starter/profile and does not prepare twice', async ({page, baseURL}) => {
  await controlledGame(page, baseURL!);
  await page.locator('[data-ref=starter]').selectOption('b');
  await page.evaluate(() => {void (window as any).probe.start(1);});await completePreparation(page);
  const restart = page.locator('.gm-hud [data-act=restart]');
  await expect(restart).toBeVisible();await expect(restart).toHaveAccessibleName('Restart level');
  const saved = await page.evaluate(() => localStorage.getItem('fw:games:profile:v1'));
  await page.keyboard.down('ArrowRight');
  await page.evaluate(() => {(window as any).previous=(window as any).probe.session;});
  expect(await page.evaluate(() => (window as any).previous.held)).toBe(true);
  await restart.click();
  // A second queued click must not schedule a second load while the HUD is hidden.
  await restart.dispatchEvent('click');await restart.dispatchEvent('click');
  await page.waitForFunction(() => (window as any).pending.length === 1);
  expect(await page.evaluate(() => ({created:(window as any).created.length,pending:(window as any).pending.length,oldHeld:(window as any).previous.held}))).toEqual({created:2,pending:1,oldHeld:false});
  await completePreparation(page);await page.keyboard.up('ArrowRight');
  for(let n=0;n<2;n++){
    expect(await page.evaluate(() => {const s=(window as any).probe.session;return {index:s.index,starter:s.starter,held:s.held};})).toEqual({index:1,starter:'b',held:false});
    await restart.click();await completePreparation(page);
  }
  expect(await page.evaluate(() => localStorage.getItem('fw:games:profile:v1'))).toBe(saved);
  expect(await page.evaluate(() => (window as any).prefetches)).toBe(0);
  await page.locator('.gm-hud [data-act=pause]').click();
  await expect(page.locator('.gm-pause [data-act=restart]')).toHaveText('Restart level');
  await page.locator('.gm-pause [data-act=restart]').click();await completePreparation(page);
  await page.evaluate(() => (window as any).probe.finish({won:true,stars:3,score:300}));
  const rewarded = await page.evaluate(() => localStorage.getItem('fw:games:profile:v1'));
  await expect(page.locator('.gm-result [data-act=retry]')).toHaveText('Restart level');
  await page.locator('.gm-result [data-act=retry]').click();await completePreparation(page);
  expect(await page.evaluate(() => localStorage.getItem('fw:games:profile:v1'))).toBe(rewarded);
  expect(await page.evaluate(() => (window as any).probe.session.starter)).toBe('b');
});

for(const [id,level] of [['fern-rangers',0],['pips-tower',0],['momo',0],['tanks',0],['fern-rangers',44]] as const){
 test(`${id} level ${level}: direct restart and compact HUD retain level information`,async({page},testInfo)=>{
  test.setTimeout(120_000);
  await page.addInitScript(()=>{
    localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');
    localStorage.setItem('fw:games:profile:v1',JSON.stringify({v:1,coins:77,upgrades:{'pip-hint':1},games:{'fern-rangers':{stars:{'w4-boss':3},best:{},plays:0,seconds:0}}}));
  });
  await page.setViewportSize({width:390,height:820});await page.goto(`${gamesPath}#${id}`);
  await page.waitForFunction(id=>(window as any).__fwGames?.[id],id);
  // Diagnostic starter selection invokes the existing controller change handler;
  // the authored map deliberately keeps its backing DOM select hidden.
  if(id==='momo')await page.locator('[data-ref=starter]').evaluate((element:HTMLSelectElement)=>{element.selectedIndex=1;element.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.evaluate(async({id,level})=>{await (window as any).__fwGames[id].start(level);},{id,level});await ready(page,id);
  const root=page.locator(`.gm-game[data-game="${id}"]`),restart=root.locator('.gm-hud [data-act=restart]');
  await expect(restart).toBeVisible();await expect(restart).toHaveAccessibleName('Restart level');
  if(id==='pips-tower')await expect(root.locator('.gm-hud [data-act=puzzle-hint]')).toBeVisible();
  const before=await page.evaluate(id=>{const g=(window as any).__fwGames[id];(window as any).oldRun=g.session;return {starter:g.session.starter,profile:localStorage.getItem('fw:games:profile:v1'),loads:g.loading().history.length};},id);
  await restart.tap();await ready(page,id);
  const after=await page.evaluate(id=>{const g=(window as any).__fwGames[id];return {starter:g.session.starter,profile:localStorage.getItem('fw:games:profile:v1'),loads:g.loading().history.length,level:g.level,newSession:g.session!==(window as any).oldRun};},id);
  expect(after).toEqual({...before,loads:before.loads+1,level,newSession:true});
  for(const [width,height] of [[320,820],[390,820],[430,820],[820,390]]){
    await page.setViewportSize({width,height});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const layout=await root.locator('.gm-hud').evaluate(hud=>{
      const stage=hud.parentElement!.getBoundingClientRect(),box=hud.getBoundingClientRect();
      const buttons=[...hud.querySelectorAll('button')].filter(e=>{const r=e.getBoundingClientRect(),style=getComputedStyle(e);return !e.hidden&&style.visibility!=='hidden'&&r.width>0&&r.height>0;}).map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,height:r.height};});
      const level=hud.querySelector('.gm-hud__level')!.getBoundingClientRect();
      return {stage:{left:stage.left,right:stage.right},height:box.height,buttons,levelWidth:level.width,overflow:document.documentElement.scrollWidth-innerWidth};
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);expect(layout.height).toBeLessThanOrEqual(64);
    for(const b of layout.buttons){expect(b.width).toBeGreaterThanOrEqual(44);expect(b.height).toBeGreaterThanOrEqual(44);expect(b.left).toBeGreaterThanOrEqual(layout.stage.left);expect(b.right).toBeLessThanOrEqual(layout.stage.right+1);}
    if(!(id==='tanks'&&width>height))expect(layout.levelWidth).toBeGreaterThan(35);
    if(width===320||width>height)await page.screenshot({path:testInfo.outputPath(`${id}-${level}-${width}x${height}.png`)});
  }
 });
}
