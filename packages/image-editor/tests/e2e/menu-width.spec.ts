import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('the German Edit menu leaves room for the Copy Merged shortcut on every open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountForTest(page, { locale: 'de' });
  for (let i = 0; i < 2; i++) {
    await page.getByTestId('menu-Bearbeiten').click();
    const row = page.getByRole('menuitem', { name: /Auf eine Ebene reduziert kopieren/ });
    await expect(row).toBeVisible();
    const shortcut = row.locator('span').last();
    await expect(shortcut).toHaveText(/C$/i);
    expect(await shortcut.evaluate(el => {
      const menu = el.closest('[role=menu]')!;
      return el.getBoundingClientRect().right <= menu.getBoundingClientRect().right
        && menu.scrollWidth <= menu.clientWidth;
    })).toBe(true);
    await page.keyboard.press('Escape');
  }
});
