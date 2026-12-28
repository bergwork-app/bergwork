// Ctrl+drag drops a copy, as in PowerPoint: of a shape, a text box in a chosen font, a picture, a line, several objects and a measurement, also on a
// turned page. Ctrl counts when the mouse is let go: pressed late it copies, let go before it moves. One Ctrl+Z takes the copy away.
// Before 2026-12-27 a measurement only lost its snapping, and on a turned page everything was moved.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openLayers, openPropertySection, openToolbarPopover, rotatePage, selectAllObjects, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });
test.setTimeout(120_000);

const SIZE = 900;
type Point = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * x / SIZE, y: box.y + box.height * y / SIZE };
};
async function pull(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
}
const free = async (page: Page) => { await page.keyboard.press('Escape'); const spot = await at(page, 860, 860); await page.mouse.click(spot.x, spot.y); await waitIdle(page); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAFElEQVR4nGP4z8CAFTEMRgmGoSYBAKNzR7k/3XtSAAAAAElFTkSuQmCC';

/** What is drawn, where it is grabbed, and what of it is counted. */
const KINDS: Record<string, { objects: string; copies?: number; draw: (page: Page) => Promise<Point> }> = {
  'a shape': { objects: '.oo-pdf-object.type-rect', draw: async page => {
    await selectPdfTool(page, 'Rect');
    await pull(page, await at(page, 120, 140), await at(page, 260, 230));
    await selectPdfTool(page, 'Select');
    return at(page, 160, 140);
  } },
  'an arrow': { objects: '.oo-pdf-object.type-arrow, .oo-pdf-object.type-line', draw: async page => {
    await selectPdfTool(page, 'Arrow');
    await pull(page, await at(page, 120, 200), await at(page, 280, 200));
    await selectPdfTool(page, 'Select');
    return at(page, 170, 200);
  } },
  'a text box in a chosen font': { objects: '.oo-pdf-textbox, .oo-pdf-object.type-text', draw: async page => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    const spot = await at(page, 160, 160);
    await page.mouse.click(spot.x, spot.y);
    await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
    await page.keyboard.type('Eingang');
    await page.keyboard.press('Control+Enter');
    await waitIdle(page);
    await page.keyboard.press('Escape');
    await selectPdfTool(page, 'Select');
    const text = await at(page, 180, 168);
    await page.mouse.click(text.x, text.y);
    await openLayers(page, 'Properties');
    const row = page.locator('.oo-pdf-layer-item.is-active').first();
    if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
    const details = row.locator('.oo-pdf-layer-details').first();
    if (await details.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(details, 'Font');
    const font = details.getByRole('combobox', { name: 'Font', exact: true });
    await font.click();
    const picker = page.getByRole('listbox', { name: 'Font' });
    await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
    await picker.getByRole('option', { name: 'Montserrat', exact: true }).first().click();
    await expect(font).not.toHaveText(/Helvetica/, { timeout: 60_000 });
    await waitIdle(page);
    return at(page, 180, 168);
  } },
  'a picture of the page': { objects: '.oo-pdf-imagebox, .oo-pdf-native-object.type-image, .oo-pdf-object.type-image', draw: async page => {
    await selectAllObjects(page);
    return at(page, 170, 420);
  } },
  'a line of the page\'s text': { objects: '.oo-pdf-textbox', draw: async page => at(page, 140, 590) },
  'two shapes': { objects: '.oo-pdf-object.type-rect', copies: 2, draw: async page => {
    for (const x of [120, 300]) { await selectPdfTool(page, 'Rect'); await pull(page, await at(page, x, 140), await at(page, x + 120, 230)); }
    await selectPdfTool(page, 'Select');
    await free(page);
    const one = await at(page, 160, 140), two = await at(page, 340, 140);
    await page.mouse.click(one.x, one.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(two.x, two.y);
    await page.keyboard.up('Shift');
    await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
    return one;
  } },
  'a measurement': { objects: 'path.oo-pdf-measure-hit:not(.is-area)', draw: async page => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Distance', exact: true }).click();
    const a = await at(page, 120, 180), b = await at(page, 300, 180);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.click(b.x, b.y);
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    return at(page, 160, 180);
  } },
};

for (const turned of [false, true]) for (const [name, { objects, copies = 1, draw }] of Object.entries(KINDS)) {
  test(`Ctrl+drag copies ${name}${turned ? ' on a turned page' : ''}; without Ctrl at the end it moves`, async ({ page }, info) => {
    const pdf = await PDFDocument.create(), sheet = pdf.addPage([SIZE, SIZE]), path = info.outputPath('plan.pdf');
    const image = await pdf.embedPng(PNG);
    const place = (x: number, y: number, width: number, height: number) => ({ x, y: SIZE - y - height, width, height });
    if (!turned) {
      sheet.drawImage(image, place(120, 380, 120, 90));
      sheet.drawText('Grundriss Halle', { x: 120, y: SIZE - 598, size: 20, font: await pdf.embedFont(StandardFonts.Helvetica) });
    }
    if (turned) sheet.setRotation(degrees(90));
    writeFileSync(path, await pdf.save({ useObjectStreams: false }));
    test.skip(turned && /page/.test(name), 'page content lies elsewhere on the turned page');
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, path);
    await selectPdfTool(page, 'Select');
    const grab = await draw(page), all = page.locator(objects);
    const boxes = async (): Promise<Box[]> => (await Promise.all((await all.all()).map(one => one.boundingBox()))).filter(Boolean) as Box[];
    const before = await boxes();
    expect(before.length).toBeGreaterThanOrEqual(copies);
    const by = { x: 210, y: 90 }, to = { x: grab.x + by.x, y: grab.y + by.y };
    const same = (a: Box, b: Box) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 6;

    for (const [when, press, release] of [['held', 0, 9], ['pressed late', 5, 9]] as const) {
      await page.mouse.move(grab.x, grab.y);
      if (!press) await page.keyboard.down('Control');
      await page.mouse.down();
      for (let step = 1; step <= 8; step += 1) {
        await page.mouse.move(grab.x + by.x * step / 8, grab.y + by.y * step / 8);
        if (step === press) await page.keyboard.down('Control');
      }
      if (release > 8) { await page.mouse.up(); await page.keyboard.up('Control'); }
      await waitIdle(page);
      await expect(all, `${name}, Ctrl ${when}: the copies are there`).toHaveCount(before.length + copies, { timeout: 15_000 });
      const after = await boxes(), added = after.filter(one => !before.some(other => same(one, other)));
      expect(before.every(one => after.some(other => same(one, other))), `${when}: the original stays`).toBe(true);
      expect(added.length, `${when}: new places`).toBe(copies);
      for (const one of added) {
        const source = before.find(other => Math.abs(other.x + by.x - one.x) <= 10 && Math.abs(other.y + by.y - one.y) <= 10);
        expect(source, `${when}: the copy lies where it was let go, ${JSON.stringify(one)}`).toBeTruthy();
      }
      if (when === 'held') await page.screenshot({ path: info.outputPath('kopiert.png') });
      await page.keyboard.press('Control+z');
      await waitIdle(page);
      await expect(all, `${when}: one Undo`).toHaveCount(before.length, { timeout: 15_000 });
      if (copies > 1) { await free(page); await page.mouse.click(grab.x, grab.y); await page.keyboard.down('Shift'); const two = await at(page, 340, 140); await page.mouse.click(two.x, two.y); await page.keyboard.up('Shift'); }
    }

    // Let go before the mouse: moved, nothing copied.
    await page.keyboard.down('Control');
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.keyboard.up('Control');
    await page.mouse.move(to.x + 1, to.y);
    await page.mouse.up();
    await waitIdle(page);
    await expect(all, 'let go before: no copy').toHaveCount(before.length);
    if (name !== 'a measurement') expect((await boxes()).filter(one => !before.some(other => same(one, other))).length, 'let go before: moved').toBe(copies);
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}

/** Dark points of the saved page (144 dpi) in a box of the page as shown, and the box around them. */
function printed(path: string, box: Box) {
  const image = decodePng(execFileSync('pdftoppm', ['-r', '144', '-png', path], { maxBuffer: 1 << 28 })), scale = image.width / SIZE;
  let count = 0, left = Infinity, right = 0, top = Infinity, bottom = 0;
  for (let y = Math.round(box.y * scale); y < (box.y + box.height) * scale; y += 1) for (let x = Math.round(box.x * scale); x < (box.x + box.width) * scale; x += 1) {
    const i = (y * image.width + x) * 4;
    if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 300) { count += 1; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  return { count, width: right - left, height: bottom - top };
}

// The copy was written for the page as it stands now: a box that had been turned with its page came out upright, its word broken into pieces.
for (const [name, shape] of [['a text box', false], ['a text box on a shape', true]] as const) for (const how of ['Ctrl+drag', 'Ctrl+C and Ctrl+V'] as const) {
  test(`${how}: ${name} written before the page was turned stands in the copy as in the original`, async ({ page }, info) => {
    const pdf = await PDFDocument.create(), path = info.outputPath('plan.pdf'), saved = info.outputPath('saved.pdf');
    pdf.addPage([SIZE, SIZE]);
    writeFileSync(path, await pdf.save({ useObjectStreams: false }));
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
    await gotoEditor(page);
    await openPdf(page, path);
    if (shape) { await selectPdfTool(page, 'Rect'); await pull(page, await at(page, 180, 180), await at(page, 420, 300)); }
    await selectPdfTool(page, 'Text');
    const spot = await at(page, 200, 220);
    await page.mouse.click(spot.x, spot.y);
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.type('Probe');
    await page.keyboard.press('Escape');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    await rotatePage(page, 'right');
    await waitIdle(page);
    const texts = page.locator('.oo-pdf-object.type-text'), onPage = async (index: number): Promise<Box> => {
      const zero = await at(page, 0, 0), one = await at(page, 1, 0), box = (await texts.nth(index).boundingBox())!, scale = one.x - zero.x;
      return { x: (box.x - zero.x) / scale, y: (box.y - zero.y) / scale, width: box.width / scale, height: box.height / scale };
    };
    await texts.first().scrollIntoViewIfNeeded();
    const box = (await texts.first().boundingBox())!, grab = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.click(grab.x, grab.y);
    await expect(texts.first()).toHaveClass(/is-selected/);
    if (how === 'Ctrl+drag') {
      await page.keyboard.down('Control');
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      await page.mouse.move(grab.x - 180, grab.y + 110, { steps: 8 });
      await page.mouse.up();
      await page.keyboard.up('Control');
    } else { await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v'); await waitIdle(page); for (let step = 0; step < 8; step += 1) await page.keyboard.press('Shift+ArrowDown'); }
    await waitIdle(page);
    await expect(texts).toHaveCount(2);
    writeFileSync(saved, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'turned-copy')).bytes);
    const [original, copy] = [printed(saved, await onPage(0)), printed(saved, await onPage(1))];
    expect(original.count, 'the original is there').toBeGreaterThan(100);
    expect(Math.abs(copy.width - original.width), `width of the letters ${JSON.stringify({ original, copy })}`).toBeLessThanOrEqual(3);
    expect(Math.abs(copy.height - original.height), 'height of the letters').toBeLessThanOrEqual(3);
    expect(Math.abs(copy.count - original.count), 'the same letters').toBeLessThan(original.count * 0.15);
  });
}
