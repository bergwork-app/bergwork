import { expect, test, type Page } from '@playwright/test';

// Bounce Brigade on phones (projects "mobile" = Pixel 7 Chromium with CDP touch, "iphone" = WebKit iPhone 13 with
// touch pointer events): twin sticks (drive on the left, aim on the right, release fires), taps that fire, the mine
// button, both orientations, and the page never scrolls or zooms. Desktop keeps mouse + keys (one check at the end).
// The name ends in .games.spec.ts so the phone projects in playwright.config.ts pick it up.

type Pt = { x: number; y: number };
const canvasSel = '.gm-game[data-game="tanks"] .gm-canvas:not(.gm-canvas--gl)';

/** Fingers on the canvas: real multi-touch via CDP on Chromium, touch pointer events on WebKit. */
class Fingers {
  pts = new Map<number, Pt>();
  cdp: any = null;
  constructor(private page: Page) {}
  get chromium() { return this.page.context().browser()?.browserType().name() === 'chromium'; }
  // CDP: touchStart / touchMove carry every finger that is down, touchEnd only the fingers that lift
  private async send(type: string, only?: [number, Pt]) {
    if (!this.cdp) this.cdp = await this.page.context().newCDPSession(this.page);
    const pts = only ? [only] : [...this.pts];
    await this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([id, p]) => ({ id, x: p.x, y: p.y })) });
  }
  private async pointer(type: string, id: number, p: Pt) {
    await this.page.locator(canvasSel).dispatchEvent(type, { pointerType: 'touch', pointerId: 10 + id, isPrimary: id === 1, clientX: p.x, clientY: p.y, bubbles: true, button: 0 });
  }
  async down(id: number, p: Pt) { this.pts.set(id, p); if (this.chromium) await this.send('touchStart'); else await this.pointer('pointerdown', id, p); }
  async move(id: number, p: Pt) { this.pts.set(id, p); if (this.chromium) await this.send('touchMove'); else await this.pointer('pointermove', id, p); }
  async up(id: number) { const p = this.pts.get(id)!; this.pts.delete(id); if (this.chromium) await this.send('touchEnd', [id, p]); else await this.pointer('pointerup', id, p); }
  async drag(id: number, from: Pt, to: Pt, steps = 8) {
    await this.down(id, from);
    for (let i = 1; i <= steps; i++) { await this.move(id, { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }); await this.page.waitForTimeout(16); }
  }
  /** A quick tap. Both events go in one task: headless software WebGL can take seconds per frame, and a frame between
   *  finger down and up would make the tap look like a long press (which does not fire). */
  async tap(p: Pt) {
    await this.page.evaluate(([sel, x, y]) => {
      const c = document.querySelector(sel as string)!;
      for (const type of ['pointerdown', 'pointerup']) c.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 19, isPrimary: false, clientX: x as number, clientY: y as number, bubbles: true }));
    }, [canvasSel, p.x, p.y]);
  }
  async close() { if (this.cdp) await this.cdp.detach(); }
}

async function startLevel(page: Page, level = 0) {
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem('gm-test-reset')) { localStorage.clear(); sessionStorage.setItem('gm-test-reset', '1'); }
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.setItem('fw:games:help', '{"intro":{"*":1},"tips":{},"off":true}'); // help card and tips: games-help.spec.ts
    } catch {}
  });
  await page.goto('/tools/games#tanks');
  await expect.poll(() => page.evaluate(() => !!(window as any).__fwGames?.tanks?.gl), { timeout: 30_000 }).toBe(true);
  await page.evaluate(async (lv) => {
    const g = (window as any).__fwGames.tanks;
    await g.start(lv);
    // prepare() now awaits authored GLBs. Stop software rasterization in this same
    // task after the first real frame, before another slow RAF can delay input.
    (window as any).__glView.render = () => {};
    g.fastForward(1.5);
    // the enemies hold their fire while the controls are checked (headless frames are slow)
    for (const t of g.session.tanks) if (t.team === 1) t.cd = 1e9;
  }, level);
  await expect.poll(() => page.evaluate(() => (window as any).__fwGames.tanks.screen)).toBe('play');
  // Input is what is under test, not pixels: skip the 3D draw (headless software WebGL takes up to seconds a frame, and
  // touch events wait for frames). The camera, its projection and the 2D overlay with the controls keep running.
  await page.evaluate(() => { (window as any).__glView.render = () => {}; });
  // a frame or two so the camera and the touch layout settle
  await page.waitForTimeout(300);
}

/** Screen geometry in page coordinates: the player, an enemy, the arena box, the mine button, the HUD. */
const geo = (page: Page) => page.evaluate(() => {
  const g = (window as any).__fwGames.tanks, s = g.session, c = document.querySelector('.gm-game[data-game="tanks"] .gm-canvas:not(.gm-canvas--gl)')!.getBoundingClientRect();
  const at = (x: number, y: number, h = 0) => { const q = s.proj(x, y, h); return { x: c.left + q.x, y: c.top + q.y }; };
  const e = s.tanks.find((t: any) => t.team === 1 && t.alive);
  const r = s.pad.rect, b = s.pad.btn;
  const hud = [...document.querySelectorAll('.gm-game[data-game="tanks"] .gm-hud > *')].filter((el) => getComputedStyle(el).visibility !== 'hidden' && (el as HTMLElement).offsetParent).map((el) => { const r = el.getBoundingClientRect(); return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }; });
  return {
    stage: { x: c.left, y: c.top, w: c.width, h: c.height },
    player: at(s.player.x, s.player.y, 0.3), enemy: e ? at(e.x, e.y, 0.3) : null,
    arena: { x0: c.left + r.x0, y0: c.top + r.y0, x1: c.left + r.x1, y1: c.top + r.y1 },
    farWall: [at(0, -1, 1), at(20, -1, 1)], tile: s.proj(10, 6, 0).s,
    btn: { x: c.left + b.x, y: c.top + b.y, r: b.r }, hud,
    touch: s.touchMode,
  };
});
const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).__fwGames.tanks.session;
  return { x: s.player.x, y: s.player.y, aim: s.player.aim, shots: s.shots, mines: s.mines.length, kills: s.kills, live: s.player.live, screen: (window as any).__fwGames.tanks.screen };
});
const noScrollNoZoom = (page: Page) => page.evaluate(() => ({ scale: window.visualViewport?.scale ?? 1, sx: scrollX, sy: scrollY, over: document.scrollingElement!.scrollHeight - innerHeight }));

async function landscape(page: Page) {
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: Math.max(vp.width, vp.height), height: Math.min(vp.width, vp.height) });
}

for (const orientation of ['portrait', 'landscape'] as const) {
  test.describe(`Bounce Brigade touch, ${orientation}`, () => {
    test.setTimeout(120_000);
    test.beforeEach(({ isMobile }) => { test.skip(!isMobile, 'touch controls: phone projects only'); });

    test('the arena fills the phone, nothing important sits on it, the page neither scrolls nor zooms', async ({ page }) => {
      if (orientation === 'landscape') await landscape(page);
      await startLevel(page, 0);
      const g = await geo(page);
      const vp = page.viewportSize()!;
      expect(g.touch).toBe(true);
      // while a level runs the stage covers the whole viewport (no app bar, no rail)
      expect(g.stage.w).toBeGreaterThan(vp.width - 2);
      expect(g.stage.h).toBeGreaterThan(vp.height - 2);
      // the whole arena is on screen, and big enough to read
      expect(g.arena.x0).toBeGreaterThanOrEqual(-1); expect(g.arena.x1).toBeLessThanOrEqual(vp.width + 1);
      expect(g.arena.y0).toBeGreaterThanOrEqual(-1); expect(g.arena.y1).toBeLessThanOrEqual(vp.height + 1);
      expect(g.tile).toBeGreaterThan(20); // px per tile at the arena's centre (was 19–21 with the old framing)
      // the HUD stays off the far wall; the mine button stays off the arena
      const [w0, w1] = g.farWall;
      for (const r of g.hud) {
        const overlaps = r.x1 > Math.min(w0.x, w1.x) + 4 && r.x0 < Math.max(w0.x, w1.x) - 4 && r.y1 > Math.min(w0.y, w1.y) + 4;
        expect(overlaps, `HUD ${JSON.stringify(r)} over the far wall ${JSON.stringify(g.farWall)}`).toBe(false);
      }
      const b = g.btn;
      const btnOnArena = b.x + b.r > g.arena.x0 + 4 && b.x - b.r < g.arena.x1 - 4 && b.y + b.r > g.arena.y0 + 4 && b.y - b.r < g.arena.y1 - 4;
      expect(btnOnArena).toBe(false);
      expect(b.r * 2).toBeGreaterThanOrEqual(44);
      // a pinch and a long swipe over the stage: no zoom, no scroll
      const f = new Fingers(page);
      const c = { x: vp.width / 2, y: vp.height / 2 };
      await f.down(1, { x: c.x - 40, y: c.y }); await f.down(2, { x: c.x + 40, y: c.y });
      for (let i = 1; i <= 8; i++) { await f.move(1, { x: c.x - 40 - i * 12, y: c.y + i * 6 }); await f.move(2, { x: c.x + 40 + i * 12, y: c.y - i * 6 }); }
      await f.up(1); await f.up(2);
      await f.drag(3, { x: vp.width * 0.3, y: vp.height * 0.8 }, { x: vp.width * 0.3, y: vp.height * 0.1 }, 12); await f.up(3);
      await f.close();
      const z = await noScrollNoZoom(page);
      expect(z.scale).toBe(1); expect(z.sx).toBe(0); expect(z.sy).toBe(0); expect(z.over).toBeLessThanOrEqual(1);
    });

    test('left thumb drives while the right thumb aims; releasing the aim stick fires along it', async ({ page }) => {
      if (orientation === 'landscape') await landscape(page);
      await startLevel(page, 0);
      const g = await geo(page), vp = page.viewportSize()!;
      const f = new Fingers(page);
      const start = await state(page);
      // left thumb: a short drag in the lower left drives
      const lf = { x: vp.width * 0.2, y: vp.height * 0.82 };
      await f.drag(1, lf, { x: lf.x, y: lf.y - 50 }, 6);
      // right thumb, while the left is still down: pull towards the enemy as seen from the tank
      const dx = g.enemy!.x - g.player.x, dy = g.enemy!.y - g.player.y, d = Math.hypot(dx, dy);
      const rf = { x: vp.width * 0.72, y: vp.height * 0.8 };
      await f.drag(2, rf, { x: rf.x + (dx / d) * 70, y: rf.y + (dy / d) * 70 }, 6);
      // the aim stick turns the turret along the pull (as seen on screen from the tank) before anything fires
      expect((await state(page)).shots).toBe(start.shots);
      const off = () => page.evaluate(([px, py]) => {
        const s = (window as any).__fwGames.tanks.session, want = s.magnet(s.screenAngle(px, py));
        return Math.abs(Math.atan2(Math.sin(s.player.aim - want), Math.cos(s.player.aim - want)));
      }, [dx / d, dy / d]);
      await expect.poll(off, { timeout: 20_000 }).toBeLessThan(0.05);
      const aim = (await state(page)).aim;
      await f.up(2);
      await expect.poll(async () => (await state(page)).shots, { timeout: 20_000 }).toBe(start.shots + 1);
      // the shell flies where the stick pointed
      const shot = await page.evaluate(() => (window as any).__fwGames.tanks.session.events.filter((e: any) => e.e === 'shot' && e.team === 0).pop().ang);
      expect(Math.abs(Math.atan2(Math.sin(shot - aim), Math.cos(shot - aim)))).toBeLessThan(0.08);
      // the tank kept driving all along
      await page.waitForTimeout(200);
      const moved = await state(page);
      expect(Math.hypot(moved.x - start.x, moved.y - start.y)).toBeGreaterThan(0.2);
      await f.up(1);
      await f.close();
    });

    test('an aimed shot at the enemy wins the level; sliding back to the centre cancels a shot', async ({ page }) => {
      if (orientation === 'landscape') await landscape(page);
      await startLevel(page, 0);
      const g = await geo(page), vp = page.viewportSize()!;
      const f = new Fingers(page);
      const rf = { x: vp.width * 0.7, y: vp.height * 0.78 };
      // pull out and back to the centre: cancelled, nothing fires
      await f.drag(1, rf, { x: rf.x - 60, y: rf.y - 30 }, 5);
      await f.move(1, { x: rf.x + 3, y: rf.y + 2 });
      await f.up(1);
      await page.waitForTimeout(250);
      expect((await state(page)).shots).toBe(0);
      // aim at the enemy, release: the shell takes it out
      const dx = g.enemy!.x - g.player.x, dy = g.enemy!.y - g.player.y, d = Math.hypot(dx, dy);
      await f.drag(1, rf, { x: rf.x + (dx / d) * 80, y: rf.y + (dy / d) * 80 }, 6);
      await page.waitForTimeout(150);
      await f.up(1);
      await f.close();
      await expect.poll(async () => (await state(page)).shots, { timeout: 20_000 }).toBe(1);
      await page.evaluate(() => (window as any).__fwGames.tanks.fastForward(3));
      expect((await state(page)).kills).toBe(1);
      await expect(page.locator('.gm-game[data-game="tanks"] .gm-result')).toHaveAttribute('data-won', 'true', { timeout: 20_000 });
    });

    test('a tap on an enemy fires at it, from either half of the screen; the MINE button lays a mine', async ({ page }) => {
      if (orientation === 'landscape') await landscape(page);
      await startLevel(page, 0);
      const g = await geo(page), vp = page.viewportSize()!;
      const f = new Fingers(page);
      // level 1's enemy sits on the left half (once the move-stick side, where a tap used to do nothing)
      expect(g.enemy!.x).toBeLessThan(vp.width / 2);
      await f.tap({ x: g.enemy!.x + 4, y: g.enemy!.y + 4 });
      await expect.poll(async () => (await state(page)).shots, { timeout: 20_000 }).toBe(1);
      await page.evaluate(() => (window as any).__fwGames.tanks.fastForward(1.5));
      expect((await state(page)).kills).toBe(1);
      // a fresh level: the mine button
      await startLevel(page, 1);
      const g2 = await geo(page);
      await f.tap({ x: g2.btn.x, y: g2.btn.y });
      await expect.poll(async () => (await state(page)).mines, { timeout: 20_000 }).toBe(1);
      expect((await state(page)).shots).toBe(0);
      // the button's charge pips show one mine used, then its cooldown runs with the fuse
      const fuse = await page.evaluate(() => (window as any).__fwGames.tanks.session.ownMineFuses());
      expect(fuse.length).toBe(1);
      await f.close();
      const z = await noScrollNoZoom(page);
      expect(z.scale).toBe(1); expect(z.sy).toBe(0);
    });
  });
}

test('Bounce Brigade desktop: the mouse aims and fires, right-click and E lay mines, the aim line shows what it hits', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop only');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await startLevel(page, 0);
  const g = await geo(page);
  expect(g.touch).toBe(false);
  // the app bar stays on desktop
  await expect(page.locator('.fw-appbar')).toBeVisible();
  await page.mouse.move(g.enemy!.x, g.enemy!.y);
  const trace = await page.evaluate(() => { const s = (window as any).__fwGames.tanks.session; s.update(1 / 60); s.player.aim = Math.atan2(s.aimAt.y - s.player.y, s.aimAt.x - s.player.x); const t = s.aimTrace(s.player, s.player.aim, 1); return { hit: t.hit?.team ?? null }; });
  expect(trace.hit).toBe(1);
  await page.mouse.down({ button: 'right' }); await page.mouse.up({ button: 'right' });
  await expect.poll(async () => (await state(page)).mines).toBe(1);
  await page.mouse.click(g.enemy!.x, g.enemy!.y);
  await expect.poll(async () => (await state(page)).shots, { timeout: 20_000 }).toBe(1);
  expect((await geo(page)).touch).toBe(false);
  // E lays a mine too
  await startLevel(page, 1);
  await page.keyboard.press('KeyE');
  await expect.poll(async () => (await state(page)).mines).toBe(1);
});
