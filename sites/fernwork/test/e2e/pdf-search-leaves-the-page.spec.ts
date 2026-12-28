// interne Notiz search-moved-a-page-in-sight: a match that is in sight leaves the page where it lies, any other is brought into sight.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const place = (page: Page) => page.locator('.oo-pdf-sheet').first().evaluate(node => { const box = node.getBoundingClientRect(); return [Math.round(box.x), Math.round(box.y)]; });
const hit = (page: Page) => page.locator('.oo-pdf-search-hit.is-active');

async function find(page: Page, word: string) {
  await page.keyboard.press('Control+f');
  await page.getByRole('searchbox', { name: 'Find in PDF' }).fill(word);
  await expect(hit(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(700);
}

for (const [where, y] of [['near the top', 690], ['in the middle', 420]] as const) {
  test(`a match in sight ${where} moves nothing, one further down comes into sight`, async ({ page }, info) => {
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    const first = pdf.addPage([595, 842]);
    first.drawText('The word lighthouse is in sight.', { x: 80, y, size: 14, font });
    pdf.addPage([595, 842]).drawText('Here is the harbour.', { x: 80, y: 200, size: 14, font });
    writeFileSync(info.outputPath('find.pdf'), await pdf.save());
    await openEveryday(page, info.outputPath('find.pdf'), { viewport: { width: 1280, height: 900 } });
    await settle(page);
    const before = await place(page);
    await find(page, 'lighthouse');
    expect(await place(page)).toEqual(before);
    await find(page, 'harbour');
    const box = (await hit(page).boundingBox())!;
    expect(box.y).toBeGreaterThan(120);
    expect(box.y + box.height).toBeLessThan(840);
    expect((await place(page))[1]).toBeLessThan(before[1]! - 200);
  });
}
