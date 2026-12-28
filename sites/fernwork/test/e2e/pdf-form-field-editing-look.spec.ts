import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString, StandardFonts, TextAlignment, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

// formular4 (independent re-check 2026-12-11): a list box at rest showed a grey browser bar over an entry, and a clicked
// text field changed its look (double border, Arial for Times, comb spacing, raw date, right-aligned text moved) and a
// click beside it did not end editing. While editing, the field looks like the field PDFium drew.

const PAGE = { width: 420, height: 500 };
// Field rectangles in PDF space (x, y from the bottom, w, h).
const FIELDS = {
  times: { x: 40, y: 440, w: 300, h: 28 },
  comb: { x: 40, y: 395, w: 200, h: 28 },
  date: { x: 40, y: 350, w: 160, h: 26 },
  right: { x: 40, y: 305, w: 300, h: 26 },
  list: { x: 40, y: 190, w: 200, h: 80 },
} as const;

async function editingLookPdf() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const times = await pdf.embedFont(StandardFonts.TimesRoman);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const form = pdf.getForm();
  const look = { textColor: rgb(0.8, 0, 0), backgroundColor: rgb(1, 1, 0), borderColor: rgb(0, 0, 0.8), borderWidth: 1 };
  const box = (name: keyof typeof FIELDS) => ({ x: FIELDS[name].x, y: FIELDS[name].y, width: FIELDS[name].w, height: FIELDS[name].h });
  const timesField = form.createTextField('times');
  timesField.addToPage(page, { ...box('times'), ...look, textColor: rgb(0, 0.5, 0), font: times });
  timesField.setFontSize(16);
  timesField.setText('Gruene Times');
  timesField.updateAppearances(times);
  const comb = form.createTextField('comb');
  comb.addToPage(page, { ...box('comb'), ...look, font: helvetica });
  comb.setFontSize(14);
  comb.setMaxLength(8);
  comb.setText('12345678');
  comb.updateAppearances(helvetica);
  // A writer that draws a comb field's value as one run (as the re-check's form): the comb flag comes after the picture.
  comb.enableCombing();
  const date = form.createTextField('date');
  date.addToPage(page, { ...box('date'), ...look, font: helvetica });
  date.setFontSize(12);
  date.setText('09.12.2026');
  date.updateAppearances(helvetica);
  // The value is the raw date; the picture shows it formatted (what a format action writes).
  date.acroField.dict.set(PDFName.of('V'), PDFString.of('2026-12-09'));
  date.acroField.dict.set(PDFName.of('AA'), pdf.context.obj({
    F: { S: 'JavaScript', JS: PDFString.of('AFDate_FormatEx("dd.mm.yyyy")') },
  }));
  const right = form.createTextField('right');
  right.addToPage(page, { ...box('right'), ...look, font: helvetica });
  right.setFontSize(12);
  right.setAlignment(TextAlignment.Right);
  right.setText('rechts');
  right.updateAppearances(helvetica);
  const list = form.createOptionList('list');
  list.addOptions(['Alpha', 'Beta', 'Gamma', 'Delta']);
  list.enableMultiselect();
  list.addToPage(page, { ...box('list'), ...look, font: helvetica });
  list.setFontSize(14);
  list.select(['Beta', 'Delta']);
  list.updateAppearances(helvetica);
  return pdf.save({ updateFieldAppearances: false });
}

type Pixels = { total: number; blue: number; grey: number; ink: number; inkLeft: number; inkRight: number; inkBottom: number };

// `inset`: pixels kept away from the edges for the text ink (the border and the focus mark lie there).
async function pixels(page: Page, png: Buffer, inset = 0): Promise<Pixels> {
  return page.evaluate(async ([base64, margin]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const result = { total: 0, blue: 0, grey: 0, ink: 0, inkLeft: Infinity, inkRight: -Infinity, inkBottom: -Infinity };
    for (let index = 0; index < data.length; index += 4) {
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      const x = (index / 4) % bitmap.width;
      const y = Math.floor(index / 4 / bitmap.width);
      result.total += 1;
      // The PDF's blue border (also where it is anti-aliased into the yellow ground).
      if (b - Math.max(r, g) > 60) result.blue += 1;
      // The browser's chosen-row grey (and its hover tint): neutral, light.
      if (Math.abs(r - g) < 10 && Math.abs(g - b) < 10 && r > 150 && r < 235) result.grey += 1;
      const inside = x >= margin && y >= margin && x < bitmap.width - margin && y < bitmap.height - margin;
      // Text ink inside the field: red or green glyphs on the yellow ground.
      if (inside && (r < 150 || g < 150) && b < 120) {
        result.ink += 1;
        result.inkBottom = Math.max(result.inkBottom, y);
        result.inkLeft = Math.min(result.inkLeft, x);
        result.inkRight = Math.max(result.inkRight, x);
      }
    }
    return result;
  }, [png.toString('base64'), inset] as const);
}

async function surface(page: Page) {
  return (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
}

// The field's rectangle in the window with a margin (its border included).
async function region(page: Page, name: keyof typeof FIELDS, margin = 1) {
  const sheet = await surface(page);
  const zoom = sheet.width / PAGE.width;
  const field = FIELDS[name];
  return { x: sheet.x + field.x * zoom - margin, y: sheet.y + (PAGE.height - field.y - field.h) * zoom - margin,
    width: field.w * zoom + margin * 2, height: field.h * zoom + margin * 2 };
}

async function settled(page: Page) {
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const element = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      return { shown: element?.dataset.shownRevision ?? null, revision: Number((window as any).__fernworkPdfSession?.revision ?? -1),
        drawn: document.querySelectorAll('.oo-pdf-form-layer .is-drawn').length };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

async function openForm(page: Page, testInfo: TestInfo) {
  await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.setViewportSize({ width: 1280, height: 900 });
  const fixture = testInfo.outputPath('editing-look.pdf');
  writeFileSync(fixture, await editingLookPdf());
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  // 200 %: the 1 pt borders are two pixels, not anti-aliased half pixels.
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: 'Set zoom to 200%', exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText('200%');
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(4, { timeout: 30_000 });
  await settled(page);
  // Text metrics and fonts of the appearances are read once the session is open.
  // (A diagnostics hook: a build without it only waits, the checks below judge the picture.)
  await page.waitForFunction(() => Object.keys((window as any).__fernworkFormTextMetrics || {}).length > 3, undefined,
    { timeout: 8_000 }).catch(() => {});
  const metrics = await page.evaluate(() => (window as any).__fernworkFormTextMetrics || null);
  console.log(`[editing-look] metrics ${JSON.stringify(metrics)}`);
}

test.describe('form fields look the same while edited (formular4)', () => {
  test('a list box with multiple selection at rest is PDFium\'s picture only, and its choice is the PDF\'s', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await openForm(page, testInfo);
    await page.locator('.oo-pdf-form-layer select[data-field-name="list"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
    await settled(page);
    const list = await region(page, 'list', -3);
    const shot = await page.screenshot({ clip: list });
    await page.screenshot({ path: testInfo.outputPath('list-rest.png'), clip: await region(page, 'list', 6) });
    const rest = await pixels(page, shot, 0);
    console.log(`[editing-look] list at rest ${JSON.stringify(rest)}`);
    expect(rest.grey, 'no browser grey over an entry').toBeLessThan(10);
    // The editing list offers both chosen entries, as in the PDF.
    const select = page.locator('.oo-pdf-form-layer select[data-field-name="list"]');
    await expect(select).toHaveJSProperty('multiple', true);
    expect(await select.evaluate(node => [...(node as HTMLSelectElement).selectedOptions].map(option => option.value))).toEqual(['Beta', 'Delta']);
  });

  test('clicking a text field keeps its border, font, comb and alignment while a formatted date shows /V; a click beside it ends editing', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    await openForm(page, testInfo);
    const rows: Record<string, Record<string, Pixels>> = {};
    for (const name of ['times', 'comb', 'date', 'right'] as const) {
      const input = page.locator(`.oo-pdf-form-layer input[data-field-name="${name}"]`);
      const shots: Record<string, Buffer> = {};
      await input.evaluate(node => node.scrollIntoView({ block: 'center' }));
      // Away from every field: scrolling must not bring one under the pointer (its hover ring is not the field).
      await page.mouse.move(8, 450);
      await settled(page);
      const field = await region(page, name);
      const clipNow = field;
      shots.before = await page.screenshot({ clip: clipNow });
      await page.mouse.click(field.x + field.width * 0.9, field.y + field.height / 2);
      await page.waitForTimeout(150);
      shots.after150 = await page.screenshot({ clip: clipNow });
      await page.waitForTimeout(850);
      shots.after1000 = await page.screenshot({ clip: clipNow });
      await expect(input).toBeFocused();
      if (name === 'date') expect.soft(await input.inputValue(), 'raw date on focus').toBe('2026-12-09');
      // A click on the page beside the field ends editing.
      await page.mouse.click(field.x + field.width + 30, field.y + field.height / 2);
      await expect(input).not.toBeFocused();
      if (name === 'date') await expect(input).toHaveValue('09.12.2026');
      await page.waitForTimeout(400);
      shots.outside = await page.screenshot({ clip: clipNow });
      rows[name] = {};
      for (const [moment, png] of Object.entries(shots)) {
        writeFileSync(testInfo.outputPath(`${name}-${moment}.png`), png);
        rows[name][moment] = await pixels(page, png, 6);
      }
      console.log(`[editing-look] ${name} ${JSON.stringify(rows[name])}`);
    }
    for (const [name, row] of Object.entries(rows)) {
      for (const moment of ['after150', 'after1000', 'outside']) {
        if (name === 'date') {
          expect(Math.abs(row[moment].inkBottom - row.before.inkBottom), 'date baseline').toBeLessThanOrEqual(1);
        }
        expect(row[moment].blue, `${name} ${moment}: the PDF's blue border stays`).toBeGreaterThan(row.before.blue * 0.9);
        expect(row[moment].blue, `${name} ${moment}: no second border`).toBeLessThan(row.before.blue * 1.1 + 4);
        expect(row[moment].ink, `${name} ${moment}: the same amount of text ink`).toBeGreaterThan(row.before.ink * 0.75);
        expect(row[moment].ink, `${name} ${moment}: the same amount of text ink`).toBeLessThan(row.before.ink * 1.33 + 10);
        expect(Math.abs(row[moment].inkLeft - row.before.inkLeft), `${name} ${moment}: text starts where it did`).toBeLessThanOrEqual(3);
        expect(Math.abs(row[moment].inkRight - row.before.inkRight), `${name} ${moment}: text ends where it did`).toBeLessThanOrEqual(3);
      }
    }
    // The Times field edits in a serif face (the font PDFium draws, or its standard twin).
    const family = await page.locator('.oo-pdf-form-layer input[data-field-name="times"]').evaluate(node => getComputedStyle(node).fontFamily);
    expect(family).toMatch(/fw-form-|Times|Serif/i);
    // Typing into the formatted date edits its value.
    const date = page.locator('.oo-pdf-form-layer input[data-field-name="date"]');
    await date.click();
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    await expect(date).toHaveValue('2026-12-09X');
  });
});
