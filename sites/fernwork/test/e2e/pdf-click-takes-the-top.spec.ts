// What lies on top takes the press, as in PowerPoint (coordinator 2026-12-23): a text box over a filled shape before the
// shape, a filled shape before the page text under it, an unfilled shape only on its edge. d64e9c282 gave the shape's fill
// every press, also under a text box: nobody could select or edit a caption on a drawn box any more.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { selectPdfTool } from './util';
import { SHAPE_BOX, SIZE, TEXT_AT, drawRect, greyPage, openEditor, revision, settle, surfaceOf, withSwitch, writeText, type Box } from './support/text-over-shape';

test.describe.configure({ timeout: 240_000 });
const BOX = '.oo-pdf-object.type-text', SHAPE = '.oo-pdf-object.type-rect';
type At = Awaited<ReturnType<typeof openEditor>>['at'];

const picked = async (page: Page, what: 'text' | 'shape' | 'both' | 'none') => {
  await expect(surfaceOf(page).locator(`${BOX}.is-selected`)).toHaveCount(what === 'text' || what === 'both' ? 1 : 0, { timeout: 10_000 });
  await expect(surfaceOf(page).locator(`${SHAPE}.is-selected`)).toHaveCount(what === 'shape' || what === 'both' ? 1 : 0);
};
const onText = (at: At, box: Box = SHAPE_BOX) => at(box[0] + TEXT_AT.dx + 8, box[1] + TEXT_AT.dy + SIZE * 0.5);
// Inside the shape, beside its text box.
const onFill = (at: At) => at(SHAPE_BOX[0] + SHAPE_BOX[2] - 14, SHAPE_BOX[1] + SHAPE_BOX[3] - 14);
// On the stroke, which lies inside the box.
const onEdge = (at: At) => at(SHAPE_BOX[0] + SHAPE_BOX[2] / 2, SHAPE_BOX[1] + SHAPE_BOX[3] - 1);

async function captioned(page: Page, info: Parameters<typeof greyPage>[0]) {
  const editor = await openEditor(page, await greyPage(info));
  await drawRect(page, editor.at, SHAPE_BOX);
  await writeText(page, editor.at, SHAPE_BOX);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await picked(page, 'none');
  return editor;
}

test.describe('mouse', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });

  test('a text box over a filled shape: click, Shift+click, drag, double-click', { tag: '@critical' }, async ({ page }, info) => {
    const { at } = await captioned(page, info);
    const [text, fill, edge] = [await onText(at), await onFill(at), await onEdge(at)];
    await page.mouse.click(text.x, text.y);
    await picked(page, 'text');
    await page.keyboard.press('Escape');
    await page.mouse.click(fill.x, fill.y);
    await picked(page, 'shape');

    // The shape is selected now and raised on screen: its caption still takes the click, its edge stays its own.
    await page.waitForTimeout(500);
    await page.mouse.click(text.x, text.y);
    await picked(page, 'text');
    await page.keyboard.press('Escape');
    await page.mouse.click(edge.x, edge.y);
    await picked(page, 'shape');

    // Shift adds the caption to the shape.
    await page.keyboard.down('Shift');
    await page.mouse.click(text.x, text.y);
    await page.keyboard.up('Shift');
    await picked(page, 'both');

    // Double-click on the caption writes in it, with the shape selected before.
    await page.keyboard.press('Escape');
    await page.mouse.click(fill.x, fill.y);
    await picked(page, 'shape');
    await page.waitForTimeout(500);
    await page.mouse.dblclick(text.x, text.y);
    await expect(page.locator('.oo-pdf-inline-textarea').first()).toBeFocused({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await settle(page);
  });

  for (const selected of [false, true]) {
    test(`dragging the caption moves the caption${selected ? ', with the shape selected before' : ''}`, async ({ page }, info) => {
      const { at } = await captioned(page, info);
      const text = await onText(at);
      if (selected) {
        const fill = await onFill(at);
        await page.mouse.click(fill.x, fill.y);
        await picked(page, 'shape');
        await page.waitForTimeout(500);
      }
      const box = surfaceOf(page).locator(BOX), shape = surfaceOf(page).locator(SHAPE);
      const [boxBefore, shapeBefore, before] = [(await box.boundingBox())!, (await shape.boundingBox())!, await revision(page)];
      await page.mouse.move(text.x, text.y);
      await page.mouse.down();
      await page.mouse.move(text.x + 12, text.y + 12, { steps: 4 });
      await page.mouse.move(text.x + 40, text.y + 45, { steps: 6 });
      await page.mouse.up();
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
      await settle(page);
      expect((await box.boundingBox())!.y - boxBefore.y).toBeGreaterThan(25);
      expect(Math.abs((await shape.boundingBox())!.y - shapeBefore.y)).toBeLessThan(1);
    });
  }

  test('over the page\'s own text a filled shape takes the press; an unfilled one leaves it the inside', async ({ page }, info) => {
    const document = await PDFDocument.create();
    const sheet = document.addPage([595, 420]);
    sheet.drawText('A line of the page', { x: 330, y: 300, size: 22, font: await document.embedFont(StandardFonts.Helvetica) });
    const file = info.outputPath('page-text.pdf');
    writeFileSync(file, await document.save({ useObjectStreams: false }));
    const { at } = await openEditor(page, file);
    await drawRect(page, at, SHAPE_BOX);
    await selectPdfTool(page, 'Select');
    await page.keyboard.press('Escape');
    const line = await at(360, 113);
    await page.mouse.click(line.x, line.y);
    await picked(page, 'shape');
    // Without its fill only the edge is the shape's.
    const bar = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
    const before = await revision(page);
    await bar.getByRole('button', { name: 'Fill colour' }).click();
    await page.getByRole('button', { name: 'No fill', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
    await settle(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.click(line.x, line.y);
    await expect(surfaceOf(page).locator('.oo-pdf-textbox.is-selected')).toHaveCount(1);
    await picked(page, 'none');
    await page.keyboard.press('Escape');
    const edge = await onEdge(at);
    await page.mouse.click(edge.x, edge.y);
    await picked(page, 'shape');
  });
});

test.describe('finger', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)), hasTouch: true });

  test('a tap on the caption takes the caption, also with the shape selected', async ({ page }, info) => {
    const { at } = await captioned(page, info);
    const [text, fill] = [await onText(at), await onFill(at)];
    await page.touchscreen.tap(text.x, text.y);
    await picked(page, 'text');
    await page.keyboard.press('Escape');
    await page.touchscreen.tap(fill.x, fill.y);
    await picked(page, 'shape');
    await page.waitForTimeout(600);
    await page.touchscreen.tap(text.x, text.y);
    await picked(page, 'text');
  });
});
