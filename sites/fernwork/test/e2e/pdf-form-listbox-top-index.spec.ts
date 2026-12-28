import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { decodePng } from '../helpers/drag-composition-pixels';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, clickAndDownload, parsePdf } from './util';

// formular5 (independent re-check 2, 2026-12-11): a list box scrolled by its top index (/TI) showed PDFium's rows from
// „Ipsum“ on while the invisible browser list started at „Lorem“; a click on „Dolor“ chose „Ipsum“ and that was saved.
// A press picks the row PDFium draws there; a press beside the list ends editing.

const PAGE = { width: 420, height: 400 };
const LISTS = { single: { x: 40, y: 235, w: 160, h: 79 }, multi: { x: 230, y: 235, w: 160, h: 79 } } as const;
const ENTRIES = ['Lorem', 'Ipsum', 'Dolor', 'Sit', 'Amet', 'Consectetur', 'Adipiscing', 'Elit'];

async function topIndexPdf(singleStartsAtZero = false) {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const form = pdf.getForm();
  for (const [name, rect] of Object.entries(LISTS)) {
    const list = form.createOptionList(name);
    list.addOptions(ENTRIES);
    if (name === 'multi') list.enableMultiselect();
    list.addToPage(page, { x: rect.x, y: rect.y, width: rect.w, height: rect.h, textColor: rgb(0, 0, 0),
      backgroundColor: rgb(1, 1, 0.8), borderColor: rgb(0, 0, 0.8), borderWidth: 1, font: helvetica });
    list.setFontSize(12);
    list.select('Ipsum');
    // Scrolled by one row, as the re-check's form; no appearance: PDFium draws the list from /TI (as Acrobat does).
    if (name !== 'single' || !singleStartsAtZero) list.acroField.dict.set(PDFName.of('TI'), PDFNumber.of(1));
    for (const widget of list.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'));
  }
  return pdf.save({ updateFieldAppearances: false });
}

async function settled(page: Page) {
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const element = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      return { shown: element?.dataset.shownRevision ?? null, revision: Number((window as any).__fernworkPdfSession?.revision ?? -1) };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

// Where PDFium draws `entry` in a list: the n-th visible row from the top index (1) on, rows 1 line of the field's
// font apart. Read off the appearance where the build exposes it, else from the PDF's geometry.
async function rowPoint(page: Page, name: keyof typeof LISTS, entry: string) {
  const sheet = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
  const zoom = sheet.width / PAGE.width;
  const rect = LISTS[name];
  const metrics = await page.evaluate(() => (window as any).__fernworkFormTextMetrics || null);
  const rows = Object.values(metrics || {}).map((item: any) => item.rows || []).find((list: any[]) =>
    list.some(row => row.text === entry) && list.length <= ENTRIES.length) as Array<{ text: string; y: number }> | undefined;
  const row = rows?.find(item => item.text === entry);
  // Fallback: PDFium's list rows are about 1.15 × 12 pt from the top, starting at /TI.
  const y = row ? row.y + 12 * 0.32 : rect.h - (ENTRIES.indexOf(entry) - 1 + 0.5) * 13.8 - 1;
  return { x: sheet.x + (rect.x + rect.w / 2) * zoom, y: sheet.y + (PAGE.height - rect.y - y) * zoom };
}

async function openForm(page: Page, testInfo: TestInfo, singleStartsAtZero = false) {
  await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.setViewportSize({ width: 1280, height: 900 });
  const fixture = testInfo.outputPath('top-index.pdf');
  writeFileSync(fixture, await topIndexPdf(singleStartsAtZero));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: 'Set zoom to 200%', exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText('200%');
  await page.locator('.oo-pdf-form-layer select[data-field-name="single"]').evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.mouse.move(8, 450);
  await settled(page);
  await page.waitForFunction(() => Object.values((window as any).__fernworkFormTextMetrics || {})
    .some((item: any) => (item.rows || []).length > 1), undefined, { timeout: 8_000 }).catch(() => {});
}

test.describe('list boxes pick the row PDFium draws (formular5)', () => {
  test('a click and a Ctrl+click choose the entries drawn under the pointer, they are saved, a click beside ends editing', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    await openForm(page, testInfo);
    const single = page.locator('.oo-pdf-form-layer select[data-field-name="single"]');
    const multi = page.locator('.oo-pdf-form-layer select[data-field-name="multi"]');
    await page.screenshot({ path: testInfo.outputPath('lists-before.png') });
    console.log(`[listbox] metrics ${JSON.stringify(await page.evaluate(() => (window as any).__fernworkFormTextMetrics || null))}`);

    const dolor = await rowPoint(page, 'single', 'Dolor');
    await page.mouse.click(dolor.x, dolor.y);
    await expect(single, 'the click chose the row drawn there').toHaveValue('Dolor');
    const amet = await rowPoint(page, 'multi', 'Amet');
    await page.keyboard.down('Control');
    await page.mouse.click(amet.x, amet.y);
    await page.keyboard.up('Control');
    await expect.poll(() => multi.evaluate(node => [...(node as HTMLSelectElement).selectedOptions].map(option => option.value)))
      .toEqual(['Ipsum', 'Amet']);
    await expect(multi).toBeFocused();
    // A press on the page beside the list ends editing.
    const sheet = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
    await page.mouse.click(sheet.x + 20, amet.y);
    await expect(multi).not.toBeFocused();
    await settled(page);
    await page.screenshot({ path: testInfo.outputPath('lists-after.png') });

    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `listbox-${testInfo.testId}-${testInfo.repeatEachIndex}`);
    const form = (await parsePdf(bytes)).getForm();
    expect(form.getOptionList('single').getSelected()).toEqual(['Dolor']);
    expect(form.getOptionList('multi').getSelected()).toEqual(['Ipsum', 'Amet']);
  });
});

test('two Down presses start at the clicked row and save Elit in /V and /I', async ({ page }, info) => {
  await openForm(page, info);
  const multi = page.locator('.oo-pdf-form-layer select[data-field-name="multi"]');
  const point = await rowPoint(page, 'multi', 'Adipiscing');
  await page.mouse.click(point.x, point.y);
  await expect(multi).toHaveValues(['Adipiscing']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  expect.soft(await multi.inputValue()).toBe('Elit');
  await page.keyboard.press('Escape');
  await expect.soft(multi).not.toBeFocused();
  const { bytes } = await clickAndDownload(page, () =>
    page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
  const field = (await parsePdf(bytes)).getForm().getOptionList('multi');
  expect.soft(field.getSelected(), '/V').toEqual(['Elit']);
  const indexes = field.acroField.dict.get(PDFName.of('I'));
  console.log(`[form-list] /V = ${field.getSelected()} /I = ${indexes}`);
  expect(String(indexes).replace(/\s/g, ''), '/I').toBe('[7]');
});

test('the wheel scrolls the list, so its first and last entries can both be clicked', async ({ page }, info) => {
  await openForm(page, info);
  const list = page.locator('.oo-pdf-form-layer select[data-field-name="multi"]');
  const viewport = page.locator('.oo-pdf-viewport');
  const scrollTop = () => viewport.evaluate(node => node.scrollTop);
  const before = await scrollTop();
  const box = (await list.boundingBox())!;
  const x = box.x + box.width / 2;
  for (const [direction, name] of [[1, 'Elit'], [-1, 'Lorem']] as const) {
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.wheel(0, direction * 120);
    await page.mouse.wheel(0, direction * 120);
    await page.waitForTimeout(200);
    expect.soft(await scrollTop(), 'the page stays put').toBe(before);
    await page.screenshot({ path: info.outputPath(`list-${name}.png`) });
    await page.mouse.click(x, direction > 0 ? box.y + box.height - 12 : box.y + 12);
    await expect(list).toHaveValues([name]);
  }
});
for (const visible of [false, true]) {
  test(`after blur /TI ${visible ? 'stays put for visible rows' : 'scrolls to the selection'} with /V and /I`, async ({ page }, info) => {
    await openForm(page, info, !visible);
    const cases = visible
      ? [['single', 'ArrowDown', 3], ['multi', 'ArrowUp', 2]] as const
      : [['single', 'End', 7], ['multi', 'Home', 0]] as const;
    for (const [name, key, index] of cases) {
      const list = page.locator(`.oo-pdf-form-layer select[data-field-name="${name}"]`);
      if (visible) {
        const point = await rowPoint(page, name, name === 'single' ? 'Dolor' : 'Sit');
        await page.mouse.click(point.x, point.y);
      } else await list.click();
      await expect(list).toBeFocused();
      await page.keyboard.press(key);
      if (name === 'multi') await expect(list).toHaveValues([ENTRIES[index]]);
      else await expect(list).toHaveValue(ENTRIES[index]);
      await page.keyboard.press('Escape');
      await expect(list).not.toBeFocused();
      await expect(list).toHaveClass(/is-drawn/);
    }
    await settled(page);
    const shot = await page.screenshot({ path: info.outputPath('list-after-blur.png'), scale: 'css' });
    // Sample PDFium's dark blue selection at the right of the lettering. A saved widget's
    // object number can differ from its live one. Inspect what is actually on screen.
    const marks = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const result: Record<string, number[]> = {};
      for (const list of document.querySelectorAll<HTMLSelectElement>('.oo-pdf-form-layer select[data-field-name]')) {
        const { x, y, width, height } = list.getBoundingClientRect();
        const column = context.getImageData(Math.round(x + width * 0.8), Math.round(y), 1, Math.round(height)).data;
        const blue: number[] = [];
        for (let i = 0; i < column.length; i += 4) {
          if (column[i] < 60 && column[i + 1] > 20 && column[i + 2] > column[i + 1] + 35) blue.push(i / 4);
        }
        result[list.dataset.fieldName!] = blue;
      }
      return result;
    }, shot.toString('base64'));
    const { bytes } = await clickAndDownload(page, () =>
      page.getByRole('button', { name: 'Save PDF', exact: true }).click(), info.testId);
    const pdf = await parsePdf(bytes);
    for (const [name, , index] of cases) {
      const field = pdf.getForm().getOptionList(name);
      const dict = field.acroField.dict;
      const top = dict.lookupMaybe(PDFName.of('TI'), PDFNumber)?.asNumber() ?? 0;
      const indices = dict.get(PDFName.of('I'));
      expect.soft(field.getSelected(), `${name} /V`).toEqual([ENTRIES[index]]);
      expect.soft(String(indices).replace(/\s/g, ''), `${name} /I`).toBe(`[${index}]`);
      if (visible) expect.soft(top, `${name} /TI unchanged`).toBe(1);
      // At most six complete 12 pt rows fit. Use the actual PDFium baseline to reject clipped rows too.
      expect.soft(top, `${name} /TI`).toBeGreaterThanOrEqual(Math.max(0, index - 5));
      expect.soft(top, `${name} /TI`).toBeLessThanOrEqual(index);
      const pixels = marks[name] || [];
      console.log(`[form-list] ${name} /V = ${field.getSelected()} /I = ${indices} /TI = ${top} mark = ${pixels[0]}..${pixels.at(-1)}`);
      // 12 pt Helvetica at 200% occupies 27.94 px. Require a whole row at the right position.
      expect.soft(pixels.length, `${name} full highlight`).toBeGreaterThanOrEqual(26);
      expect.soft(pixels.length, `${name} one row`).toBeLessThanOrEqual(30);
      expect.soft(Math.abs((pixels[0] ?? -100) - (index - top) * 28), `${name} highlighted row`).toBeLessThanOrEqual(3);
    }
  });
}

// Save starts while PDFium is applying the first click. The keys have changed the value again.
// Hold the first write until Save starts, then release the second separately to check the order.
for (const rows of [[7], [6, 7], [1]]) {
  test(`saving during a list change writes rows ${rows} and highlights the selection in print`, async ({ page }, info) => {
    await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await openForm(page, info);
    await page.evaluate(() => {
      const w = window as any, { kernel, engine } = w.__fernworkPdfDebugRuntime;
      const apply = kernel.execute.bind(kernel), save = engine.export.bind(engine);
      const writes: string[] = w.listWrites = [];
      kernel.execute = async (request: any, ...rest: any[]) => {
        const cmd = request.commands[0];
        if (cmd?.type !== 'form.set-value') return apply(request, ...rest);
        const value = cmd.payload.value;
        writes.push('start ' + value);
        if (writes.length === 1) await new Promise(resolve => { w.releaseList = resolve; });
        else await new Promise(resolve => { w.releaseNext = resolve; });
        const result = await apply(request, ...rest);
        writes.push('written ' + value);
        return result;
      };
      engine.export = (...args: any[]) => { writes.push('export'); return save(...args); };
    });
    const multi = page.locator('.oo-pdf-form-layer select[data-field-name="multi"]');
    const point = await rowPoint(page, 'multi', 'Adipiscing');
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => !!(window as any).releaseList);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    if (rows[0] !== 7) await multi.selectOption(rows.map(i => ENTRIES[i]));
    await expect(multi).toHaveValues(rows.map(i => ENTRIES[i]));
    await page.keyboard.press('Escape');
    const saved = await clickAndDownload(page, async () => {
      await page.keyboard.press('Control+s');
      await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeDisabled();
      await page.evaluate(() => (window as any).releaseList());
      await page.waitForFunction(() => !!(window as any).releaseNext);
      await page.evaluate(() => (window as any).releaseNext());
    }, info.testId);
    writeFileSync(info.outputPath('list.pdf'), saved.bytes);
    const field = (await parsePdf(saved.bytes)).getForm().getOptionList('multi');
    const dict = field.acroField.dict;
    const top = dict.lookupMaybe(PDFName.of('TI'), PDFNumber)?.asNumber() ?? 0;
    const steps = await page.evaluate(() => (window as any).listWrites);
    const indices = dict.get(PDFName.of('I'));
    console.log('[list-save]', JSON.stringify(steps), field.getSelected(), String(indices), top);
    const written = steps.indexOf('written ' + rows.map(i => ENTRIES[i]).join('\n'));
    expect.soft(written).toBeGreaterThan(-1);
    expect.soft(steps.indexOf('export')).toBeGreaterThan(written);
    expect.soft(field.getSelected()).toEqual(rows.map(i => ENTRIES[i]));
    expect.soft(String(indices).replace(/\s+/gu, ' ').trim()).toBe('[ ' + rows.join(' ') + ' ]');
    // At most five complete rows fit. Reject a stripe whose bottom is cut off, too.
    expect.soft(top).toBeGreaterThanOrEqual(rows.at(-1)! - 4);
    expect.soft(top).toBeLessThanOrEqual(rows[0]);
    // Read the dark selection stripe to the right of the lettering on the *printed* page.
    const picture = execFileSync('pdftoppm', ['-r', '144', '-singlefile', '-png', saved.path]);
    writeFileSync(info.outputPath('printed.png'), picture);
    const png = decodePng(picture);
    for (const index of rows) {
      const x = 2 * (LISTS.multi.x + LISTS.multi.w - 15);
      const y = Math.round(2 * (PAGE.height - LISTS.multi.y - LISTS.multi.h + 1 + (index - top + 0.5) * 13.97));
      const offset = (y * png.width + x) * 4;
      expect.soft(png.rgba[offset + 2] - png.rgba[offset], 'highlight for ' + ENTRIES[index]).toBeGreaterThan(50);
    }
  });
}

test('saving an untouched list without an index keeps the original file', async ({ page }, info) => {
  const pdf = await parsePdf(await topIndexPdf());
  const field = pdf.getForm().getOptionList('multi');
  field.acroField.dict.delete(PDFName.of('I'));
  const original = Buffer.from(await pdf.save({ updateFieldAppearances: false }));
  const file = info.outputPath('no-index.pdf');
  writeFileSync(file, original);
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-form-layer select[data-field-name="multi"]')).toHaveValues(['Ipsum']);
  const saved = await clickAndDownload(page, () => page.keyboard.press('Control+s'), info.testId);
  expect(saved.bytes.equals(original)).toBe(true);
});
