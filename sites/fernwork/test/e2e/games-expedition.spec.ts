import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

const desktop = { width:1280, height:840 };
const phone = { width:390, height:844 };
const landscape = { width:640, height:360 };

test.use({ viewport:desktop, hasTouch:true, video:'off' });

async function arcade(page:Page, id:string) {
  test.setTimeout(110_000);
  const errors:string[] = [];
  page.on('pageerror', e => errors.push(e.stack || e.message));
  page.on('console', m => {
    if (m.type()==='error' && /three|shader|webgl|\[games\]/i.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1','1');
    localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');
    localStorage.setItem('fw:games:starter:momo','"mossel"');
  });
  await page.goto((process.env.FW_GAMES_PATH || '/tools/games.html')+'#'+id,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(k=>(window as any).__fwGames?.[k]?.overworld?.loaded,id,{timeout:40_000});
  const root=page.locator('.gm-game[data-game="'+id+'"]');
  const at=(s:string)=>root.locator(s);
  const tap=(s:string)=>at(s).tap();
  async function shot(name:string, size?:typeof phone) {
    if(size) await page.setViewportSize(size);
    await page.evaluate(()=>new Promise<void>(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))));
    if(name.startsWith('journal')){
      const offset=await at('[data-ow="book"]').evaluate(dialog=>{
        const {left,top,width,height}=dialog.getBoundingClientRect();
        return Math.max(Math.abs(left+width/2-innerWidth/2),Math.abs(top+height/2-innerHeight/2));
      });
      expect(offset).toBeLessThan(1);
    }
    if(process.env.FW_ARCADE_SHOTS) {
      await page.screenshot({path:join(process.env.FW_ARCADE_SHOTS,id+'-'+name+'.png')});
    }
  }
  async function play() {
    await expect(at('.gm-stage')).toHaveAttribute('data-screen','play',{timeout:35_000});
    expect(await page.evaluate(k=>(window as any).__fwGames[k].gl,id)).toBe(true);
    expect(errors).toEqual([]);
  }
  async function start(i:number) {
    await page.evaluate(async ([k,n])=>{await (window as any).__fwGames[k].start(n);},[id,i] as const);
    await play();
  }
  const ff=(seconds:number)=>page.evaluate(([k,t])=>(window as any).__fwGames[k].fastForward(t),[id,seconds] as const);
  async function leave() {
    await page.keyboard.press('Escape');
    await tap('.gm-pause [data-act="menu"]');
  }
  return {at,tap,start,ff,shot,play,leave,clean:()=>expect(errors).toEqual([])};
}

// On exact retries keep the visible assets. A fresh copy of the simulation
// must drive exactly one submitted frame before start() resolves.
async function repeatRoute(page:Page,id:'momo'|'fern-rangers'){
  const state=await page.evaluate(async k=>{
    const v=(window as any).__glView,g=(window as any).__fwGames[k],s=g.session;
    const pool=v.art??v.arena;
    let draws=0;
    const draw=v.render;
    try{
      v.render=function(...args:any[]){draws++;return draw.apply(this,args);};
      await g.start(0);
    }finally{v.render=draw;}
    return {
      restarted:v.prepareMetrics.restart, retained:pool===(v.art??v.arena),
      reset:g.session!==s && g.session.t===0, draws,
      clear:k==='momo' ? g.session.trials.totalDashes===0 && v.lean===0 :
        v.bullets.count===0 && !g.session.convoy.workshop.ready,
    };
  },id);
  expect(state).toEqual({restarted:true,retained:true,reset:true,draws:1,clear:true});
}

// The depth attachment travels with the retained colour. Render both paths
// without advancing the simulation so moving foreground occluders, glass,
// and the normal z-buffer participate in the comparison.
async function retainedPose(page:Page) {
  const match=await page.evaluate(()=>{
    const {renderer:r,postAA,scene,camera,layer,baker}=(window as any).__glView;
    if(!postAA)return null;
    const source=layer?layer.restore:baker.final, quad=(layer??baker).quad;
    if(!source || !quad.visible)throw Error('Missing still surface');
    const gl=r.getContext() as WebGL2RenderingContext;
    const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
    let used=false;
    const draw=(copied:boolean)=>{
      postAA.render(r,scene,camera,copied?source:null,quad);
      const out=new Uint8Array(w*h*4);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,out);
      return out;
    };
    const handler=quad.onBeforeRender;
    quad.onBeforeRender=()=>{used=true;};
    const a=draw(true);
    const fast=!used;
    used=false;
    const b=draw(false);
    quad.onBeforeRender=handler;
    let diff=0,max=0;
    for(let i=0;i<a.length;i+=4)for(let k=i;k<i+3;k++){
      const d=Math.abs(a[k]-b[k]);
      if(d>2)diff++;
      if(d>max)max=d;
    }
    return {fast,quad:used,err:gl.getError(),diff,max,count:w*h};
  });
  if(match){
    expect(match).toMatchObject({fast:true,quad:true,err:0});
    // A subpixel sample at the boundary of the shifted quad can differ
    // slightly across GPUs. It must not move any appreciable surface.
    expect(match.diff,JSON.stringify(match)).toBeLessThan(match.count/10000);
  }
}

test('two tower campaigns, solve a lock and take back a fall on both boards',async({page})=>{
  const {at,tap,start,ff,shot,leave,clean}=await arcade(page,'pips-tower');
  await page.waitForFunction(()=>(window as any).__owView.retainedFrames>1);
  await shot('map');
  await page.keyboard.press('KeyJ');
  await expect(at('[data-ow="book"]')).toBeVisible();
  await expect(at('[data-ow-level="0"]')).toContainText('Biscuit’s bone');
  await expect(at('[data-ow-level="1"]')).toBeDisabled();
  await shot('journal');
  await page.keyboard.press('Escape');
  await expect(at('[data-ow="book"]')).toBeHidden();
  await start(2);
  await shot('cool-down');
  await retainedPose(page);
  await page.keyboard.press('Digit2');
  await expect(at('.kw-panel')).toBeVisible();
  async function checkLock(minCell:number) {
    const cell = await at('.kw-board i').first().boundingBox();
    expect(cell!.width).toBeGreaterThanOrEqual(minCell);
    expect(cell!.width).toBeCloseTo(cell!.height, 0);
    for (const selector of ['.kw-rim','.kw-back','.kw-options','.kw-moves','.kw-stats']) {
      await expect(at(selector)).toBeInViewport({ratio:1});
    }
  }
  await shot('lock',phone);
  await checkLock(73);
  await shot('lock-small',{width:320,height:568});
  await checkLock(50);
  await page.setViewportSize(phone);
  await tap('[data-kw=hint]');
  await tap('[data-kw="2"]');
  await page.keyboard.press('z');
  await expect(at('[data-kw=undo]')).toBeDisabled();
  await shot('lock-wide',landscape);
  await checkLock(53);
  await tap('[data-kw="2"]');
  await tap('[data-kw="1"]');
  await expect(at('.kw-panel')).toHaveClass(/is-solved/);
  await tap('[data-kw=back]');
  await page.setViewportSize(phone);
  await page.keyboard.press('Digit1');
  await ff(.4);
  await shot('water');
  await tap('[data-kw=rewind]');
  expect(await page.evaluate(()=>{
    const s=(window as any).__fwGames['pips-tower'].session;
    return [s.pulled,s.lock.open];
  })).toEqual([0,true]);
  await leave();
  const clock=at('[data-cup="pips-clockwork"]');
  await clock.tap();
  await expect(clock).toHaveAttribute('aria-pressed','true');
  await start(0);
  await shot('clock');
  await tap('[data-shaft="1"]');
  await ff(1);
  await tap('[data-shaft=undo]');
  expect(await page.evaluate(()=>(window as any).__fwGames['pips-tower'].session.pulled)).toBe(0);
  await tap('[data-shaft="1"]');
  await ff(1);
  // Let the last action settle through the real loop. A level can finish
  // inside a frame. It must not leave two live loops drawing every pose.
  await page.evaluate(()=>{
    const w=window as any, gl=w.__glView, render=gl.render;
    const draws=w.finalFrames=new Map<number,number>();
    gl.render=function(...args:unknown[]) {
      if(w.__fwGames['pips-tower'].screen==='result'){
        const t=Number(document.timeline.currentTime);
        draws.set(t,(draws.get(t)??0)+1);
      }
      return render.apply(gl,args);
    };
  });
  await tap('[data-shaft="0"]');
  await expect(at('.gm-result')).toHaveAttribute('data-won','true');
  await page.waitForFunction(()=>(window as any).finalFrames.size>=6);
  expect(await page.evaluate(()=>{
    const w=window as any, r=w.__fwGames['pips-tower'].session.result;
    return {won:r.won,stars:r.stars,draws:[...w.finalFrames.values()].slice(1,5)};
  })).toEqual({won:true,stars:3,draws:[1,1,1,1]});
  await expect(at('.gm-result .gm-medal')).toContainText('without undo');
  await expect(at('.gm-result .gm-medal')).not.toHaveClass(/is-earned/);
  await start(43);
  await shot('escapement');
  await shot('escapement-wide',landscape);
  expect((await at('.gm-hud').boundingBox())!.height).toBeLessThanOrEqual(64);
  expect((await at('.gm-hud__status').boundingBox())!.height).toBeLessThanOrEqual(126);
  const closeUp=await page.evaluate(()=>{
    const {layout:L}=(window as any).__fwGames['pips-tower'].session;
    return {pitch:52*L.s,first:L.oy+48*L.s,last:L.oy+516*L.s};
  });
  expect(closeUp.pitch).toBeGreaterThan(27);
  expect(closeUp.first).toBeGreaterThan(0);
  expect(closeUp.last).toBeLessThan(landscape.height);
  await shot('escapement-large',desktop);
  const retry=await page.evaluate(async()=>{
    const api=(window as any).__fwGames['pips-tower'], view=(window as any).__glView;
    const wall=view.scenery, hero=view.hero, old=api.session;
    old.pull(1);api.fastForward(.25);
    await api.start(43);
    return [!!wall, wall===view.scenery, hero===view.hero, api.session!==old, api.session.pulled];
  });
  expect(retry).toEqual([true,true,true,true,0]);
  // One punch card can use more handle turns than the shortest physical
  // route. Its notches, timing and reward are independent.
  await tap('.cw-wind');
  for(const key of ['1','4','3'])await tap('[data-shaft="'+(+key-1)+'"]');
  await page.keyboard.press('Shift+2');
  await tap('[data-roll=b]');
  await page.keyboard.press('KeyZ');
  await expect(at('.cw-paper li.is-filled')).toHaveCount(4);
  await tap('[data-roll=b]');
  await page.keyboard.press('2');
  await page.keyboard.press('2');
  await page.keyboard.press('3');
  await tap('[data-roll=d]');
  await tap('[data-shaft="0"]');
  await tap('[data-shaft="1"]');
  await expect(at('.cw-paper li.is-filled')).toHaveCount(11);
  await expect(at('.cw-paper li.is-echo')).toHaveCount(3);
  await shot('punch-card');
  for(const [name,size] of [['roll-wide',landscape],['roll-small',{width:320,height:568}],['roll',phone]] as const) {
    await shot(name,size);
    await expect(at('.gm-hint')).toBeHidden();
    for(const selector of ['.cw-card','.cw-handles','.cw-program [data-roll=go]'])
      await expect(at(selector)).toBeInViewport({ratio:1});
    const free=await page.evaluate(()=>{
      const s=(window as any).__fwGames['pips-tower'].session;
      const {ox,oy,s:k}=s.layout;
      const overlaps=['.cw-card','.cw-handles'].map(sel=>{
        const r=document.querySelector(sel)!.getBoundingClientRect();
        const stage=document.querySelector('.gm-game[data-game="pips-tower"] .gm-stage')!.getBoundingClientRect();
        return r.top-stage.top<oy+516*k&&r.right-stage.left>ox+54*k&&r.left-stage.left<ox+305*k;
      });
      return {turns:s.pulled,overlaps};
    });
    expect(free).toEqual({turns:0,overlaps:[false,false]});
  }
  await tap('[data-roll=go]');
  await ff(24);
  await expect(at('.gm-result')).toHaveAttribute('data-won','true');
  await expect(at('.gm-result')).toContainText('Brass winding key earned');
  await shot('roll-key');
  clean();
});

test('both crews play on the same device, edit a table, then visit all three campaigns',async({page})=>{
  const {at,tap,start,ff,shot,play,leave,clean}=await arcade(page,'tanks');
  await shot('map',phone);
  await tap('.gm-run');
  await expect(at('.dd-choose [data-court]')).toHaveCount(8);
  await shot('tables');
  await tap('[data-court="0"]');
  await play();
  await expect(at('.dd-turn.is-waiting h2')).toContainText('Mint');
  await tap('.dd-turn section button');
  await page.keyboard.press('Digit3');
  expect(await page.evaluate(()=>(window as any).__fwGames.tanks.session.duel.ammo.name)).toBe('Fan');
  await shot('aim',landscape);
  await page.keyboard.press('Space');
  await ff(9);
  await expect(at('.dd-turn.is-waiting h2')).toContainText('Amber');
  await shot('handover');
  await leave();
  await tap('.gm-build');
  await tap('[data-edit=example]');
  await tap('[data-edit=mirror]');
  await tap('[data-edit=undo]');
  await shot('edit-wide');
  await shot('edit',phone);
  const gold = at('.tb-time'), slot = at('.tb-slot');
  await gold.fill('58');
  await gold.blur();
  await slot.selectOption('4');
  await gold.fill('67');
  await gold.blur();
  await slot.selectOption('0');
  await expect(gold).toHaveValue('58');
  await tap('[data-edit=share]');
  await expect(at('.tb-code textarea')).toHaveValue(/^BB1\./);
  await shot('print');
  await tap('[data-edit=dismiss]');
  await tap('[data-edit=play]');
  await play();
  await leave();
  await expect(at('.tb-lab')).toBeVisible();
  await tap('[data-edit=back]');
  expect(await page.evaluate(()=>(window as any).__fwGames.tanks.progress().stars)).toEqual(Array(44).fill(0));
  await tap('[data-cup=tanks-trickshot]');
  await start(0);
  await shot('trickshot');
  await page.setViewportSize(desktop);
  await start(34);
  await shot('trickshot-late');
  await leave();
  await tap('[data-cup=tanks]');
  await page.setViewportSize(phone);
  await start(12);
  await shot('hint');
  await expect(at('.gm-hint')).toBeVisible();
  expect(await at('.gm-hint').evaluate(hint=>{
    const h=hint.getBoundingClientRect();
    const stage=hint.closest('.gm-stage')!.getBoundingClientRect();
    const b=(window as any).__fwGames.tanks.session.pad.btn;
    const x=stage.left+b.x,y=stage.top+b.y;
    return Math.hypot(Math.max(0,h.left-x,x-h.right),Math.max(0,h.top-y,y-h.bottom))-b.r;
  })).toBeGreaterThan(0);
  await page.setViewportSize(desktop);
  await start(0);
  await shot('classic');
  await retainedPose(page);
  const retry=await page.evaluate(async()=>{
    const api=(window as any).__fwGames.tanks, view=(window as any).__glView;
    const table=view.tabletop, old=api.session, crew=view.art.actors.get(old.player.id);
    old.tanks[1].alive=false; old.tanks[1].disabledAt=old.t;
    view.drawTanks(old);
    await api.start(0);
    return [!!table,table===view.tabletop,!!crew,crew===view.art.actors.get(api.session.player.id),
      !old.visualMuzzle,!!api.session.visualMuzzle,api.session.tanks.every((t:any)=>t.alive)];
  });
  expect(retry).toEqual([true,true,true,true,true,true,true]);
  // Replace the save while Classic is suspended, as in the arcade. A new
  // save may have the exact same table drawing, but a different undo stack.
  await page.evaluate(()=>{location.hash='arcade';});
  await page.waitForFunction(()=>(window as any).__fwGames.tanks.screen==='pause');
  await expect(page.locator('body')).not.toHaveClass(/gm-playing/);
  await page.evaluate(async()=>{
    const path='/tools/js/games/profile.js', p=await import(path);
    p.finishLevel('tanks','w1-01',{won:true,stars:3,score:999});
    p.finishLevel('tanks-trickshot','w1-01',{won:true,stars:1,score:500});
    p.importCode(p.exportCode());
    location.hash='tanks';
  });
  await expect(at('.gm-stage')).toHaveAttribute('data-screen','menu');
  await expect(at('[data-cup=tanks] small')).toHaveText('1/44');
  const first=()=>page.evaluate(()=>(window as any).__fwGames.tanks.progress().best[0]);
  expect(await first()).toBe(999);
  await tap('[data-ow="levels"]');
  await expect(at('[data-ow-level="0"]')).toContainText('Best 999');
  await shot('journal',phone);
  await page.keyboard.press('Home');
  await expect(at('[data-ow-level="0"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(at('[data-ow-level="1"]')).toBeFocused();
  await tap('[data-ow-level="0"]');
  await expect(at('[data-ow="book"]')).toBeHidden();
  await expect(at('[data-ow="play"]')).toBeFocused();
  expect(await page.evaluate(()=>(window as any).__owView.selected)).toBe(0);
  await tap('[data-cup=tanks-trickshot]');
  expect(await first()).toBe(500);
  await tap('[data-ow="levels"]');
  await expect(at('[data-ow="book"]')).toContainText('Trickshot');
  await expect(at('[data-ow-level="0"]')).toContainText('Best 500');
  await shot('journal-wide',landscape);
  await tap('[data-journal-close]');
  await tap('[data-cup=tanks-encore]');
  expect(await first()).toBe(0);
  for (const [name,size] of [['short',landscape],['small',{width:320,height:568}],['phone',phone]] as const) {
    await shot('encore-'+name,size);
    const menu=await at('.gm-menu').evaluate(element=>{
      const controls=[...element.querySelectorAll('.gm-cups button,.gm-ow__tools button')].map(b=>b.getBoundingClientRect());
      const rect=element.getBoundingClientRect();
      return controls.every((b,i)=>b.height>=38&&b.width>=34&&b.left>=rect.left&&b.top>=rect.top&&
        b.right<=rect.right+1&&b.bottom<=rect.bottom+1&&controls.slice(0,i).every(c=>
          c.right<=b.left+.25||b.right<=c.left+.25||c.bottom<=b.top+.25||b.bottom<=c.top+.25));
    });
    expect(menu,name).toBe(true);
  }
  await tap('[data-ow="play"]');
  await play();
  await shot('encore');
  expect(await page.evaluate(()=>{
    const s=(window as any).__fwGames.tanks.session;
    return [s.L.name,!!s.encore,!!s.cup];
  })).toEqual(['The Blue Hour',true,false]);
  await page.keyboard.press('Escape');
  await expect(at('.gm-pause .gm-medal')).toContainText('ricochet');
  await tap('.gm-pause [data-act="menu"]');
  await page.setViewportSize(desktop);
  await tap('[data-cup=tanks-trickshot]');
  await tap('.gm-build');
  await expect(gold).toHaveValue('58');
  await expect(at('[data-edit=undo]')).toBeDisabled();
  await slot.selectOption('4');
  await expect(gold).toHaveValue('67');
  clean();
});

test('merge and deploy two parts in the convoy and bank a vault without changing campaign stars',async({page})=>{
  const {at,tap,ff,shot,play,start,clean}=await arcade(page,'fern-rangers');
  await page.waitForFunction(()=>(window as any).__fwGames['fern-rangers'].loading().readyLevel===0,null,{timeout:30_000});
  await tap('[data-ow=play]');
  await play();
  expect(await page.evaluate(()=>{
    const g=(window as any).__fwGames['fern-rangers'];
    return [g.loading().history.at(-1).warm,g.loading().readyLevel,g.session.preview,g.session.sound.on];
  })).toEqual([true,null,false,true]);
  await shot('entry');
  await repeatRoute(page,'fern-rangers');
  await page.setViewportSize(phone);
  await page.evaluate(()=>{
    const g=(window as any).__fwGames['fern-rangers'],s=g.session;
    for(let i=0;i<600&&!s.convoy.workshop.ready;i++)s.update(1/60);
    g.fastForward(0);
  });
  await tap('.cv-build');
  await expect(at('.cv-workshop')).toBeVisible();
  await shot('workshop');
  for(const i of [3,5,5,1])await tap('[data-bay="'+i+'"]');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].session.convoy.workshop.rack[1]?.rank)).toBe(2);
  await shot('workshop-wide',landscape);
  await tap('[data-bay=post]');
  await expect(at('.cv-keep')).toBeVisible();
  await shot('outpost-wide');
  await page.keyboard.press('KeyI');
  await expect(at('[data-fort="0"]')).toHaveClass(/is-cue/);
  await shot('outpost',phone);
  await tap('[data-fort="0"]');
  await page.keyboard.press('Digit2');
  await page.keyboard.press('KeyZ');
  await tap('[data-fort="1"]');
  await tap('[data-fort="1"]');
  await expect(at('.cv-keep')).toHaveClass(/is-gold/);
  await shot('outpost-rescue',{width:320,height:568});
  await tap('[data-fort="wing"]');
  await expect(at('[data-bay=post]')).toHaveText('Biplane');
  await page.setViewportSize(landscape);
  await tap('[data-bay=close]');
  await tap('.cv-focus');
  await expect(at('.cv-focus')).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>{(window as any).__fwGames['fern-rangers'].session.convoy.charge=100;});
  await tap('.cv-boost');
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].session.convoy.boost)).toBeGreaterThan(0);
  await shot('convoy',phone);
  expect(await ff(120)).toMatchObject({won:true});
  await tap('.gm-result [data-act="menu"]');
  const stars=()=>page.evaluate(()=>(window as any).__fwGames['fern-rangers'].progress().stars);
  const old=await stars();
  await tap('[data-ow="levels"]');
  await expect(at('[data-journal-total]')).toContainText('1/11 pennants');
  await shot('journal-pennant');
  await tap('[data-journal-close]');
  await tap('.gm-run');
  await play();
  expect(await page.evaluate(()=>(window as any).__fwGames['fern-rangers'].loading().history.at(-1).warm)).toBe(false);
  await shot('run');
  await page.evaluate(()=>{
    const g=(window as any).__fwGames['fern-rangers'],s=g.session;
    // Drive through all eight gates, then focus fire on the centre lock.
    for(let i=0;i<60*45&&!s.result&&!s.intermission;i++){
      s.tx=s.pos<57?-1.35:s.pos<115?1.35:s.pos<148?-1.3:1.4;
      if(s.pos>180){s.tx=0;s.convoy.focused=true;}
      s.update(1/60);
    }
    g.fastForward(0);
  });
  await expect(at('.cv-vault')).toBeVisible();
  await shot('bank');
  await tap('.cv-vault footer button:first-child');
  await expect(at('.gm-result')).toHaveAttribute('data-won','true');
  expect(await stars()).toEqual(old);
  await tap('.gm-result [data-act="menu"]');
  await expect(at('.gm-run small')).toHaveText(/^Best [\d,]+$/);
  await start(44);
  await tap('[data-signal="0"]');
  await expect(at('[data-signal="0"]')).toHaveClass(/is-lit/);
  await expect(at('.cv-panel')).not.toBeVisible();
  await shot('beacon',phone);
  await page.keyboard.press('h');
  await expect(at('.gm-help')).toContainText('Leuchtfeuer');
  await page.keyboard.press('Escape');
  await ff(8);
  await page.keyboard.press('Digit2');
  await expect(at('[data-signal="1"]')).toHaveClass(/is-lit/);
  await shot('harbour',desktop);
  await start(43);
  await page.evaluate(()=>{
    const g=(window as any).__fwGames['fern-rangers'],s=g.session;
    for(let i=0;i<600&&!s.convoy.workshop.ready;i++)s.update(1/60);
    g.fastForward(0);
  });
  await page.keyboard.press('KeyT');
  await expect(at('.cv-keep')).toBeVisible();
  await shot('outpost-late',desktop);
  await shot('outpost-small',{width:320,height:568});
  const fitsOutpost=()=>at('.cv-keep').evaluate(el=>({
    width:el.scrollWidth<=el.clientWidth+1,height:el.scrollHeight<=el.clientHeight+1,
  }));
  expect(await fitsOutpost()).toEqual({width:true,height:true});
  await shot('outpost-last',landscape);
  for(const n of '2322231133')await page.keyboard.press('Digit'+n);
  await expect(at('.cv-keep')).toHaveClass(/is-gold/);
  await shot('outpost-win');
  expect(await fitsOutpost()).toEqual({width:true,height:true});
  await shot('outpost-medal',{width:320,height:568});
  expect(await fitsOutpost()).toEqual({width:true,height:true});
  await page.keyboard.press('Digit6');
  await expect(at('[data-bay=post]')).toHaveText('Airship');
  await tap('[data-bay=close]');
  await shot('outpost-lift',desktop);
  await start(0);
  await expect(at('.sb-orders')).not.toBeVisible();
  await expect(at('.cv-panel')).toBeVisible();
  clean();
});

test('a dash and a power respond to touch, and both kinds of draft wake the arena',async({page,browserName})=>{
  const {at,tap,start,ff,shot,play,leave,clean}=await arcade(page,'momo');
  await start(0);
  await shot('arena');
  await repeatRoute(page,'momo');
  await page.setViewportSize(phone);
  const fire=at('.at-disc');
  await expect(fire).toBeVisible();
  if(browserName==='chromium'){
    const pad=await fire.boundingBox();
    const stage=await at('.gm-stage').boundingBox();
    if(!stage || !pad)throw Error('Missing arena controls');
    const hint=at('.gm-hint');
    await expect(hint).toBeVisible();
    const card=await hint.boundingBox();
    if(!card)throw Error('Missing arena hint');
    expect(card.x+card.width<=pad.x || card.y+card.height<=pad.y ||
      pad.x+pad.width<=card.x || pad.y+pad.height<=card.y).toBe(true);
    const cdp=await page.context().newCDPSession(page);
    const left={id:1,x:stage.x+stage.width*.28,y:stage.y+stage.height*.58};
    const right={id:2,x:pad.x+pad.width*.5,y:pad.y+pad.height*.5};
    try {
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[left,right]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[
        {...left,x:left.x+40},{...right,x:right.x-67,y:right.y-37},
      ]});
      await page.waitForFunction(()=>{
        const s=(window as any).__fwGames.momo.session;
        return s.inX>.5 && s.trials.disc.aim?.manual && s.trials.disc.dx<-.5;
      });
      await shot('disc');
    } finally {
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await cdp.detach();
    }
    await page.waitForFunction(()=>{
      const s=(window as any).__fwGames.momo.session;
      return !s.stick && !s.trials.disc.aim && s.trials.disc.throws===1;
    });
    await start(0);
  }
  await tap('.at-disc');
  expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.trials.disc.throws)).toBe(1);
  await tap('.at-sprint');
  await ff(.35);
  await page.evaluate(()=>{(window as any).__fwGames.momo.session.trials.energy=100;});
  await tap('.at-gift');
  await shot('gift');
  expect(await page.evaluate(()=>{
    const {totalDashes,casts}=(window as any).__fwGames.momo.session.trials;
    return [totalDashes,casts];
  })).toEqual([1,1]);
  const then=await page.evaluate(()=>{
    const g=(window as any).__fwGames.momo,s=g.session;
    s.trials.pending=1;
    s.trials.draftRelic(s);
    g.fastForward(.65);
    return s.t;
  });
  await shot('relic');
  const centre=await page.evaluate(()=>{
    const r=(window as any).__fwGames.momo.session.cardRects[1];
    const c=document.querySelector('.gm-game[data-game=momo] .gm-stage')!.getBoundingClientRect();
    return {x:c.x+r.x+r.w/2,y:c.y+r.y+r.h/2};
  });
  await page.mouse.move(centre.x,centre.y);
  await page.waitForFunction(()=>(window as any).__fwGames.momo.session.choice.sel===1);
  await page.keyboard.press('Digit1');
  await page.waitForFunction(t=>{
    const s=(window as any).__fwGames.momo.session;
    return s.trials.relicCount===1 && s.t>t;
  },then);
  await page.evaluate(()=>{
    const g=(window as any).__fwGames.momo,s=g.session;
    s.t=7;
    s.kill(s.spawnEnemy('zorbling',s.x,s.y,false));
    s.t+=2;
    g.fastForward(.1);
  });
  await tap('.at-party');
  await shot('orders');
  await tap('[data-order=camp]');
  expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.trials.friends.order)).toBe('camp');
  await page.keyboard.press('t');
  await shot('orders-wide',landscape);
  await page.keyboard.press('Digit2');
  expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.trials.friends.order)).toBe('flank');
  await leave();
  await tap('.gm-run');
  await play();
  await expect(at('.gm-hint')).toBeVisible();
  expect(await at('.gm-hint').evaluate(el=>{
    const a=el.getBoundingClientRect();
    const buttons=el.closest('.gm-stage')!.querySelectorAll('.at-actions button');
    return buttons.length===3 && Array.from(buttons).every(b=>{
      const r=b.getBoundingClientRect();
      return a.right<=r.left||a.left>=r.right||a.bottom<=r.top||a.top>=r.bottom;
    });
  })).toBe(true);
  await shot('watch');
  await page.evaluate(()=>{
    const g=(window as any).__fwGames.momo,s=g.session;
    s.night.offer(s);g.fastForward(.65);
  });
  await shot('watch-draft',landscape);
  await page.keyboard.press('Digit1');
  await page.waitForFunction(()=>(window as any).__fwGames.momo.session.night.round===2);
  await page.setViewportSize(desktop);
  await start(43);
  await ff(2);
  await shot('guardian');
  clean();
});

test('a quiet island only redraws for input, a transition or a newly loaded model',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  const {at,tap,shot,clean}=await arcade(page,'pips-tower');
  const settle=()=>page.waitForFunction(()=>{
    const map=(window as any).__owView;
    return map.running===false&&map.wayfinding?.complete&&map.sceneryReady;
  });
  const matrix=()=>page.evaluate(()=>(window as any).__owView.camera.matrixWorld.elements.slice());
  await settle();
  const near=await matrix();
  const draws=await page.evaluate(async()=>{
    const r=(window as any).__owView.renderer;
    let count=0;
    const render=r.render;
    try {
      r.render=function(...args:any[]){count++;return render.apply(this,args);};
      for(let n=0;n<6;n++)await new Promise<void>(ok=>requestAnimationFrame(()=>ok()));
    } finally {r.render=render;}
    return count;
  });
  expect(draws).toBe(0);
  await tap('[data-ow=reset]');
  await settle();
  const far=await matrix();
  expect(far).not.toEqual(near);
  await page.mouse.move(desktop.width/2,desktop.height/2);
  await page.mouse.wheel(0,-95);
  await page.waitForFunction((previous:number[])=>{
    const v=(window as any).__owView;
    return v.camera.matrixWorld.elements.some((n:number,i:number)=>n!==previous[i]);
  },far);
  await settle();
  await tap('[data-cup=pips-clockwork]');
  await tap('[data-ow="levels"]');
  await expect(at('[data-ow-level="0"]')).toContainText('Key · 2 notches');
  await expect(at('[data-journal-total]')).toContainText('0/11 keys');
  await shot('journal-keys',{width:320,height:568});
  await tap('[data-ow-level="0"]');
  await settle();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(()=>(window as any).__owView.running);
  await page.keyboard.press('KeyJ');
  await expect(at('[data-ow=book]')).toBeVisible();
  await page.waitForFunction(()=>!(window as any).__owView.running);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>(window as any).__owView.running);
  clean();
});

test('Sunball crosses both orientations, plays a charged goal, and hands the pitch back to Arena',async({page})=>{
  const {at,tap,start,shot,leave,play,clean}=await arcade(page,'momo');
  await tap('[data-cup=momo-sunball]');
  await expect(at('[data-cup=momo-sunball]')).toHaveAttribute('aria-pressed','true');
  await shot('sun-map',phone);
  await start(0);
  await shot('sun-debut');
  await expect(at('.sb-panel')).toBeVisible();
  await expect(at('.sb-plan')).toContainText('★★★ 0:21');
  await tap('.sb-dash');
  await page.waitForFunction(()=>(window as any).__fwGames.momo.session.match.mine);
  await expect(at('.sb-plan')).toBeHidden();
  await page.keyboard.down('q');
  await page.waitForFunction(()=>(window as any).__fwGames.momo.session.match.charge===1);
  await shot('sun-aim');
  await page.keyboard.up('q');
  await expect(at('.gm-stage')).toHaveAttribute('data-screen','result',{timeout:10_000});
  expect(await page.evaluate(()=>{
    const a=(window as any).__fwGames.momo;
    return [a.session.result.stars,a.session.match.powerGoals,a.session.match.home,a.session.match.away];
  })).toEqual([3,1,1,0]);
  await tap('.gm-result [data-act="menu"]');
  await expect(at('[data-cup=momo-sunball] small')).toHaveText('1/44');
  await expect(at('[data-cup=momo] small')).toHaveText('0/44');
  for(const [i,name] of [[10,'meadow'],[21,'sand'],[32,'ice'],[43,'foundry']] as const){
    await start(i);
    await shot('sun-'+name,desktop);
    if(i===43){
      for(const size of [phone,landscape,{width:320,height:568}]){
        await shot('sun-final-'+size.width,size);
        const fitted=await page.evaluate(()=>{
          const v=(window as any).__glView,a=(window as any).__fwGames.momo;
          const s=a.session,project=v.projectFn();
          const canvas=v.renderer.domElement.getBoundingClientRect();
          const control=document.querySelector('.gm-game[data-game=momo] .sb-actions')!.getBoundingClientRect();
          const r={x:control.x-canvas.x,y:control.y-canvas.y};
          const note=document.querySelector('.gm-game[data-game=momo] .sb-plan')!.getBoundingClientRect();
          const points=[[6.4,9.4],[-6.4,9.4],[6.4,-9.4],[-6.4,-9.4]];
          const fit=points.every(([x,y])=>{
            const q=project(x,y,0);
            const p=v.groundAt(q.x,q.y);
            return q.s>0 && q.x>=0&&q.y>=0&&q.x<=canvas.width&&q.y<=canvas.height&&
              (s.match.sideways?q.x<r.x&&q.x+canvas.x>note.right:q.y<r.y&&q.y+canvas.y<note.y)&&Math.hypot(p.x-x,p.y-y)<.01;
          });
          return {fit,time:s.match.clock,sideways:s.match.sideways,players:s.match.players.length};
        });
        expect(fitted).toEqual({fit:true,time:0,sideways:size.width>size.height,players:6});
      }
      await page.setViewportSize(landscape);
      await page.keyboard.down('d');
      await page.waitForFunction(()=>(window as any).__fwGames.momo.session.y<2.1);
      await page.keyboard.up('d');
      await tap('.sb-pass');
      expect(await page.evaluate(()=>(window as any).__fwGames.momo.session.match.calls)).toBe(1);
      await shot('sun-rally');
    }
    await leave();
  }
  await tap('[data-cup=momo]');
  await start(0);
  expect(await page.evaluate(()=>{
    const v=(window as any).__glView,s=(window as any).__fwGames.momo.session;
    return [!s.match,!!s.trials,!!v.arena.court,v.camera.fov,v.camera.projectionMatrix.elements[8]];
  })).toEqual([true,true,true,36,0]);
  await expect(at('.sb-panel')).toBeHidden();
  await expect(at('.at-panel')).toBeVisible();
  await leave();
  await tap('[data-cup=momo-sunball]');
  await tap('.gm-run');
  await play();
  expect(await page.evaluate(()=>{
    const s=(window as any).__fwGames.momo.session;
    return !!s.night&&!s.match;
  })).toBe(true);
  clean();
});

test.describe('native device pixels',()=>{
  test.use({viewport:phone,deviceScaleFactor:2});
  test('the tower and the village stay opaque on high-density phones',async({page})=>{
    const {at,start,shot,clean}=await arcade(page,'pips-tower');
    await start(2);
    expect(await page.evaluate(()=>[(window as any).__glView.postAA===null,devicePixelRatio])).toEqual([true,2]);
    for(const size of [phone,landscape]){
      await shot('village-2x-'+size.width,size);
      // Read the compositor output. Reading the opaque GL canvas alone
      // can report alpha=255 even when the browser presents white scenery.
      const photo=await at('.gm-stage').screenshot({scale:'css'});
      const coverage=await page.evaluate(async data=>{
        const img=new Image();
        img.src='data:image/png;base64,'+data;
        await img.decode();
        const c=document.createElement('canvas');
        c.width=img.width;c.height=img.height;
        const g=c.getContext('2d')!;
        g.drawImage(img,0,0);
        const box=g.getImageData(0,0,c.width,c.height).data;
        let ink=0,total=0;
        for(let y=Math.floor(c.height*.34);y<c.height*.77;y+=3){
          for(let x=0;x<c.width;x+=3){
            const i=(y*c.width+x)*4;
            if(Math.min(box[i],box[i+1],box[i+2])<210)ink++;
            total++;
          }
        }
        return ink/total;
      },photo.toString('base64'));
      expect(coverage).toBeGreaterThan(.55);
    }
    clean();
  });
});
