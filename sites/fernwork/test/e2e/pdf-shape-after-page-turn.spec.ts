// A shape drawn before its page is turned: it turns with the page, its frame lies on it, and moved afterwards it is written as it
// was drawn. Its frame lay across it (the turn was counted twice), and the next change wrote it like that (random runs of
// 2026-12-25, a rectangle with text on a turned page).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { decodePng, type DecodedPng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openLayers, openPdfTools, openPropertySection, selectDrawerTool, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1300, height: 1000 } });
test.setTimeout(120_000);
const PAGE = { width: 420, height: 360 };
const surface = (page: Page) => page.locator('.oo-pdf-page-surface').first();
const settle = async (page: Page) => { await waitIdle(page, 30_000); await page.waitForTimeout(500); };

function darkBox(png: DecodedPng) {
  const xs: number[] = [], ys: number[] = [];
  for (let y = 4; y < png.height - 4; y += 1) for (let x = 4; x < png.width - 4; x += 1) {
    const at = (y * png.width + x) * 4;
    if (png.rgba[at] + png.rgba[at + 1] + png.rgba[at + 2] < 300) { xs.push(x); ys.push(y); }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1];
}
/** Where the page itself shows the shape, frames and handles hidden, in screen points. */
async function drawn(page: Page) {
  const clip = (await surface(page).boundingBox())!;
  const box = darkBox(decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide',
    style: '.oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-object, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, .oo-pdf-resize { opacity: 0 !important; }' })));
  return [clip.x + box[0], clip.y + box[1], clip.x + box[2], clip.y + box[3]];
}
const shape = (page: Page) => page.locator('.oo-pdf-object.type-rect, .oo-pdf-object.type-ellipse').first();
const frameOnShape = (page: Page, what: string) => expect.poll(async () => {
  const box = (await shape(page).boundingBox())!, ink = await drawn(page);
  return [box.x, box.y, box.x + box.width, box.y + box.height].every((side, at) => Math.abs(side - ink[at]) <= 5) ? 'on it'
    : `${[box.x, box.y, box.x + box.width, box.y + box.height].map(Math.round)} for ${ink.map(Math.round)}`;
}, { timeout: 15_000, message: `${what}: the frame lies on the shape` }).toBe('on it');

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.keyboard.down('Alt');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await settle(page);
}
async function saved(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const file = test.info().outputPath(`${name}.pdf`);
  writeFileSync(file, bytes);
  const doc = await PDFDocument.load(bytes), sheet = doc.getPage(0);
  const dict = doc.context.lookup(sheet.node.Annots()!.get(0), PDFDict);
  const rect = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
  const poppler = darkBox(decodePng(execFileSync('pdftoppm', ['-r', '72', '-singlefile', '-png', file], { maxBuffer: 1 << 26 })));
  return { file, turn: sheet.getRotation().angle, size: [rect[2] - rect[0], rect[3] - rect[1]], shown: [poppler[2] - poppler[0], poppler[3] - poppler[1]] };
}
const near = (actual: number[], wanted: number[], what: string) =>
  expect(actual.every((value, at) => Math.abs(value - wanted[at]) <= 3), `${what}: ${actual.map(Math.round)}, wanted ${wanted.map(Math.round)}`).toBe(true);

for (const { name, tool, text, turned } of [
  { name: 'a rectangle', tool: 'Rect' }, { name: 'a rectangle with text', tool: 'Rect', text: '2027' },
  { name: 'an ellipse', tool: 'Ellipse' }, { name: 'a rectangle turned by hand', tool: 'Rect', turned: true },
] as { name: string; tool: string; text?: string; turned?: boolean }[]) {
  test(`${name} turns with its page and stays as it is when it is moved then`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    const pdf = await PDFDocument.create();
    pdf.addPage([PAGE.width, PAGE.height]);
    const file = test.info().outputPath('blank.pdf');
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const box = (await surface(page).boundingBox())!, scale = box.width / PAGE.width;
    const at = (x: number, y: number) => ({ x: box.x + x * scale, y: box.y + y * scale });
    await selectPdfTool(page, tool);
    await drag(page, at(120, 140), at(260, 200));
    if (text) {
      await page.mouse.dblclick(at(190, 170).x, at(190, 170).y);
      await page.getByRole('textbox', { name: 'Text in the shape' }).waitFor();
      await page.keyboard.type(text);
      await page.keyboard.press('Escape');
      await settle(page);
    }
    await selectPdfTool(page, 'Select');
    if (turned) {
      if (!(await shape(page).getAttribute('class'))!.includes('is-selected')) await page.mouse.click(at(155, 140).x, at(155, 140).y);
      const handle = (await page.locator('.oo-pdf-rotate-handle').first().boundingBox())!;
      await drag(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, at(245, 95));
    }
    await frameOnShape(page, 'drawn');
    const before = await saved(page, 'before');

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Rotate page right', exact: true }).click();
    await settle(page);
    await frameOnShape(page, 'the page turned');
    const after = await saved(page, 'turned');
    expect(after.turn).toBe(90);
    near(after.size, before.size, 'the shape in the file');
    near(after.shown, [before.shown[1], before.shown[0]], 'Poppler shows it turned');

    // Moved: what is written now comes from the editor's own idea of the shape.
    const ink = await drawn(page), [wide, high] = [ink[2] - ink[0], ink[3] - ink[1]];
    // On its line, clear of the grips in the corners and in the middle of each side.
    const grip = tool === 'Ellipse' ? { x: ink[0] + wide * 0.147, y: ink[1] + high * 0.147 } : { x: ink[0] + 1.5, y: ink[1] + high * 0.27 };
    if (turned) {
      await shape(page).focus();
      for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowRight');
      await settle(page);
    } else {
      await page.mouse.click(grip.x, grip.y);
      await page.waitForTimeout(600);
      await drag(page, grip, { x: grip.x + 40, y: grip.y + 25 });
    }
    await frameOnShape(page, 'moved');
    const moved = await saved(page, 'moved');
    near(moved.size, before.size, 'the moved shape in the file');
    near(moved.shown, after.shown, 'Poppler shows the moved shape as before');

    if (!turned) {
      // Pulled larger at its corner: size and angle are written anew.
      const corner = (await shape(page).locator('.oo-pdf-resize.se').boundingBox())!;
      const middle = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
      await drag(page, middle, { x: middle.x + 20 * scale, y: middle.y + 30 * scale });
      await frameOnShape(page, 'pulled larger');
      const larger = await saved(page, 'larger');
      near(larger.shown, [after.shown[0] + 20, after.shown[1] + 30], 'Poppler shows the larger shape');
      await page.keyboard.press('Control+z');
      await settle(page);
    }

    await page.getByRole('button', { name: 'Rotate page left', exact: true }).click();
    await settle(page);
    await frameOnShape(page, 'the page turned back');
    near((await saved(page, 'back')).shown, before.shown, 'turned back it is as drawn');
  });
}

test('the frame follows the ink through crop, undo, redo and resize on a turned page', async ({ page }) => {
  // Leave room for both side panels and the page controls outside the ink comparison.
  await page.setViewportSize({ width: 1760, height: 1740 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  const pdf = await PDFDocument.create();
  pdf.addPage([PAGE.width, PAGE.height]);
  const second = pdf.addPage([PAGE.width, PAGE.height]);
  second.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [120, 140, 140, 160] })));
  const pin = async () => {
    const note = page.locator('.oo-pdf-object.type-comment').first();
    await expect(note).toBeVisible();
    const sheet = (await page.locator('.oo-pdf-page-surface').nth(1).boundingBox())!, mark = (await note.boundingBox())!;
    return [mark.x - sheet.x, mark.y - sheet.y, mark.width, mark.height];
  };
  const file = test.info().outputPath('two.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const box = (await surface(page).boundingBox())!, scale = box.width / PAGE.width;
  await selectPdfTool(page, 'Rect');
  await drag(page, { x: box.x + 120 * scale, y: box.y + 140 * scale }, { x: box.x + 260 * scale, y: box.y + 200 * scale });
  await selectPdfTool(page, 'Select');
  await frameOnShape(page, 'drawn');
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).click();
  await settle(page);
  await frameOnShape(page, 'turned');
  await selectDrawerTool(page, 'Crop & resize pages');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.locator('select:has(option[value="all"])').selectOption('all');
  await drawer.locator('select:has(option[value="pt"])').selectOption('pt');
  await drawer.getByLabel('left margin', { exact: true }).fill('80');
  await drawer.getByLabel('top margin', { exact: true }).fill('60');
  await drawer.getByRole('button', { name: 'Crop 2 pages' }).click();
  await expect(drawer.getByText('Crop pages: done')).toBeVisible();
  await settle(page);
  const ink = await drawn(page);
  await page.mouse.click(ink[0] + 1, ink[1] + (ink[3] - ink[1]) / 4);
  await page.screenshot({ path: test.info().outputPath('crop.png') });
  await frameOnShape(page, 'cropped');
  await page.keyboard.press('Control+z');
  await settle(page);
  await frameOnShape(page, 'undo crop');
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  await frameOnShape(page, 'redo crop');
  await drawer.getByRole('radio', { name: 'Resize', exact: true }).check();
  await drawer.locator('select:has(option[value="a5"])').selectOption('a5');
  await drawer.getByRole('button', { name: 'Resize 2 pages' }).click();
  await expect(drawer.getByText('Resize pages: done')).toBeVisible();
  await settle(page);
  await frameOnShape(page, 'scaled');
  await drawer.getByRole('switch', { name: 'Scale the content to fit' }).click();
  await drawer.locator('select:has(option[value="a4"])').selectOption('a4');
  await drawer.getByRole('button', { name: 'Resize 2 pages' }).click();
  await settle(page);
  await frameOnShape(page, 'centred');

  const [left, top, , bottom] = await drawn(page);
  const from = { x: left + 1, y: top + (bottom - top) / 4 };
  await page.mouse.click(from.x, from.y);
  await expect(shape(page)).toHaveClass(/is-selected/);
  await drag(page, from, { x: from.x + 30, y: from.y + 20 });
  await frameOnShape(page, 'moved');
  const moved = await drawn(page);
  near(moved.slice(0, 2), [left + 30, top + 20], 'moved on screen');
  await openLayers(page, 'Properties');
  const row = page.getByRole('complementary', { name: 'Layers and properties' }).getByRole('treeitem', { name: /^Rect/ }).first();
  await openPropertySection(row, 'Appearance');
  await row.getByLabel('Stroke', { exact: true }).fill('#660000');
  await settle(page);
  await frameOnShape(page, 'recoloured');
  const beforeSave = await pin();
  const { file: changed, shown } = await saved(page, 'changed');
  near(shown, [(moved[2] - moved[0]) / scale, (moved[3] - moved[1]) / scale], 'saved shape in Poppler');
  await uploadPdf(page, changed);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await frameOnShape(page, 'reopened');
  near(await pin(), beforeSave, 'the note stays pinned to page two');
});
