// "Choose a font to continue" holds the typed text until it is in the file or given up (random runs of 2026-12-25: behind a Thai line the
// button offered Helvetica Bold, which has no Thai letter; refused a second time the text was gone and Save went through).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chooseInspectorOption } from './util';
import { gotoEditor, openPdf, waitIdle } from './support/editor';
import { installTransactionRejector } from './transaction-rejector';

const HEADING = 'Quarterly report'; const OTHER = 'Signed by the board';
// RUNIC LETTER FEHU: no bundled font has it.
const RUNE = 'ᚠ';
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[aria-label="PDF text: ${text}"]`);
const question = (page: Page) => page.getByRole('alert', { name: 'Font choice required' });

async function open(page: Page) {
  const file = test.info().outputPath('subset.pdf');
  writeFileSync(file, Buffer.from(readFileSync(resolve('test/fixtures/pdf-edit-subset-font.pdf.base64'), 'utf8'), 'base64'));
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, file);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true }).first();
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(line(page, HEADING)).toBeVisible({ timeout: 30_000 });
}
async function typeBehind(page: Page, text: string, more: string) {
  await line(page, text).dblclick();
  await expect(line(page, text).locator('textarea')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText(more);
  await page.keyboard.press('Control+Enter');
}
async function save(page: Page) {
  await waitIdle(page);
  const wait = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = test.info().outputPath('saved.pdf');
  await (await wait).saveAs(file);
  return execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' });
}
/** Save writes no file and says why. */
async function saveIsHeld(page: Page) {
  let written = false; page.once('download', () => { written = true; });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await expect(page.locator('.toast-error').first()).toBeVisible();
  await page.waitForTimeout(800);
  expect(written, 'a file without the typed text').toBe(false);
}

/** The worker refuses this many more texts in a bundled font (test hook), as if the font lacked a letter. */
async function refuseBundledFonts(page: Page, remaining: number) {
  const workers = page.workers().filter(worker => /pdfium-worker/u.test(worker.url()));
  expect(workers.length, 'the PDFium worker runs').toBeGreaterThan(0);
  for (const worker of workers) await worker.evaluate(count => { (globalThis as any).__fernworkPdfTestRefuseFontResourceCommits = { remaining: count, fontName: 'Test', missingCharacters: ['П'] }; }, remaining);
}

test('no font has the letter: none is offered, and only Discard lets the text go', async ({ page }) => {
  await open(page);
  await typeBehind(page, HEADING, ` ${RUNE}`);
  await expect(question(page)).toContainText('No standard font has all letters of this text.');
  await expect(question(page).getByRole('button', { name: /^Use / })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await saveIsHeld(page);
  await question(page).getByRole('button', { name: 'Discard my text' }).click();
  await expect(question(page)).toHaveCount(0);
  expect(await save(page)).not.toContain(RUNE);
});

test('a font picked in Properties lacks the letter, too: the text is still kept', async ({ page }) => {
  await open(page);
  await typeBehind(page, HEADING, ` ${RUNE}`);
  // Closed on the list of layers, the panel opened there again, without a font to choose.
  await page.getByRole('button', { name: 'Properties', exact: true }).first().click();
  await page.locator('.oo-pdf-inspector').getByText('Layers', { exact: true }).first().click();
  await page.locator('.oo-pdf-inspector').getByRole('button', { name: /Close/u }).first().click();
  await question(page).getByRole('button', { name: 'Choose another font' }).click();
  await expect(page.locator('.oo-pdf-inspector.is-tab-properties')).toBeVisible();
  await chooseInspectorOption(page.locator('.oo-pdf-inspector').filter({ visible: true }).first(), 'Font', 'Courier');
  // The line takes the font, and its field opens again with the text.
  await expect(line(page, HEADING).locator('textarea')).toHaveValue(`${HEADING} ${RUNE}`, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  const kept = page.getByRole('alert', { name: 'Text not applied' });
  await expect(kept.or(question(page))).toBeVisible({ timeout: 20_000 });
  await saveIsHeld(page);
});

test('the offered font fails: the text stays, the next font is offered, and that one writes it', async ({ page }) => {
  await open(page);
  await refuseBundledFonts(page, 99);
  await typeBehind(page, HEADING, ' Проверка');
  await question(page).getByRole('button', { name: 'Use Liberation Serif' }).click();
  await expect(question(page).getByRole('button', { name: 'Use DejaVu Sans' })).toBeVisible({ timeout: 20_000 });
  await expect(line(page, HEADING).locator('textarea')).toHaveValue(`${HEADING} Проверка`);
  await page.keyboard.press('Escape');
  await expect(line(page, HEADING).locator('textarea')).toHaveCount(0);
  await saveIsHeld(page);

  await refuseBundledFonts(page, 0);
  await question(page).getByRole('button', { name: 'Use DejaVu Sans' }).click();
  await expect(question(page)).toHaveCount(0, { timeout: 20_000 });
  expect(await save(page)).toContain(`${HEADING} Проверка`);
});

test('a second line asks: the text of the first is kept, too', async ({ page }) => {
  await open(page);
  await typeBehind(page, HEADING, ` ${RUNE}`);
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await typeBehind(page, OTHER, ` ${RUNE}`);
  const kept = page.getByRole('alert', { name: 'Text not applied' });
  await expect(kept).toContainText(`${HEADING} ${RUNE}`);
  await page.keyboard.press('Escape');
  await question(page).getByRole('button', { name: 'Discard my text' }).click();
  await expect(question(page)).toHaveCount(0);
  await saveIsHeld(page);
  await kept.getByRole('button', { name: 'Discard' }).click();
  expect(await save(page)).toContain(HEADING);
});

for (const [name, text] of [['Cyrillic', 'Проверка'], ['Greek', 'Έλεγχος'], ['Vietnamese', 'Kiểm tra lần cuối']]) {
  test(`${name} behind a line whose font lacks it: written without a question`, async ({ page }) => {
    await open(page);
    await typeBehind(page, HEADING, ` ${text}`);
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${HEADING} ${text}"]`)).toBeVisible();
    expect((await save(page)).normalize('NFC')).toContain(`${HEADING} ${text}`);
    await expect(question(page)).toHaveCount(0);
  });
}

test('a refused text beside the font question: both notices are whole, one below the other, and both can be answered', async ({ page }, info) => {
  await installTransactionRejector(page);
  await open(page);
  await typeBehind(page, HEADING, ` ${RUNE}`);
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => { (window as any).__pdfTransactionFault.remaining += 1; });
  await typeBehind(page, OTHER, ' today');
  const refused = page.getByRole('alert', { name: 'Text not applied' });
  await expect(refused).toContainText('today');
  await expect(question(page)).toBeVisible();
  await page.screenshot({ path: info.outputPath('both.png') });
  const [one, two] = [(await refused.boundingBox())!, (await question(page).boundingBox())!].sort((a, b) => a.y - b.y);
  expect(two.y, 'the second begins below the first').toBeGreaterThanOrEqual(one.y + one.height);
  for (const button of [...await refused.getByRole('button').all(), ...await question(page).getByRole('button').all()]) {
    expect(await button.evaluate(node => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), await button.innerText()).toBe(true);
  }
  await refused.getByRole('button', { name: 'Try again' }).click();
  await expect(refused).toHaveCount(0);
  await question(page).getByRole('button', { name: 'Discard my text' }).click();
  await expect(question(page)).toHaveCount(0);
  const text = await save(page);
  expect(text).toContain('today');
  expect(text).not.toContain(RUNE);
});
