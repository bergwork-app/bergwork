import { expect, test } from '@playwright/test';
import { openPdfTools, uploadPdf } from './util';

// "More document tools" hung over the right edge of a 1240 px window, its entries cut off (2026-12-23). Every menu of the
// top bar stays inside the window, whatever its width, also when the window changes while the menu is open.

const WIDTHS = [1600, 1240, 1100, 1024, 900, 768, 600, 390, 320];
const MENU = '.oo-pdf-topbar :is(.oo-pdf-chrome-popover, .oo-pdf-doc-menu-list:not([hidden]))';

test('the menus of the top bar stay inside the window at every width', async ({ page }, info) => {
  test.setTimeout(180_000);
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
  const menu = page.locator(MENU).first();
  const measure = () => menu.evaluate(node => {
    const box = node.getBoundingClientRect();
    return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom),
      sideways: node.scrollWidth - node.clientWidth };
  });
  const outside: unknown[] = [];
  const seen: Record<number, string[]> = {};
  for (const width of WIDTHS) {
    const height = width <= 600 ? 720 : 775;
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    seen[width] = [];
    const check = async (name: string) => {
      const box = await measure();
      if (box.left < 0 || box.right > width || box.top < 0 || box.bottom > height || box.sideways > 1) outside.push({ width, name, ...box });
    };
    const buttons = page.locator('.oo-pdf-topbar button[aria-haspopup]').filter({ visible: true });
    for (let index = 0; index < await buttons.count(); index += 1) {
      const button = buttons.nth(index);
      if (await button.isDisabled()) continue;
      const name = (await button.getAttribute('aria-label')) || '';
      await button.click();
      // A compact mode button (phones) switches its tool on instead of opening a menu.
      if (!await menu.isVisible()) continue;
      seen[width].push(name.replace(/:.*/u, ''));
      await check(name);
      if (/document tools/iu.test(name)) {
        // It scrolls only when the free height is used up: its lower edge then reaches the bar at the bottom.
        const room = await menu.evaluate(node => {
          const bars = [...document.querySelectorAll('.oo-pdf-toolbar')].map(bar => bar.getBoundingClientRect().top).filter(top => top > innerHeight / 2);
          return { hidden: node.scrollHeight - node.clientHeight, free: Math.min(innerHeight, ...bars) - node.getBoundingClientRect().bottom };
        });
        if (room.hidden > 1 && room.free > 40 || room.free < 0) outside.push({ width, name, ...room });
        await page.screenshot({ path: info.outputPath(`tools-${width}.png`) });
        await page.setViewportSize({ width: width - 60 > 320 ? width - 60 : 320, height });
        await page.waitForTimeout(150);
        if (await menu.isVisible()) {
          const box = await measure(), now = page.viewportSize()!.width;
          if (box.left < 0 || box.right > now) outside.push({ width: `${width} to ${now} while open`, name, ...box });
        }
        await page.setViewportSize({ width, height });
      }
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  }
  info.annotations.push({ type: 'menus', description: JSON.stringify(seen) });
  console.log('MENUS', JSON.stringify(seen));
  for (const width of WIDTHS) expect(seen[width].some(name => /document tools/iu.test(name)), `the tools menu opens at ${width}`).toBe(true);
  expect(outside, 'menus that stick out of the window').toEqual([]);
});
