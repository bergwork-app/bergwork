// A click into the grey beside the page takes the choice back (pdf-key-never-meets-the-old-choice). While something is being written it also ends the writing:
// what was typed stays and is in the file, also when Ctrl+S follows at once. An existing line, a new text box, a shape, a comment.
// (The line alone, without the save: pdf-everyday-text.spec.ts "U3b2 while writing, a click beside the page …". An open crop: pdf-picture-edit.spec.ts.)
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf } from './support/editor';
import { selectPdfTool } from './util';

test.use({ viewport: { width: 1280, height: 900 } });
const SIZE: [number, number] = [420, 595];

const spot = async (page: Page, x: number, y: number) => {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, s = box.width / SIZE[0];
  return { x: box.x + x * s, y: box.y + y * s };
};
async function grey(page: Page) {
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, at = { x: sheet.x - 130, y: sheet.y + 330 };
  expect(await page.evaluate(({ x, y }) => { const met = document.elementFromPoint(x, y); return Boolean(met?.closest('.oo-pdf-viewport')) && !met!.closest('.oo-pdf-sheet'); }, at), 'the grey').toBe(true);
  await page.mouse.click(at.x, at.y);
}

const write: Record<string, (page: Page) => Promise<void>> = {
  'an existing line': async page => {
    const at = await spot(page, 90, 95);
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue('Given line');
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' with more');
  },
  'a new text box': async page => {
    await selectPdfTool(page, 'Text');
    const at = await spot(page, 60, 200);
    await page.mouse.click(at.x, at.y);
    await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
    await page.keyboard.type('Fresh words here');
  },
  'a shape': async page => {
    await selectPdfTool(page, 'Rect');
    const [a, b] = [await spot(page, 60, 250), await spot(page, 330, 330)];
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(900);
    await page.mouse.dblclick((a.x + b.x) / 2, (a.y + b.y) / 2);
    await expect(page.getByRole('textbox', { name: 'Text in the shape' })).toBeFocused();
    await page.keyboard.type('Inside the shape');
  },
  'a comment': async page => {
    await selectPdfTool(page, 'Comment');
    const at = await spot(page, 250, 150);
    await page.mouse.click(at.x, at.y);
    await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toBeFocused({ timeout: 10_000 });
    await page.keyboard.type('Remember this');
  },
};
const words: Record<string, string> = { 'an existing line': 'Given line with more', 'a new text box': 'Fresh words here', 'a shape': 'Inside the shape', 'a comment': 'Remember this' };

for (const what of Object.keys(write)) for (const pause of [0, 1_500]) {
  test(`writing ${what}, a click into the grey, Ctrl+S ${pause ? 'a moment later' : 'at once'}: the words are in the file`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    });
    const pdf = await PDFDocument.create(), path = info.outputPath('sheet.pdf'), saved = info.outputPath('saved.pdf'), flat = info.outputPath('flat.pdf');
    pdf.addPage(SIZE).drawText('Given line', { x: 60, y: SIZE[1] - 100, size: 16, font: await pdf.embedFont(StandardFonts.Helvetica) });
    writeFileSync(path, await pdf.save());
    await gotoEditor(page);
    await openPdf(page, path);
    await selectPdfTool(page, 'Select');
    await write[what](page);
    await grey(page);
    if (pause) await page.waitForTimeout(pause);
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.keyboard.press('Control+s');
    await (await download).saveAs(saved);
    execFileSync('qpdf', ['--check', saved]);
    // Written on the page, in an annotation's picture, or as a comment's words.
    execFileSync('qpdf', ['--flatten-annotations=all', saved, flat]);
    const drawn = execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
    const comments = (await PDFDocument.load(await (await import('node:fs/promises')).readFile(saved))).getPages()[0].node.Annots()?.asArray() || [];
    const file = await PDFDocument.load(await (await import('node:fs/promises')).readFile(saved));
    const said = comments.map(ref => { const entry: any = file.context.lookup(ref); return [...entry.entries()].filter(([key]: any) => String(key) === '/Contents').map(([, value]: any) => value.decodeText()).join(' '); }).join(' ');
    expect(`${drawn} ${said}`).toContain(words[what]);
    await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveCount(0);
    await expect(page.locator('.toast-error')).toHaveCount(0);
  });
}
