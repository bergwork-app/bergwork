import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { openScalePopover, setScale, shownScale } from './support/measure-ui';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// A CAD sheet has a scale of its own for every drawing on it. Set scale changed the paper around them: the bar said 1 : 6, the
// measurements stayed, without a word (user tour 2026-12-25). Now it is for the drawing measured in or chosen last.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1400, height: 1100 } });

const PAGE = { width: 900, height: 600 };
// In the page's own coordinates, y up; the paper is 1 : 1.
const VIEWS = { paper: { box: [0, 0, 900, 600], ratio: 1 }, left: { box: [100, 150, 400, 450], ratio: 3 }, right: { box: [500, 150, 800, 450], ratio: 10 } };
type View = keyof typeof VIEWS;
/** A line of 72 pt = 25.4 mm on paper. */
const LINES: Record<View, number> = { paper: 420, left: 200, right: 600 };
const LINE_Y = 250;

async function sheetFile(path: string, rotation = 0) {
  const document = await PDFLib.PDFDocument.create(), { context } = document;
  const page = document.addPage([PAGE.width, PAGE.height]);
  page.setRotation(PDFLib.degrees(rotation));
  const text = (value: string) => PDFLib.PDFString.of(value);
  page.node.set(PDFLib.PDFName.of('VP'), context.obj(Object.values(VIEWS).map(({ box, ratio }) => ({ Type: 'Viewport', BBox: box,
    Measure: { Type: 'Measure', Subtype: 'RL', R: text(`1:${ratio}`), X: [{ U: text('mm'), C: ratio * 25.4 / 72 }], D: [{ U: text('mm'), C: 1 }], A: [{ U: text('sq mm'), C: 1 }] } }))) as any);
  for (const { box: [x1, y1, x2, y2] } of [VIEWS.left, VIEWS.right]) page.drawRectangle({ x: x1, y: y1, width: x2 - x1, height: y2 - y1, borderWidth: 1, color: PDFLib.rgb(1, 1, 1), borderColor: PDFLib.rgb(0, 0, 0) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}
/** A point of the page's own coordinates on the screen, the page turned by `rotation`. */
async function onScreen(page: Page, x: number, y: number, rotation: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  // /Rotate 270 turns the page to the left: up on the page is left on the screen, right on the page is up.
  const [fx, fy] = rotation === 270 ? [1 - y / PAGE.height, 1 - x / PAGE.width] : [x / PAGE.width, 1 - y / PAGE.height];
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}
const tool = async (page: Page, name: string) => (await openToolbarPopover(page, 'Markup')).getByRole('button', { name, exact: true }).click();

for (const rotation of [0, 270]) {
  test(`Set scale changes the drawing measured in, the others keep theirs, page turned ${rotation}°`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const path = info.outputPath('blatt.pdf');
    await sheetFile(path, rotation);
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, path);
    const measureIn = async (view: View) => {
      await page.keyboard.down('Alt');
      for (const x of [LINES[view], LINES[view] + 72]) { const p = await onScreen(page, x, LINE_Y, rotation); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
      await page.keyboard.up('Alt');
      await waitIdle(page);
    };
    const choose = async (view: View) => {
      await selectPdfTool(page, 'Select');
      const p = await onScreen(page, LINES[view] + 18, LINE_Y, rotation);
      await page.mouse.click(p.x, p.y);
      return page.locator('.oo-pdf-measure-chip strong').innerText();
    };
    const values = async () => {
      const out: number[] = [];
      for (const view of ['left', 'right', 'paper'] as View[]) {
        const [number, unit] = (await choose(view)).replace(',', '').split(/\s+/u);
        out.push(Math.round(Number(number) * (unit === 'm' ? 1000 : unit === 'cm' ? 10 : 1))); // whole millimetres are shown
        await page.keyboard.press('Escape');
      }
      return out;
    };

    // Nothing measured yet: the bar says that there are several, and the field what to do.
    await tool(page, 'Distance');
    await expect.poll(() => shownScale(page)).toBe('1 : 1 · several scales');
    await expect((await openScalePopover(page)).getByText('measure in that drawing first')).toBeVisible();
    await page.screenshot({ path: info.outputPath('1-mehrere.png') });
    await page.keyboard.press('Escape');

    for (const [view, shown] of [['paper', '1 : 1'], ['left', '1 : 3'], ['right', '1 : 10']] as [View, string][]) {
      await measureIn(view);
      await expect.poll(() => shownScale(page), view).toBe(shown);
    }
    expect(await values()).toEqual([76, 254, 25]);

    // The one on the left is chosen, then the scale is set: only this drawing follows.
    await choose('left');
    await tool(page, 'Distance');
    await expect.poll(() => shownScale(page)).toBe('1 : 3');
    await expect((await openScalePopover(page)).getByText('the others keep theirs')).toBeVisible();
    await setScale(page, '6', 'existing');
    await page.keyboard.press('Escape');
    await waitIdle(page);
    await expect.poll(() => shownScale(page)).toBe('1 : 6');
    await page.screenshot({ path: info.outputPath('2-gesetzt.png') });
    await expect.poll(values, { timeout: 60_000 }).toEqual([152, 254, 25]);

    // One step back, one forward.
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await expect.poll(values).toEqual([76, 254, 25]);
    await page.keyboard.press('Control+Shift+z');
    await waitIdle(page);
    await expect.poll(values).toEqual([152, 254, 25]);

    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'blatt');
    const [saved] = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages;
    expect(saved.viewports.map((viewport: any) => Math.round(viewport.scale.ratio))).toEqual([1, 6, 10]);
    const file = info.outputPath('gespeichert.pdf');
    writeFileSync(file, bytes);
    await openPdf(page, file);
    await expect.poll(values, { timeout: 60_000 }).toEqual([152, 254, 25]);
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
