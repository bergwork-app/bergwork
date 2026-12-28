import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// The JSON error banner sat between the toolbar and the panes: Format on broken JSON pushed the input down, and the
// first keystroke of the fix (which hides the stale error) pulled it back up under the caret. The error now shows in
// the Output pane, where the result would be.

test('JSON errors show in the output pane and never move the input', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#json');
  const input = page.locator('#json-input');
  await input.fill('{"a": 1,}');
  const before = (await input.boundingBox())!.y;
  await page.locator('#json-format').click();
  const error = page.locator('#json-error');
  await expect(error).toBeVisible();
  expect((await input.boundingBox())!.y).toBe(before);
  expect(await error.evaluate((el) => !!el.closest('.qt-pane')?.querySelector('#json-output'))).toBe(true);
  await input.press('End');
  await input.press('Backspace');
  await expect(error).toBeHidden();
  expect((await input.boundingBox())!.y).toBe(before);
});
