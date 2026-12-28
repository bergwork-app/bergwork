// What reads the page's text after an edit: Find, copying over several lines, the text layer a screen reader gets, and the
// saved file. None of them may depend on a paragraph detection (it ran after every edit and stopped dense maps for a minute).
// Two paragraphs below each other. (Of two columns side by side the text layer reads row by row, with and without the detection:
// interne Notiz text-layer-reads-columns-row-by-row.)
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

const FIRST = ['The first paragraph tells of a river', 'that runs past the old mill and', 'turns north behind the gardens.'];
const SECOND = ['The second paragraph lists the tools', 'which the miller kept in the barn', 'and lent to all the neighbours.'];
const EDITED = `${FIRST[1]} bridge`;

test('Find, copy over lines, the screen reader text and the saved file read every line in order after an edit', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([595, 842]);
  FIRST.forEach((line, index) => sheet.drawText(line, { x: 50, y: 740 - index * 16, size: 11, font }));
  SECOND.forEach((line, index) => sheet.drawText(line, { x: 50, y: 670 - index * 16, size: 11, font }));
  const fixture = testInfo.outputPath('paragraphs.pdf');
  writeFileSync(fixture, await pdf.save());
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);

  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator(`.oo-pdf-textbox[data-source-text="${FIRST[1]}"]`).first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' bridge');
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 }).toBeGreaterThan(0);

  // Reading again: the text layer is what a screen reader reads.
  await page.getByRole('button', { name: 'Pan', exact: true }).first().click();
  const layer = page.getByLabel('Selectable text page 1');
  const lines = layer.locator('.oo-pdf-reading-text');
  await expect(lines.filter({ hasText: EDITED })).toHaveCount(1, { timeout: 30_000 });
  expect((await lines.allTextContents()).map(text => text.trim())).toEqual([FIRST[0], EDITED, FIRST[2], ...SECOND]);

  // Copy over the three lines of the first paragraph: nothing of the second one.
  const first = (await lines.filter({ hasText: FIRST[0] }).boundingBox())!;
  const last = (await lines.filter({ hasText: FIRST[2] }).boundingBox())!;
  await page.mouse.move(first.x + 1, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width - 1, last.y + last.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Copy' }).click();
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/gu, '\n').trim())
    .toBe([FIRST[0], EDITED, FIRST[2]].join('\n'));

  // Find: the edited words, and words of both paragraphs.
  await page.keyboard.press('Control+f');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await expect(search).toBeFocused();
  for (const phrase of ['mill and bridge', 'paragraph lists', 'gardens']) {
    await search.fill(phrase);
    await expect(page.locator('.oo-pdf-search-count'), phrase).toHaveText('1/1', { timeout: 30_000 });
  }
  await page.keyboard.press('Escape');

  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(saved);
  const text = execFileSync('pdftotext', ['-raw', saved, '-'], { encoding: 'utf8' }).split('\n').map(row => row.trim()).filter(Boolean);
  expect(text).toEqual([FIRST[0], EDITED, FIRST[2], ...SECOND]);
});
