// The outline switch controls the viewer's marks and a link's own border. A missing /C
// must never acquire PDFium's default blue, even after warming a page for a thumbnail.
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDict, PDFDocument, PDFName, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, closeToolsDrawer, openPagesPanel, openPdfTools, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1200, height: 900 } });

async function fixture() {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 420]);
  const index = doc.addPage([420, 612]);
  index.setRotation(degrees(90));
  const link = (y: number, title: string, entries: Record<string, unknown>) => {
    sheet.drawText(title, { x: 80, y: y + 10, size: 14 });
    sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [70, y, 260, y + 30], Dest: [index.ref, 'Fit'], ...entries } as any)));
  };
  link(340, 'Chapter one', { Border: [0, 0, 1], C: [1, 0, 0] });
  link(280, 'Chapter two', { BS: { W: 3, S: 'S' }, C: [1, 0, 0], F: 4, AP: {}, IC: [], MK: {} });
  link(220, 'No colour', { Border: [0, 0, 1] });
  link(160, 'No border entry', {});
  const appearance = doc.context.register(doc.context.flateStream('0 0.7 0 rg 0 0 190 30 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 190, 30],
  }));
  link(100, '', { Border: [0, 0, 1], C: [1, 0, 0], AP: { N: appearance } });
  sheet.drawRectangle({ x: 340, y: 280, width: 180, height: 30, borderWidth: 3, borderColor: rgb(1, 0, 0) });
  sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [340, 340, 520, 370],
    C: [1, 0, 0], BS: { W: 3 }, F: 4 })));
  for (let i = 0; i < 600; i++) {
    const x = 10 + (i % 20) * 20, y = 10 + Math.floor(i / 20) * 20;
    index.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [x, y, x + 14, y + 10], Border: [0, 0, 1], C: [1, 0, 0], Dest: [sheet.ref, 'Fit'] })));
  }
  return doc.save({ useObjectStreams: false });
}

// Compare the entire dictionary, allowing indirect object numbers to change on save.
async function links(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().flatMap(sheet => sheet.node.Annots()!.asArray().map(ref => pdf.context.lookup(ref, PDFDict))
    .filter(dict => String(dict.get(PDFName.of('Subtype'))) === '/Link')
    .map(dict => dict.entries().map(([key, value]) => [String(key), String(value).replace(/\d+ 0 R/g, 'ref')]).sort()));
}

function colours(bytes: Buffer) {
  const { width, height, rgba } = decodePng(bytes);
  const hits = { border: 0, style: 0, blue: 0, violet: 0, appearance: 0, square: 0, content: 0 };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4, r = rgba[at], g = rgba[at + 1], b = rgba[at + 2];
    const up = 420 - y / height * 420;
    if (r - b > 45 && r - g > 45) {
      if (x < width / 2) hits[up > 325 ? 'border' : 'style']++;
      else hits[up > 325 ? 'square' : 'content']++;
    }
    if (b - r > 50 && b - g > 50) hits[r - g > 20 ? 'violet' : 'blue']++;
    if (g - r > 60) hits.appearance++;
  }
  return hits;
}

test('link borders follow the view switch, links still work and saving preserves their dictionaries', async ({ page }, info) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  const file = info.outputPath('links.pdf'), bytes = await fixture();
  writeFileSync(file, bytes);
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  const first = page.locator('.oo-pdf-sheet[data-page-index="0"]');
  const surface = first.locator('.oo-pdf-page-surface');
  const link = first.locator('.oo-pdf-link.is-internal').first();
  const pictures = async (label: string) => {
    const png = await surface.screenshot();
    writeFileSync(info.outputPath(label + '.png'), png);
    await info.attach(label, { body: png, contentType: 'image/png' });
    return colours(png);
  };
  await expect(link).toHaveCSS('box-shadow', 'none');
  const off = await pictures('off');
  expect.soft(off).toMatchObject({ border: 0, style: 0, blue: 0, violet: 0 });
  for (const key of ['appearance', 'square', 'content'] as const) expect.soft(off[key]).toBeGreaterThan(50);
  for (const visible of [false, true]) {
    if (visible) {
      await page.getByRole('button', { name: 'Show link outlines' }).click();
      await expect.poll(async () => colours(await surface.screenshot()).border).toBeGreaterThan(20);
      const on = await pictures('on');
      expect.soft(on.style).toBeGreaterThan(50);
      expect.soft(on.violet).toBeGreaterThan(50);
      expect.soft(on.blue).toBe(0);
      expect.soft(on.square).toBe(off.square);
      expect.soft(on.content).toBe(off.content);
      expect.soft(on.appearance).toBeGreaterThan(50);
    }
    await link.click();
    await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '/' }).first()).toContainText('2 / 2');
    await first.scrollIntoViewIfNeeded();
    await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '/' }).first()).toContainText('1 / 2');
    await expect(page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved')).toHaveCount(0);
    const saved = await clickAndDownload(page, async () => {
      if (!visible) return page.getByRole('button', { name: 'Save PDF', exact: true }).click();
      await page.getByRole('button', { name: 'More save options' }).click();
      await page.getByRole('button', { name: 'Save as…', exact: true }).click();
    }, 'links');
    expect.soft(await links(saved.bytes)).toEqual(await links(bytes));
  }
  await openPagesPanel(page);
  const thumbs = page.locator('.oo-pdf-thumb canvas');
  const dense = thumbs.nth(1);
  await expect.poll(async () => colours(await dense.screenshot()).border).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'Hide link outlines' }).click();
  await page.mouse.move(1, 1);
  await expect.poll(async () => colours(await dense.screenshot()).border).toBe(0);
  await expect.poll(async () => colours(await surface.screenshot()).border).toBe(0);
  await closeToolsDrawer(page);

  // Zoom over the rotated index until it uses tiles. Its page picture and its sharp tiles
  // must switch together, even though the number of links exceeds the layer mask limit.
  const second = page.locator('.oo-pdf-sheet[data-page-index="1"]');
  await second.scrollIntoViewIfNeeded();
  await second.hover();
  await page.keyboard.down('Control');
  for (let step = 0; step < 10; step++) await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  const red = () => second.evaluate(sheet => {
    const hasRed = (canvas: HTMLCanvasElement) => {
      const rgba = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let at = 0; at < rgba.length; at += 4) if (rgba[at] - rgba[at + 2] > 45) return true;
      return false;
    };
    const tiles = [...sheet.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile.is-ready')]
      .filter(canvas => canvas.style.visibility !== 'hidden');
    return [hasRed(sheet.querySelector<HTMLCanvasElement>('.oo-pdf-page-canvas')!), tiles.length > 0, tiles.some(hasRed)];
  });
  await expect.poll(red).toEqual([false, true, false]);
  await page.getByRole('button', { name: 'Show link outlines' }).click();
  await expect.poll(red).toEqual([true, true, true]);
  await page.getByRole('button', { name: 'Hide link outlines' }).click();
  await expect.poll(red).toEqual([false, true, false]);
});

test('PDF.js prints the border with Print set and leaves the other links off paper', async ({ page }) => {
  await openPdfTools(page, 'document');
  const png = await page.evaluate(async data => {
    const runtime = '/tools/vendor/pdf-runtime/';
    const module = '/packages/pdf-editor/src/pdf-editor/rendering/print-document.js';
    const pdfjs = await import(runtime + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = runtime + 'pdf.worker.min.mjs';
    const { printPdfThroughHost } = await import(module);
    const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(data), c => c.charCodeAt(0)) }).promise;
    let image = '';
    try {
      await printPdfThroughHost(doc, {
        async sheet(bytes: Uint8Array, index: number) {
          if (index) return;
          const reader = new FileReader();
          const loaded = new Promise<string>(resolve => { reader.onload = () => resolve(String(reader.result)); });
          reader.readAsDataURL(new Blob([new Uint8Array(bytes)]));
          image = (await loaded).split(',')[1];
        },
        print: () => true,
      });
    } finally { await doc.destroy(); }
    return image;
  }, Buffer.from(await fixture()).toString('base64'));
  const paper = colours(Buffer.from(png, 'base64'));
  expect(paper.border).toBe(0);
  expect(paper.style).toBeGreaterThan(100);
  expect(paper.appearance).toBe(0);
  expect(paper.square).toBeGreaterThan(100);
  expect(paper.content).toBeGreaterThan(100);
});

test.describe('phone menu', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  test('Link outlines starts off and toggles the page picture', async ({ page }, info) => {
    const file = info.outputPath('links.pdf');
    writeFileSync(file, await fixture());
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await waitIdle(page, 30_000);
    const canvas = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-canvas');
    const more = page.getByRole('button', { name: 'More document actions', exact: true });
    const toggle = page.getByRole('button', { name: 'Link outlines', exact: true });
    const picture = async () => colours(await canvas.screenshot());
    await expect.poll(async () => (await picture()).square).toBeGreaterThan(20);
    expect((await picture()).border).toBe(0);
    for (const pressed of [false, true]) {
      await more.tap();
      await expect(toggle).toHaveAttribute('aria-pressed', String(pressed));
      await toggle.tap();
      await more.tap();
      await expect.poll(async () => (await picture()).border > 20).toBe(!pressed);
    }
  });
});
