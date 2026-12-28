import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Typing a wrong character into a Timestamp field inserted the error banner above all fields: the field being typed
// in jumped down 40 px, and back up with the next keystroke. The message now floats under its own field and no field
// moves; the next field stays clickable under it.

test('a timestamp input error does not move any field', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/utilities#timestamp');
  const fields = ['#ts-unix-s', '#ts-unix-ms', '#ts-iso', '#ts-rfc', '#ts-local'];
  const tops = async () => Promise.all(fields.map(async (id) => Math.round((await page.locator(id).boundingBox())!.y)));
  const before = await tops();

  await page.locator('#ts-unix-s').click();
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  const error = page.locator('#ts-error');
  await expect(error).toBeVisible();
  await expect(error).toHaveText(/finite number/);
  expect(await tops()).toEqual(before);
  const errorBox = (await error.boundingBox())!;
  const fieldBox = (await page.locator('#ts-unix-s').boundingBox())!;
  expect(errorBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height - 8);

  // The next field can be used while the message shows, and fixing the input removes it without a jump.
  await page.locator('#ts-unix-ms').click();
  await page.keyboard.type('0');
  await expect(error).toBeHidden();
  await expect(page.locator('#ts-iso')).toHaveValue('1970-01-01T00:00:00.000Z');
  expect(await tops()).toEqual(before);
});
