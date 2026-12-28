import { expect, test } from '@playwright/test';
import { deviceOptions, editorState, gotoEditor, openPdf, planFixture, shippedDefaults, waitIdle } from './support/editor';
import { measureBar } from './support/measure-ui';

// PDF-F20: "Fit the page" with a tool bar open (the Distance bar sits under the top islands) must not put the page's top
// edge under the bar or the islands: the bar counts when the free area is computed.

test('fit the page keeps the top of the page clear of the islands and the option bar (PDF-F20)', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, storageState: shippedDefaults(baseURL!) });
  const page = await context.newPage();
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  const host = '.oo-pdf-tool-group-markup';
  await page.locator(`${host} > .oo-pdf-chrome-button[aria-haspopup]`).first().click();
  await page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: 'Distance', exact: true }).click();
  await expect(measureBar(page)).toBeVisible();
  await page.keyboard.press('Escape'); // closes nothing the bar needs; keeps focus off fields
  await page.keyboard.press('Shift+Digit1'); // Fit the page
  await expect.poll(async () => (await editorState(page)).zoom).toBeGreaterThan(0);
  await waitIdle(page);
  await page.waitForTimeout(800);
  const rects = await page.evaluate(() => {
    const box = (selector: string) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom } : null; };
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]')!.getBoundingClientRect();
    return { bar: box('.oo-pdf-measure-options'), island: box('.oo-pdf-topbar'), sheet: { top: sheet.top, bottom: sheet.bottom }, height: innerHeight,
      bottomIsland: box('.oo-pdf-toolbar') };
  });
  const clearTop = Math.max(rects.bar?.bottom ?? 0, rects.island?.bottom ?? 0);
  expect(rects.sheet.top, `page top ${rects.sheet.top} is below the bar/islands (${clearTop}); ${JSON.stringify(rects)}`).toBeGreaterThanOrEqual(clearTop);
  await context.close();
});
