// Bold and italic for one word of a line of a subset font: the line stays a line, only the word changes, the bar says so, pressed
// again it is off, and Undo brings the file's own line back.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shippedDefaults } from './support/editor';
import { openPdfTools, uploadPdf } from './util';

const FIXTURE = fileURLToPath(new URL('../fixtures/text-edit/no-space-glyph.pdf', import.meta.url));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(150_000);

const button = (page: Page, name: string) => page.locator(`.oo-pdf-mini-toolbar button[aria-label="${name}"]`);
const words = (file: string) => [...execFileSync('pdftotext', ['-bbox', '-l', '1', file, '-'], { encoding: 'utf8' })
  .matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">(.*?)<\/word>/gu)].map(([, x, y, right, text]) => ({ text, x: +x, y: +y, right: +right }));
const fonts = (file: string) => execFileSync('pdffonts', [file], { encoding: 'utf8' }).split('\n').slice(2).map(row => row.split(/\s+/u)[0]).filter(Boolean);

async function markWord(page: Page) {
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  const box = (await line.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.2, box.y + box.height / 2);
  await expect.poll(() => page.evaluate(() => { const area = document.activeElement as HTMLTextAreaElement; return area?.value?.slice(area.selectionStart, area.selectionEnd) ?? ''; }),
    { timeout: 15_000 }).toBe('Beratung');
}
async function save(page: Page, testInfo: TestInfo, name: string) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = testInfo.outputPath(`${name}.pdf`);
  await (await download).saveAs(file);
  return file;
}
/** The ink of the word: a bold one has clearly more. */
function ink(file: string) {
  const { x, y, right } = words(file).find(word => word.text.startsWith('Beratung'))!;
  const picture = execFileSync('pdftoppm', ['-r', '144', '-gray', '-l', '1', '-x', String(Math.round(x * 2)), '-y', String(Math.round(y * 2)),
    '-W', String(Math.round((right - x) * 2)), '-H', '90', file], { maxBuffer: 1 << 26 });
  return picture.subarray(-Math.round((right - x) * 2) * 90).reduce((sum, value) => sum + 255 - value, 0);
}
function onlyTheFontChanged(file: string, wholeLine = false) {
  const [before, after] = [words(FIXTURE), words(file)];
  expect(after.map(word => word.text)).toEqual(before.map(word => word.text));
  after.forEach((word, index) => {
    expect(Math.abs(word.x - before[index].x), word.text).toBeLessThan(0.1);
    // The room of the last letter: a real face has other widths, spread over the room of the word (32 pt here).
    expect(Math.abs(word.right - before[index].right), word.text).toBeLessThan(wholeLine || word.text.startsWith('Beratung') ? 0.7 : 0.1);
  });
}

test('Ctrl+B and Ctrl+I on a word change this word only, are shown pressed, and go off again', async ({ page }, testInfo) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, FIXTURE);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  await markWord(page);
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+b');
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await page.keyboard.press('Control+i');
  await expect(button(page, 'Italic')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true');
  const both = await save(page, testInfo, 'both');
  onlyTheFontChanged(both);
  expect(fonts(both).filter(name => name.startsWith('FWS')).join(' ')).toMatch(/,BoldItalic/u);
  expect(ink(both) / ink(FIXTURE), 'bold and italic has more ink than the plain word').toBeGreaterThan(1.2);
  await expect(page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]')).toHaveCount(1);

  await markWord(page);
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await page.keyboard.press('Control+b');
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false', { timeout: 30_000 });
  await expect(button(page, 'Italic')).toHaveAttribute('aria-pressed', 'true');
  const italic = await save(page, testInfo, 'italic');
  onlyTheFontChanged(italic);
  expect(fonts(italic).filter(name => name.startsWith('FWS')).join(' ')).toMatch(/,Italic/u);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Undo takes the styles of a word back one by one, Redo brings them again', async ({ page }, testInfo) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, FIXTURE);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  await markWord(page);
  await page.keyboard.press('Control+b');
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await page.keyboard.press('Control+i');
  await expect(button(page, 'Italic')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const undo = page.getByRole('button', { name: /^Undo/u }).first();
  await page.keyboard.press('Control+z');
  await expect(undo).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect(undo).toBeDisabled({ timeout: 15_000 });
  await page.keyboard.press('Control+y');
  await expect(undo).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('Control+z');
  await expect(undo).toBeDisabled({ timeout: 15_000 });
  // Something else has to change, or there is nothing to save.
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Wir messen"]').first();
  await line.dblclick();
  await page.keyboard.press('End');
  await page.keyboard.type('n');
  await page.keyboard.press('Control+Enter');
  const undone = await save(page, testInfo, 'undone');
  expect(fonts(undone).filter(name => name.startsWith('FWS'))).toEqual([]);
  expect(ink(undone) / ink(FIXTURE)).toBeCloseTo(1, 2);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Bold in the bar with a line selected and nothing marked: the whole line is bold, and plain again', async ({ page }, testInfo) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, FIXTURE);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.click();
  await button(page, 'Bold').click({ timeout: 15_000 });
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  const bold = await save(page, testInfo, 'line-bold');
  onlyTheFontChanged(bold, true);
  expect(ink(bold) / ink(FIXTURE)).toBeGreaterThan(1.2);
  await line.click();
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await button(page, 'Bold').click();
  await expect(button(page, 'Bold')).toHaveAttribute('aria-pressed', 'false', { timeout: 30_000 });
  const plain = await save(page, testInfo, 'line-plain');
  onlyTheFontChanged(plain);
  expect(ink(plain) / ink(FIXTURE)).toBeCloseTo(1, 1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
