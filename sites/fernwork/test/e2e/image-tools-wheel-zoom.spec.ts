import { expect, test } from '@playwright/test';
import { canvasOrigin, imageAt, openImage, quadrants, settledView } from './image-tools-touch';

// T-IMG-2: in Image Tools the mouse wheel zooms at the pointer (CAD style, like PDF Tools' wheel mode "Zoom"). A switch
// in the zoom popover ("Mouse wheel: Scroll | Zoom") returns to a wheel that scrolls, and remembers the choice.

async function openZoomPopover(page: import('@playwright/test').Page) {
  await page.locator('.fw-zoom__pct').click();
  const group = page.getByRole('radiogroup', { name: 'Mouse wheel' });
  await expect(group).toBeVisible();
  return group;
}

test.describe('Image Tools mouse wheel', () => {
  test('the wheel zooms at the pointer by default', { tag: '@critical' }, async ({ page }) => {
    await openImage(page, 300, 200);
    const origin = await canvasOrigin(page);
    const before = await settledView(page);
    const cursor = { x: origin.x + before.x + 60, y: origin.y + before.y + 40 };
    const under = imageAt(before, origin, cursor);
    await page.mouse.move(cursor.x, cursor.y);
    await page.mouse.wheel(0, -100);
    const after = await settledView(page);
    expect(after.scale).toBeGreaterThan(before.scale * 1.1);
    const still = imageAt(after, origin, cursor);
    expect(Math.abs(still.x - under.x) * after.scale).toBeLessThan(2);
    expect(Math.abs(still.y - under.y) * after.scale).toBeLessThan(2);
    // Scrolling the other way zooms out around the same point.
    await page.mouse.wheel(0, 200);
    const out = await settledView(page);
    expect(out.scale).toBeLessThan(after.scale);
  });

  test('Shift+wheel moves sideways, Ctrl+wheel still zooms', async ({ page }) => {
    await openImage(page, 300, 200);
    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await settledView(page);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 40);
    await page.keyboard.up('Shift');
    const sideways = await settledView(page);
    expect(sideways.scale).toBe(before.scale);
    expect(sideways.x).toBeCloseTo(before.x - 40, 0);
    expect(sideways.y).toBeCloseTo(before.y, 0);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    expect((await settledView(page)).scale).toBeGreaterThan(before.scale * 1.1);
  });

  test('the switch returns to a scrolling wheel and is remembered', async ({ page, browser, baseURL }) => {
    await openImage(page, 300, 200);
    let group = await openZoomPopover(page);
    await expect(group.getByRole('radio', { name: 'Zoom' })).toHaveAttribute('aria-checked', 'true');
    await group.getByRole('radio', { name: 'Scroll' }).click();
    await expect(group.getByRole('radio', { name: 'Scroll' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await settledView(page);
    await page.mouse.wheel(30, 50);
    const after = await settledView(page);
    expect(after.scale).toBe(before.scale);
    expect(after.x).toBeCloseTo(before.x - 30, 0);
    expect(after.y).toBeCloseTo(before.y - 50, 0);

    // Remembered per user. The choice is written at once; a fresh page reads it back. (`openImage` resets the app state,
    // so the second page opens the tool by hand.)
    expect(await page.evaluate(() => localStorage.getItem('oo-img-wheel-mode'))).toBe('scroll');
    const context = await browser.newContext({ baseURL });
    const second = await context.newPage();
    await second.addInitScript(() => localStorage.setItem('oo-img-wheel-mode', 'scroll'));
    await second.goto('/tools/image-tools');
    await second.locator('.oo-img-workbench input[type="file"]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: quadrants(300, 200) });
    await expect(second.locator('.oo-img-canvas')).toHaveAttribute('data-view', /./);
    group = await openZoomPopover(second);
    await expect(group.getByRole('radio', { name: 'Scroll' })).toHaveAttribute('aria-checked', 'true');
    await context.close();
  });

  for (const [name, viewport, scheme] of [
    ['light', { width: 1280, height: 800 }, 'light'], ['dark', { width: 1280, height: 800 }, 'dark'], ['phone', { width: 390, height: 664 }, 'light'],
  ] as const) {
    test(`the switch looks right (${name})`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });
      await openImage(page, 300, 200);
      const group = await openZoomPopover(page);
      await expect(group).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath(`wheel-switch-${name}.png`) });
    });
  }
});
