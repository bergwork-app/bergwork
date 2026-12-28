import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

// Numbers follow the editor's UI language, not the browser's (the test browser runs en-US).
test('sizes in the status bar and layer rows use the editor language', async ({ page }) => {
  await mountForTest(page, { locale: 'de' });
  await page.getByTestId('widthInput').fill('2000');
  await page.getByTestId('heightInput').fill('1000');
  await page.getByTestId('createCanvas').click();
  await expect(page.getByTestId('canvasDimensions')).toHaveText('2.000 × 1.000 px');
  await expect(page.getByTestId('layer-row').first()).toContainText('2.000 × 1.000 px');
});

test('decimals and font styles are German, either separator can be typed, and no effect name is cut off', async ({ page }) => {
  await mountForTest(page, { locale: 'de', profile: 'pro' });
  await page.getByTestId('widthInput').fill('800'); await page.getByTestId('heightInput').fill('600'); await page.getByTestId('createCanvas').click();
  await page.evaluate(() => { const { session } = (window as any).__editorForTests; session.zoomTo(1.067); });
  await expect(page.getByTestId('zoomStatus')).toHaveText('106,7%');

  await page.evaluate(async () => {
    const { Raster } = await import(/* @vite-ignore */ '/src/core/raster.ts' as string), { session } = (window as any).__editorForTests;
    session.insertRaster(Raster.fromPixels(100, 80, 4, new Uint8Array(100 * 80 * 4).fill(200)), 'Bild', { x: 300, y: 200 });
  });
  await page.getByTestId('tool-move').click();
  const x = page.getByTestId('transformX');
  for (const typed of ['91,19', '93.25']) {
    await x.fill(typed); await x.press('Enter');
    await expect(x).toHaveValue(typed.replace('.', ','));
    expect(await page.evaluate(() => (window as any).__editorForTests.session.displayedTransform((window as any).__editorForTests.session.activeLayer).origin.x)).toBeCloseTo(Number(typed.replace(',', '.')));
  }
  await page.evaluate(() => (window as any).__editorForTests.session.commitTransform());

  await page.getByRole('button', { name: 'Ebenenstil hinzufügen' }).click();
  await page.getByRole('menuitem', { name: 'Abgeflachte Kante und Relief …' }).click();
  const names = page.locator('[data-testid^="style-effect-"]');
  await expect(names.first()).toBeVisible();
  expect(await names.evaluateAll((all) => all.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent))).toEqual([]);
  await page.keyboard.press('Escape');

  await page.getByTestId('tool-text').click();
  await expect(page.getByTestId('font-style').locator('option')).toContainText(['Fett']);
});
