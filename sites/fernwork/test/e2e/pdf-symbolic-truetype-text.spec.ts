import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clickAndDownload, openPdfTools, uploadPdf, selectAllObjects } from './util';

// PDF-F43: Ghostscript (PDF24) writes Windows TrueType text as a symbolic subset without /Encoding and /ToUnicode:
// codes are WinAnsi (0xE4 "ä", 0xDF "ß"), the font program has a (3,0) symbol and a (1,0) Mac cmap and declares code
// page Latin 1. PDFium and PDF.js read it as Mac Roman ("Verwaltungsgeb‰ude", "Ahornstrafle"): the editor's input,
// its word breaks, copy, search and the encoding of typed letters all followed. Ghostscript, Poppler and Acrobat read
// WinAnsi. Fixture: test/fixtures/generate-symbolic-truetype-fixture.py (the font of dense-plan-a with free
// glyphs).
const FIXTURE_BASE64 = resolve('test/fixtures/pdf-symbolic-truetype.pdf.base64');
const LINE = 'Neubau Verwaltungsgebäude';
const STREET = 'Ahornstraße 7+9';

async function openFixture(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear();
      localStorage.setItem('oo-pdf-text-edit-renderer', 'pdfium'); } catch {}
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

const previewLog = (page: Page) => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []) as any[]);

async function waitForPreviewOf(page: Page, text: string) {
  await expect.poll(async () => (await previewLog(page))
    .some(entry => entry.text === text && entry.supported && !entry.superseded && entry.paintedAt), { timeout: 30_000 }).toBe(true);
}

test('a Ghostscript symbolic TrueType reads, selects, takes and writes umlauts as WinAnsi (PDF-F43)', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('pdf-symbolic-truetype.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, fixture);

  // The page's text (copy, search, the editor's rows) reads the umlaut and the sharp s.
  const line = page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`);
  await expect(line).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator(`.oo-pdf-textbox[data-source-text="${STREET}"]`)).toHaveCount(1);

  // The editor's input holds the same text.
  const box = (await line.boundingBox())!;
  await line.dblclick({ position: { x: box.width * 0.62, y: box.height / 2 } });
  const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await waitForPreviewOf(page, LINE);
  await expect(editor).toHaveValue(LINE);

  // Typed umlauts the subset holds are written in the source font (no substitute) with the source's codes.
  await page.keyboard.press('End');
  await page.keyboard.type(' öÜ', { delay: 60 });
  await waitForPreviewOf(page, `${LINE} öÜ`);
  const routes = (await previewLog(page)).filter(entry => entry.text === `${LINE} öÜ` && entry.supported && entry.route)
    .map(entry => entry.route);
  expect(routes.length).toBeGreaterThan(0);
  expect(routes).not.toContain('substitute');

  // A double click on the word selects all of it (before: "Verwaltungsgeb", the word ended at "‰").
  await page.mouse.dblclick(box.x + box.width * 0.62, box.y + box.height / 2);
  await expect.poll(() => editor.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd)))
    .toBe('Verwaltungsgebäude');
  const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 60_000 })
    .toBeGreaterThan(revision);
  // The editor closes on the committed line (data-source-text keeps the line as the PDF had it).
  await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 30_000 });

  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'symbolic-truetype');
  const text = execFileSync('pdftotext', [saved.path, '-'], { encoding: 'utf8' });
  expect(text).toContain(`${LINE} öÜ`);
  expect(text).toContain(STREET);
  const fonts = execFileSync('pdffonts', [saved.path], { encoding: 'utf8' });
  expect(fonts).toContain('FWGSTX+GhostSans');
  expect(fonts.trim().split('\n').length - 2, fonts).toBe(1);
});


/** The worker's previews arrive late, as on a busy machine: what the test does comes before the first picture. */
async function delayPreviews(page: Page) {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      const delay = Number((window as any).__previewDelayMs) || 0;
      if (delay && message?.type === 'textEditPreview') { setTimeout(() => post.call(this, message, ...rest), delay); return; }
      return post.call(this, message, ...rest);
    } as any;
  });
}

// PDF-F44 with the user's line: the first double click selects the word once PDFium has drawn the line. A key pressed
// before that picture (End right after the double click) is the user's caret; the picture must not put the word
// selection back over it, or the typed letters replace the word (dense plan A under load: "Neubau Ü ö").
test('End right after the opening double click types at the end of the line, not over the word (PDF-F44)', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('pdf-symbolic-truetype.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await delayPreviews(page);
  await openFixture(page, fixture);
  const line = page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`);
  await expect(line).toHaveCount(1, { timeout: 30_000 });
  const box = (await line.boundingBox())!;
  await page.evaluate(() => { (window as any).__previewDelayMs = 1500; });
  await page.mouse.dblclick(box.x + box.width * 0.62, box.y + box.height / 2);
  const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' öÜ', { delay: 30 });
  await waitForPreviewOf(page, `${LINE} öÜ`);
  await page.waitForTimeout(500);
  await expect(editor).toHaveValue(`${LINE} öÜ`);
  // The caret stays at the end (the first picture did not select the word behind the user's back).
  await expect.poll(() => editor.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]))
    .toEqual([LINE.length + 3, LINE.length + 3]);
});

// Bold in the bar marks the whole text of the open editor by script, a phone's "Select all" sends no key either: the first
// picture put the mark back on the double-clicked word, and what followed took only that word.
test('the whole line marked before the first picture stays marked', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('pdf-symbolic-truetype.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await delayPreviews(page);
  await openFixture(page, fixture);
  const line = page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`);
  await expect(line).toHaveCount(1, { timeout: 30_000 });
  const box = (await line.boundingBox())!;
  await page.evaluate(() => { (window as any).__previewDelayMs = 1500; });
  await page.mouse.dblclick(box.x + box.width * 0.62, box.y + box.height / 2);
  const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await editor.evaluate((node: HTMLTextAreaElement) => node.select());
  await waitForPreviewOf(page, LINE);
  await page.waitForTimeout(500);
  expect(await editor.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, LINE.length]);
});
