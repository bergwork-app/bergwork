import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('fw:games:help', '{"intro":{"*":1},"tips":{},"off":true}');
  });
});

test('Bounce retry retains parsed toys and its table; an aborted selection leaves the active board intact', async ({ page }) => {
  await page.goto('/tools/games#tanks');
  await page.waitForFunction(() => !!(window as any).__fwGames?.tanks);
  const result = await page.evaluate(async () => {
    const game = (window as any).__fwGames.tanks;
    await game.start(0);
    const view = (window as any).__glView, art = view.art, table = view.tabletop;
    const resources = art.library.resources.size, first = game.session, player = first.player;
    const firstActor = art.actors.get(player.id);
    const pose = (actor: any) => ({
      position: actor.root.position.toArray(),
      muzzle: actor.socket('MuzzleSocket').toArray(),
      visible: actor.root.visible,
      flashing: actor.flashing,
    });
    const initialPose = pose(firstActor);
    // Same-board retries keep the expensive rig. Exercise an actual disabled pose,
    // then a hidden tank and a reinforcement that must not survive the retry.
    first.t = 3;
    Object.assign(player, { x: player.x + 1, aim: .75, alive: false, disabledAt: 2.8, hitAt: 2.9, flash: 1 });
    const extra = first.addTank({ team: 1, x: 2, y: 2, type: first.tanks[1].type });
    view.drawTanks(first);
    const reinforcement = art.actors.get(extra.id);
    const disabled = firstActor.disabledAim === player.aim && firstActor.transitions.size > 0 && firstActor.flashing;
    first.t += 3;
    view.drawTanks(first);
    const hidden = !firstActor.root.visible;
    await game.start(0);
    const next = game.session.player, actor = art.actors.get(next.id);
    const retry = { art: view.art === art, table: view.tabletop === table,
      resources: art.library.resources.size === resources,
      rig: actor.root === firstActor.root,
      freshPlayer: game.session !== first && next !== player && next.alive && next.hp === next.maxHp,
      resetMotion: actor.disabledAim === null && actor.transitions.size === 0,
      detached: !first.visualMuzzle && !first.visualMine,
      cleanRoster: !reinforcement.root.parent && !art.actors.has(extra.id) && art.actors.size === game.session.tanks.length };
    const newPose = pose(actor);
    const session = game.session, sessionPath = '/tools/js/games/tanks.js';
    const { TankSession } = await import(sessionPath);
    const controller = new AbortController(); controller.abort();
    let aborted = false;
    try { await view.prepare(new TankSession(11), { signal: controller.signal }); }
    catch (error) { aborted = (error as Error).name === 'AbortError'; }
    return { disabled, hidden, initialPose, newPose, retry, aborted, intact: view.prepared === session && view.tabletop === table,
      hooks: typeof session.visualMuzzle === 'function' && typeof session.visualMine === 'function' };
  });
  expect(result.disabled).toBe(true);
  expect(result.hidden).toBe(true);
  expect(result.initialPose).toMatchObject({ visible: true, flashing: false });
  expect(result.newPose).toEqual(result.initialPose);
  expect(result.retry).toEqual({ art: true, table: true, resources: true, rig: true,
    freshPlayer: true, resetMotion: true, detached: true, cleanRoster: true });
  expect(result.aborted).toBe(true); expect(result.intact).toBe(true); expect(result.hooks).toBe(true);
  await page.keyboard.down('d'); await page.keyboard.press('Escape'); await page.keyboard.up('d');
  await expect(page.locator('.gm-host[data-game="tanks"] .gm-pause')).toBeVisible();
  await page.locator('.gm-host[data-game="tanks"] .gm-pause [data-act="resume"]').click();
  expect(await page.evaluate(() => (window as any).__fwGames.tanks.session.keys.r)).toBe(false);
  await page.waitForFunction(() => (window as any).__fwGames.tanks.session.t >= 1.5);
  await expect(page.locator('.gm-host[data-game="tanks"] .gm-hint')).toBeHidden();
});

test('Tower uses the authored gold coin with a camera-facing disk and keeps chest inlay geometry bounded on retry', async ({ page }) => {
  await page.goto('/tools/games#pips-tower');
  await page.waitForFunction(() => !!(window as any).__fwGames?.['pips-tower']);
  const result = await page.evaluate(async () => {
    const game = (window as any).__fwGames['pips-tower']; await game.start(0);
    const view = (window as any).__glView;
    const gold = await view.library.template('GROSCHEN_COIN', 'lo');
    const geometry = view.parts.gem.geometry; geometry.computeBoundingBox();
    const size = geometry.boundingBox.getSize(view.v).toArray();
    const owned = view.geometry.size;
    await game.start(0);
    return { id: gold.id, size, bounded: view.geometry.size === owned,
      label: game.session.hud().label, gold: game.session.hud().score };
  });
  expect(result.id).toBe('GROSCHEN_COIN');
  expect(result.size[0]).toBeGreaterThan(10); expect(result.size[1]).toBeGreaterThan(10);
  expect(result.size[2]).toBeLessThan(2);
  expect(result.bounded).toBe(true); expect(result.label).toMatch(/Goldziel/); expect(result.gold).toBe(0);
});

test('Tower victory retry/next/back and Bounce pause restart/back keep the actual UI route usable', async ({ page }) => {
  test.setTimeout(180_000); // two games' assets are loaded one after the other
  await page.goto('/tools/games#pips-tower');
  await page.waitForFunction(() => !!(window as any).__fwGames?.['pips-tower']);
  await page.evaluate(async () => { await (window as any).__fwGames['pips-tower'].start(0); });
  const tower = page.locator('.gm-host[data-game="pips-tower"]');
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.keyboard.press('Digit1');
    await page.evaluate(() => (window as any).__fwGames['pips-tower'].fastForward(8));
    await page.waitForFunction(() => (window as any).__fwGames['pips-tower'].screen === 'result');
    if (!attempt) {
      await tower.locator('.gm-result [data-act="retry"]').click();
      await page.waitForFunction(() => (window as any).__fwGames['pips-tower'].screen === 'play');
      expect(await page.evaluate(() => (window as any).__fwGames['pips-tower'].session.collected)).toBe(0);
    }
  }
  await tower.locator('.gm-result [data-act="next"]').click();
  await page.waitForFunction(() => (window as any).__fwGames['pips-tower'].screen === 'play');
  expect(await page.evaluate(() => (window as any).__fwGames['pips-tower'].level)).toBe(1);
  await page.keyboard.press('Escape'); await tower.locator('.gm-pause [data-act="menu"]').click();
  await expect(tower.locator('[data-ow="play"]')).toBeVisible();

  await page.goto('/tools/games#tanks');
  await page.waitForFunction(() => !!(window as any).__fwGames?.tanks);
  await page.evaluate(async () => { await (window as any).__fwGames.tanks.start(0); });
  const bounce = page.locator('.gm-host[data-game="tanks"]');
  await page.keyboard.press('Escape'); await bounce.locator('.gm-pause [data-act="restart"]').click();
  await page.waitForFunction(() => (window as any).__fwGames.tanks.screen === 'play');
  expect(await page.evaluate(() => (window as any).__fwGames.tanks.session.shots)).toBe(0);
  await page.keyboard.press('Escape'); await bounce.locator('.gm-pause [data-act="menu"]').click();
  // the map's play control is the START wayfinder in the 3D scene; the canvas answers Enter like the card did
  await bounce.locator('canvas.gm-ow__canvas').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).__fwGames.tanks.screen === 'play');
});
