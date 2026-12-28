import { test, expect } from '@playwright/test';

// While an element is full screen only that element takes input. Kit popovers, menus and tooltips opened from inside
// it live inside it (as they do inside a modal <dialog>), and layers open when full screen starts or ends close.

test('kit menus and popovers opened in a full-screen element take input; full-screen changes close open ones', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  await page.evaluate(() => {
    const stage = document.createElement('div');
    stage.id = 'fs-stage';
    stage.style.cssText = 'background:#fff;width:300px;height:200px';
    stage.innerHTML = '<button id="fs-go" type="button">Full screen</button><button id="fs-menu" type="button">Menu</button>';
    document.querySelector('main')!.prepend(stage);
    document.getElementById('fs-go')!.addEventListener('click', () => stage.requestFullscreen());
  });
  await page.locator('#fs-go').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('fs-stage');

  const shellPath = '/assets/kit/shell.js';
  await page.evaluate(async (path) => {
    const { openMenu } = await import(path);
    const anchor = document.getElementById('fs-menu')!;
    anchor.addEventListener('click', () => openMenu(anchor, [{ label: 'Pick me', onSelect: () => { document.body.dataset.picked = '1'; } }], { label: 'Test menu' }));
  }, shellPath);
  await page.locator('#fs-menu').click();
  const item = page.getByRole('menuitem', { name: 'Pick me' });
  await expect(item).toBeVisible();
  expect(await page.evaluate(() => !!document.fullscreenElement?.querySelector('.fw-menu'))).toBe(true);
  const r = (await item.boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.fw-menu'), [r.x + r.width / 2, r.y + r.height / 2])).toBe(true);
  await item.click();
  await expect.poll(() => page.evaluate(() => document.body.dataset.picked)).toBe('1');

  // A menu still open when full screen ends is closed (it would sit in the wrong place / under the page).
  await page.locator('#fs-menu').click();
  await expect(item).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('');
  await expect(page.getByRole('menu', { name: 'Test menu' })).toHaveCount(0);
  await expect(page.locator('#fs-menu')).toHaveAttribute('aria-expanded', 'false');
});
