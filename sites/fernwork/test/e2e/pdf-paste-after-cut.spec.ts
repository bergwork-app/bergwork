// Cut a line with Ctrl+X and paste it with Ctrl+V: it is back on the page, and Undo gives back the
// first state (interne Notiz paste-after-cut-does-nothing).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'] });

const LINES = ['Alpha line of the page', 'Beta line of the page', 'Gamma line of the page'];
const line = (page: Page, word: string) => page.locator(`.oo-pdf-textbox[data-source-text*="${word} line"]`);

/** Clicks a line and waits until it is selected: on a busy machine Ctrl+X came first, and with nothing selected it does nothing. */
async function select(page: Page, word: string, options?: { modifiers: ['Shift'] }) {
  await line(page, word).click(options);
  if (!options) await expect(line(page, word)).toHaveAttribute('aria-pressed', 'true');
}

/** One page: on a page with another one below it the browser sends Paste elsewhere, and the fault did not show. */
async function open(page: Page, file: string, pages = 1) {
  const doc = await PDFDocument.create(), sheet = doc.addPage([612, 700]), font = await doc.embedFont(StandardFonts.Helvetica);
  LINES.forEach((text, index) => sheet.drawText(text, { x: 80, y: 620 - index * 60, size: 14, font }));
  if (pages > 1) doc.addPage([612, 700]).drawText('Delta line of the page', { x: 80, y: 500, size: 14, font });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await openPdfTools(page, 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  await selectPdfTool(page, 'Select');
  await expect(line(page, 'Beta')).toHaveCount(1);
}

for (const before of ['an untouched page', 'a new text box']) test(`Ctrl+X and Ctrl+V on ${before}: the line is back, Undo restores the page`, async ({ page }, info) => {
  await open(page, info.outputPath('cut.pdf'));
  if (before === 'a new text box') {
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    await selectPdfTool(page, 'Text');
    await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + 420);
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await page.keyboard.type('Street');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await waitIdle(page, 30_000);
    await selectPdfTool(page, 'Select');
  }
  await select(page, 'Beta');
  await cut(page, 'Beta');
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(1);
  await waitIdle(page, 30_000);
  await page.keyboard.press('Control+z');
  await expect(line(page, 'Beta')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(line(page, 'Beta')).toHaveCount(1);
  for (const word of ['Alpha', 'Gamma']) await expect(line(page, word)).toHaveCount(1);
});

/** Cuts what is selected and waits until the lines are gone. */
async function cut(page: Page, ...words: string[]) {
  await page.keyboard.press('Control+x');
  for (const word of words) await expect(line(page, word)).toHaveCount(0);
}

test('several lines cut together come back together, one Undo each for Paste and Cut', async ({ page }, info) => {
  await open(page, info.outputPath('several.pdf'));
  await select(page, 'Beta');
  await select(page, 'Gamma', { modifiers: ['Shift'] });
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await cut(page, 'Beta', 'Gamma');
  await page.keyboard.press('Control+v');
  for (const word of ['Alpha', 'Beta', 'Gamma']) await expect(line(page, word)).toHaveCount(1);
  await waitIdle(page, 30_000);
  await page.keyboard.press('Control+z');
  for (const word of ['Beta', 'Gamma']) await expect(line(page, word)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  for (const word of ['Alpha', 'Beta', 'Gamma']) await expect(line(page, word)).toHaveCount(1);
});

test('a cut line can be pasted twice', async ({ page }, info) => {
  await open(page, info.outputPath('twice.pdf'));
  await select(page, 'Beta');
  await cut(page, 'Beta');
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(1);
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(2);
});

test('a cut line goes onto the page scrolled to', async ({ page }, info) => {
  await open(page, info.outputPath('other-page.pdf'), 2);
  await select(page, 'Beta');
  await cut(page, 'Beta');
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await expect.poll(async () => {
    const box = await line(page, 'Delta').boundingBox().catch(() => null);
    if (box && box.y < view.y + view.height / 2) return true;
    await page.mouse.wheel(0, 300);
    return false;
  }).toBe(true);
  await page.keyboard.press('Control+v');
  const second = page.locator('.oo-pdf-sheet').filter({ has: page.locator('.oo-pdf-textbox[data-source-text*="Delta line"]') });
  await expect(second.locator('.oo-pdf-textbox[data-source-text*="Beta line"]')).toHaveCount(1);
});

test('Ctrl+X and Ctrl+V with Properties open', async ({ page }, info) => {
  await open(page, info.outputPath('properties.pdf'));
  await select(page, 'Beta');
  const inspector = page.locator('.oo-pdf-inspector').first();
  if (!await inspector.isVisible()) await page.locator('.oo-pdf-shell').getByRole('button', { name: 'Properties', exact: true }).first().click();
  await expect(inspector).toBeVisible();
  await select(page, 'Beta');
  await cut(page, 'Beta');
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(1);
});

test('after a click into the search field the cut line still comes back onto the page', async ({ page }, info) => {
  await open(page, info.outputPath('search.pdf'));
  await page.keyboard.press('Control+f');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await search.click();
  await page.keyboard.type('Alpha');
  await select(page, 'Beta');
  await cut(page, 'Beta');
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(1);
  if (await search.count()) await expect(search).toHaveValue('Alpha');
});

for (const field of ['the search field', 'a line open for writing', 'a comment']) test(`Ctrl+V in ${field} stays there: the cut line does not come onto the page`, async ({ page }, info) => {
  await open(page, info.outputPath('field.pdf'));
  await select(page, 'Beta');
  await cut(page, 'Beta');
  await waitIdle(page, 30_000);
  if (field === 'the search field') {
    await page.keyboard.press('Control+f');
    await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toBeFocused();
  } else if (field === 'a comment') {
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.5);
    await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toBeFocused();
  } else {
    await line(page, 'Gamma').dblclick();
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await page.keyboard.press('End');
  }
  await page.keyboard.press('Control+v');
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value)).toContain('Beta line of the page');
  await page.keyboard.press('Escape');
  await waitIdle(page, 30_000);
  await expect(page.locator('.oo-pdf-textbox[data-source-text^="Beta"]')).toHaveCount(0);
});

// WebKitGTK sends two trusted Cuts for one Ctrl+X, 20 to 165 ms apart. The second one deleted the line again, which failed
// and took the waiting Paste with it: the line was gone from the page and from the saved file (pdf-cut-once).
for (const gap of [0, 25, 160]) test(`one Ctrl+X that arrives as two Cuts, ${gap} ms apart, cuts once`, async ({ page }, info) => {
  await open(page, info.outputPath('two-cuts.pdf'));
  await select(page, 'Beta');
  await page.evaluate(wait => {
    window.addEventListener('cut', event => {
      const target = event.target!, second = () => target.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }));
      if (wait) setTimeout(second, wait); else queueMicrotask(second);
    }, { once: true });
  }, gap);
  await cut(page, 'Beta');
  await page.waitForTimeout(gap);
  await page.keyboard.press('Control+v');
  await expect(line(page, 'Beta')).toHaveCount(1);
  await waitIdle(page, 30_000);
  await expect(page.getByText(/Couldn.t identify the selected object|This change was not applied/)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(line(page, 'Beta')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(line(page, 'Beta')).toHaveCount(1);
});
