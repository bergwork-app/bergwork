// A stamp and a callout read upright on a page with /Rotate, in the editor, in the file and in print. They were drawn as if the page stood
// upright: sideways at 90 and 270 degrees, upside down at 180 (code review 2026-12-26).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, degrees } from 'pdf-lib';
import { decodePng, type DecodedPng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';

test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1280, height: 860 } });
test.setTimeout(150_000);

/** The ink of a page picture: its box, and 24 x 24 shares of ink in it, so pictures of the same drawing can be compared. */
function ink(png: DecodedPng) {
  const xs: number[] = [], ys: number[] = [];
  const marked = (x: number, y: number) => { const at = (y * png.width + x) * 4; return png.rgba[at] + png.rgba[at + 1] + png.rgba[at + 2] < 600; };
  for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) if (marked(x, y)) { xs.push(x); ys.push(y); }
  expect(xs.length, 'something is drawn').toBeGreaterThan(50);
  const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1], shares = new Array(24 * 24).fill(0);
  for (let k = 0; k < xs.length; k += 1) shares[Math.min(23, Math.floor((ys[k] - top) / (bottom - top) * 24)) * 24 + Math.min(23, Math.floor((xs[k] - left) / (right - left) * 24))] += 1 / xs.length;
  return { width: right - left, height: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2, shares };
}
const apart = (a: ReturnType<typeof ink>, b: ReturnType<typeof ink>) => a.shares.reduce((sum, share, index) => sum + Math.abs(share - b.shares[index]), 0) / 2;

const save = async (page: Page, path: string, name: string) => writeFileSync(path, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes);
const printed = (path: string) => ink(decodePng(execFileSync('pdftoppm', ['-r', '144', '-png', path], { maxBuffer: 1 << 28 })));

async function blank(page: Page, turn: number, path: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 600]).setRotation(degrees(turn));
  writeFileSync(path, await pdf.save());
  await openPdf(page, path);
  await selectPdfTool(page, 'Select'); // a tool still on from the document before would be switched off by its button
  await waitIdle(page);
}
const spot = async (page: Page, x: number, y: number) => {
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return [sheet.x + sheet.width * x, sheet.y + sheet.height * y] as const;
};
function same(turned: ReturnType<typeof ink>, upright: ReturnType<typeof ink>, at: string) {
  expect(Math.abs(turned.width - upright.width), `${at}: ${turned.width} px wide, upright ${upright.width}`).toBeLessThanOrEqual(4);
  expect(Math.abs(turned.height - upright.height), `${at}: ${turned.height} px high, upright ${upright.height}`).toBeLessThanOrEqual(4);
  expect(Math.hypot(turned.x - upright.x, turned.y - upright.y), `${at}: at the same place`).toBeLessThanOrEqual(6);
  expect(apart(turned, upright), `${at}: the same picture`).toBeLessThan(0.12);
}

test('Stamp: a page turned by 90, 180 and 270 degrees shows it as an upright page does', async ({ page }, info) => {
  const recorder = await recordToasts(page), prints: ReturnType<typeof ink>[] = [];
  await gotoEditor(page);
  for (const turn of [0, 90, 180, 270]) {
    const path = info.outputPath(`${turn}.pdf`);
    await blank(page, turn, path);
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Stamp', exact: true }).click();
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    await page.locator('.oo-pdf-measure-layer').first().click({ position: { x: sheet.width * 0.5, y: sheet.height * 0.4 } });
    await expect(page.locator('.oo-pdf-measure-item.is-stamp')).toHaveCount(1, { timeout: 30_000 });
    await waitIdle(page);
    await save(page, path, `stamp-${turn}`);
    prints.push(printed(path));
    same(prints.at(-1)!, prints[0], `Stamp at ${turn} degrees`);
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('Signature: a page turned by 90, 180 and 270 degrees shows it as an upright page does, also with another name', async ({ page }, info) => {
  const recorder = await recordToasts(page), prints: Record<string, ReturnType<typeof ink>[]> = { placed: [], renamed: [] };
  await gotoEditor(page);
  for (const turn of [0, 90, 180, 270]) {
    const path = info.outputPath(`${turn}.pdf`), signature = page.locator('.oo-pdf-object.type-signature').first();
    await blank(page, turn, path);
    await selectPdfTool(page, 'Visual signature');
    await page.getByLabel('Visual signature options').getByLabel('Text').fill('A. Muster');
    await page.mouse.click(...await spot(page, 0.3, 0.4));
    await expect(signature).toBeVisible();
    await waitIdle(page);
    const keep = async (step: string) => { await save(page, path, `signature-${turn}-${step}`); prints[step].push(printed(path)); same(prints[step].at(-1)!, prints[step][0], `Signature ${step} at ${turn} degrees`); };
    await keep('placed');
    const at = (await signature.boundingBox())!;
    await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
    await page.locator('.oo-pdf-inspector').getByRole('textbox', { name: 'Text', exact: true }).fill('B. Beispiel');
    await page.keyboard.press('Tab');
    await waitIdle(page);
    await keep('renamed');
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

/** Where the callout lies in the file: its rectangle and its leader line, tip first. */
async function lies(path: string) {
  const pdf = await PDFDocument.load(readFileSync(path)), page = pdf.getPage(0);
  const callout = page.node.Annots()!.asArray().map(ref => pdf.context.lookup(ref, PDFDict)).find(item => String(item.get(PDFName.of('IT'))) === '/FreeTextCallout')!;
  const numbers = (key: string) => callout.lookup(PDFName.of(key), PDFArray).asArray().map(value => Math.round(Number(String(value))));
  return { rect: numbers('Rect'), line: numbers('CL') };
}
async function rewrite(page: Page, lines: string[]) {
  await selectPdfTool(page, 'Select');
  const box = page.locator('.oo-pdf-sheet .oo-pdf-object.type-text').first(), at = (await box.boundingBox())!;
  await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1, { timeout: 15_000 });
  await page.keyboard.press('Control+a');
  for (const [index, line] of lines.entries()) { if (index) await page.keyboard.press('Enter'); await page.keyboard.type(line); }
  await page.keyboard.press('Control+Enter');
  await waitIdle(page);
}

// Set, written anew, saved, opened again, written anew once more: each step prints as on an upright page, and tip, knee and box keep their place.
for (const turn of [90, 180, 270]) test(`Callout: at ${turn} degrees it reads upright, also after its text was changed twice with a save between`, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  const steps = async (degree: number) => {
    const name = (step: string) => info.outputPath(`${degree}-${step}.pdf`), shown: Record<string, ReturnType<typeof ink>> = {}, places: Awaited<ReturnType<typeof lies>>[] = [];
    const keep = async (step: string) => { await save(page, name(step), `callout-${degree}-${step}`); shown[step] = printed(name(step)); places.push(await lies(name(step))); };
    await blank(page, degree, name('blank'));
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Callout' }).click();
    await page.mouse.click(...await spot(page, 0.3, 0.6));
    await page.mouse.click(...await spot(page, 0.5, 0.35));
    const dialog = page.getByRole('dialog', { name: 'Callout text' });
    await dialog.getByRole('textbox').fill('Door 90 cm\nto the hall');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await waitIdle(page);
    await keep('set');
    await rewrite(page, ['Door 80 cm', 'to the attic']);
    await keep('changed');
    await openPdf(page, name('changed'));
    await waitIdle(page);
    await rewrite(page, ['Gate 70 cm', 'to the yard']);
    await keep('changed-again');
    return { shown, places };
  };
  const upright = await steps(0), turned = await steps(turn);
  for (const step of Object.keys(upright.shown)) same(turned.shown[step], upright.shown[step], `Callout at ${turn} degrees, ${step}`);
  for (const [index, place] of turned.places.entries()) {
    for (const key of ['rect', 'line'] as const) for (const [n, value] of place[key].entries()) {
      expect(Math.abs(value - turned.places[0][key][n]), `step ${index}: ${key} ${place[key]}, first ${turned.places[0][key]}`).toBeLessThanOrEqual(1);
    }
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
