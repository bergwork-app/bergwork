import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, clickAndDownload } from './util';

// Rückmeldung 2026-12-10: Eigenschaften von Formularfeldern fehlten ganz, z. B. die Schriftfarbe; beim Zoomen wirkten
// die Felder wie eine Ebene über der Seite.
// The fields of an opened form are drawn by PDFium with the page (font colour, background, border, read-only values),
// the browser's box only appears while a field is edited and then has the field's own look (formular1).

// A public form with coloured fields, made here: red text on yellow with a blue border, an empty field, a read-only
// green value and a checked box on a light green ground.
async function colouredFormFixture() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 360]);
  page.drawText('Coloured form', { x: 30, y: 320, size: 14, font: helvetica });
  const form = pdf.getForm();
  const red = form.createTextField('red_on_yellow');
  red.addToPage(page, { x: 30, y: 260, width: 240, height: 30, textColor: rgb(0.85, 0, 0), backgroundColor: rgb(1, 1, 0),
    borderColor: rgb(0, 0, 0.85), borderWidth: 2, font: helvetica });
  red.setFontSize(16);
  red.setText('Red text');
  const empty = form.createTextField('empty_field');
  empty.addToPage(page, { x: 30, y: 210, width: 240, height: 24, borderWidth: 0, backgroundColor: rgb(1, 1, 1), font: helvetica });
  const readOnly = form.createTextField('read_only');
  readOnly.addToPage(page, { x: 30, y: 160, width: 240, height: 26, textColor: rgb(0, 0.55, 0), backgroundColor: rgb(1, 1, 1),
    borderColor: rgb(0, 0.55, 0), borderWidth: 1, font: helvetica });
  readOnly.setFontSize(14);
  readOnly.setText('Read only value');
  readOnly.enableReadOnly();
  const box = form.createCheckBox('green_box');
  box.addToPage(page, { x: 30, y: 100, width: 28, height: 28, textColor: rgb(0, 0.45, 0), backgroundColor: rgb(0.75, 1, 0.75),
    borderColor: rgb(0, 0.45, 0), borderWidth: 2 });
  box.check();
  form.updateFieldAppearances(helvetica);
  const path = join(mkdtempSync(join(tmpdir(), 'fernwork-coloured-form-')), 'coloured-form.pdf');
  writeFileSync(path, await pdf.save());
  return path;
}

type Counts = { total: number; red: number; yellow: number; tint: number; green: number; lightGreen: number; dark: number; hash: string };

// What the user sees in a rectangle of the window (tiles and form layer together), as colour classes.
async function colours(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<Counts> {
  const png = await page.screenshot({ clip: box });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const counts = { total: 0, red: 0, yellow: 0, tint: 0, green: 0, lightGreen: 0, dark: 0, hash: '' };
    let hash = 0;
    for (let index = 0; index < data.length; index += 4) {
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      counts.total += 1;
      if (r > 170 && g < 90 && b < 90) counts.red += 1;
      if (r > 220 && g > 220 && b < 90) counts.yellow += 1;
      // The editor's old field tint (#e4e8ef) and its hover (#d5dce8).
      if ((Math.abs(r - 228) < 8 && Math.abs(g - 232) < 8 && Math.abs(b - 239) < 8) ||
          (Math.abs(r - 213) < 8 && Math.abs(g - 220) < 8 && Math.abs(b - 232) < 8)) counts.tint += 1;
      if (g > 100 && r < 90 && b < 90) counts.green += 1;
      if (r > 170 && r < 215 && g > 240 && b > 170 && b < 215) counts.lightGreen += 1;
      if (r + g + b < 250) counts.dark += 1;
      hash = (hash * 31 + r * 7 + g * 3 + b) >>> 0;
    }
    counts.hash = hash.toString(16);
    return counts;
  }, png.toString('base64'));
}

async function settled(page: Page): Promise<number> {
  // The page shows the session's revision and nothing changes for a moment (tiles of the zoom are in). Returns when
  // the last change happened (Date.now()).
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const surface = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      const revision = Number((window as any).__fernworkPdfSession?.revision ?? -1);
      const canvases = [...document.querySelectorAll('.oo-pdf-sheet canvas')]
        .map(canvas => `${(canvas as HTMLCanvasElement).width}x${(canvas as HTMLCanvasElement).height}:${(canvas as HTMLElement).style.opacity}`).join('|');
      const drawn = document.querySelectorAll('.oo-pdf-form-layer .is-drawn').length;
      return { shown: surface?.dataset.shownRevision ?? null, revision, canvases, drawn };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [50] }).toBe(true);
  return stableSince;
}

// Brings a field to the middle of the window (zoomed, fields lie outside it or under the toolbars) and waits for the
// tiles of the new view.
async function centre(page: Page, name: string) {
  await page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`).evaluate(element =>
    element.scrollIntoView({ block: 'center', inline: 'center' }));
  await settled(page);
}

async function fieldBox(page: Page, name: string) {
  const box = await page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`).boundingBox();
  expect(box, `field ${name} on the page`).toBeTruthy();
  return box!;
}

// The whole widget: the layer's box sits inside the field's border.
function grow(box: { x: number; y: number; width: number; height: number }, by: number) {
  return { x: box.x - by, y: box.y - by, width: box.width + by * 2, height: box.height + by * 2 };
}

async function readOnlyBox(page: Page, zoom: number) {
  // The read-only field has no box of its own; it lies 50 pt below the empty field (fixture geometry).
  const empty = await fieldBox(page, 'empty_field');
  return { x: empty.x, y: empty.y + 48 * zoom, width: empty.width, height: 26 * zoom };
}

async function setZoom(page: Page, percent: number) {
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: `Set zoom to ${percent}%`, exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText(`${percent}%`);
}

async function openColouredForm(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, await colouredFormFixture());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-form-layer [data-field-name="red_on_yellow"]')).toBeVisible({ timeout: 15_000 });
  await setZoom(page, 100);
  await settled(page);
}

test.describe('Form fields drawn by PDFium (formular1)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} });
  });

  test('an opened form shows its own field colours and values with the page, also zoomed, and edits keep them', async ({ page }) => {
    test.setTimeout(120_000);
    await openColouredForm(page);

    const check = async (zoom: number, label: string) => {
      await centre(page, 'red_on_yellow');
      const red = await colours(page, grow(await fieldBox(page, 'red_on_yellow'), 2 * zoom));
      expect(red.red, `${label}: the field's red text`).toBeGreaterThan(20 * zoom);
      expect(red.yellow / red.total, `${label}: the field's yellow ground`).toBeGreaterThan(0.3);
      expect(red.tint, `${label}: no editor tint over the field`).toBe(0);
      await centre(page, 'empty_field');
      const empty = await colours(page, await fieldBox(page, 'empty_field'));
      expect(empty.tint, `${label}: an empty white field is no grey bar`).toBe(0);
      const readOnly = await colours(page, await readOnlyBox(page, zoom));
      expect(readOnly.green, `${label}: the read-only field shows its green value`).toBeGreaterThan(15 * zoom);
      await centre(page, 'green_box');
      const box = await colours(page, grow(await fieldBox(page, 'green_box'), 2 * zoom));
      expect(box.lightGreen / box.total, `${label}: the check box keeps its light green ground`).toBeGreaterThan(0.2);
      expect(box.tint, `${label}: no editor tint over the check box`).toBe(0);
      return red;
    };
    const before = await check(1, '100 %');
    // At rest the layer's boxes are see-through: what shows is the page picture.
    const input = page.locator('.oo-pdf-form-layer input[data-field-name="red_on_yellow"]');
    await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(2);
    await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    // Editing shows the box in the field's own look (red on yellow), not the editor's grey-blue.
    await input.click();
    await expect(input).toHaveCSS('color', 'rgb(217, 0, 0)');
    await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Changed value');
    await expect(input).toHaveCSS('color', 'rgb(217, 0, 0)');
    await expect(input.locator('..')).toHaveCSS('background-color', 'rgb(255, 255, 0)');
    await page.keyboard.press('Tab');
    await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn input[data-field-name="red_on_yellow"]'))
      .toHaveCount(1, { timeout: 15_000 });
    await settled(page);
    const after = await check(1, 'after editing');
    expect(after.hash, 'PDFium draws the new value').not.toBe(before.hash);
    await expect(input).toHaveValue('Changed value');

    // Zoomed: still the page's picture, fields included.
    await setZoom(page, 200);
    await settled(page);
    await check(2, '200 %');
  });

  test('timing: opening a form page and zooming it until the picture is still', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPdfTools(page, 'document');
    const fixture = await colouredFormFixture();
    const opened = Date.now();
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const drawn = await settled(page);
    console.log(`form page open: picture still after ${drawn - opened} ms`);
    for (const percent of [200, 400, 100]) {
      await page.locator('.oo-pdf-zoom-level').first().click();
      const zoomed = Date.now();
      await page.getByRole('button', { name: `Set zoom to ${percent}%`, exact: true }).click();
      const still = await settled(page);
      await page.keyboard.press('Escape').catch(() => {});
      console.log(`form page zoom to ${percent} %: picture still after ${Math.max(0, still - zoomed)} ms`);
    }
  });

  test('evidence: the window, a zoom film and the saved PDF in MuPDF', async ({ page }, testInfo: TestInfo) => {
    test.setTimeout(120_000);
    await openColouredForm(page);
    const sheet = page.locator('.oo-pdf-sheet').first();
    await sheet.screenshot({ path: testInfo.outputPath('window-100.png') });
    // Frames during a Ctrl+wheel zoom over the red field: a field that is an overlay lags behind the page here.
    await centre(page, 'red_on_yellow');
    const red = await fieldBox(page, 'red_on_yellow');
    await page.mouse.move(red.x + red.width / 2, red.y + red.height / 2);
    await page.keyboard.down('Control');
    for (let frame = 0; frame < 6; frame += 1) {
      await page.mouse.wheel(0, -120);
      await page.screenshot({ path: testInfo.outputPath(`zoom-frame-${frame}.png`) });
    }
    await page.keyboard.up('Control');
    await settled(page);
    await sheet.screenshot({ path: testInfo.outputPath('window-200.png') });
    const { path } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `form-drawn-${testInfo.testId}-${testInfo.repeatEachIndex}`);
    const mutool = spawnSync('mutool', ['draw', '-r', '144', '-o', testInfo.outputPath('saved-mupdf-%d.png'), path], { encoding: 'utf8' });
    testInfo.annotations.push({ type: 'mutool', description: `rc=${mutool.status} ${mutool.stderr || ''}`.slice(0, 300) });
    const pdftoppm = spawnSync('pdftoppm', ['-r', '144', '-png', path, testInfo.outputPath('saved-poppler')], { encoding: 'utf8' });
    testInfo.annotations.push({ type: 'pdftoppm', description: `rc=${pdftoppm.status}` });
  });
});
