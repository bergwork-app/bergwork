// What nobody touched stays clickable by itself after a change beside it: the text of the next column when a word grows towards it, and the lines
// drawn on a page when one of them is deleted or taken to another page. The first merged into the changed line, the second lost their
// frames (random walks, 2026-12-25).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openEveryday, settle } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

async function table(file: string) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), page = pdf.addPage([595, 420]);
  const text = (value: string, x: number, y: number) => page.drawText(value, { x, y, size: 14, font });
  text('Menge', 80, 330);
  // 5 pt behind the longer word: near enough to be taken for one line.
  text('USt.', 85 + font.widthOfTextAtSize('Menge in Kilo', 14), 330); text('Preis', 80, 250); text('160,00', 190, 250);
  for (const y of [360, 310, 230, 190]) page.drawLine({ start: { x: 60, y }, end: { x: 420, y }, thickness: 1, color: rgb(0, 0, 0) });
  pdf.addPage([595, 420]).drawText('Seite zwei', { x: 80, y: 330, size: 14, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}
const texts = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.currentText).sort());
/** Heights of the lines' frames on the first page, from its top. */
const lines = (page: Page) => page.locator('.oo-pdf-sheet').first().evaluate(sheet => {
  const top = sheet.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect().top;
  return [...sheet.querySelectorAll('.oo-pdf-native-object.type-path')].map(node => { const box = node.getBoundingClientRect(); return Math.round(box.top + box.height / 2 - top); }).sort((a, b) => a - b);
});
const middle = async (page: Page, text: string) => { const box = (await page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first().boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const near = (got: number[], want: number[]) => got.length === want.length && got.every((value, index) => Math.abs(value - want[index]) <= 2);

test.beforeEach(async ({ page }, info) => { const file = info.outputPath('tabelle.pdf'); await table(file); await openEveryday(page, file); });

test('a longer word does not take the text of the next column into its line', async ({ page }) => {
  expect(await texts(page)).toEqual(['160,00', 'Menge', 'Preis', 'USt.']);
  const word = await middle(page, 'Menge');
  await page.mouse.dblclick(word.x, word.y);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.press('End'); await page.keyboard.type(' in Kilo', { delay: 30 });
  await page.keyboard.press('Escape'); await settle(page);
  await expect.poll(() => texts(page)).toEqual(['160,00', 'Menge in Kilo', 'Preis', 'USt.']);
  const neighbour = await middle(page, 'USt.');
  await page.keyboard.press('Escape'); await page.mouse.click(neighbour.x, neighbour.y);
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveAttribute('data-current-text', 'USt.');
});

test('the other lines of a table keep their frames when one is deleted and the page changes again', async ({ page }) => {
  const before = await lines(page), sheet = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
  expect(before).toHaveLength(4);
  await page.mouse.click(sheet.x + sheet.width * 0.6, sheet.y + before[0]);
  await expect(page.locator('.oo-pdf-native-object.type-path.is-selected')).toHaveCount(1);
  await page.keyboard.press('Delete'); await settle(page);
  await expect.poll(async () => near(await lines(page), before.slice(1))).toBe(true);
  const word = await middle(page, 'Preis');
  await page.mouse.dblclick(word.x, word.y);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.type('Summe', { delay: 30 }); await page.keyboard.press('Escape'); await settle(page);
  await expect.poll(() => texts(page)).toContain('Summe');
  expect(await lines(page), 'the page still draws three lines, each with its frame').toHaveLength(3);
  expect(near(await lines(page), before.slice(1))).toBe(true);
  await page.keyboard.press('Escape'); await page.keyboard.press('Control+z'); await settle(page); await page.keyboard.press('Control+z'); await settle(page);
  await expect.poll(async () => near(await lines(page), before)).toBe(true);
});
