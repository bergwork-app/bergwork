import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openLayers, openPdfTools, selectAllObjects, uploadPdf } from './util';

// A press on a resize handle of a text line (TextItem) selects the line like every other press: with its keys and
// its frame's rectangle, so Properties, the mini toolbar and Delete see the line's values
// (textitem-resize-selection-without-frame). Before, the handle press selected `{ type, sourceId, pageId }` only and the
// shell found neither the line nor its edit for that entry.

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function pdfText(file: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: path.resolve('tools/vendor/pdf-runtime/standard_fonts').replaceAll('\\', '/') + '/',
  }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    return content.items.map((item: any) => String(item.str || '')).join(' ').replace(/\s+/g, ' ').trim();
  } finally { await pdf.destroy(); }
}

async function propertiesView(page: Page) {
  const panel = page.locator('.oo-pdf-inspector');
  const geometry = panel.getByRole('group', { name: 'Position and size' });
  const value = async (label: string) => {
    const input = geometry.getByLabel(label, { exact: true });
    return await input.count() ? await input.first().inputValue() : null;
  };
  const active = panel.locator('.oo-pdf-layer-item.is-active').first();
  const toolbar = page.locator('.oo-pdf-mini-toolbar:visible');
  const toolbars = await toolbar.count();
  return {
    active: await active.count() ? (await active.innerText()).replace(/\s+/g, ' ').trim().slice(0, 400) : null,
    x: await value('X'), y: await value('Y'), w: await value('W'), h: await value('H'),
    toolbar: toolbars,
    toolbarText: toolbars ? (await toolbar.first().innerText()).replace(/\s+/g, ' ').trim() : '',
  };
}

test('a press on a text line\'s resize handle keeps Properties, the mini toolbar and Delete on the line',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const file = testInfo.outputPath('handle-press.pdf');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([612, 792]);
    sheet.drawText('HANDLE PRESS LINE', { x: 120, y: 600, size: 22, font });
    sheet.drawText('UNTOUCHED NEIGHBOUR', { x: 120, y: 420, size: 14, font });
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);

    const line = page.locator('.oo-pdf-textbox[data-source-text="HANDLE PRESS LINE"]');
    await expect(line).toBeVisible({ timeout: 30_000 });
    // Properties first: the press on the line then puts the keyboard focus on the page, where Delete acts.
    await openLayers(page, 'Properties');
    const box = (await line.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
    await expect(line).toHaveClass(/is-selected/);
    await expect(page.locator('.oo-pdf-inspector').getByRole('group', { name: 'Position and size' })
      .getByLabel('X', { exact: true }).first()).toBeVisible();
    // Properties takes the selection after two frames (afterSelectionOutlinePaint).
    await page.waitForTimeout(300);
    const clicked = await propertiesView(page);
    await page.screenshot({ path: testInfo.outputPath('handle-press-1-clicked.png'), scale: 'css' });

    const handle = line.locator('.oo-pdf-resize.se');
    await expect(handle).toBeVisible();
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(line).toHaveClass(/is-selected/);
    const pressed = await propertiesView(page);
    await page.screenshot({ path: testInfo.outputPath('handle-press-2-pressed.png'), scale: 'css' });
    writeFileSync(testInfo.outputPath('handle-press-views.json'), JSON.stringify({ clicked, pressed }, null, 2));

    expect(clicked.x, 'Properties shows the clicked line\'s position').not.toBeNull();
    expect(pressed, 'a handle press shows what a click on the line shows').toEqual(clicked);

    const before = await revision(page);
    await page.keyboard.press('Delete');
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
    await expect(line).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('.oo-pdf-textbox[data-source-text="UNTOUCHED NEIGHBOUR"]')).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const exported = testInfo.outputPath('handle-press-deleted.pdf');
    await (await download).saveAs(exported);
    const text = await pdfText(exported);
    expect(text, 'Delete after a handle press removes the line').not.toContain('HANDLE PRESS LINE');
    expect(text, 'Delete after a handle press keeps the neighbour').toContain('UNTOUCHED NEIGHBOUR');
  });
