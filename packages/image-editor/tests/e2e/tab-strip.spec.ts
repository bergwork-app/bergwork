import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('the selected project tab and its close button stay in view in a crowded tab strip', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountForTest(page, { locale: 'de' });
  const tabs = page.locator('[data-tab-id] [role=tab]');
  for (let count = 2; count <= 7; count++) {
    await page.getByTestId('new-canvas').click();
    await expect(tabs).toHaveCount(count);
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  }
  const strip = page.locator('[role=tablist]:has(> [data-tab-id])');
  // The strip fades over its last 24 px: a tab under the fade is not readable.
  const clear = () => strip.evaluate((el) => {
    const tab = el.querySelector('[role=tab][aria-selected=true]')!.parentElement!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return el.scrollWidth > el.clientWidth && tab.left >= box.left - 1 && tab.right <= box.right - 23;
  });
  await expect.poll(clear).toBe(true);

  // A mouse wheel reaches the first tab again; selecting it leaves it in view.
  await strip.hover();
  await page.mouse.wheel(0, -4000);
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0);
  await tabs.first().click();
  await expect.poll(clear).toBe(true);
});
