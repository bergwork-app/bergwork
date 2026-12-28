// PDF-F2 and PDF-F5 (interne Notiz pdf-f2-undo-stable-binding-after-add-frame, pdf-f5-small-bugs-2026-10-31.md, UI
// matrix of 31.10.): on turned text on a turned page, Font and Size ended in "editing paused" and Undo failed; on a
// PDF with a form, the selection of a turned text drew 108 pixels beside the text. Shipped defaults, pdf-lib files.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';
import { PAGE_H, PAGE_W, TAG, deselect, mouseClick, nativeObjects, norm, openEveryday, pointOn, selectedFrames, settle, snap, toScreen } from './support/everyday';
import { chooseInspectorOption, openLayers } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const lastError = (page: Page) => page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''));
const BAD = /paused|not live|no longer bound|binding|could not|failed/i;

async function committed(page: Page, before: number, what: string) {
  await expect.poll(() => revision(page), { timeout: 30_000, message: `${what} commits` }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await settle(page);
  expect(await lastError(page), `${what}: no live edit error`).toBe('');
}

async function details(page: Page, text: string) {
  await openLayers(page, 'Layers');
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill(text);
  const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: text }).first();
  await layer.locator('.oo-pdf-layer-row').click();
  await settle(page);
  await openLayers(page, 'Properties');
  const item = page.locator('.oo-pdf-layer-item').filter({ hasText: text }).first();
  if (!await item.locator('.oo-pdf-layer-details').isVisible()) await item.locator('.oo-pdf-layer-row').click();
  const box = item.locator('.oo-pdf-layer-details');
  await expect(box).toBeVisible();
  return box;
}

const TURNED = 'TURNED LINE OF TEXT ';
for (const { pageRotation, textRotation } of [{ pageRotation: 90, textRotation: 90 }, { pageRotation: 180, textRotation: 180 }]) {
  test(`F2: Size and Font on text turned ${textRotation}° on a page turned ${pageRotation}° commit without "editing paused"; Undo takes both back`, { tag: TAG }, async ({ page }, info) => {
    const file = info.outputPath(`turned-${pageRotation}-${textRotation}.pdf`);
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([PAGE_W, PAGE_H]);
    sheet.setRotation(degrees(pageRotation));
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    // A trailing space: the run of 31.10. had a whitespace text child without a glyph (13 read against 12 expected).
    sheet.drawText(TURNED, { x: 260, y: 420, size: 18, font, rotate: degrees(textRotation), color: rgb(0.1, 0.1, 0.4) });
    sheet.drawText('Second line stays', { x: 80, y: 700, size: 12, font });
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));
    const toasts = await recordToasts(page);
    await openEveryday(page, file);
    const box = await details(page, TURNED.trim());
    const size = box.getByLabel('Size', { exact: true });
    const size0 = Number(await size.inputValue());
    let before = await revision(page);
    await size.fill(String(size0 + 6));
    await size.press('Enter');
    await committed(page, before, 'Size');
    before = await revision(page);
    await chooseInspectorOption(box, 'Font', 'Courier');
    await committed(page, before, 'Font');
    await snap(page, `f2-turned-${pageRotation}-after`);
    await page.locator('.oo-pdf-viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
    for (let n = 0; n < 2; n += 1) {
      await page.keyboard.press('Control+z');
      await settle(page);
      await page.waitForTimeout(500);
    }
    const back = await nativeObjects(page);
    const line = back.find(o => /text/i.test(o.type) && norm(o.text).startsWith('TURNED'));
    const bad = toasts.toasts.filter(t => BAD.test(t.text) || t.type === 'error');
    expect(bad, `no "editing paused" or failure notice ${JSON.stringify(toasts.toasts)}`).toEqual([]);
    expect(toasts.errors, 'no page error').toEqual([]);
    expect(await lastError(page), 'Undo: no live edit error').toBe('');
    expect(line, 'the turned line is still there after Undo').toBeTruthy();
    const size1 = Number(await (await details(page, TURNED.trim())).getByLabel('Size', { exact: true }).inputValue());
    expect(size1, 'Undo twice gives the old size').toBeCloseTo(size0, 1);
  });
}

test('F5: on a PDF with a form, the selection frame of a text turned by 30° stays on the text', { tag: TAG }, async ({ page }, info) => {
  const file = info.outputPath('form-turned.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Name of the applicant', { x: 120, y: 520, size: 14, font });
  const form = pdf.getForm();
  const field = form.createTextField('applicant');
  field.setText('Erika Muster');
  field.addToPage(sheet, { x: 120, y: 470, width: 220, height: 26 });
  sheet.drawText('Signature line', { x: 120, y: 300, size: 12, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  const toasts = await recordToasts(page);
  await openEveryday(page, file);
  const box = await details(page, 'Name of the applicant');
  const angle = page.getByRole('group', { name: 'Position and size' }).getByLabel('Angle (°)', { exact: true });
  const before = await revision(page);
  await angle.fill('30');
  await angle.press('Enter');
  await committed(page, before, 'Angle');
  await expect(box).toBeVisible();
  await deselect(page);
  const line = (await nativeObjects(page)).find(o => /text/i.test(o.type) && norm(o.text).startsWith('Name of'));
  expect(line, 'the turned line').toBeTruthy();
  await mouseClick(page, await pointOn(page, line!, 0.5), { wait: 900 });
  await settle(page);
  const frames = await selectedFrames(page);
  await snap(page, 'f5-form-turned-selected');
  const a = await toScreen(page, line!.bounds.left, line!.bounds.top);
  const b = await toScreen(page, line!.bounds.right, line!.bounds.bottom);
  const want = { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, w: b.x - a.x, h: b.y - a.y };
  const info2 = { want, frames, toasts: toasts.toasts };
  expect(frames.length, `one selection frame ${JSON.stringify(info2)}`).toBeGreaterThan(0);
  for (const [left, top, width, height] of frames) {
    expect(Math.abs(left + width / 2 - want.cx), `frame centre x on the text ${JSON.stringify(info2)}`).toBeLessThan(6);
    expect(Math.abs(top + height / 2 - want.cy), `frame centre y on the text ${JSON.stringify(info2)}`).toBeLessThan(6);
    expect(width, `frame not wider than the turned text ${JSON.stringify(info2)}`).toBeLessThan(want.w + 30);
    expect(height, `frame not taller than the turned text ${JSON.stringify(info2)}`).toBeLessThan(want.h + 30);
  }
  expect(toasts.toasts.filter(t => t.type === 'error'), 'no error notice').toEqual([]);
});

// PDF-F5 "path edges whose middle hits nothing" (random walk of 31.10., again on 28.11. on qpdf/fields-two-pages.pdf):
// the walk's point is the middle of the object's box, and the one path it missed is the thick border around the whole
// page, whose middle is the page itself. A page-sized frame is never a click target (PDF-A17); an outline is, at its stroke.
test('F5: a thick page border catches no click (page-sized, PDF-A17); an outline is grabbed at its stroke', { tag: TAG }, async ({ page }, info) => {
  const file = info.outputPath('page-border.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, borderColor: rgb(0.15, 0.33, 0.18), borderWidth: 14 });
  sheet.drawRectangle({ x: 200, y: 300, width: 160, height: 90, borderColor: rgb(0.8, 0.1, 0.1), borderWidth: 2 });
  sheet.drawText('Text on the page', { x: 80, y: 700, size: 14, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file);
  const selected = async (x: number, y: number) => {
    await deselect(page);
    await mouseClick(page, await toScreen(page, x, y), { wait: 700 });
    await settle(page);
    return page.evaluate(() => [...document.querySelectorAll('.oo-pdf-sheet .is-selected')].map(n => {
      const r = n.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height);
    }));
  };
  const box = await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox();
  const big = (frames: string[]) => frames.some(f => Number(f.split('x')[0]) > box!.width * 0.9);
  const border = await selected(PAGE_W - 3, PAGE_H / 2);
  const middle = await selected(PAGE_W / 2, 560);
  const outline = await selected(280, 300);
  await snap(page, 'f5-page-border-outline');
  const seen = { border, middle, outline };
  // PDF-A17: a page-sized object (plan image, scan, sheet frame) is never a click target, not at its stroke either.
  expect(big(border) || big(middle), `the page border never catches a click ${JSON.stringify(seen)}`).toBe(false);
  expect(outline.length === 1 && !big(outline), `a click on the outline's stroke selects the outline ${JSON.stringify(seen)}`).toBe(true);
});
