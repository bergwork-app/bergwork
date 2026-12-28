import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openDetails, openPdfTools, uploadFontThroughPicker, uploadPdf, openLayers, selectAllObjects, rotatePage } from './util';

const content = 'FIRST LINE\nSECOND LINE';
const fontPath = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}
async function size(page: Page, label: 'Width' | 'Height', value: number) {
  const details = page.locator('.oo-pdf-layer-details');
  const section = details.locator('.oo-pdf-geometry-section');
  await openDetails(section);
  const input = section.getByRole('group', { name: 'Position and size' }).getByLabel(label, { exact: true });
  const before = await revision(page);
  await input.fill(String(value));
  await input.press('Enter');
  await committed(page, before);
}
async function exported(page: Page, path: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  const prefix = path.replace(/\.pdf$/u, '');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  const provenance = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, content], { encoding: 'utf8' }));
  expect(provenance.matches).toHaveLength(1);
  const exactHash = createHash('sha256').update(readFileSync(fontPath)).digest('hex');
  for (const child of provenance.matches[0].children.filter((child: any) => child.text.trim())) {
    expect(child.fontHash).toBe(exactHash);
    expect(child.fontSize).toBeCloseTo(18, 4);
  }
  return {
    raster: createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex'),
    glyphs: provenance.matches[0].children.filter((child: any) => child.text.trim())
      .map((child: any) => ({ text: child.text, matrix: child.matrix })),
  };
}

function expectSameGlyphPlacement(actual: Awaited<ReturnType<typeof exported>>,
  expected: Awaited<ReturnType<typeof exported>>) {
  expect(actual.glyphs).toHaveLength(expected.glyphs.length);
  actual.glyphs.forEach((glyph: any, index: number) => {
    expect(glyph.text).toBe(expected.glyphs[index].text);
    glyph.matrix.forEach((coordinate: number, axis: number) =>
      expect(coordinate, `Glyph ${index} transform coordinate ${axis} must not change when clipping`)
        .toBeCloseTo(expected.glyphs[index].matrix[axis], 4));
  });
}

async function paintedOverflowTarget(textbox: Locator) {
  const polygon = textbox.locator('.oo-pdf-text-overflow-hit-surface polygon');
  await expect(polygon).toHaveCount(1);
  const target = await textbox.evaluate(frameNode => {
    const node = frameNode.querySelector('.oo-pdf-text-overflow-hit-surface polygon') as SVGPolygonElement | null;
    if (!node) return null;
    const frame = (frameNode as HTMLElement).getBoundingClientRect();
    const points = node.points;
    const matrix = node.getScreenCTM();
    if (!matrix || points.numberOfItems !== 4) return null;
    const corners = Array.from({ length: 4 }, (_, index) => {
      const point = points.getItem(index);
      return new DOMPoint(point.x, point.y).matrixTransform(matrix);
    });
    const center = corners.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    const candidates = [center, ...corners.map(point => ({
      x: center.x * 0.75 + point.x * 0.25,
      y: center.y * 0.75 + point.y * 0.25,
    }))];
    for (const point of candidates) {
      const outside = point.x < frame.left || point.x > frame.right || point.y < frame.top || point.y > frame.bottom;
      const stack = document.elementsFromPoint(point.x, point.y);
      if (outside && stack[0] === node && stack.some(element => element.matches('.oo-pdf-native-object.type-path, .oo-pdf-native-object.type-path *'))) {
        return { x: point.x, y: point.y };
      }
    }
    return null;
  });
  expect(target, 'a painted overflow point must overlap a different native Path and own the top hit').not.toBeNull();
  return target!;
}

async function touchPaintedOverflow(page: Page, textbox: Locator) {
  const target = await paintedOverflowTarget(textbox);
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: target.x, y: target.y, id: 41 }],
    });
    await new Promise(resolve => setTimeout(resolve, 18));
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach();
  }
  await expect(textbox).toHaveClass(/is-selected/);
}

test('rich frame Clip changes exported pixels but preserves hidden text, font size and fresh-resize recovery', async ({ page }, info) => {
  test.setTimeout(180_000);
  const sourcePath = info.outputPath('overflow-source.pdf');
  const pdf = await PDFDocument.create();
  const sourcePage = pdf.addPage([612, 792]);
  sourcePage.drawRectangle({ x: 40, y: 560, width: 300, height: 130, color: rgb(0.92, 0.92, 0.92) });
  sourcePage.drawText('FIRST LINE', {
    x: 72, y: 640, size: 18, font: await pdf.embedFont(StandardFonts.Helvetica),
  });
  writeFileSync(sourcePath, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, sourcePath);
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="FIRST LINE"]').click();
  await openLayers(page);
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await uploadFontThroughPicker(row, fontPath);
  let before = await revision(page);
  await size(page, 'Width', 240);
  await size(page, 'Height', 60);
  before = await revision(page);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).fill(content);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Enter');
  await committed(page, before);
  const visible = await exported(page, info.outputPath('visible.pdf'));
  await size(page, 'Height', 22);
  const smallVisiblePath = info.outputPath('small-visible.pdf');
  const smallVisible = await exported(page, smallVisiblePath);
  expect(smallVisible.raster).toBe(visible.raster);
  expectSameGlyphPlacement(smallVisible, visible);
  // The frame by its current text: with textSource=pdfium the line keeps its key through the frame (one object, one
  // key), so its source text stays the line's original "FIRST LINE"; reopened cold (below) the frame is the source.
  const selectedText = page.locator('.oo-pdf-textbox[data-current-text*="SECOND LINE"]');
  await expect(selectedText).toHaveAttribute('data-current-text', content);
  for (const rotation of [0, 90, 180, 270]) {
    if (rotation) {
      before = await revision(page);
      await rotatePage(page, 'right');
      await committed(page, before);
    }
    const logicalBefore = await selectedText.boundingBox();
    const pageBefore = await page.locator('.oo-pdf-page-surface').boundingBox();
    const revisionBeforeHit = await revision(page);
    expect(logicalBefore).not.toBeNull();
    expect(pageBefore).not.toBeNull();
    const relativeBefore = {
      x: logicalBefore!.x - pageBefore!.x, y: logicalBefore!.y - pageBefore!.y,
      width: logicalBefore!.width, height: logicalBefore!.height,
    };
    await page.keyboard.press('Escape');
    await touchPaintedOverflow(page, selectedText);
    const logicalAfter = await selectedText.boundingBox();
    const pageAfter = await page.locator('.oo-pdf-page-surface').boundingBox();
    expect(logicalAfter).not.toBeNull();
    expect(pageAfter).not.toBeNull();
    expect(await revision(page)).toBe(revisionBeforeHit);
    expect({
      x: logicalAfter!.x - pageAfter!.x, y: logicalAfter!.y - pageAfter!.y,
      width: logicalAfter!.width, height: logicalAfter!.height,
    }).toEqual(relativeBefore);
    if (rotation === 0) {
      // A double click edits a rich frame on the page like any text.
      if (await page.locator('.oo-pdf-inspector').isVisible()) {
        await page.locator('.oo-pdf-inspector').getByRole('button', { name: 'Close layers', exact: true }).first().click();
        await expect(page.locator('.oo-pdf-inspector')).toBeHidden();
      }
      const doubleClickTarget = await paintedOverflowTarget(selectedText);
      await page.mouse.dblclick(doubleClickTarget.x, doubleClickTarget.y);
      await expect(selectedText.locator('textarea')).toHaveValue(content);
      await page.keyboard.press('Escape');
    }
  }
  before = await revision(page);
  await rotatePage(page, 'right');
  await committed(page, before);
  await expect(selectedText).not.toHaveClass(/is-selected/);
  const revisionBeforeFinalReselect = await revision(page);
  await touchPaintedOverflow(page, selectedText);
  expect(await revision(page)).toBe(revisionBeforeFinalReselect);
  await openLayers(page, 'Properties');
  await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(content);
  before = await revision(page);
  await page.getByRole('combobox', { name: 'Overflow', exact: true }).click();
  await page.getByRole('listbox', { name: 'Overflow' }).getByRole('option', { name: 'Clip frame (keep text)', exact: true }).click();
  await committed(page, before);
  await expect(selectedText.locator('.oo-pdf-text-overflow-hit-surface')).toHaveCount(0);
  const clippedPath = info.outputPath('clipped.pdf');
  const clipped = await exported(page, clippedPath);
  expect(clipped.raster).not.toBe(visible.raster);
  expectSameGlyphPlacement(clipped, visible);
  await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(content);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await committed(page, before);
  await expect(page.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'visible');
  expect((await exported(page, info.outputPath('clip-undone.pdf'))).raster).toBe(visible.raster);
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await committed(page, before);
  await expect(page.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'clip');
  expect((await exported(page, info.outputPath('clip-redone.pdf'))).raster).toBe(clipped.raster);

  const freshContext = await page.context().browser()!.newContext({
    baseURL: test.info().project.use.baseURL, acceptDownloads: true,
  });
  try {
    const coldVisible = await freshContext.newPage();
    await coldVisible.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      // A cold open must never show PDF.js rows of the overflowing line as
      // separate editable text beside the validated frame that owns them,
      // not even while the page index is still settling.
      const owner = window as any;
      owner.__fwOwnedLineRows = [];
      new MutationObserver(() => {
        const rows = [...document.querySelectorAll('.oo-pdf-textbox')]
          .filter(node => (node.getAttribute('data-source-text') || '').includes('SECOND LINE'))
          .map(node => node.getAttribute('data-source-id') || '');
        if (rows.length > owner.__fwOwnedLineRows.length) owner.__fwOwnedLineRows = rows;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-source-text'] });
    });
    await openPdfTools(coldVisible, 'document');
    await uploadPdf(coldVisible, smallVisiblePath);
    await selectAllObjects(coldVisible);
    const coldVisibleText = coldVisible.locator('.oo-pdf-textbox[data-source-text*="SECOND LINE"]');
    await expect(coldVisibleText).toHaveAttribute('data-source-text', content);
    const coldLogicalBefore = await coldVisibleText.boundingBox();
    await touchPaintedOverflow(coldVisible, coldVisibleText);
    expect(await coldVisibleText.boundingBox()).toEqual(coldLogicalBefore);
    expect(await coldVisible.evaluate(() => (window as any).__fwOwnedLineRows)).toHaveLength(1);
    await coldVisible.close();

    const fresh = await freshContext.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, clippedPath);
    await openLayers(fresh);
    const coldRows = fresh.locator('.oo-pdf-layer-row');
    await expect(coldRows).toHaveCount(2);
    const coldTextRow = coldRows.filter({ hasText: 'FIRST LINE' });
    await expect(coldTextRow).toHaveCount(1);
    await expect(coldRows.filter({ hasText: /Path|Shape|Line/u })).toHaveCount(1);
    await coldTextRow.click();
    await openLayers(fresh, 'Properties');
    await expect(fresh.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(content);
    await expect(fresh.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'clip');
    await size(fresh, 'Height', 60);
    const expanded = await exported(fresh, info.outputPath('expanded.pdf'));
    expectSameGlyphPlacement(expanded, visible);
    expect(expanded.raster).toBe(visible.raster);
    before = await revision(fresh);
    await fresh.getByRole('button', { name: 'Undo', exact: true }).click();
    await committed(fresh, before);
    expect((await exported(fresh, info.outputPath('expanded-undone.pdf'))).raster).toBe(clipped.raster);
  } finally { await freshContext.close(); }
});
