import { expect, test, type Page } from '@playwright/test';

// Fernworld Games (tools/games.html): games load in the kit shell, take touch / mouse / keyboard input, and levels
// can be won, saved and continued. Runs on desktop Chromium (1440 × 900), Pixel 7 (project "mobile") and real WebKit
// with iPhone 13 emulation (project "iphone"). Levels are fast-forwarded through the page's test hook
// (window.__fwGames) once the real input has been checked.

type Pt = { x: number; y: number };

async function fresh(page: Page, isMobile: boolean) {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  // Clear storage once per test (not on reload: progress must survive it) and keep the storage notice away.
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem('gm-test-reset')) { localStorage.clear(); sessionStorage.setItem('gm-test-reset', '1'); }
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.setItem('fw:games:help', '{"intro":{"*":1},"tips":{},"off":true}'); // help card and tips: games-help.spec.ts
    } catch {}
  });
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

async function press(page: Page, locator: ReturnType<Page['locator']>, isMobile: boolean) {
  if (isMobile) await locator.tap(); else await locator.click();
}

/** A finger drag on the canvas: CDP touch events on Chromium, the pointer events a finger produces on WebKit. */
async function touchDrag(page: Page, from: Pt, to: Pt, steps = 10, surface = '.gm-game:visible .gm-canvas:not(.gm-canvas--gl)') {
  const engine = page.context().browser()?.browserType().name();
  if (engine === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps, y = from.y + ((to.y - from.y) * i) / steps;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    return;
  }
  const canvas = page.locator(surface);
  const init = (p: Pt) => ({ pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: p.x, clientY: p.y, bubbles: true });
  await canvas.dispatchEvent('pointerdown', init(from));
  for (let i = 1; i <= steps; i++) {
    await canvas.dispatchEvent('pointermove', init({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }));
    await page.waitForTimeout(16);
  }
  await canvas.dispatchEvent('pointerup', init(to));
}

const gr = (page: Page) => page.evaluate(() => {
  const g = (window as any).__fwGames['fern-rangers'];
  return { screen: g.screen, level: g.level, px: g.session?.px ?? 0, n: g.session?.n ?? 0, progress: g.progress() };
});
const pr = (page: Page) => page.evaluate(() => {
  const g = (window as any).__fwGames['pips-tower'];
  return { screen: g.screen, level: g.level, pins: g.session?.pins.map((p: any) => p.state) ?? [], progress: g.progress() };
});

/**
 * Wait for the actual authored map in full detail with its camera at rest, not just its early DOM card or renderer
 * constructor (the same condition as games-overworld-scene.spec.ts; software WebGL streams the full detail slowly).
 */
async function readyMap(page: Page, id: string) {
  await page.waitForFunction(id => {
    const ow = (window as any).__fwGames?.[id]?.overworld, p = (window as any).__owView?.wayfinding;
    return !!ow?.loaded && !!p?.complete && p.world === ow.world && p.selected === ow.selected;
  }, id, { timeout: 90_000 });
}

/** Screen point of the hero or an Arena Fernling standing on the map (games-overworld-scene.spec.ts scenePoint). */
async function scenePoint(page: Page, kind: 'hero' | 'starter', id?: string) {
  return page.evaluate(({ kind, id }) => {
    const v = (window as any).__owView;
    const position = kind === 'hero' ? v.heroPosition : v.starters.find((s: any) => s.id === id && s.visible)?.position;
    if (!position) throw new Error(`Missing ${kind} on the map: ${id ?? ''}`);
    const p = v.camera.position.clone().fromArray(position); p.y += .55; p.project(v.camera);
    const r = [...document.querySelectorAll('.gm-ow__canvas')].find(c => c.getBoundingClientRect().width > 0)!.getBoundingClientRect();
    return { x: r.left + (p.x * .5 + .5) * r.width, y: r.top + (-p.y * .5 + .5) * r.height };
  }, { kind, id });
}
async function tapScene(page: Page, kind: 'hero' | 'starter', id: string | undefined, isMobile: boolean) {
  const p = await scenePoint(page, kind, id);
  if (isMobile) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
}

async function readyRun(page: Page, id: string) {
  await expect.poll(() => page.evaluate(id => (window as any).__fwGames[id].screen, id), { timeout: 30_000 }).toBe('play');
  expect(await page.evaluate(id => (window as any).__fwGames[id].gl, id)).toBe(true);
}

/** Start with the large Play button of the map card (the map has no 3D START sign), then await real assets. */
async function playFromMenu(page: Page, id: string, isMobile: boolean) {
  await readyMap(page, id);
  await press(page, page.locator(`.gm-game[data-game="${id}"] [data-ow="play"]`), isMobile);
  await readyRun(page, id);
}

async function stageBox(page: Page) {
  return (await page.locator('.gm-game:visible .gm-stage').boundingBox())!;
}

test.describe('Fernwork Games', () => {
  // Headless browsers render WebGL in software (SwiftShader / WPE), so frames are slow there; real devices are not.
  test.setTimeout(120_000);
  test('the page loads both games in the kit shell, the overworld starts at level 1', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    await page.goto('/tools/games#fern-rangers');
    await expect(page.locator('.fw-appbar')).toBeVisible();
    const menu = page.locator('.gm-game[data-game="fern-rangers"] .gm-menu');
    await expect(menu).toBeVisible();
    // Each game has its own authored map; the level list remains available to screen readers.
    const ow = menu.locator('.gm-ow');
    await expect(ow).toBeVisible({ timeout: 20_000 });
    await readyMap(page, 'fern-rangers');
    await expect(ow.locator('[data-ow="world"]')).toHaveText('Viridis');
    const levels = ow.locator('[data-ow-level]');
    await expect(levels).toHaveCount(11); // Current region; the other four are physical travel destinations.
    await expect(ow.locator('[data-ow=stars]')).toHaveText('0 / 165');
    for (let i = 1; i < 11; i++) await expect(levels.nth(i)).toBeDisabled();
    await page.keyboard.press('PageDown');
    await expect(ow.locator('[data-ow=lock]')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__fwGames['fern-rangers'].overworld.world)).toBe(0);
    await expect(ow.locator('[data-ow="card"]')).toContainText('Level 1-1');
    // The 3D view (Three.js, WebGL) takes over from the 2D fallback.
    await expect.poll(() => page.evaluate(() => (window as any).__fwGames['fern-rangers'].gl), { timeout: 15_000 }).toBe(true);
    await expect(levels.first()).toBeEnabled();
    await expect(levels.nth(1)).toBeDisabled();
    // The stage fills the screen below the header and the page itself does not scroll.
    const box = await stageBox(page);
    const vh = page.viewportSize()!.height;
    expect(box.y + box.height).toBeLessThanOrEqual(vh + 1);
    expect(box.height).toBeGreaterThan(vh * 0.6);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);

    await page.evaluate(() => { location.hash = 'pips-tower'; });
    const pinMenu = page.locator('.gm-game[data-game="pips-tower"] .gm-menu');
    await expect(pinMenu).toBeVisible();
    await readyMap(page, 'pips-tower');
    await expect(pinMenu.locator('.gm-title')).toHaveText('Pip’s Tower');
    await expect(pinMenu.locator('[data-ow-level]')).toHaveCount(11, { timeout: 20_000 });
    await expect(pinMenu.locator('[data-ow="world"]')).toHaveText('Viridis');
    await expect.poll(() => page.evaluate(() => (window as any).__fwGames['pips-tower'].gl), { timeout: 15_000 }).toBe(true);
    await expect(page).toHaveTitle(/Pip’s Tower — Games/);
    // The category is in the registry: the command bar finds the games.
    expect(errors).toEqual([]);
  });

  test('every game has a full screen toggle', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    await page.goto('/tools/games#fern-rangers');
    const stage = page.locator('.gm-game[data-game="fern-rangers"] .gm-stage');
    const btn = stage.locator('.gm-fs');
    await expect(btn).toBeVisible();
    await press(page, btn, isMobile);
    await expect(stage).toHaveClass(/is-fullscreen/);
    const vp = page.viewportSize()!;
    await expect.poll(async () => (await stage.boundingBox())!.height, { timeout: 20_000 }).toBeGreaterThan(vp.height - 2);
    await press(page, btn, isMobile);
    await expect(stage).not.toHaveClass(/is-fullscreen/);
  });

  test('the map sound button mutes every game and persists through reload', async ({ page, isMobile }) => {
    test.setTimeout(300_000); // four maps and four level starts in software WebGL
    await fresh(page, isMobile);
    await page.goto('/tools/games#fern-rangers');
    await readyMap(page, 'fern-rangers');
    await press(page, page.locator('.gm-game[data-game="fern-rangers"] [data-ow="sound"]'), isMobile);
    await expect(page.locator('.gm-game[data-game="fern-rangers"] [data-ow="sound"]')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('m');
    await expect(page.locator('.gm-game[data-game="fern-rangers"] [data-ow="sound"]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('m');
    await expect(page.locator('.gm-game[data-game="fern-rangers"] [data-ow="sound"]')).toHaveAttribute('aria-pressed', 'false');
    for (const id of ['fern-rangers', 'pips-tower', 'momo', 'tanks']) {
      await page.evaluate(id => { location.hash = id; }, id);
      await readyMap(page, id);
      await expect(page.locator(`.gm-game[data-game="${id}"] [data-ow="sound"]`)).toHaveAttribute('aria-pressed', 'false');
      await playFromMenu(page, id, isMobile);
      expect(await page.evaluate(id => (window as any).__fwGames[id].session.sound.on, id)).toBe(false);
      await press(page, page.locator(`.gm-game[data-game="${id}"] .gm-hud [data-act="pause"]`), isMobile);
      const pauseSound = page.locator(`.gm-game[data-game="${id}"] .gm-pause [data-act="sound"]`);
      await expect(pauseSound).toBeVisible();
      await press(page, pauseSound, isMobile);
      expect(await page.evaluate(id => (window as any).__fwGames[id].session.sound.on, id)).toBe(true);
      await press(page, pauseSound, isMobile);
      expect(await page.evaluate(id => (window as any).__fwGames[id].session.sound.on, id)).toBe(false);
      await press(page, page.locator(`.gm-game[data-game="${id}"] .gm-pause [data-act="menu"]`), isMobile);
    }
    await page.reload();
    await readyMap(page, 'tanks');
    await expect(page.locator('.gm-game[data-game="tanks"] [data-ow="sound"]')).toHaveAttribute('aria-pressed', 'false');
    await press(page, page.locator('.gm-game[data-game="tanks"] [data-ow="sound"]'), isMobile);
    await playFromMenu(page, 'tanks', isMobile);
    expect(await page.evaluate(() => (window as any).__fwGames.tanks.session.sound.on)).toBe(true);
  });

  test('Bounce Brigade: drive with keys or a thumb, aim and fire with the mouse or a tap, clear the arena', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    await page.goto('/tools/games#tanks');
    await playFromMenu(page, 'tanks', isMobile);
    const tk = () => page.evaluate(() => { const g = (window as any).__fwGames.tanks; const s = g.session; return { screen: g.screen, x: s?.player.x ?? 0, y: s?.player.y ?? 0, shots: s?.shots ?? 0 }; });
    await expect.poll(async () => (await tk()).screen).toBe('play');
    // past the countdown; the enemy holds its fire while we test the controls (headless frames are slow)
    await page.evaluate(() => { const g = (window as any).__fwGames.tanks; g.fastForward(1.5); for (const t of g.session.tanks) if (t.team === 1) t.cd = 1e9; });
    const box = await stageBox(page);
    if (isMobile) {
      // a tap on the right half fires there; the left half is a floating stick
      await page.locator('.gm-game[data-game="tanks"] .gm-canvas:not(.gm-canvas--gl)').tap({ position: { x: box.width * 0.75, y: box.height * 0.3 } });
      await expect.poll(async () => (await tk()).shots, { timeout: 20_000 }).toBeGreaterThan(0);
      const start = await tk();
      const from = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.6 };
      await touchDrag(page, from, { x: from.x, y: from.y - 60 }, 90);
      const t = await tk();
      expect(Math.hypot(t.x - start.x, t.y - start.y)).toBeGreaterThan(0.2);
    } else {
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);
      await expect.poll(async () => (await tk()).shots, { timeout: 20_000 }).toBeGreaterThan(0);
      const start = await tk();
      await page.keyboard.down('KeyW');
      await expect.poll(async () => (await tk()).y, { timeout: 20_000 }).toBeLessThan(start.y - 0.3);
      await page.keyboard.up('KeyW');
    }
    // every enemy tank down: the level is won and the result card shows
    await page.evaluate(() => { const s = (window as any).__fwGames.tanks.session; for (const t of s.tanks) if (t.team === 1) s.hitTank(t, {}); });
    await page.evaluate(() => (window as any).__fwGames.tanks.fastForward(2));
    await expect(page.locator('.gm-game[data-game="tanks"] .gm-result')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.gm-game[data-game="tanks"] .gm-result')).toHaveAttribute('data-won', 'true');
    expect(errors).toEqual([]);
  });

  test('Fern Rangers: the squad steers with touch, mouse and keyboard', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    await page.goto('/tools/games#fern-rangers');
    await playFromMenu(page, 'fern-rangers', isMobile);
    await expect.poll(async () => (await gr(page)).screen).toBe('play');
    await expect(page.locator('.gm-game[data-game="fern-rangers"] .gm-hud')).toBeVisible();
    const box = await stageBox(page);
    const y = box.y + box.height * 0.75;
    if (isMobile) {
      // On phones the page header gives its row to the game while a level runs.
      await expect(page.locator('.gm-main > .page-header')).toBeHidden();
      await touchDrag(page, { x: box.x + box.width * 0.5, y }, { x: box.x + box.width * 0.15, y });
      await expect.poll(async () => (await gr(page)).px, { timeout: 20_000 }).toBeLessThan(-0.8);
      await touchDrag(page, { x: box.x + box.width * 0.3, y }, { x: box.x + box.width * 0.9, y });
      await expect.poll(async () => (await gr(page)).px, { timeout: 20_000 }).toBeGreaterThan(0.8);
    } else {
      await page.mouse.move(box.x + box.width * 0.5 - 220, y);
      await expect.poll(async () => (await gr(page)).px, { timeout: 20_000 }).toBeLessThan(-1);
      await page.mouse.move(box.x + box.width * 0.5, y - 200);
      await page.keyboard.down('ArrowRight');
      await expect.poll(async () => (await gr(page)).px, { timeout: 20_000 }).toBeGreaterThan(1);
      await page.keyboard.up('ArrowRight');
      // Esc pauses and resumes.
      await page.keyboard.press('Escape');
      await expect(page.locator('.gm-game[data-game="fern-rangers"] .gm-pause')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await gr(page)).screen).toBe('play');
    }
    // The squad keeps firing: something dies within a few seconds of game time.
    await page.evaluate(() => (window as any).__fwGames['fern-rangers'].fastForward(8));
    expect(await page.evaluate(() => (window as any).__fwGames['fern-rangers'].session.kills)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('Fernling-Arena: physical starter selection, actual movement, help, defeat and retry retain the Fernling', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    await page.goto('/tools/games#momo');
    await readyMap(page, 'momo');
    // The Fernlings stand on the map once the hero is tapped (games-overworld-scene.spec.ts).
    await tapScene(page, 'hero', undefined, isMobile);
    await expect.poll(() => page.evaluate(() => (window as any).__owView.choosingStarter)).toBe(true);
    await tapScene(page, 'starter', 'mossel', isMobile);
    await expect.poll(() => page.evaluate(() => (window as any).__owView.hero)).toBe('MOSSEL');
    await playFromMenu(page, 'momo', isMobile);
    const state = () => page.evaluate(() => {
      const g = (window as any).__fwGames.momo, s = g.session;
      return { screen: g.screen, x: s.x, y: s.y, starter: s.starter, time: s.t };
    });
    expect((await state()).starter).toBe('mossel');
    const before = await state(), box = await stageBox(page);
    if (isMobile) {
      const from = { x: box.x + box.width * .3, y: box.y + box.height * .72 };
      await touchDrag(page, from, { x: from.x + 70, y: from.y }, 40);
    } else {
      await page.keyboard.down('KeyD');
      await expect.poll(async () => (await state()).x).toBeGreaterThan(before.x + .4);
      await page.keyboard.up('KeyD');
    }
    expect((await state()).x).toBeGreaterThan(before.x + .3);
    const game = page.locator('.gm-game[data-game="momo"]');
    await press(page, game.locator('.gm-hud [data-act="help"]'), isMobile);
    await expect(game.locator('.gm-help')).toBeVisible();
    const pausedTime = (await state()).time;
    await page.waitForTimeout(350);
    expect((await state()).time).toBe(pausedTime);
    await press(page, game.locator('.gm-help__done'), isMobile);
    await expect.poll(async () => (await state()).time).toBeGreaterThan(pausedTime);
    // Diagnostic defeat after the actual input check; this does not claim a naturally played loss.
    await page.evaluate(() => { (window as any).__fwGames.momo.session.hp = 0; });
    await expect(game.locator('.gm-result')).toHaveAttribute('data-won', 'false', { timeout: 20_000 });
    await press(page, game.locator('.gm-result [data-act="retry"]'), isMobile);
    await readyRun(page, 'momo');
    expect((await state()).starter).toBe('mossel');
    await page.reload();
    await readyMap(page, 'momo');
    await expect.poll(() => page.evaluate(() => (window as any).__owView.hero)).toBe('MOSSEL');
    expect(errors).toEqual([]);
  });

  test('Fern Rangers: win level 1, continue to level 2, progress survives a reload', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    await page.goto('/tools/games#fern-rangers');
    await playFromMenu(page, 'fern-rangers', isMobile);
    await expect.poll(async () => (await gr(page)).screen).toBe('play');
    const result = await page.evaluate(() => (window as any).__fwGames['fern-rangers'].fastForward(120));
    expect(result.won).toBe(true);
    const card = page.locator('.gm-game[data-game="fern-rangers"] .gm-result');
    await expect(card).toBeVisible();
    await expect(card.locator('.gm-star.is-on')).toHaveCount(result.stars);
    await press(page, card.locator('[data-act="next"]'), isMobile);
    await readyRun(page, 'fern-rangers');
    await expect.poll(async () => (await gr(page)).level).toBe(1);
    expect((await gr(page)).screen).toBe('play');
    // Pause button → All levels: back on the overworld, level 1 shows its stars, level 2 is open, level 3 locked.
    await press(page, page.locator('.gm-game[data-game="fern-rangers"] [data-act="pause"]'), isMobile);
    await press(page, page.locator('.gm-game[data-game="fern-rangers"] .gm-pause [data-act="menu"]'), isMobile);
    const levels = page.locator('.gm-game[data-game="fern-rangers"] [data-ow-level]');
    await expect(levels.nth(0)).toContainText(`${result.stars} / 3 ★`);
    await expect(levels.nth(1)).toBeEnabled();
    await expect(levels.nth(2)).toBeDisabled();
    await page.reload();
    await expect(page.locator('.gm-game[data-game="fern-rangers"] [data-ow-level]').nth(1)).toBeEnabled({ timeout: 20_000 });
    await expect(page.locator('.gm-game[data-game="fern-rangers"] [data-ow="card"]')).toContainText('Level 1-2');
  });

  test('Pip’s Tower: pull a pin with a tap or click, win, next level; keys pull pins too', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    await page.goto('/tools/games#pips-tower');
    await playFromMenu(page, 'pips-tower', isMobile);
    await expect.poll(async () => (await pr(page)).screen).toBe('play');
    await expect.poll(() => page.evaluate(() => !!(window as any).__fwGames['pips-tower'].session.layout)).toBe(true);
    const handle: Pt = await page.evaluate(() => {
      const s = (window as any).__fwGames['pips-tower'].session;
      const pin = s.pins[0], [, , bx, by] = s.pinSeg(pin), L = s.layout;
      const r = document.querySelector('.gm-game[data-game="pips-tower"] canvas')!.getBoundingClientRect();
      return { x: r.left + L.ox + (bx + pin.dx * 12) * L.s, y: r.top + L.oy + (by + pin.dy * 12) * L.s };
    });
    if (isMobile) await page.touchscreen.tap(handle.x, handle.y); else await page.mouse.click(handle.x, handle.y);
    await expect.poll(async () => (await pr(page)).pins[0]).not.toBe('in');
    // The gold falls on the hero in real time.
    await expect.poll(() => page.evaluate(() => (window as any).__fwGames['pips-tower'].session.collected), { timeout: 40_000 }).toBeGreaterThan(5);
    await page.evaluate(() => (window as any).__fwGames['pips-tower'].fastForward(10));
    const card = page.locator('.gm-game[data-game="pips-tower"] .gm-result');
    await expect(card).toBeVisible();
    await expect(card.locator('.gm-star.is-on')).toHaveCount(3);
    await press(page, card.locator('[data-act="next"]'), isMobile);
    await readyRun(page, 'pips-tower');
    await expect.poll(async () => (await pr(page)).level).toBe(1);
    if (!isMobile) {
      // Level 2: key 1 pulls the pin under the gold.
      await page.keyboard.press('Digit1');
      await expect.poll(async () => (await pr(page)).pins[0]).not.toBe('in');
      expect((await pr(page)).pins[1]).toBe('in');
    }
    expect(errors).toEqual([]);
  });

  test('Pip’s Tower: the wrong pin fails the level and Try again restarts it', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    await page.goto('/tools/games#pips-tower');
    await page.evaluate(() => {
      // Unlock level 2 ("Choose Wisely") as if level 1 was won (the shared profile, profile.js).
      localStorage.setItem('fw:games:profile:v1', JSON.stringify({ v: 1, coins: 0, games: { 'pips-tower': { stars: { 'w1-01': 3 }, best: { 'w1-01': 1440 }, plays: 1, seconds: 30, last: 'w1-01' } } }));
    });
    await page.reload();
    // the overworld puts Pip on the first unplayed level: level 2
    await expect(page.locator('.gm-game[data-game="pips-tower"] [data-ow="card"]')).toContainText('Level 1-2', { timeout: 20_000 });
    await playFromMenu(page, 'pips-tower', isMobile);
    await expect.poll(async () => (await pr(page)).level).toBe(1);
    // Pin 2 holds the lava.
    await page.evaluate(() => (window as any).__fwGames['pips-tower'].session.pull(1));
    await page.evaluate(() => (window as any).__fwGames['pips-tower'].fastForward(8));
    const card = page.locator('.gm-game[data-game="pips-tower"] .gm-result');
    await expect(card).toBeVisible();
    await expect(card.locator('.gm-title')).toHaveText('Failed');
    await expect(card.locator('[data-act="next"]')).toBeHidden();
    await press(page, card.locator('[data-act="retry"]'), isMobile);
    await readyRun(page, 'pips-tower');
    await expect.poll(async () => (await pr(page)).pins).toEqual(['in', 'in']);
  });
});
