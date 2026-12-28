import { test, expect, Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, clickAndDownload, extractPdfText, selectAllObjects, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';
import { openRealPdf } from './real-pdf-util';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

// Skia (Chrome "Save as PDF") writes one Tj per glyph and spreads a typeface
// over several font objects, so "ü" and "ß" come from another font object than
// the rest of their line. The fixture reproduces exactly that structure, plus a
// transparent shape so the content-regeneration probe runs on every edit.
async function glyphRunFixture(path: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const first = await doc.embedFont(StandardFonts.Helvetica);
  const second = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding',
  }));
  const alpha = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: 0.5, CA: 0.5 }));
  page.node.set(PDFName.of('Resources'), doc.context.obj({
    Font: { F1: first.ref, F2: second }, ExtGState: { GS1: alpha },
  }));
  const size = 20;
  const glyphs: string[] = [];
  let x = 40;
  for (const char of 'Grüße aus Ulm') {
    const other = char === 'ü' || char === 'ß';
    const code = char === 'ü' ? '\\374' : char === 'ß' ? '\\337' : char;
    glyphs.push(`/${other ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${x.toFixed(3)} 200 Tm (${code}) Tj`);
    x += first.widthOfTextAtSize(char, size);
  }
  const content = doc.context.flateStream([
    'q /GS1 gs 0.2 0.4 0.9 rg 40 60 120 60 re f Q',
    `BT 0 g ${glyphs.join(' ')} ET`,
  ].join('\n'));
  page.node.set(PDFName.of('Contents'), doc.context.register(content));
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

async function appendToLine(page: Page, prefix: string, typed: string) {
  const before = await revision(page);
  const box = page.locator(`.oo-pdf-textbox[data-current-text^="${prefix}"], .oo-pdf-textbox[data-source-text^="${prefix}"]`).first();
  await box.scrollIntoViewIfNeeded();
  await box.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(typed);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 45_000 }).toBeGreaterThan(before);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
}

test('a line whose umlauts live in another font object is one editable run, edit after edit', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('glyph-run.pdf');
  await glyphRunFixture(fixture);
  await page.setViewportSize({ width: 1400, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);

  // One box for the whole line, not "Gr" + "ü" + "ß" + "e aus Ulm".
  await expect(page.locator('.oo-pdf-textbox[data-source-text="Grüße aus Ulm"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-textbox[data-source-text="ü"]')).toHaveCount(0);

  // The second edit runs the regeneration probe against a run of many native
  // glyph objects; it used to stretch the first glyph and reject the edit.
  await appendToLine(page, 'Grüße aus Ulm', ' A');
  await appendToLine(page, 'Grüße aus Ulm A', ' B');

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'glyph-run');
  // Every glyph is its own text item in such files; compare without whitespace.
  expect((await extractPdfText(exported.bytes)).replace(/\s+/g, '')).toContain('GrüßeausUlmAB');
});

const TYPE3_BOOKLET = privatePdf('type3-booklet');

test('Chrome-printed Roboto (Type 3) lines take edits without a font prompt and keep their weight', async ({ page }) => {
  test.skip(!existsSync(TYPE3_BOOKLET), MISSING_PRIVATE_PDF);
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRealPdf(page, TYPE3_BOOKLET);
  const heading = page.locator(`.oo-pdf-textbox[data-source-text="${privateText('type3-booklet', 'title1')}"]`);
  await expect(heading).toHaveCount(1, { timeout: 30_000 });
  // Every weight is called "Roboto-Regular" in the file; the heading is bold.
  await expect(heading).toHaveCSS('font-weight', '700');
  // The first body line (10.5 pt) is regular. (PDFium gives a line with a bold phrase in it as one box, so the regular
  // half of such a line is no box of its own any more.)
  await expect(page.locator('.oo-pdf-textbox[data-font-size="10.5"]').first()).toHaveCSS('font-weight', '400');

  await appendToLine(page, privateText('type3-booklet', 'title2'), ' X');
  await appendToLine(page, privateText('type3-booklet', 'heading'), ' Y');
  await appendToLine(page, privateText('type3-booklet', 'title1'), ' Ü');

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'type3-booklet-edited');
  const text = (await extractPdfText(exported.bytes)).replace(/\s+/g, '');
  expect(text).toContain(`${privateText('type3-booklet', 'title1').replaceAll(' ', '')}Ü`);
  expect(text).toContain(`${privateText('type3-booklet', 'title2').replaceAll(' ', '')}X`);
});
