import { devices, expect, test } from '@playwright/test';
import { chooseImageTool, openImageMode } from './image-tools-ui';
import { openImage } from './image-tools-touch';

// Number fields with +/- steppers (text size, outline, shape width): clearing the field and typing a new value
// gives that value. The field used to snap to the minimum the moment it was empty, so "clear, type 64" gave 164.

test('a stepper field can be cleared and retyped, and settles on blur', async ({ page }) => {
  await openImage(page, 800, 600);
  const panel = await chooseImageTool(page, 'Text');
  const size = panel.getByRole('spinbutton').first();
  await size.click();
  await size.press('ControlOrMeta+a');
  await size.press('Backspace');
  await expect(size).toHaveValue('');
  await size.pressSequentially('64');
  await expect(size).toHaveValue('64');
  await size.press('Enter');
  await expect(size).not.toBeFocused();
  await expect(size).toHaveValue('64');

  await panel.getByRole('button', { name: 'Increase Size' }).click();
  await expect(size).toHaveValue('68');

  // Left empty, the field goes back to the value in use.
  await size.click();
  await size.press('ControlOrMeta+a');
  await size.press('Backspace');
  await panel.getByRole('heading').first().click();
  await expect(size).toHaveValue('68');
});

test('phones: every visible field in the markup and inspect sheets uses 16 px text (no iOS zoom on focus)', async ({ browser }) => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];
  const context = await browser.newContext(pixel);
  const page = await context.newPage();
  await openImage(page, 800, 600);
  const smallFields = () => page.evaluate(() => [...document.querySelectorAll('.oo-img-workbench :is(input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]), select, textarea)')]
    .filter((el) => el.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(el).fontSize) < 16)
    .map((el) => el.outerHTML.slice(0, 80)));
  await chooseImageTool(page, 'Text');
  expect(await smallFields()).toEqual([]);
  await page.getByRole('tab', { name: 'Inspect', exact: true }).click();
  expect(await smallFields()).toEqual([]);
  await context.close();
});

test('resize: retyping a locked width does not snap the height to 1 on the way', async ({ page }) => {
  await openImage(page, 1200, 800);
  const panel = await openImageMode(page, 'Resize');
  const width = panel.getByLabel('Width', { exact: true });
  const height = panel.getByLabel('Height', { exact: true });
  await expect(width).toHaveValue('1200');
  await width.fill('');
  await expect(height).toHaveValue('');
  await width.pressSequentially('600');
  await expect(height).toHaveValue('400');
});
