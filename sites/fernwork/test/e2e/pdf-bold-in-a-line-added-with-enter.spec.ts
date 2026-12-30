// "Der Vorstand" typed under a line with Enter, one word of it made bold: the word went to a line of its own though there was room
// (click test B3, 2026-12-26).
import { expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, H, listen, saved, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 100_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const lines = (file: string) => String(spawnSync('pdftotext', ['-layout', file, '-']).stdout).split('\n').map(line => line.trim()).filter(Boolean);
async function boldWord(page: Page, wait: number) {
  // "Vorstand" in the second line.
  await page.mouse.dblclick(...await at(page, 110, 116), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.waitForTimeout(wait);
  const marked = () => page.evaluate(() => { const area = document.activeElement as HTMLTextAreaElement; return area.value?.slice(area.selectionStart, area.selectionEnd).trim(); });
  if (await marked() !== 'Vorstand') { await page.mouse.dblclick(...await at(page, 110, 116), { delay: 25 }); await expect.poll(marked).toBe('Vorstand'); await page.waitForTimeout(wait); }
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.waitForTimeout(2_500);
}

for (const [name, embedded] of [['a standard font', false], ['an embedded font', true]] as const) for (const reopened of [false, true]) {
  test(`${name}, ${reopened ? 'saved and opened before' : 'at once'}: the bold word stays in its line`, async ({ page }, info) => {
    const fine = await listen(page), doc = await PDFDocument.create(), path = info.outputPath('plan.pdf');
    const sheet = doc.addPage([W, H]), helvetica = await doc.embedFont(StandardFonts.Helvetica);
    if (!embedded) sheet.drawText('Ihr Team', { x: 60, y: H - 100, size: 14, font: helvetica });
    else {
      // Liberation Sans with its program in the file; its letters are as wide as Helvetica's.
      const { context } = doc, program = readFileSync(new URL('../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', import.meta.url));
      const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: 'LiberationSans', Flags: 32, FontBBox: [-544, -303, 1301, 979], ItalicAngle: 0,
        Ascent: 905, Descent: -212, CapHeight: 729, StemV: 80, FontFile2: context.register(context.flateStream(program, { Length1: program.length })) }));
      const letters = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
      const face = context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'LiberationSans', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
        Widths: letters.map(letter => Math.round(helvetica.widthOfTextAtSize(letter, 1000))), FontDescriptor: descriptor }));
      sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: face } }));
      sheet.node.set(PDFName.of('Contents'), context.register(context.stream(`BT /F1 14 Tf 60 ${H - 100} Td (Ihr Team) Tj ET`)));
    }
    writeFileSync(path, await doc.save());
    await gotoEditor(page);
    await openPdf(page, path);
    await selectPdfTool(page, 'Select');
    await page.mouse.dblclick(...await at(page, 80, 96), { delay: 25 });
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Der Vorstand', { delay: 40 });
    await page.keyboard.press('Escape');
    await settle(page);
    await page.keyboard.press('Escape');
    if (reopened) { await openPdf(page, (await saved(page, info, 'before')).file); await selectPdfTool(page, 'Select'); }
    await boldWord(page, 600);
    await page.screenshot({ path: info.outputPath('bold.png') });
    await fine();
    const file = await saved(page, info, 'bold');
    expect(lines(file.file)).toEqual(['Ihr Team', 'Der Vorstand']);
    expect(file.fonts).toMatch(/Bold/u);
    await expect(page.locator('.oo-pdf-textbox textarea:focus')).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await settle(page);
    const back = await saved(page, info, 'undone');
    expect(lines(back.file)).toEqual(['Ihr Team', 'Der Vorstand']);
    expect(back.fonts).not.toMatch(/Bold/u);
    await page.keyboard.press('Control+Shift+z');
    await settle(page);
    const again = await saved(page, info, 'redone');
    expect(lines(again.file)).toEqual(['Ihr Team', 'Der Vorstand']);
    expect(again.fonts).toMatch(/Bold/u);
  });
}
