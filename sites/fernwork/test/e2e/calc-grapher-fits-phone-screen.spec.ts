import { expect, test, devices } from '@playwright/test';
import { resetAppState } from './util';

// On an iPhone 13 (664 px tall viewport) the Grapher's plot had a fixed 56vh height and ran past the fold, so the zoom
// and Fit controls sat under the screen edge and the page scrolled. The plot now fills the rest of the screen.

const { defaultBrowserType: _engine, ...iphone13 } = devices['iPhone 13'];
test.use(iphone13);

test('the plot and its zoom controls fit on the phone screen', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#graph');
  const board = page.locator('.graph-board-wrap');
  await expect(board).toBeVisible();
  const vh = page.viewportSize()!.height;
  const box = (await board.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(vh);
  expect(box.height).toBeGreaterThanOrEqual(260);
  const fit = (await page.getByRole('button', { name: /fit/i }).first().boundingBox())!;
  expect(fit.y + fit.height).toBeLessThanOrEqual(vh);
});

test('Calculate: the keypad starts within the first half of the screen, memory keys follow it', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#calculate');
  const keypad = (await page.locator('#calc-keypad').boundingBox())!;
  // Before: placeholder results line and the memory row pushed the keypad to y = 507 (of 664), "=" far below the fold.
  expect(keypad.y).toBeLessThanOrEqual(400);
  const memory = (await page.locator('.calc-memory-row').boundingBox())!;
  expect(memory.y).toBeGreaterThan(keypad.y + keypad.height);
  // A result still shows once there is one.
  await page.locator('#calc-query').fill('6*7');
  await page.locator('#calc-query').press('Enter');
  await expect(page.locator('#calc-results')).toContainText('42');
  await expect(page.locator('#calc-results')).toBeVisible();
});
