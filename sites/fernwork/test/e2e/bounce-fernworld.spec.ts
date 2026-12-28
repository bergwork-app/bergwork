import { test, expect } from '@playwright/test';

test('authored club layers keep aim and wheel phase, Hit compensates the ground, Ghost stays actor-owned', async ({ page }) => {
  await page.route('**/__bounce_layers__', route => route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>'}));
  await page.goto('/__bounce_layers__');
  const result = await page.evaluate(async () => {
    const artPath='/tools/js/games/tanks-art.js', sessionPath='/tools/js/games/tanks.js', threePath='/tools/vendor/three-0.170.0/three.module.min.js';
    const {BounceArt}=await import(artPath);
    const {TankSession}=await import(sessionPath);
    const T=await import(threePath);
    const s=new TankSession(0);s.tanks=s.tanks.filter(t=>!t.team);
    for(const type of ['rookie','scout','zip','miner','banker','swarm','ghost','ace'])s.addTank({team:1,type,x:2,y:2});
    const art=new BounceArt();await art.prepare(s);const root=new T.Group();s.t=5;
    const data: {id: string; aimDelta: number; wheelDelta: number; opacity: number}[]=[];
    for(const tk of s.tanks){
      tk.ang=.3;tk.aim=1;tk.visualTravel=.37;tk.shotAt=-Infinity;const a=art.actor(tk,root);a.pose(tk,s);
      const turret=a.nodes.get('TurretYaw'),wheel=a.nodes.get('WheelsFront')||a.nodes.get('WheelLeft');
      const baseAim=turret.quaternion.clone(),baseWheel=wheel.quaternion.clone();
      tk.shotAt=4.9;a.pose(tk,s);
      data.push({id:a.id,aimDelta:baseAim.angleTo(turret.quaternion),wheelDelta:baseWheel.angleTo(wheel.quaternion),opacity:[...a.materials][0].opacity});
    }
    const actor=art.actors.get(s.player.id);s.player.shotAt=-Infinity;s.player.hitAt=4.88;actor.pose(s.player,s);
    const shadow=actor.socket('GroundShadow');const hit={bodyY:actor.nodes.get('Body').position.y,shadowY:shadow.y};
    art.dispose();return {data,hit};
  });
  expect(result.data).toHaveLength(9);
  for(const a of result.data){expect(a.aimDelta,a.id).toBeLessThan(1e-5);expect(a.wheelDelta,a.id).toBeLessThan(1e-5);expect(a.opacity,a.id).toBe(a.id==='TOY_GHOST'?.085:1);}
  expect(result.hit.bodyY).toBeGreaterThan(0);expect(Math.abs(result.hit.shadowY-.002*1.15)).toBeLessThan(.002);
});

test('a failed canonical toy blocks play with a visible retry instead of an empty figure', async ({ page }) => {
  await page.addInitScript(()=>{localStorage.setItem('oo-cookie-dismissed-v1','1');localStorage.setItem('fw:games:help','{"intro":{"*":1},"tips":{},"off":true}');});
  await page.route('**/articulated/TOY_HAZEL.lo.glb',route=>route.fulfill({status:503,body:'asset unavailable'}));
  await page.goto('/tools/games#tanks');
  await page.waitForFunction(()=>!!(window as any).__fwGames?.tanks);
  await page.evaluate(async()=>{await (window as any).__fwGames.tanks.start(0);});
  const game=page.locator('.gm-game[data-game="tanks"]');
  await expect(game.locator('.gm-loading [data-load="caption"]')).toHaveText('This level could not be loaded. Your progress is saved.');
  await expect(game.locator('.gm-loading [data-load="retry"]')).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__fwGames.tanks.screen)).toBe('loading');
});
