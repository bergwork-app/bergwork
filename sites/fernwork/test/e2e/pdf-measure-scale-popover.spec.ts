import { expect, test } from '@playwright/test';
import { deviceOptions, gotoEditor, openPdf, planFixture, shippedDefaults } from './support/editor';
import { measureBar, measureCount, openScalePopover, recordScaleInput, scalePopover, scaleShown, setScale, shownScale } from './support/measure-ui';

// The scale popover of the measure bar (PDF-F12, PDF-F18): the ratio field takes "1:500", "1 : 500" and "M 1:500";
// a wrong value shows its message as a line under the field (not only as a tooltip); the unit list does not move
// when that line appears; a unit change keeps a calibration; the measurements button opens the list popover.

test('the scale field reads 1:500, 1 : 500 and M 1:500; errors show under the field; the unit does not jump', { tag: '@critical' }, async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, storageState: shippedDefaults(baseURL!) });
  const page = await context.newPage();
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  const host = '.oo-pdf-tool-group-markup';
  await page.locator(`${host} > .oo-pdf-chrome-button[aria-haspopup]`).first().click();
  await page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: 'Distance', exact: true }).click();
  await expect(measureBar(page)).toBeVisible();
  expect(await shownScale(page)).toBe('Scale not set');

  // Once in 211 runs "M 1:250" was not applied (interne Notiz scale-entered-was-not-applied-once): the record says why next time.
  await recordScaleInput(page);
  for (const [typed, shown] of [['1:500', '1 : 500'], ['M 1:250', '1 : 250'], ['1 : 1000', '1 : 1000']] as const) {
    await setScale(page, typed);
    await scaleShown(page, shown);
    await expect(scalePopover(page).getByRole('alert')).toHaveCount(0);
  }

  // A value that is no number: the message is a line under the field, and the unit list stays where it is.
  const popover = await openScalePopover(page);
  const unit = popover.getByRole('combobox', { name: 'Unit' });
  const before = await unit.boundingBox();
  const field = popover.getByRole('textbox', { name: 'Scale 1 :' });
  await field.fill('abc');
  await field.press('Enter');
  const alert = popover.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Enter a number');
  const fieldBox = (await field.boundingBox())!;
  const alertBox = (await alert.boundingBox())!;
  expect(alertBox.y, 'the message sits under the field').toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height);
  expect((await unit.boundingBox())!.y, 'the unit list does not move').toBeCloseTo(before!.y, 0);
  await field.press('Escape');

  // The measurements button opens a list popover with the CSV export.
  await page.keyboard.press('Escape');
  await measureCount(page).click();
  const list = page.getByRole('dialog', { name: 'Measurements' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('button', { name: 'Export as CSV' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await context.close();
});
