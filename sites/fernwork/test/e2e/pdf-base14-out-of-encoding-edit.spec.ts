import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

// A letter outside WinAnsi typed into a non-embedded Helvetica label (pdf-lib StandardFonts.Helvetica): the commit
// wrote code 0xFF, the page showed "Zweite Zeile Welt ÿ", and the next edit of the label was refused ("The bound PDF
// text does not match the selected semantic text."). Now the label takes the letter through the bundled twin of
// the font, the saved PDF extracts it, and the next edit is taken. € is in WinAnsi and stays in Helvetica.

async function lightPdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 80, y: 480, size: 24, font, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 80, y: 420, size: 24, font, color: rgb(0, 0, 0) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function open(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.keyboard.press('Escape');
}

// The label keeps its source text as its identity (`data-source-text`); `data-current-text` is what it shows.
const LABEL = '.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]';

/** Double-click the label, End, type, Ctrl+Enter; waits for the commit's answer and the label's new text. */
async function editLabel(page: Page, from: string, typed: string) {
  const label = page.locator(LABEL).first();
  await expect(label).toHaveAttribute('data-current-text', from);
  await label.scrollIntoViewIfNeeded();
  await label.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(typed, { delay: 40 });
  const before = await revision(page);
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/u, { timeout: 30_000 });
  await expect(label).toHaveAttribute('data-current-text', `${from}${typed}`, { timeout: 30_000 });
}

for (const letter of ['α', 'Ж', '编', '€']) {
  test(`a Helvetica label takes "${letter}", saves it and takes the next edit`, async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('console', message => { if (/does not match the selected semantic text/u.test(message.text())) errors.push(message.text()); });
    const source = testInfo.outputPath('light.pdf');
    await lightPdf(source);
    await open(page, source);

    const first = `Zweite Zeile Welt ${letter}`;
    await editLabel(page, 'Zweite Zeile Welt', ` ${letter}`);
    await expect(page.locator('.oo-pdf-textbox[data-current-text*="ÿ"]')).toHaveCount(0);
    // The next edit of the same label (before the fix: refused, the toast twice, the label kept "ÿ").
    await editLabel(page, first, ' b');
    await expect(page.locator('.toast', { hasText: 'does not match the selected semantic text' })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('after-second-edit.png') });

    const saved = testInfo.outputPath('saved.pdf');
    const pending = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    await (await pending).saveAs(saved);
    const extracted = execFileSync('pdftotext', ['-enc', 'UTF-8', saved, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
    expect(extracted).toContain(`${first} b`);
    expect(extracted).not.toContain('ÿ');
    expect(extracted).toContain('Erste Zeile Hallo');
  });
}
