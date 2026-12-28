import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, selectAllObjects, openDetails } from './util';

const TEXT = 'PRECISION TEXT';

async function fixture(path: string, pageRotation: number) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.setRotation(degrees(pageRotation));
  sheet.drawText(TEXT, { x: 180, y: 610, size: 20, color: rgb(0.1, 0.2, 0.3) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const drawer = page.locator('.oo-pdf-drawer');
  if ((await drawer.getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await openLayers(page);
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill(TEXT);
  await page.locator('.oo-pdf-layer-row').click();
  await openDetails(page.locator('.oo-pdf-geometry-section'));
}

const revision = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkPdfSession?.revision || 0),
);

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

async function save(page: Page, path: string) {
  const result = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), path);
  validatePdfWithExternalReaders(result.path);
  return result;
}

async function glyphs(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
    standardFontDataUrl: `${resolve('tools/vendor/pdf-runtime/standard_fonts')}/` }).promise;
  try {
    const items = (await (await pdf.getPage(1)).getTextContent()).items
      .filter((item: any) => item.str && Array.isArray(item.transform));
    const matches: any[][] = [];
    for (let start = 0; start < items.length; start += 1) {
      let text = '';
      for (let end = start; end < items.length; end += 1) {
        text += items[end].str.replace(/\s+/gu, '');
        if (!TEXT.replace(/\s+/gu, '').startsWith(text)) break;
        if (text === TEXT.replace(/\s+/gu, '')) { matches.push(items.slice(start, end + 1)); break; }
      }
    }
    expect(matches).toHaveLength(1);
    return matches[0].map(item => ({
      matrix: (item.transform as number[]).map(Number),
      text: item.str as string,
      fontSize: Math.hypot(Number(item.transform[0]), Number(item.transform[1])),
    }));
  } finally { await pdf.destroy(); }
}

// Two values rounded to the 0.01 pt the geometry fields show (plus float noise).
const DISPLAY_ROUNDING = 0.0101;

const extents = (w: number, h: number, angle: number) => {
  const cos = Math.cos(angle); const sin = Math.sin(angle);
  const points = [[0, 0], [cos * w, sin * w], [-sin * h, cos * h],
    [cos * w - sin * h, sin * w + cos * h]];
  return { minX: Math.min(...points.map(point => point[0])), minY: Math.min(...points.map(point => point[1])) };
};

async function geometry(page: Page) {
  const group = page.getByRole('group', { name: 'Position and size' });
  const number = async (name: string) => Number(await group.getByLabel(name, { exact: true }).inputValue());
  const angle = Number((await group.getByLabel('Selection angle').textContent())?.match(/[-\d.]+/)?.[0] || 0);
  return { group, x: await number('X'), y: await number('Y'), w: await number('Width'), h: await number('Height'),
    angle: angle * Math.PI / 180 };
}

async function resizeWidth(page: Page, amount: number) {
  const before = await geometry(page);
  const wanted = before.w + amount;
  const oldExtents = extents(before.w, before.h, before.angle);
  const nextExtents = extents(wanted, before.h, before.angle);
  const beforeRevision = await revision(page);
  const width = before.group.getByLabel('Width', { exact: true });
  await width.fill(String(wanted));
  await width.press('Enter');
  await committed(page, beforeRevision);
  const after = await geometry(page);
  expect(after.w).toBeCloseTo(wanted, 2);
  expect(after.h).toBeCloseTo(before.h, 2);
  // X and Y are shown rounded to 0.01 pt, before and after: the expected origin is computed from one rounded value
  // and compared with another, so each may be up to 0.005 pt off, 0.01 pt together (toBeCloseTo(…, 2) allows 0.005).
  expect(Math.abs(after.x - (before.x - oldExtents.minX + nextExtents.minX)), 'X keeps the local origin')
    .toBeLessThanOrEqual(DISPLAY_ROUNDING);
  expect(Math.abs(after.y - (before.y - oldExtents.minY + nextExtents.minY)), 'Y keeps the local origin')
    .toBeLessThanOrEqual(DISPLAY_ROUNDING);
  return after;
}

for (const { objectRotation, pageRotation } of [
  { objectRotation: 30, pageRotation: 0 },
  { objectRotation: 45, pageRotation: 90 },
  { objectRotation: 135, pageRotation: 270 },
]) {
  test(`rotated ${objectRotation} degree frame keeps its local origin through cold reopen on page ${pageRotation}`, objectRotation === 45 && pageRotation === 90 ? { tag: '@critical' } : {}, async ({ browser, page }, info) => {
    const source = info.outputPath(`source-${objectRotation}-${pageRotation}.pdf`);
    await fixture(source, pageRotation);
    await open(page, source);
    const controls = await geometry(page);
    const rotateBefore = await revision(page);
    await controls.group.getByLabel('Angle (°)', { exact: true }).fill(String(objectRotation));
    await controls.group.getByLabel('Angle (°)', { exact: true }).press('Enter');
    await committed(page, rotateBefore);
    const rotated = await save(page, `rotated-${objectRotation}-${pageRotation}`);
    const originalGlyphs = await glyphs(rotated.bytes);
    const firstGeometry = await resizeWidth(page, 31);
    const first = await save(page, `first-resize-${objectRotation}-${pageRotation}`);
    const firstGlyphs = await glyphs(first.bytes);
    expect(firstGlyphs.map(glyph => glyph.text).join('').replace(/\s+/gu, '')).toBe(TEXT.replace(/\s+/gu, ''));
    for (const glyph of firstGlyphs) {
      expect(glyph.fontSize).toBeCloseTo(originalGlyphs[0].fontSize, 4);
      for (let component = 0; component < 4; component += 1) {
        expect(glyph.matrix[component]).toBeCloseTo(originalGlyphs[0].matrix[component], 4);
      }
    }

    const cold = await browser.newPage();
    try {
      await open(cold, first.path);
      const reopened = await geometry(cold);
      for (const key of ['x', 'y', 'w', 'h'] as const) expect(reopened[key]).toBeCloseTo(firstGeometry[key], 2);
      await resizeWidth(cold, 19);
      const second = await save(cold, `second-resize-${objectRotation}-${pageRotation}`);
      const secondGlyphs = await glyphs(second.bytes);
      expect(secondGlyphs).toHaveLength(firstGlyphs.length);
      secondGlyphs.forEach((glyph, index) => {
        expect(glyph.text).toBe(firstGlyphs[index].text);
        expect(glyph.fontSize).toBeCloseTo(firstGlyphs[index].fontSize, 4);
        glyph.matrix.forEach((value, component) => expect(value).toBeCloseTo(firstGlyphs[index].matrix[component], 4));
      });
    } finally { await cold.close(); }
  });
}
