import { test, expect } from '@playwright/test';

test('question-mark shortcut opens visible Excalidraw help content', async ({ page }) => {
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  const consent = page.locator('#oo-consent-notice button');
  if (await consent.isVisible()) await consent.click();
  await page.locator('#draw-host').click({ position: { x: 700, y: 300 }, force: true });
  await page.keyboard.press('?');

  const help = page.locator('.HelpDialog, [data-testid="HelpDialog"]');
  await expect(help).toBeVisible();
  await expect(help).toContainText(/keyboard|shortcut|help/i);
  const box = await help.boundingBox();
  expect(box?.width).toBeGreaterThan(300);
  expect(box?.height).toBeGreaterThan(200);
});
