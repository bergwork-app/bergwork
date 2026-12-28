import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseFont, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadPdf } from './util';

// A line in an embedded CID font with a letter outside WinAnsi ("Zweite Zeile Welt α", as in an office export), and
// Helvetica, Times or Courier chosen from the font menu: the commit wrote the standard face with code 0xFF for α
// (the saved PDF read "Zweite Zeile Welt ÿ" while the shell still showed α, no message). Now the choice takes the
// bundled twin of that face for the line, the saved PDF extracts α, and the next edit is taken.
// Fixture: test/fixtures/generate-greek-cid-font-fixture.py.

const FIXTURE = join(process.cwd(), 'test/fixtures/pdf-greek-cid-font.pdf.base64');
const TEXT = 'Zweite Zeile Welt α';
const LABEL = `.oo-pdf-textbox[data-source-text="${TEXT}"]`;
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

async function savedText(page: Page, path: string) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  return execFileSync('pdftotext', ['-enc', 'UTF-8', path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
}

for (const [face, twin] of [['Helvetica', 'LiberationSans'], ['Times', 'LiberationSerif'], ['Courier', 'LiberationMono']]) {
  test(`${face} chosen for a line with "α" keeps the letter through the font twin`, async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    const source = testInfo.outputPath('greek-cid.pdf');
    writeFileSync(source, Buffer.from(readFileSync(FIXTURE, 'utf8'), 'base64'));
    await open(page, source);
    const label = page.locator(LABEL).first();
    await expect(label).toBeVisible({ timeout: 60_000 });

    await label.click();
    await openLayers(page, 'Properties');
    const row = page.locator('.oo-pdf-layer-item.is-active').first();
    if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
    await openPropertySection(row, 'Text');
    await chooseFont(row, face);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/u, { timeout: 30_000 });
    await expect(label).toHaveAttribute('data-current-text', TEXT);

    let extracted = await savedText(page, testInfo.outputPath('chosen.pdf'));
    expect(extracted).toContain(TEXT);
    expect(extracted).not.toContain('ÿ');
    expect(execFileSync('pdffonts', [testInfo.outputPath('chosen.pdf')], { encoding: 'utf8' })).toContain(twin);

    // The next edit of the same line.
    await label.dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
    await page.keyboard.press('End');
    await page.keyboard.type(' b', { delay: 40 });
    const before = await revision(page);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await expect(label).toHaveAttribute('data-current-text', `${TEXT} b`, { timeout: 30_000 });
    await expect(page.locator('.toast', { hasText: 'does not match the selected semantic text' })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('after-second-edit.png') });
    extracted = await savedText(page, testInfo.outputPath('edited.pdf'));
    expect(extracted).toContain(`${TEXT} b`);
    expect(extracted).not.toContain('ÿ');
  });
}
