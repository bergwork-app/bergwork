import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });

test('all four short-landscape pause cards keep Resume and sound reachable by actual touch', async ({ page }) => {
  test.setTimeout(150_000);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('fw:games:help', '{"intro":{"*":1},"tips":{},"off":true}');
    localStorage.setItem('oo-theme', 'dark');
  });
  await page.goto('/tools/games.html#fern-rangers');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const id of ['fern-rangers', 'pips-tower', 'momo', 'tanks']) {
    await page.evaluate(id => { location.hash = id; }, id);
    await page.waitForFunction(id => (window as any).__fwGames?.[id], id);
    // Diagnostic entry isolates the pause layout. Map starts are exercised in games.spec.ts.
    await page.evaluate(async id => { await (window as any).__fwGames[id].start(0); }, id);
    const game = page.locator(`.gm-game[data-game="${id}"]`), pause = game.locator('.gm-pause');
    await game.locator('.gm-hud [data-act="pause"]').tap();
    await expect(pause).toBeVisible();
    await page.waitForTimeout(450);
    const buttons = await pause.locator('button').evaluateAll(buttons => buttons.map(button => {
      const r = button.getBoundingClientRect();
      return { text: button.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    }));
    for (const b of buttons) {
      expect(b.top, `${id}: ${b.text}`).toBeGreaterThanOrEqual(0);
      expect(b.bottom, `${id}: ${b.text}`).toBeLessThanOrEqual(390);
      expect(b.left).toBeGreaterThanOrEqual(0); expect(b.right).toBeLessThanOrEqual(844);
    }
    await page.screenshot({ path: test.info().outputPath(`${id}-pause-844-dark.png`) });
    const before = await page.evaluate(id => (window as any).__fwGames[id].session.sound.on, id);
    await pause.locator('[data-act="sound"]').tap();
    expect(await page.evaluate(id => (window as any).__fwGames[id].session.sound.on, id)).toBe(!before);
    await pause.locator('[data-act="help"]').tap();
    await expect(game.locator('.gm-help')).toBeVisible();
    await expect(game.locator('.gm-help [role="tab"][aria-selected="true"]')).toHaveAttribute('data-mode', 'touch');
    await page.waitForTimeout(450);
    await page.screenshot({ path: test.info().outputPath(`${id}-help-844-dark.png`) });
    await game.locator('.gm-help__done').tap();
    await expect(pause).toBeVisible();
    await pause.locator('[data-act="resume"]').tap();
    await expect.poll(() => page.evaluate(id => (window as any).__fwGames[id].screen, id)).toBe('play');
  }
  expect(errors).toEqual([]);
});
