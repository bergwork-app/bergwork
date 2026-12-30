import { expect, test, type Page, type Locator } from '@playwright/test';

// Fernwork Games help (core.js mountHelp, games-help.js): the How to play card opens by itself on a game's first
// level and only from the "?" buttons afterwards, it pauses the level, and mechanic tips (here: Bounce Brigade's
// mines) show once as a banner. Runs on desktop Chromium, Pixel 7 ("mobile") and WebKit with iPhone 13 ("iphone").

/** Fresh storage (optionally saved help state), retaining the actual authored 3D renderer. */
async function fresh(page: Page, isMobile: boolean, help?: object) {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript((seed) => {
    try {
      if (!sessionStorage.getItem('gm-help-reset')) {
        localStorage.clear();
        sessionStorage.setItem('gm-help-reset', '1');
        if (seed) localStorage.setItem('fw:games:help', JSON.stringify(seed));
      }
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch {}
  }, help ?? null);
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

const press = (loc: Locator, isMobile: boolean) => (isMobile ? loc.tap() : loc.click());
const hook = (page: Page, expr: string) => page.evaluate(`(() => { const g = window.__fwGames.tanks; return ${expr}; })()`);
// waits for "the level runs again" only ask for some progress (busy test machines run few frames)
const gameTime = (page: Page) => hook(page, 'g.session.t') as Promise<number>;

async function startLevel(page: Page, level: number) {
  await page.evaluate(async level => { await (window as any).__fwGames.tanks.start(level); }, level);
  expect(await hook(page, 'g.screen')).toBe('play');
  expect(await hook(page, 'g.gl')).toBe(true);
}

async function openTanks(page: Page) {
  await page.goto('/tools/games#tanks');
  // Help is available as soon as the controller mounts; its DOM does not depend
  // on the optional map finishing. startLevel below still awaits real 3D assets.
  await page.waitForFunction(() => (window as any).__fwGames?.tanks, null, { timeout: 30_000 });
  return page.locator('.gm-game[data-game="tanks"]');
}

test.describe('Fernwork Games help', () => {
  test.setTimeout(120_000);

  test('the help opens by itself on the first level, pauses it, and not again after that', async ({ page, isMobile }) => {
    await fresh(page, isMobile);
    const errors = watchErrors(page);
    const game = await openTanks(page);
    const help = game.locator('.gm-help');
    await expect(help).toBeHidden();
    await startLevel(page, 0);
    await expect(help).toBeVisible();
    await expect(help).toHaveAttribute('role', 'dialog');
    // the controls of the device in use come first
    const tab = help.locator('[role="tab"][aria-selected="true"]');
    await expect(tab).toHaveAttribute('data-mode', isMobile ? 'touch' : 'keys');
    await expect(help.locator('.gm-help__list').first()).toContainText(isMobile ? 'MINE button' : 'right-click');
    await expect(help.locator('.gm-help__done')).toBeFocused();
    // The full card and its primary action fit before a click can scroll them into view.
    const card = (await help.locator('.gm-help__card').boundingBox())!;
    const stage = (await game.locator('.gm-stage').boundingBox())!;
    expect(card.height).toBeLessThanOrEqual(stage.height + 1);
    expect(card.y).toBeGreaterThanOrEqual(stage.y - 1);
    expect(card.y + card.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
    // WebKit can round the intersection ratio below 1 for a fractional width.
    // Check the actual edges and hit targets before a tap can change the scroll.
    await expect.poll(() => help.locator('.gm-help__done').evaluate(button => {
      const { left, top, right, bottom } = button.getBoundingClientRect();
      const x = (left + right) / 2, y = (top + bottom) / 2;
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight &&
        [[x, y], [left + 1, y], [right - 1, y], [x, top + 1], [x, bottom - 1]].every(
          ([px, py]) => button.contains(document.elementFromPoint(px, py)));
    })).toBe(true);
    await expect(help.locator('.gm-help__rules')).not.toContainText(/Encore|Trickshot/);
    // the level waits under the card
    expect(await hook(page, 'g.helpOpen')).toBe(true);
    await page.waitForTimeout(600);
    expect(await hook(page, 'g.session.t')).toBe(0);
    await press(help.locator('.gm-help__done'), isMobile);
    await expect(help).toBeHidden();
    // the level's own hint follows the card (it was held back while the card was open), and the level runs
    await expect(game.locator('.gm-hint')).toHaveText('Move into cover, aim at a rival toy and fire');
    await expect.poll(() => gameTime(page), { timeout: 30_000 }).toBeGreaterThan(0);

    // next visit: no card on its own
    await page.reload();
    await page.waitForFunction(() => (window as any).__fwGames?.tanks, null, { timeout: 30_000 });
    await startLevel(page, 0);
    await expect(help).toBeHidden();
    await expect.poll(() => gameTime(page), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('"?" opens the help from the menu, in play and in the pause card; it pauses the level', async ({ page, isMobile }) => {
    await fresh(page, isMobile, { intro: { tanks: 1 }, tips: {}, off: true });
    const errors = watchErrors(page);
    const game = await openTanks(page);
    const help = game.locator('.gm-help');
    // menu: the corner button
    const corner = game.locator('.gm-helpbtn');
    await expect(corner).toBeVisible();
    await press(corner, isMobile);
    await expect(help).toBeVisible();
    await expect(help.locator('.gm-help__title')).toHaveText('Bounce Brigade');
    // the other controls are one tap away
    await press(help.locator('[role="tab"][data-mode="' + (isMobile ? 'keys' : 'touch') + '"]'), isMobile);
    await expect(help.locator('.gm-help__list').first()).toContainText(isMobile ? 'right-click' : 'MINE button');
    await press(help.locator('.gm-help__close'), isMobile);
    await expect(help).toBeHidden();
    if (!isMobile) await expect(corner).toBeFocused(); // focus goes back where it was (Safari does not focus tapped buttons)

    // in play: the HUD button; the simulation stands still while the card is open
    await startLevel(page, 0);
    await hook(page, 'g.fastForward(0.5)');
    await expect(help).toBeHidden();
    await press(game.locator('.gm-hud [data-act="help"]'), isMobile);
    await expect(help).toBeVisible();
    const t0 = await hook(page, 'g.session.t') as number;
    await page.waitForTimeout(700);
    expect(await hook(page, 'g.session.t')).toBe(t0);
    expect(await hook(page, 'g.screen')).toBe('play');
    if (isMobile) await press(help.locator('.gm-help__done'), isMobile);
    else await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect.poll(() => gameTime(page), { timeout: 30_000 }).toBeGreaterThan(t0);

    // pause card: How to play, and back to the pause card
    await press(game.locator('.gm-hud [data-act="pause"]'), isMobile);
    await expect(game.locator('.gm-pause')).toBeVisible();
    await press(game.locator('.gm-pause [data-act="help"]'), isMobile);
    await expect(help).toBeVisible();
    await press(help.locator('.gm-help__done'), isMobile);
    await expect(help).toBeHidden();
    expect(await hook(page, 'g.screen')).toBe('pause');
    expect(errors).toEqual([]);
  });

  test('keyboard: H opens the card, Tab stays inside, arrows switch the controls, Esc closes', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyboard only');
    await fresh(page, isMobile, { intro: { tanks: 1 }, tips: {}, off: true });
    const game = await openTanks(page);
    const help = game.locator('.gm-help');
    await startLevel(page, 0);
    await hook(page, 'g.fastForward(0.5)');
    await page.keyboard.press('h');
    await expect(help).toBeVisible();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await help.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await help.locator('[role="tab"][aria-selected="true"]').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(help.locator('[role="tab"][data-mode="touch"]')).toHaveAttribute('aria-selected', 'true');
    await expect(help.locator('[role="tab"][data-mode="touch"]')).toBeFocused();
    // At low heights keyboard users can reach the last rule without moving the actions.
    await page.setViewportSize({ width: 568, height: 320 });
    const body = help.locator('.gm-help__body');
    await page.keyboard.press('Shift+Tab');
    await expect(body).toBeFocused();
    await page.keyboard.press('End');
    await expect(help.locator('.gm-help__rules li').last()).toBeInViewport({ ratio: 1 });
    await expect(help.locator('.gm-help__done')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    expect(await hook(page, 'g.screen')).toBe('play');
    await page.keyboard.press('h');
    await expect(help).toBeVisible();
    expect(await body.evaluate(el => el.scrollTop)).toBe(0);
    // Narrow keyboard layouts still need room for the entire WASD group.
    await page.setViewportSize({ width: 320, height: 480 });
    await expect(help.locator('.gm-help__wasd')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
  });

  test('Bounce Brigade shows the mine tip once, with the controls of the device', async ({ page, isMobile }) => {
    await fresh(page, isMobile, { intro: { tanks: 1 }, tips: {} });
    const errors = watchErrors(page);
    const game = await openTanks(page);
    const tip = game.locator('.gm-tip');
    // level 5 is the first with crates: the mine tip comes up right after the level's own hint
    await startLevel(page, 4);
    await hook(page, 'g.fastForward(2)');
    await expect(tip).toBeVisible({ timeout: 15_000 });
    await expect(tip).toHaveAttribute('data-tip', 'mines');
    await expect(tip).toContainText(isMobile ? 'MINE button' : 'right-click, E or Shift');
    // it never blocks the game: only its close button takes a tap
    expect(await tip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
    // the banner goes by itself after a few seconds; its close button dismisses it at once
    await tip.locator('.gm-tip__close').dispatchEvent('click');
    expect(await hook(page, 'g.tip')).not.toBe('mines');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fw:games:help')!).tips['tanks:mines'])).toBeTruthy();
    // once only
    await startLevel(page, 4);
    await hook(page, 'g.fastForward(2)');
    await page.waitForTimeout(2_500);
    expect(await hook(page, 'g.tip')).not.toBe('mines');
    expect(await hook(page, 'g.hint("mines")')).toBe(false);
    expect(errors).toEqual([]);
  });
});
