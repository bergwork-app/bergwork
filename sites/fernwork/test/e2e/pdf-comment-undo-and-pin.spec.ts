// Random walks of 25 December 2026, group 9 (interne Notiz comment-field-keeps-undo): after a comment Undo and Redo
// stood still, because the comment's field had the focus; and the pin sat 4 pt lower once the file was opened again.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { clickAndDownload, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(120_000);

async function onePage(file: string, turned = 0) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Kommentar-Test', { x: 60, y: 760, size: 18, font });
  if (turned) page.node.set(PDFName.of('Rotate'), PDFNumber.of(turned));
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

const pins = (page: Page) => page.locator('.oo-pdf-object.type-comment');
const field = (page: Page) => page.locator('.oo-pdf-comment-popover textarea');
const focused = (page: Page) => page.evaluate(() => document.activeElement?.tagName);

async function placeComment(page: Page, text: string) {
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.3);
  await expect(field(page).first()).toBeFocused({ timeout: 10_000 });
  await page.keyboard.type(text);
  await page.mouse.click(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.6);
  await expect(field(page)).toHaveCount(0);
  await settle(page);
}

test('Undo and Redo go on past a comment, also when they bring it back', async ({ page }, info) => {
  const file = info.outputPath('one-page.pdf');
  await onePage(file);
  await openEveryday(page, file);
  await placeComment(page, 'a');
  for (let round = 0; round < 2; round += 1) {
    await page.keyboard.press('Control+z');
    await settle(page);
    await page.keyboard.press('Control+z');
    await expect(pins(page), 'both steps are back').toHaveCount(0);
    await settle(page);
    await page.keyboard.press('Control+y');
    await expect(pins(page)).toHaveCount(1);
    await settle(page);
    expect(await focused(page), 'the comment that came back leaves the keys to the page').not.toBe('TEXTAREA');
    await page.keyboard.press('Control+y');
    await expect(field(page), 'its text as well').toHaveValue('a');
    await settle(page);
  }
});

test('in the comment\'s field Undo takes back the typed text first, then the document\'s last step', async ({ page }, info) => {
  const file = info.outputPath('one-page.pdf');
  await onePage(file);
  await openEveryday(page, file);
  await placeComment(page, 'a');
  await pins(page).first().click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('bc');
  await expect(field(page)).toHaveValue('abc');
  for (let press = 0; press < 3 && await field(page).inputValue() !== 'a'; press += 1) await page.keyboard.press('Control+z');
  await expect(field(page), 'the typed letters').toHaveValue('a');
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Control+y');
  await expect(field(page), 'and again').not.toHaveValue('a');
  for (let press = 0; press < 3 && await field(page).inputValue() !== 'a'; press += 1) await page.keyboard.press('Control+z');
  // Nothing typed is left: the document's steps, the text and the comment.
  await page.keyboard.press('Control+z');
  await settle(page);
  await page.keyboard.press('Control+z');
  await expect(pins(page)).toHaveCount(0);
});

for (const turned of [0, 90]) {
  test(`the pin stays where it was put through three rounds of saving and opening${turned ? ', on a turned page' : ''}`, async ({ page }, info) => {
    const place = () => page.evaluate(() => {
      const sheet = document.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect(), pin = document.querySelector('.oo-pdf-object.type-comment')!.getBoundingClientRect();
      return [(pin.left - sheet.left) / sheet.width, (pin.top - sheet.top) / sheet.height, pin.width / sheet.width].map(value => Math.round(value * 5950) / 10);
    });
    let file = info.outputPath('round-0.pdf');
    await onePage(file, turned);
    await openEveryday(page, file);
    await placeComment(page, 'geprüft');
    const start = await place();
    for (let round = 1; round <= 3; round += 1) {
      const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `round-${round}`);
      const pdf = await PDFDocument.load(saved.bytes, { updateMetadata: false });
      const annots = pdf.getPages()[0]!.node.lookup(PDFName.of('Annots'), PDFArray);
      const rect = annots.lookup(0, PDFDict).lookup(PDFName.of('Rect'), PDFArray).asRectangle();
      expect([20, 22], 'the size PDFium draws the icon in').toContain(Math.round(rect.width));
      expect(rect.height).toBeCloseTo(rect.width, 1);
      file = info.outputPath(`round-${round}.pdf`);
      writeFileSync(file, saved.bytes);
      await page.goto('about:blank');
      await openEveryday(page, file);
      await expect(pins(page)).toHaveCount(1);
      const now = await place();
      for (const index of [0, 1, 2]) expect(Math.abs(now[index]! - start[index]!), `round ${round}: ${now} instead of ${start}`).toBeLessThan(0.6);
      // A change of the page, so that the next save writes the file again.
      const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
      await selectPdfTool(page, 'Rect');
      await page.mouse.move(sheet.x + 60, sheet.y + 260 + round * 40);
      await page.mouse.down();
      await page.mouse.move(sheet.x + 120, sheet.y + 280 + round * 40, { steps: 4 });
      await page.mouse.up();
      await settle(page);
    }
  });
}

test('a note another program wrote without a picture has one place, before and after saving', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([595, 842]);
  // 24 pt, no /AP: PDFium draws its 20 pt icon at the lower left corner and changes /Rect when it does.
  const note = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 600, 324, 624], Contents: PDFHexString.fromText('Fremd'), F: 4 }));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([note]));
  let file = info.outputPath('foreign-0.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  const top = () => page.evaluate(() => {
    const area = document.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect(), pin = document.querySelector('.oo-pdf-object.type-comment')!.getBoundingClientRect();
    return (pin.top - area.top) / area.height * 842;
  });
  for (let round = 0; round < 3; round += 1) {
    await openEveryday(page, file);
    await expect(pins(page)).toHaveCount(1, { timeout: 15_000 });
    expect(await top(), `opened ${round + 1} times`).toBeCloseTo(842 - 620, 0);
    const area = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    await selectPdfTool(page, 'Rect');
    await page.mouse.move(area.x + 60, area.y + 460 + round * 40);
    await page.mouse.down();
    await page.mouse.move(area.x + 120, area.y + 480 + round * 40, { steps: 4 });
    await page.mouse.up();
    await settle(page);
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `foreign-${round + 1}`);
    file = info.outputPath(`foreign-${round + 1}.pdf`);
    writeFileSync(file, saved.bytes);
    await page.goto('about:blank');
  }
});

test.describe('on a phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 412, height: 786 }, deviceScaleFactor: 2 });

  // phone-new-comment-loses-focus: a tap longer than the field takes to open took the cursor away with its own mousedown.
  test('a new comment has the cursor, however long the tap is', async ({ page }, info) => {
    const file = info.outputPath('one-page.pdf');
    await onePage(file);
    // Opened in the phone's size (openEveryday makes the window wide): Done is the phone layout's.
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await page.goto('/tools/pdf-tools#document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-shell')).toHaveClass(/is-phone-layout/);
    await settle(page);
    const touch = await page.context().newCDPSession(page);
    for (const [index, held] of [40, 90, 140, 260].entries()) {
      await selectPdfTool(page, 'Comment');
      const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
      const point = { x: sheet.x + 60 + index * 60, y: sheet.y + 90 };
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForTimeout(held);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(pins(page)).toHaveCount(index + 1);
      await page.waitForTimeout(600);
      expect(await focused(page), `held for ${held} ms`).toBe('TEXTAREA');
      await page.locator('.oo-pdf-comment-done').first().tap();
      await expect(field(page)).toHaveCount(0);
    }
  });
});
