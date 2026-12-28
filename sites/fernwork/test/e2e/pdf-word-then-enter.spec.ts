// Two changes in one line of a slide: first a word with a letter the line's font does not have, then Enter. The line is two texts with a
// space of its own between them, as Word and PowerPoint write it. The end of the line stayed on the page a second time, in the saved
// file too (random walks, 2026-12-25).
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openEveryday, settle } from './support/everyday';
import { shippedDefaults } from './support/editor';
import { clickAndDownload } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const texts = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.currentText).sort());

test('after a changed word Enter breaks the line, its end is on the page once', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([595, 420]), font = await pdf.embedFont(StandardFonts.HelveticaBold);
  let x = 80;
  for (const text of ['meta:Wikipedias ', ' ', 'in the languages of Russia']) { sheet.drawText(text, { x, y: 300, size: 18, font }); x += text === ' ' ? 0 : font.widthOfTextAtSize(text, 18); }
  const file = info.outputPath('folie.pdf'); writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file);
  await expect.poll(() => texts(page)).toEqual(['meta:Wikipedias in the languages of Russia']);
  const write = async (share: number, keys: string[], text: string) => {
    const box = (await page.locator('.oo-pdf-textbox').first().boundingBox())!;
    await page.mouse.dblclick(box.x + box.width * share, box.y + box.height / 2, { delay: 25 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
    for (const key of keys) await page.keyboard.press(key);
    await page.keyboard.type(text, { delay: 40 });
    await page.keyboard.press('Escape'); await settle(page);
  };
  await write(0.28, [], 'Wikiα');
  await expect.poll(() => texts(page)).toEqual(['meta:Wikiα in the languages of Russia']);
  await write(0.2, ['ArrowRight', 'Enter'], 'neu');
  await expect.poll(() => texts(page)).toEqual(['meta:Wikiα\nneu in the languages of Russia']);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: info.outputPath('folie.png') });
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  const saved = info.outputPath('gespeichert.pdf'); writeFileSync(saved, bytes);
  const said = execFileSync('pdftotext', ['-layout', saved, '-'], { encoding: 'utf8' });
  expect(said.match(/languages of Russia/g), said).toHaveLength(1);
});

// pypdf's commented.pdf (2026-12-26): a LaTeX heading in SFTI1440, the italic of T1. Enter needs letters the subset lacks, the two lines
// are set in the full face of the family, and that one stood upright.
test('Enter in an italic LaTeX heading: both lines are italic', async ({ page }, info) => {
  const file = info.outputPath('heading.pdf');
  // The same length keeps the file's offsets. Its letters are upright, only the name says italic, as the file of a real TeX font does.
  writeFileSync(file, Buffer.from(Buffer.from(readFileSync('test/fixtures/pdf-edit-subset-font.pdf.base64', 'utf8'), 'base64').toString('latin1')
    .replaceAll('AuditSerif-Bold', 'SFTI14400000000'), 'latin1'));
  await openEveryday(page, file);
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Quarterly"]').first(), box = (await line.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height / 2, { delay: 25 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Neue Zeile 12', { delay: 40 });
  await page.keyboard.press('Escape'); await settle(page);
  await expect.poll(() => texts(page)).toContain('Quarterly report\nNeue Zeile 12');
  await page.keyboard.press('Escape');
  await page.screenshot({ path: info.outputPath('heading.png') });
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  const saved = info.outputPath('saved.pdf'); writeFileSync(saved, bytes);
  const fonts = execFileSync('pdffonts', [saved], { encoding: 'utf8' });
  expect(fonts).toMatch(/TeXModernSerif-(?:Bold)?Italic/u);
  expect(fonts).not.toMatch(/TeXModernSerif-(?:Regular|Bold)\b(?!Italic)/u);
});
