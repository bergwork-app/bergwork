import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';
import { waitIdle } from './support/editor';

// A plain line of another program came back as an arrow once it was moved, in the saved file too: its /LE was never
// read, and a line without our own FWArrowTip entries counted as an arrow. What the file says about its ends stays.
const LOOK = 'q 0.9 0.1 0.1 RG 5 w 6 6 m 94 64 l S Q';
// Every ending of the PDF standard once at the start and once at the end; Fernwork offers four of them.
const NAMES = ['None', 'Square', 'Circle', 'Diamond', 'OpenArrow', 'ClosedArrow', 'Butt', 'ROpenArrow', 'RClosedArrow', 'Slash'];
// How far each of them is painted beyond the end of the line, in line widths (model/arrow-tips.js).
const REACH: Record<string, number> = { Square: 5, Circle: 3, Diamond: 4, OpenArrow: 5.5, ClosedArrow: 5.5, Butt: 3, ROpenArrow: 9, RClosedArrow: 10, Slash: 9 };
const ENDS: Record<string, string[] | null> = { 'no /LE': null, 'None None': ['None', 'None'],
  ...Object.fromEntries(NAMES.map((name, index) => [name, NAMES[(index + 1) % NAMES.length]]).map(pair => [pair.join(' '), pair])) };

async function fixture(file: string, ends: string[] | null) {
  const document = await PDFDocument.create(), sheet = document.addPage([420, 300]), { context } = document;
  const appearance = context.register(context.flateStream(LOOK, { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 100, 70], Resources: {} }));
  sheet.node.set(PDFName.of('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: 'Line', Rect: [40, 170, 140, 240], F: 4,
    NM: PDFString.of('fremd-0'), L: [46, 176, 134, 234], C: [0.9, 0.1, 0.1], IC: [0.6, 0.9, 0.6], BS: { W: 5 }, AP: { N: appearance }, ...(ends ? { LE: ends } : {}) } as any))]));
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}
async function savedLine(page: Page, name: string) {
  const { path } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const document = await PDFDocument.load(readFileSync(path));
  const annots = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const line = annots.asArray().map((_, index) => annots.lookup(index, PDFDict)).find(dict => String(dict.get(PDFName.of('Subtype'))) === '/Line')!;
  const ends = line.lookup(PDFName.of('LE'));
  return { ends: ends instanceof PDFArray ? ends.asArray().map(value => String(value).slice(1)) : null,
    from: line.lookup(PDFName.of('L'), PDFArray).asArray().map(Number),
    frame: line.lookup(PDFName.of('Rect'), PDFArray).asArray().map(Number),
    // The fill of the ends, and their size, which follows the line's width.
    fill: line.lookup(PDFName.of('IC'), PDFArray).asArray().map(value => Math.round(Number(value) * 10) / 10),
    width: Number(line.lookup(PDFName.of('BS'), PDFDict).get(PDFName.of('W'))) };
}

for (const [name, ends] of Object.entries(ENDS)) for (const change of ['moved', 'one end dragged']) {
  test(`a foreign line (${name}), ${change}: the saved file keeps its ends`, async ({ page }, info) => {
    const file = info.outputPath('linie.pdf');
    await fixture(file, ends);
    await page.addInitScript(() => {
      localStorage.setItem('oo-pdf-snap', 'off');
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await selectAllObjects(page);
    // Over the network the shapes of a file come a moment after it is open; a press before that takes nothing.
    await expect(page.locator('.oo-pdf-object.type-arrow')).toHaveCount(1, { timeout: 30_000 });
    const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = surface.width / 420;
    let start = { x: surface.x + 90 * zoom, y: surface.y + 95 * zoom };
    if (change !== 'moved') {
      await page.mouse.dblclick(start.x, start.y);
      const box = (await page.locator('.oo-pdf-object.type-arrow.is-selected .oo-pdf-arrow-endpoint[aria-label="Move arrow end"]').boundingBox())!;
      start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 90, start.y + 60, { steps: 6 });
    await page.mouse.up();
    await waitIdle(page);
    await page.screenshot({ path: info.outputPath('danach.png') });
    if (change !== 'moved') await expect(page.locator('.oo-pdf-inspector').getByLabel('Stroke width', { exact: true }), 'the width in the file').toHaveValue('5');
    const saved = await savedLine(page, `linie-${name}-${change}`.replace(/[^a-z]+/giu, '-'));
    expect(Math.abs(saved.from[2] - 134), 'the change is in the saved file').toBeGreaterThan(20);
    expect(saved.ends ?? ['None', 'None'], 'the ends of the line').toEqual(ends ?? ['None', 'None']);
    // A frame drawn for a thinner line cut the ends off; every entry was right (seen in the pictures of 2026-12-23).
    if (change !== 'moved') {
      const [x1, y1, x2, y2] = saved.from, [left, bottom, right, top] = saved.frame;
      const room = Math.min(Math.min(x1, x2) - left, right - Math.max(x1, x2), Math.min(y1, y2) - bottom, top - Math.max(y1, y2));
      expect(room, 'room for the ends inside the frame').toBeGreaterThanOrEqual(5 * Math.max(0, ...(ends ?? []).map(end => REACH[end] ?? 0)));
    }
    expect([saved.fill, saved.width], 'their fill and size').toEqual([[0.6, 0.9, 0.6], 5]);
  });
}
