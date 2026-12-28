import { expect, test } from '@playwright/test';
import { GAME_IDS, GPU_ARGS, canvasBox, fingerSwipe, openHub, project, settled, watchErrors } from './hub-touch-helpers';

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1, video: 'off', launchOptions: { args: GPU_ARGS } });
test.setTimeout(120_000);

const VIEWS = [[390, 844], [360, 740], [320, 568]] as const;

for (const [w, h] of VIEWS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`portrait ${w}x${h} (${theme}): centred cabinet, readable cover, Play, swipe and dots`, async ({ page }, info) => {
      const errors = watchErrors(page);
      await page.setViewportSize({ width: w, height: h });
      await openHub(page, { theme });
      expect(await page.evaluate(() => (window as any).__hubView.portrait)).toBe(true);
      const canvas = await canvasBox(page);
      const cab = await project(page, 'cabinet', 0);
      expect(Math.abs(cab.x - (canvas.x + canvas.width / 2))).toBeLessThan(canvas.width * .08);
      expect(cab.right - cab.left).toBeGreaterThan(canvas.width * .3);
      const play = page.locator('.hb-btn--play'); await expect(play).toBeVisible();
      const pb = (await play.boundingBox())!;
      expect(pb.height).toBeGreaterThanOrEqual(48);
      expect(pb.x).toBeGreaterThanOrEqual(0); expect(pb.x + pb.width).toBeLessThanOrEqual(w);
      // the cabinet sits in the upper part; one character stands in front of it, full-body (feet to head), about 25-35 % of the view height
      expect(cab.bottom - canvas.y).toBeLessThan(canvas.height * .66);
      const full = await page.evaluate(() => {
        const v = (window as any).__hubView, cam = v.camera, el = v.renderer.domElement, H = el.clientHeight, W = el.clientWidth, V3 = cam.position.constructor;
        const scr = (x: number, y: number, z: number) => { const q = new V3(x, y, z).project(cam); return [(q.x * .5 + .5) * W, (-q.y * .5 + .5) * H]; };
        return [...v.actorsMap.values()].map((a: any) => { const q = a.wrapper.position, top = scr(q.x, q.y + a.height, q.z), foot = scr(q.x, q.y, q.z); return { x: top[0], top: top[1], foot: foot[1], pct: (foot[1] - top[1]) / H, H, W }; })
          .filter((a: any) => a.top >= 0 && a.foot <= a.H && a.x > 0 && a.x < a.W);
      });
      expect(full.length).toBeGreaterThanOrEqual(1);
      expect(full[0].pct).toBeGreaterThan(.22); expect(full[0].pct).toBeLessThan(.38);
      await page.screenshot({ path: info.outputPath(`portrait-${w}x${h}-${theme}.png`) });
      // swipe left = next, right = previous
      await fingerSwipe(page, { x: w * .8, y: h * .35 }, { x: w * .2, y: h * .35 });
      expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('pips-tower');
      await fingerSwipe(page, { x: w * .2, y: h * .35 }, { x: w * .8, y: h * .35 });
      expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('fern-rangers');
      await page.locator('.hb-dots [data-dot="3"]').tap(); await settled(page);
      expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('tanks');
      await expect(page.locator('.hb-play__progress')).toBeVisible();
      await page.locator('.hb-btn--play').tap();
      await expect(page).toHaveURL(/#tanks$/);
      expect(errors).toEqual([]);
    });
  }

  test(`portrait ${w}x${h}: a character bubble and its panel fit on screen`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await openHub(page);
    for (const [id, answer, cabinet] of [['PROFESSOR_OWLBERT', 'workshop', 0], ['MAYOR_TORTELLINI', 'quests', 3], ['PIP_KESSEL', 'gear', 1]] as const) {
      await page.evaluate(n => (window as any).__hubView.focusCabinet(n), cabinet);
      await settled(page);
      const b = await project(page, 'actor', id);
      await page.touchscreen.tap(b.x, b.top + (b.bottom - b.top) * .25); await settled(page); // upper body: the page dots sit over the feet on short phones
      const bubble = page.locator('.hb-bubble'); await expect(bubble).toBeVisible();
      let r = (await bubble.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0); expect(r.x + r.width).toBeLessThanOrEqual(w); expect(r.y).toBeGreaterThanOrEqual(0); expect(r.y + r.height).toBeLessThanOrEqual(h);
      await bubble.locator(`[data-answer="${answer}"]`).tap();
      r = (await bubble.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0); expect(r.x + r.width).toBeLessThanOrEqual(w); expect(r.y).toBeGreaterThanOrEqual(0); expect(r.height).toBeLessThanOrEqual(h * .6 + 1);
      for (const btn of await bubble.locator('button').all()) { const bb = (await btn.boundingBox())!; if (bb) expect(bb.height).toBeGreaterThanOrEqual(43); }
      await bubble.locator('[data-act="close"]').tap(); await expect(bubble).toBeHidden();
    }
  });
}

test('landscape phone 820x390 shows the whole room and focuses a cabinet by tap', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 390 });
  await openHub(page);
  expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
  const b = await project(page, 'cabinet', 2);
  await page.touchscreen.tap(b.x, b.y); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe(GAME_IDS[2]);
  const pb = (await page.locator('.hb-btn--play').boundingBox())!;
  expect(pb.y + pb.height).toBeLessThanOrEqual(390); expect(pb.height).toBeGreaterThanOrEqual(48);
});

// Characters ease into their scale as their models arrive and a resize snaps the rest of the way, so scale compares coarsely.
const actorPoses = (page: any) => page.evaluate(() => Array.from((window as any).__hubView.actorsMap.values()).map((a: any) => [a.id, ...a.wrapper.position.toArray(), Math.round(a.wrapper.scale.x * 10) / 10, a.wrapper.rotation.y]));

test('resize, fullscreen and rotation only move the camera: the characters stay put', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHub(page);
  const start = await actorPoses(page);
  for (const [w, h] of [[390, 780], [390, 844], [844, 390], [390, 844], [360, 640], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    expect(await actorPoses(page), `right after ${w}x${h}`).toEqual(start);
    await settled(page);
    await page.waitForTimeout(400);
    expect(await actorPoses(page), `${w}x${h}`).toEqual(start);
  }
  // the same while cycling cabinets in portrait
  for (let i = 0; i < 4; i++) { await page.evaluate(n => (window as any).__hubView.focusCabinet(n), i); await settled(page); expect(await actorPoses(page), `cabinet ${i}`).toEqual(start); }
});
