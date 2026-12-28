// What goes to another page with a text is in the saved file exactly once: a highlight and a link on it, a comment selected
// with it (more on comments: pdf-drag-page-edge). On 2026-12-23 it was taken off the old page and never put on the new one.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';

const HEADLINE = 'LARGE HEADLINE';
const BODY = 'A small body line';
test.describe.configure({ timeout: 120_000 });
test.use({ trace: 'off', video: 'off' });

async function fixture({ comment = false, marks = true, link = true } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([612, 420]);
  doc.addPage([612, 420]);
  first.drawText(HEADLINE, { x: 150, y: 220, size: 40, font });
  first.drawText(BODY, { x: 150, y: 140, size: 14, font });
  const [left, right, bottom, top] = [150, 150 + font.widthOfTextAtSize(HEADLINE, 40), 212, 254];
  const add = (entries: Record<string, any>) => first.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', F: 4, P: first.ref, ...entries })));
  if (comment) add({ Subtype: 'Text', Rect: [60, 330, 84, 354], Contents: PDFHexString.fromText('A note of its own') });
  if (marks) {
    add({ Subtype: 'Highlight', C: [1, 0.9, 0.2], Rect: [left, bottom, right, top], QuadPoints: [left, top, right, top, left, bottom, right, bottom] });
    if (link) add({ Subtype: 'Link', Border: [0, 0, 0], Rect: [left, bottom, right, top], A: { S: 'URI', URI: PDFString.of('https://example.com/a') } });
  }
  const file = test.info().outputPath('two-pages.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

async function open(page: Page, file: string) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surface = (index: number) => page.locator('.oo-pdf-sheet').nth(index).locator('.oo-pdf-page-surface');
  await expect(surface(0).locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  return [surface(0), surface(1)];
}
const line = (surface: Locator, text: string) => surface.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

/** Per page of the saved file: the subtypes of its annotations, and whether each lies on the headline. */
async function saved(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const file = test.info().outputPath(`${name}.pdf`);
  writeFileSync(file, bytes);
  const words = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' }).split('<page ').slice(1)
    .map(part => [...part.matchAll(/xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</g)]
      .map(([, x0, y0, x1, y1, text]) => ({ x0: +x0, y0: +y0, x1: +x1, y1: +y1, text })));
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((sheet, index) => {
    const headline = words[index].filter(word => HEADLINE.split(' ').includes(word.text));
    return { text: words[index].map(word => word.text).join(' '), annotations: (sheet.node.Annots()?.asArray() || []).map(ref => {
      const dict = doc.context.lookup(ref, PDFDict);
      const [x0, y0, x1, y1] = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      const on = headline.length === 2 && Math.abs(x0 - headline[0].x0) < 4 && Math.abs(x1 - headline[1].x1) < 4 &&
        420 - y1 < headline[0].y1 && 420 - y0 > headline[0].y0;
      return `${dict.lookup(PDFName.of('Subtype'), PDFName).decodeText()}${on ? ' on the headline' : ''}`;
    }).sort() };
  });
}

for (const together of [false, true]) {
  // The link of a line dragged alone stays behind: interne Notiz link-stays-when-its-line-changes-page.
  test(`${together ? 'a highlight, a link and a comment go' : 'a highlight goes'} to the next page with the line, ${together ? 'selected with another one' : 'dragged alone'}; Undo and Redo`, { tag: together ? '@critical' : [] }, async ({ page }) => {
    const [from, to] = await open(page, await fixture({ link: together, comment: together }));
    const carried = together ? ['Highlight on the headline', 'Link on the headline', 'Text'] : ['Highlight on the headline'];
    const first = line(from, HEADLINE);
    // At its end: a highlight or link over the middle must not catch the press.
    await first.click();
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    if (together) {
      await line(from, BODY).click({ modifiers: ['Shift'] });
      await from.locator('.oo-pdf-object.type-comment').click({ modifiers: ['Shift'] });
      await expect(from.locator('.oo-pdf-multi-selection')).toBeVisible();
    }
    await page.waitForTimeout(700);
    const before = await revision(page);
    const box = (await first.boundingBox())!, target = (await to.boundingBox())!;
    // The comment opens over the start of the line: take it near its end.
    const start = { x: box.x + box.width * 0.9, y: box.y + box.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 10, target.y + 150, { steps: 15 });
    await page.waitForTimeout(300);
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
    await expect(line(to, HEADLINE)).toBeVisible();

    const dropped = await saved(page, 'dropped');
    expect(dropped.map(sheet => sheet.annotations)).toEqual([[], carried]);
    expect(dropped[1].text).toContain(HEADLINE);

    await page.keyboard.press('Control+z');
    await expect(line(from, HEADLINE)).toBeVisible();
    expect((await saved(page, 'undone')).map(sheet => sheet.annotations)).toEqual([carried, []]);

    await page.keyboard.press('Control+y');
    await expect(line(to, HEADLINE)).toBeVisible();
    expect((await saved(page, 'redone')).map(sheet => sheet.annotations)).toEqual([[], carried]);
  });
}

test('a comment cut and pasted on another page is in the file once', async ({ page }) => {
  const [from, to] = await open(page, await fixture({ comment: true, marks: false }));
  const marker = '.oo-pdf-object.type-comment';
  await from.locator(marker).click();
  // Its text is open with it: a cut there would take the words, not the comment.
  await expect(from.locator(marker)).toHaveClass(/is-selected/);
  await from.locator(marker).focus();
  await expect(from.locator(marker)).toBeFocused();
  await page.keyboard.press('Control+x');
  await expect(from.locator(marker)).toHaveCount(0);
  // It is pasted on the page that counts as the current one, not on the one clicked last
  // (interne Notiz paste-goes-to-the-visible-page-not-the-clicked-one).
  await page.keyboard.press('End');
  await expect(page.locator('.oo-pdf-viewport')).toBeVisible();
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+v');
  await expect(to.locator(marker)).toHaveCount(1);
  expect((await saved(page, 'pasted')).map(sheet => sheet.annotations)).toEqual([[], ['Text']]);
});
