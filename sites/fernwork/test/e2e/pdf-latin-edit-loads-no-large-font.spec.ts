// Working on European text loads no font over 1 MB. The Chinese fallback font (10.6 MB) came with the first bold word, and the
// picture and Save waited for it: 5 to 16 s on fernwork.net (2026-12-23).
import { expect, test, type Page } from '@playwright/test';
import { TAG, clickBar, deselect, find, mouseClick, mouseDblclick, nativeObjects, openEveryday, outFile, pointOn, settle } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) }); // with the bar over the selected line
const LIMIT = 1024 * 1024;

/** Every font file the page or its worker loads: [name, bytes]. */
function fontsLoaded(page: Page) {
  const loads: Promise<[string, number]>[] = [];
  page.on('response', response => {
    if (!/\.(?:ttf|otf|woff2?|ttc)(?:$|\?)/u.test(response.url())) return;
    loads.push(response.body().then(body => [response.url().split('/').at(-1)!, body.length] as [string, number], () => [response.url(), 0]));
  });
  return async () => Promise.all(loads);
}
const line = async (page: Page, start: string) => pointOn(page, find(await nativeObjects(page), start), 0.5);

test('typing, Bold, Underline, another font, a second line and Save load no font over 1 MB', { tag: TAG }, async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  const loaded = fontsLoaded(page);
  await openEveryday(page, 'office-report');
  const step = async (name: string) => {
    await settle(page);
    const fonts = await loaded();
    console.log(`[fonts] ${name}: ${fonts.length} files, ${Math.round(fonts.reduce((sum, [, bytes]) => sum + bytes, 0) / 1024)} KB`);
    expect.soft(fonts.filter(([, bytes]) => bytes > LIMIT), `after ${name}`).toEqual([]);
  };
  await mouseDblclick(page, await line(page, 'Zusammengestellt'));
  await page.keyboard.press('End');
  await page.keyboard.type(' Übergröße 5 €');
  await page.keyboard.press('Control+Enter');
  await step('typing');
  await deselect(page);
  await mouseClick(page, await line(page, 'Zusammengestellt'), { wait: 900 });
  await clickBar(page, 'Bold');
  await step('Bold');
  await clickBar(page, 'Underline');
  await step('Underline');
  await page.getByRole('combobox', { name: 'Font', exact: true }).first().click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
  await picker.getByRole('option', { name: 'Montserrat', exact: true }).click();
  await step('another font');
  await deselect(page);
  await mouseDblclick(page, await line(page, 'Diese Liste'));
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Zweite Zeile für Größe');
  await page.keyboard.press('Control+Enter');
  await step('a second line');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.keyboard.press('Control+s');
  await (await download).saveAs(outFile('saved.pdf'));
  await step('Save');
  expect((await loaded()).length, 'the edits loaded fonts at all').toBeGreaterThan(0);
});
