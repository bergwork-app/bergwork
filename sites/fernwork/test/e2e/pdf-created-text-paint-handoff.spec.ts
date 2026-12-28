import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePng } from '../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, selectDrawerTool, selectPdfTool, uploadPdf, MISSING_PRIVATE_PDF } from './util';

type Box = { x: number; y: number; width: number; height: number };

async function blankPdf(filename: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 480]);
  pdf.addPage([612, 480]);
  writeFileSync(filename, await pdf.save({ useObjectStreams: false }));
}

async function openBlank(page: Page, filename: string) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, filename);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-page-surface').first().locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function holdNextTileGeneration(page: Page) {
  const base = await revision(page);
  await page.evaluate(base => {
    const state = { releasedThrough: base,
      tiles: [] as Array<{ revision: number; resolve: () => void }> };
    (window as any).__createdPaintGate = state;
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= state.releasedThrough) return;
      return new Promise<void>(resolve => state.tiles.push({ revision: info.revision, resolve }));
    };
  }, base);
  return base;
}

async function releaseTiles(page: Page) {
  await page.evaluate(() => {
    for (const entry of (window as any).__createdPaintGate.tiles) entry.resolve();
    (window as any).__fernworkPdfTileGate = undefined;
  });
}

async function releaseTileGeneration(page: Page, revision: number) {
  await page.evaluate(revision => {
    const state = (window as any).__createdPaintGate;
    state.releasedThrough = Math.max(state.releasedThrough, revision);
    for (const entry of state.tiles) if (entry.revision <= revision) entry.resolve();
    state.tiles = state.tiles.filter((entry: { revision: number }) => entry.revision > revision);
  }, revision);
}

async function monitorCreatedTextFrames(page: Page, pageIndex: number,
  baseRevision: number) {
  await page.evaluate(({ pageIndex, baseRevision }) => {
    const frames: Array<{ revision: number; shown: number; dom: boolean; canvasInk: number; pdfiumInk: number;
      pdfiumUnreadable: boolean }> = [];
    let running = true;
    const sample = () => {
      if (!running) return;
      const sheet = document.querySelectorAll<HTMLElement>('.oo-pdf-sheet')[pageIndex];
      const surface = sheet?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      const objects = sheet?.querySelectorAll<HTMLElement>('.oo-pdf-object.type-text');
      const object = objects?.[objects.length - 1];
      const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
      const shown = Number(surface?.dataset.shownRevision ?? -1);
      if (revision > baseRevision && object && surface) {
        const ink = object.querySelector<HTMLElement>('.oo-pdf-ann-text,textarea');
        const inkStyle = ink ? getComputedStyle(ink) : null;
        const dom = Boolean(ink && ink.getClientRects().length && inkStyle?.display !== 'none' &&
          inkStyle?.visibility !== 'hidden' && Number(inkStyle?.opacity ?? 1) > 0);
        const objectRect = object.getBoundingClientRect();
        // Dark pixels of the visible canvases of `selector` inside the object's box (4 px inset); -1 when a visible
        // canvas there cannot be read back (the worker draws into it through OffscreenCanvas).
        const inkIn = (selector: string) => {
        let canvasInk = 0;
        for (const canvas of surface.querySelectorAll<HTMLCanvasElement>(selector)) {
          const style = getComputedStyle(canvas);
          if (style.display === 'none' || style.visibility === 'hidden' ||
              Number(style.opacity) === 0 || !canvas.width || !canvas.height) continue;
          const rect = canvas.getBoundingClientRect();
          const left = Math.max(objectRect.left + 4, rect.left);
          const top = Math.max(objectRect.top + 4, rect.top);
          const right = Math.min(objectRect.right - 4, rect.right);
          const bottom = Math.min(objectRect.bottom - 4, rect.bottom);
          if (right <= left || bottom <= top || !rect.width || !rect.height) continue;
          const sx = Math.max(0, Math.floor((left - rect.left) * canvas.width / rect.width));
          const sy = Math.max(0, Math.floor((top - rect.top) * canvas.height / rect.height));
          const ex = Math.min(canvas.width, Math.ceil((right - rect.left) * canvas.width / rect.width));
          const ey = Math.min(canvas.height, Math.ceil((bottom - rect.top) * canvas.height / rect.height));
          let pixels: Uint8ClampedArray | undefined;
          try {
            pixels = canvas.getContext('2d')?.getImageData(sx, sy, ex - sx, ey - sy).data;
          } catch { /* Transferred to the worker (or tainted): see below. */ }
          if (!pixels) {
            if (canvas.dataset.textEditOverlay === 'true') return -1;
            continue; // An unreadable page raster is reported through the missing-ink assertion.
          }
          for (let index = 0; index < pixels.length; index += 4) {
            if (pixels[index + 3] > 200 && pixels[index] < 125 &&
                pixels[index + 1] < 125 && pixels[index + 2] < 125) canvasInk++;
          }
        }
        return canvasInk;
        };
        const canvasInk = inkIn('canvas.oo-pdf-page-canvas,canvas.oo-pdf-page-tile');
        // PDFium's last picture of the new box (067c4aeae): overlay canvases of the editor's preview layers, held over
        // the box from the commit until the committed tiles take over. The worker draws into them (OffscreenCanvas),
        // so their pixels cannot be read here; a visible overlay over the box counts as ink, and the screenshot while
        // the tiles are held (assertInkWhileTileHeld, DOM text hidden) shows that it carries the glyphs.
        const overlayInk = inkIn('[data-text-edit-renderer^="pdfium"] canvas[data-text-edit-overlay="true"]');
        const pdfiumUnreadable = overlayInk < 0;
        frames.push({ revision, shown, dom, canvasInk, pdfiumInk: pdfiumUnreadable ? 25 : overlayInk, pdfiumUnreadable });
      }
      requestAnimationFrame(sample);
    };
    (window as any).__createdPaintFrameMonitor = { frames, stop: () => { running = false; return frames; } };
    requestAnimationFrame(sample);
  }, { pageIndex, baseRevision });
}

async function assertCreatedTextFrames(page: Page, filename: string) {
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const frames = await page.evaluate(() => (window as any).__createdPaintFrameMonitor.stop());
  writeFileSync(filename, JSON.stringify(frames, null, 2));
  expect(frames.length, 'native ack must be observed by the frame monitor').toBeGreaterThan(1);
  // Three possible owners of the box's ink: the DOM text, PDFium's last picture (held over the box from the commit,
  // 067c4aeae) and the page's tiles. Every frame has exactly one.
  type Frame = { dom: boolean; canvasInk: number; pdfiumInk: number };
  const owners = (frame: Frame) => Number(frame.dom) + Number(frame.pdfiumInk >= 25) + Number(frame.canvasInk >= 25);
  const blank = frames.filter((frame: Frame) => owners(frame) === 0);
  const doubled = frames.filter((frame: Frame) => owners(frame) > 1);
  expect(blank, 'no frame may lose DOM, PDFium and native text ink').toEqual([]);
  expect(doubled, 'no frame may paint text ink from two owners').toEqual([]);
  expect(frames.some((frame: Frame) => frame.dom || frame.pdfiumInk >= 25),
    'DOM or PDFium\'s last picture must own ink while the native generation is held').toBe(true);
  expect(frames.some((frame: Frame) => !frame.dom && frame.pdfiumInk < 25 && frame.canvasInk >= 25),
    'native canvas must own ink after the flip').toBe(true);
}

// Dark pixels inside `box` (4 px inset), leaving out `except` (the moved box, where its own ink is).
function darkInk(png: Uint8Array, box: Box, except?: Box) {
  const image = decodePng(png);
  let ink = 0;
  for (let y = Math.round(box.y + 4); y < box.y + box.height - 4; y++)
    for (let x = Math.round(box.x + 4); x < box.x + box.width - 4; x++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      if (except && x >= except.x && x < except.x + except.width && y >= except.y && y < except.y + except.height) continue;
      const offset = (y * image.width + x) * 4;
      if (image.rgba[offset + 3] > 200 && image.rgba[offset] < 125
        && image.rgba[offset + 1] < 125 && image.rgba[offset + 2] < 125) ink++;
    }
  return ink;
}

async function exportPdf(page: Page, filename: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(filename);
}

async function nativeText(filename: string, pageIndex: number) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(filename)),
    useWorker: false, isEvalSupported: false,
    standardFontDataUrl: path.resolve('tools/vendor/pdf-runtime/standard_fonts').replaceAll('\\', '/') + '/',
  }).promise;
  try {
    const pdfPage = await pdf.getPage(pageIndex + 1);
    return (await pdfPage.getTextContent()).items.map((item: any) => String(item.str || ''))
      .join(' ').replace(/\s+/g, ' ').trim();
  } finally { await pdf.destroy(); }
}

async function assertInkWhileTileHeld(page: Page, surface: import('@playwright/test').Locator,
  object: import('@playwright/test').Locator, oldRevision: number,
  label: string, outputPath: (name: string) => string) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(oldRevision);
  const committed = await revision(page);
  await expect.poll(() => page.evaluate(() => (window as any).__createdPaintGate.tiles.length),
    { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(surface).toHaveAttribute('data-shown-revision', String(oldRevision));
  await expect(object).toBeVisible();
  const box = (await object.boundingBox())!;
  const held = await page.screenshot({ path: outputPath(`${label}-ack-tile-held.png`), scale: 'css' });
  expect(darkInk(held, box), `${label} glyph ink visible after native ack while tiles are held`).toBeGreaterThan(25);
  const gate = await page.evaluate(() => (window as any).__createdPaintGate.tiles.map(
    (entry: { revision: number }) => entry.revision));
  writeFileSync(outputPath(`${label}-held.json`), JSON.stringify({ oldRevision, committed,
    shownRevision: await surface.getAttribute('data-shown-revision'), box, ink: darkInk(held, box), gate }, null, 2));
  await releaseTiles(page);
  await expect(surface).toHaveAttribute('data-shown-revision', String(committed), { timeout: 30_000 });
  const painted = await page.screenshot({ path: outputPath(`${label}-painted.png`), scale: 'css' });
  expect(darkInk(painted, box), `${label} glyph ink remains after native paint`).toBeGreaterThan(25);
  return committed;
}

test('created and pasted page-content text stays visibly painted from native ack through tile handoff',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('created-pasted-blank.pdf');
    await blankPdf(input);
    await openBlank(page, input);
    const firstSurface = page.locator('.oo-pdf-page-surface').first();
    await selectPdfTool(page, 'Text');
    const firstBox = (await firstSurface.boundingBox())!;
    await page.mouse.click(firstBox.x + 110, firstBox.y + 120);
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill('VISIBLE CREATED HANDOFF');
    const beforeCreate = await holdNextTileGeneration(page);
    await monitorCreatedTextFrames(page, 0, beforeCreate);
    await editor.press('Control+Enter');
    const created = page.locator('.oo-pdf-object.type-text').last();
    await assertInkWhileTileHeld(page, firstSurface, created, beforeCreate, 'created-text',
      name => testInfo.outputPath(name));
    await assertCreatedTextFrames(page, testInfo.outputPath('created-text-frame-ownership.json'));
    await selectAllObjects(page);
    await created.click();
    await page.keyboard.press('Control+c');
    const drawer = page.locator('.oo-pdf-drawer');
    if (!(await drawer.getAttribute('class'))?.includes('is-open'))
      await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
    await selectDrawerTool(page, 'Pages');
    await drawer.locator('.oo-pdf-thumb').nth(1).click();
    const secondSurface = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await expect(secondSurface).toBeVisible();
    await expect(secondSurface).toHaveAttribute('data-shown-revision', String(await revision(page)));
    const beforePaste = await holdNextTileGeneration(page);
    await monitorCreatedTextFrames(page, 1, beforePaste);
    await page.keyboard.press('Control+v');
    const pasted = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-object.type-text').last();
    await assertInkWhileTileHeld(page, secondSurface, pasted, beforePaste, 'pasted-text',
      name => testInfo.outputPath(name));
    await assertCreatedTextFrames(page, testInfo.outputPath('pasted-text-frame-ownership.json'));
    const exported = testInfo.outputPath('created-pasted-export.pdf');
    await exportPdf(page, exported);
    expect(await nativeText(exported, 0)).toContain('VISIBLE CREATED HANDOFF');
    expect(await nativeText(exported, 1)).toContain('VISIBLE CREATED HANDOFF');
  });

test('typed signature keeps visible ink through native ack and records its annotation effect index',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('signature-blank.pdf');
    await blankPdf(input);
    await openBlank(page, input);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await selectPdfTool(page, 'Visual signature');
    await page.getByLabel('Visual signature options').getByLabel('Text').fill('VISIBLE SIGNATURE');
    const box = (await surface.boundingBox())!;
    const before = await holdNextTileGeneration(page);
    await page.mouse.click(box.x + 300, box.y + 230);
    const editor = page.locator('.oo-pdf-object.type-signature textarea');
    if (await editor.isVisible()) await editor.press('Control+Enter');
    const signature = page.locator('.oo-pdf-object.type-signature').last();
    await assertInkWhileTileHeld(page, surface, signature, before, 'signature',
      name => testInfo.outputPath(name));
    const effects = await page.evaluate(() => ((window as any).__fernworkPdfSession?.transactionLog || [])
      .flatMap((entry: { effects?: unknown[] }) => entry.effects || []));
    writeFileSync(testInfo.outputPath('signature-native-effects.json'), JSON.stringify(effects, null, 2));
    const exported = testInfo.outputPath('signature-export.pdf');
    await exportPdf(page, exported);
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const document = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(exported)),
      useWorker: false, isEvalSupported: false }).promise;
    try {
      const annotation = (await (await document.getPage(1)).getAnnotations({ intent: 'display' }))
        .find((item: any) => String(item.subtype).toLowerCase() === 'freetext');
      expect(annotation, 'signature persists as a native FreeText appearance').toBeTruthy();
    } finally { await document.destroy(); }
  });

test('created text ownership resets through Undo delete and Redo', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const input = testInfo.outputPath('undo-redo-created-blank.pdf');
  await blankPdf(input);
  await openBlank(page, input);
  const surface = page.locator('.oo-pdf-page-surface').first();
  await selectPdfTool(page, 'Text');
  const sheet = (await surface.boundingBox())!;
  await page.mouse.click(sheet.x + 130, sheet.y + 140);
  const editor = page.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible();
  await editor.fill('UNDO REDO HANDOFF');
  const before = await revision(page);
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page)).toBeGreaterThan(before);
  const created = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-object.type-text').last();
  await expect(surface).toHaveAttribute('data-shown-revision', String(await revision(page)),
    { timeout: 30_000 });
  const box = (await created.boundingBox())!;
  const inserted = await page.screenshot({ scale: 'css' });
  expect(darkInk(inserted, box)).toBeGreaterThan(25);
  const insertedRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBeGreaterThan(insertedRevision);
  await expect(surface).toHaveAttribute('data-shown-revision', String(await revision(page)),
    { timeout: 30_000 });
  await expect(created).toHaveCount(0);
  const deleted = await page.screenshot({ scale: 'css' });
  expect(darkInk(deleted, box), 'Undo removes text ink from its former location').toBeLessThan(10);
  const deletedRevision = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page)).toBeGreaterThan(deletedRevision);
  await expect(surface).toHaveAttribute('data-shown-revision', String(await revision(page)),
    { timeout: 30_000 });
  await expect(created).toBeVisible();
  const redone = await page.screenshot({ scale: 'css' });
  expect(darkInk(redone, box), 'Redo restores exactly one visible text owner').toBeGreaterThan(25);
  const exported = testInfo.outputPath('undo-redo-created-export.pdf');
  await exportPdf(page, exported);
  expect(await nativeText(exported, 0)).toContain('UNDO REDO HANDOFF');
});

test('moving created text before its first native paint never shows the insert-only position',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('move-before-first-paint-blank.pdf');
    await blankPdf(input);
    await openBlank(page, input);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await selectPdfTool(page, 'Text');
    const sheet = (await surface.boundingBox())!;
    await page.mouse.click(sheet.x + 125, sheet.y + 150);
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill('MOVE BEFORE PAINT');
    const base = await holdNextTileGeneration(page);
    await editor.press('Control+Enter');
    await expect.poll(() => revision(page)).toBeGreaterThan(base);
    const insertRevision = await revision(page);
    const created = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-object.type-text').last();
    await expect(created).toBeVisible();
    await expect(surface).toHaveAttribute('data-shown-revision', String(base));
    const source = (await created.boundingBox())!;
    await selectAllObjects(page);
    const hit = { x: source.x + Math.min(source.width / 2, 35),
      y: source.y + Math.min(source.height / 2, 12) };
    await page.mouse.move(hit.x, hit.y);
    await page.mouse.down();
    await page.mouse.move(hit.x + 70, hit.y + 25, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(insertRevision);
    const movedRevision = await revision(page);
    const destination = (await created.boundingBox())!;
    expect(Math.abs(destination.x - source.x - 70)).toBeLessThan(3);
    expect(Math.abs(destination.y - source.y - 25)).toBeLessThan(3);
    await expect.poll(() => page.evaluate(movedRevision => (window as any).__createdPaintGate.tiles
      .filter((entry: { revision: number }) => entry.revision === movedRevision).length,
    movedRevision),
    { timeout: 20_000 }).toBeGreaterThan(0);
    await releaseTileGeneration(page, insertRevision);
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(surface, 'the insert-only old-position generation must stay hidden')
      .toHaveAttribute('data-shown-revision', String(base));
    const held = await page.screenshot({ path: testInfo.outputPath('moved-before-first-paint-held.png'),
      scale: 'css' });
    expect(darkInk(held, destination), 'moved text remains visibly owned during the hold')
      .toBeGreaterThan(25);
    await releaseTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', String(movedRevision),
      { timeout: 30_000 });
    const painted = await page.screenshot({ path: testInfo.outputPath('moved-before-first-paint-final.png'),
      scale: 'css' });
    expect(darkInk(painted, destination)).toBeGreaterThan(25);
    // The old box overlaps the new one (moved 70 x 25 px, the box is about 30 px high), and the selection frame, its
    // handles and the rotation handle of the moved box lie in it. A ghost is page ink where the old box does not meet
    // the new one: counted there, on a picture without the selection chrome. The left strip alone (70 px) holds the
    // first letters of a ghost.
    const unselected = await page.screenshot({ path: testInfo.outputPath('moved-before-first-paint-final-no-chrome.png'),
      scale: 'css', style: `.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-mini-toolbar,
        .oo-pdf-selection-menu { visibility: hidden !important; }
        .oo-pdf-object.is-selected, .oo-pdf-object.is-selected * { outline: none !important; box-shadow: none !important;
          border-color: transparent !important; }` });
    expect(darkInk(unselected, destination), 'moved text stays painted without the selection chrome')
      .toBeGreaterThan(25);
    expect(darkInk(unselected, source, { x: destination.x - 2, y: destination.y - 2, width: destination.width + 4,
      height: destination.height + 4 }), 'the insertion position must not retain a ghost').toBeLessThan(10);
    const exported = testInfo.outputPath('moved-before-first-paint-export.pdf');
    await exportPdf(page, exported);
    expect(await nativeText(exported, 0)).toContain('MOVE BEFORE PAINT');
  });

// While the pointer is still down: the box under the pointer carries its text, the place it was typed is empty. Read
// from the screen's pixels (the held PDFium picture is an OffscreenCanvas the page cannot read), without the
// selection chrome, at two points of the drag (new-text-box-drag-before-first-commit).
test('a new text box dragged before its first native paint carries its text under the pointer',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('drag-before-first-paint-blank.pdf');
    await blankPdf(input);
    await openBlank(page, input);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await selectPdfTool(page, 'Text');
    const sheet = (await surface.boundingBox())!;
    await page.mouse.click(sheet.x + 125, sheet.y + 150);
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill('DRAG BEFORE PAINT');
    const base = await holdNextTileGeneration(page);
    await editor.press('Control+Enter');
    await expect.poll(() => revision(page)).toBeGreaterThan(base);
    const created = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-object.type-text').last();
    await expect(created).toBeVisible();
    await expect(created.locator('textarea')).toHaveCount(0);
    await expect(surface).toHaveAttribute('data-shown-revision', String(base));
    const source = (await created.boundingBox())!;
    const noChrome = `.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-mini-toolbar,
      .oo-pdf-selection-menu, .oo-pdf-snap-guide, .oo-pdf-guide { visibility: hidden !important; }
      .oo-pdf-object, .oo-pdf-object * { outline: none !important; box-shadow: none !important;
        border-color: transparent !important; }`;
    const before = await page.screenshot({ path: testInfo.outputPath('drag-before-first-paint-0-typed.png'),
      scale: 'css', style: noChrome });
    expect(darkInk(before, source), 'the typed box shows its text before the drag').toBeGreaterThan(25);
    await selectAllObjects(page);
    const hit = { x: source.x + Math.min(source.width / 2, 35), y: source.y + Math.min(source.height / 2, 12) };
    await page.mouse.move(hit.x, hit.y);
    await page.mouse.down();
    for (const [step, offset] of [[1, { x: 60, y: 90 }], [2, { x: 140, y: 180 }]] as const) {
      await page.mouse.move(hit.x + offset.x, hit.y + offset.y, { steps: 6 });
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const moved = (await created.boundingBox())!;
      expect(Math.abs(moved.x - source.x - offset.x), `drag ${step}: the box follows the pointer`).toBeLessThan(3);
      expect(Math.abs(moved.y - source.y - offset.y), `drag ${step}: the box follows the pointer`).toBeLessThan(3);
      const shot = await page.screenshot({ path: testInfo.outputPath(`drag-before-first-paint-${step}-dragging.png`),
        scale: 'css', style: noChrome });
      const carried = darkInk(shot, moved);
      const left = darkInk(shot, source, { x: moved.x - 2, y: moved.y - 2, width: moved.width + 4,
        height: moved.height + 4 });
      writeFileSync(testInfo.outputPath(`drag-before-first-paint-${step}.json`),
        JSON.stringify({ source, moved, carried, left }, null, 2));
      expect(carried, `drag ${step}: the dragged box carries its text`).toBeGreaterThan(25);
      expect(left, `drag ${step}: the typed position is empty while the box is dragged`).toBeLessThan(10);
    }
    await expect(surface, 'the tiles are still held during the drag').toHaveAttribute('data-shown-revision',
      String(base));
    await page.mouse.up();
    await releaseTiles(page);
    const destination = (await created.boundingBox())!;
    await expect.poll(async () => darkInk(await page.screenshot({ scale: 'css', style: noChrome }), destination),
      { timeout: 30_000 }).toBeGreaterThan(25);
    const settled = await page.screenshot({ path: testInfo.outputPath('drag-before-first-paint-3-dropped.png'),
      scale: 'css', style: noChrome });
    expect(darkInk(settled, source, { x: destination.x - 2, y: destination.y - 2, width: destination.width + 4,
      height: destination.height + 4 }), 'no ghost at the typed position after the drop').toBeLessThan(10);
  });

test('one created-text ownership flip on a plan page stays below a 50 ms long task',
  async ({ page }, testInfo) => {
    const plan = process.env.FERNWORK_PLAN_PDF || '';
    test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, plan);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.scrollIntoViewIfNeeded();
    await expect(surface).toBeVisible();
    const firstSheet = page.locator('.oo-pdf-sheet').first();
    const inspection = () => firstSheet.evaluate(sheet => {
      const pageId = (sheet as HTMLElement).dataset.pageId || '';
      const batch = (window as any).__fernworkPdfDebugRuntime?.pageInspections
        ?.get(pageId)?.inspectionBatch;
      return { pageId, complete: batch?.complete === true,
        loaded: Number(batch?.loadedTopLevelObjectCount || 0),
        total: Number(batch?.topLevelObjectCount || 0) };
    });
    for (let index = 0; index < 32; index += 1) {
      const state = await inspection();
      if (state.complete) break;
      const more = firstSheet.getByRole('button', { name: 'Load more editable objects' });
      await expect(more, 'progressive plan inspection must expose the next real UI batch')
        .toBeVisible({ timeout: 20_000 });
      await more.click();
      await expect.poll(() => inspection().then(next => next.loaded), { timeout: 30_000 })
        .toBeGreaterThan(state.loaded);
    }
    const inspectedScene = await inspection();
    expect(inspectedScene.complete, 'the full plan scene must be loaded for this cost probe').toBe(true);
    expect(inspectedScene.total, 'a small first batch would not test the plan-sized page').toBeGreaterThan(2_000);
    await selectPdfTool(page, 'Text');
    const insertion = await surface.evaluate(element => {
      const sheet = element.getBoundingClientRect();
      const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      if (!viewport) return null;
      const left = Math.max(sheet.left, viewport.left + 24);
      const top = Math.max(sheet.top, viewport.top + 24);
      const right = Math.min(sheet.right, viewport.right - 24);
      const bottom = Math.min(sheet.bottom, viewport.bottom - 80);
      const candidates: Array<{ x: number; y: number; score: number }> = [];
      for (let row = 0; row < 9; row += 1) for (let column = 0; column < 9; column += 1) {
        const x = left + (column + 0.5) * (right - left) / 9;
        const y = top + (row + 0.5) * (bottom - top) / 9;
        const hit = document.elementFromPoint(x, y);
        if (hit && element.contains(hit) && !hit.closest(
          '.oo-pdf-textbox,.oo-pdf-imagebox,.oo-pdf-native-object,.oo-pdf-object,button,input,textarea')) {
          candidates.push({ x, y, score: Math.hypot(x - (left + right) / 2, y - (top + bottom) / 2) });
        }
      }
      return candidates.sort((a, b) => a.score - b.score)[0] || null;
    });
    expect(insertion, 'the plan page needs a visible unobstructed insertion point').not.toBeNull();
    await page.mouse.click(insertion!.x, insertion!.y);
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill('PLAN PAINT HANDOFF');
    const base = await holdNextTileGeneration(page);
    await editor.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(base);
    const committed = await revision(page);
    await expect.poll(() => page.evaluate(() => (window as any).__createdPaintGate.tiles.length),
      { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(surface).toHaveAttribute('data-shown-revision', String(base));
    const objectCount = await page.locator('.oo-pdf-textbox,.oo-pdf-imagebox,.oo-pdf-native-object,.oo-pdf-object').count();
    await page.evaluate(committed => {
      const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet');
      const surface = sheet?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      const record = { releaseAt: 0, shownAt: 0, nextFrameAt: 0,
        longTasks: [] as Array<{ start: number; duration: number }> };
      (window as any).__createdPlanFlip = record;
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) record.longTasks.push({
          start: entry.startTime, duration: entry.duration,
        });
      }).observe({ type: 'longtask', buffered: true });
      new MutationObserver(() => {
        if (surface?.dataset.shownRevision === String(committed) && !record.shownAt) {
          record.shownAt = performance.now();
          requestAnimationFrame(() => { record.nextFrameAt = performance.now(); });
        }
      }).observe(surface!, { attributes: true, attributeFilter: ['data-shown-revision'] });
      record.releaseAt = performance.now();
      for (const entry of (window as any).__createdPaintGate.tiles) entry.resolve();
      (window as any).__fernworkPdfTileGate = undefined;
    }, committed);
    await expect(surface).toHaveAttribute('data-shown-revision', String(committed),
      { timeout: 30_000 });
    await page.waitForTimeout(150); // Allow the Long Tasks observer to publish the flip task.
    const flip = await page.evaluate(() => (window as any).__createdPlanFlip);
    const containingFlip = flip.longTasks.filter((entry: { start: number; duration: number }) =>
      entry.start <= flip.shownAt && entry.start + entry.duration >= flip.shownAt);
    const report = { inspectedScene, objectCount, committed, ...flip,
      flipTaskMs: Math.max(0, ...containingFlip.map((entry: { duration: number }) => entry.duration)),
      releaseToFirstFrameMs: flip.nextFrameAt - flip.releaseAt };
    writeFileSync(testInfo.outputPath('plan-created-text-flip-cost.json'),
      JSON.stringify(report, null, 2));
    expect(report.shownAt).toBeGreaterThan(report.releaseAt);
    expect(report.nextFrameAt).toBeGreaterThanOrEqual(report.shownAt);
    expect(report.flipTaskMs, 'the ownership flip must not cause a >50 ms main-thread task')
      .toBeLessThanOrEqual(50);
  });
