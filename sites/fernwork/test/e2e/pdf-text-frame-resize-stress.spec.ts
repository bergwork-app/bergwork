import { test, expect, Page, Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, scrollClearOfFloatingToolbar, uploadPdf, selectAllObjects } from './util';

const TEXT = 'Resize stress line';
const FONT_SIZE = 18;

async function fixture(path: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(TEXT, { x: 120, y: 600, size: FONT_SIZE, font, color: rgb(0, 0, 0) });
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

// Deterministic pseudo random sizes, so a failure reproduces.
function sizes(count: number) {
  let seed = 20260917;
  const next = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  return Array.from({ length: count }, (_, index) => {
    // Every few steps go far below any sensible minimum, and far above.
    if (index % 7 === 3) return { w: 2 + next() * 6, h: 1 + next() * 5 };
    if (index % 7 === 5) return { w: 300 + next() * 120, h: 140 + next() * 120 };
    return { w: 12 + next() * 330, h: 6 + next() * 200 };
  });
}

// Bounding box of everything darker than paper in the page raster, in CSS px.
async function inkBox(page: Page) {
  return page.evaluate(() => {
    const surface = document.querySelector('.oo-pdf-page-surface') as HTMLElement;
    const surfaceRect = surface.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const canvases = [...surface.querySelectorAll('canvas')].filter(node => {
      const canvas = node as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(canvas).visibility !== 'hidden' &&
        (!canvas.classList.contains('oo-pdf-page-tile') || canvas.classList.contains('is-ready')) &&
        !canvas.classList.contains('is-retained');
    }) as HTMLCanvasElement[];
    for (const canvas of canvases) {
      const rect = canvas.getBoundingClientRect();
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let y = 0; y < canvas.height; y += 1) for (let x = 0; x < canvas.width; x += 1) {
        const offset = (y * canvas.width + x) * 4;
        if (data[offset + 3] < 128 || data[offset] + data[offset + 1] + data[offset + 2] > 380) continue;
        const cssX = rect.left + (x / canvas.width) * rect.width;
        const cssY = rect.top + (y / canvas.height) * rect.height;
        minX = Math.min(minX, cssX); maxX = Math.max(maxX, cssX);
        minY = Math.min(minY, cssY); maxY = Math.max(maxY, cssY);
      }
    }
    return Number.isFinite(minX) ? { left: minX, top: minY, right: maxX, bottom: maxY, surfaceLeft: surfaceRect.left } : null;
  });
}

async function settle(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const shell = document.querySelector('.oo-pdf-shell');
    return shell?.getAttribute('data-live-commit-count') === '0' && !shell?.classList.contains('is-live-committing');
  }), { timeout: 120_000 }).toBe(true);
  await page.waitForTimeout(1200);
}

const HANDLES = ['se', 'nw', 'ne', 'sw'] as const;

async function dragHandleTo(page: Page, frame: Locator, size: { w: number; h: number }, handleName: typeof HANDLES[number] = 'se') {
  await scrollClearOfFloatingToolbar(page, frame);
  // Made very narrow a frame grows down to the edge of the page (PDF-D1) and is higher than the window: its lower grips are then
  // under the bar at the bottom until the page is scrolled to them.
  await scrollClearOfFloatingToolbar(page, frame.locator(`.oo-pdf-resize.${handleName}`));
  const box = (await frame.boundingBox())!;
  const handle = (await frame.locator(`.oo-pdf-resize.${handleName}`).boundingBox())!;
  const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  // West and north handles grow the frame when they move left / up.
  const signX = handleName.includes('w') ? -1 : 1;
  const signY = handleName.includes('n') ? -1 : 1;
  const target = { x: start.x + signX * (size.w - box.width), y: start.y + signY * (size.h - box.height) };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + target.x) / 2, (start.y + target.y) / 2);
  await page.mouse.move(target.x, target.y);
  await page.mouse.up();
}

test('a text frame survives many fast resizes to very different sizes', async ({ page }, testInfo) => {
  test.setTimeout(420_000);
  const path = testInfo.outputPath('resize-stress.pdf');
  await fixture(path);
  await page.setViewportSize({ width: 1400, height: 1000 });
  // The privacy notice floats over the lower page area, where the frame ends up.
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(String(error)));

  const selector = `.oo-pdf-textbox[data-source-text="${TEXT}"], .oo-pdf-textbox[data-current-text="${TEXT}"]`;
  const frame = page.locator(selector).first();
  await expect(frame).toBeVisible({ timeout: 30_000 });
  await frame.click();
  await expect(frame).toHaveClass(/is-selected/);
  const zoom = (await frame.evaluate(node => parseFloat(getComputedStyle(node).fontSize))) / FONT_SIZE;
  const lineHeightPx = FONT_SIZE * zoom;

  let reselections = 0;
  const plan = sizes(80);
  for (const [index, size] of plan.entries()) {
    // No waiting for the engine between drags: commits queue up behind the UI.
    const handleName = HANDLES[index % HANDLES.length];
    // Under machine load a re-render can be in flight; give the handle a moment
    // before concluding that the selection was really dropped.
    const visible = await frame.locator(`.oo-pdf-resize.${handleName}`).waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
    if (!visible) {
      reselections += 1;
      console.log(`[resize-stress] selection lost before step ${index} (${handleName})`);
      await frame.click();
    }
    await dragHandleTo(page, frame, size, handleName);
    const box = (await frame.boundingBox())!;
    // The frame stays on the page, where its handles remain reachable.
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    expect(box.x, `left edge after step ${index}`).toBeGreaterThanOrEqual(sheet.x - 2);
    expect(box.y, `top edge after step ${index}`).toBeGreaterThanOrEqual(sheet.y - 2);
    expect(box.x + box.width, `right edge after step ${index}`).toBeLessThanOrEqual(sheet.x + sheet.width + 2);
    expect(box.y + box.height, `bottom edge after step ${index}`).toBeLessThanOrEqual(sheet.y + sheet.height + 2);
    // Never smaller than one line high and one character wide.
    expect(box.height, `height after step ${index}`).toBeGreaterThanOrEqual(lineHeightPx * 0.98);
    expect(box.width, `width after step ${index}`).toBeGreaterThanOrEqual(lineHeightPx * 0.3);

    if (index % 10 === 9) {
      // Checkpoint: make room for the whole text and let the engine catch up.
      await dragHandleTo(page, frame, { w: 360, h: 120 }, HANDLES[(index >> 3) % HANDLES.length]);
      await settle(page);
      const ink = await inkBox(page);
      const room = (await frame.boundingBox())!;
      expect(ink, `ink after step ${index}`).not.toBeNull();
      expect(ink!.left, `ink left after step ${index}`).toBeGreaterThanOrEqual(room.x - 3);
      expect(ink!.top, `ink top after step ${index}`).toBeGreaterThanOrEqual(room.y - 3);
      expect(ink!.right, `ink right after step ${index}`).toBeLessThanOrEqual(room.x + room.width + 3);
      expect(ink!.bottom, `ink bottom after step ${index}`).toBeLessThanOrEqual(room.y + room.height + 3);
    }
  }
  // A resize must not drop the selection; the user is still working on the frame.
  expect(reselections).toBe(0);
  expect(problems).toEqual([]);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.status)).toBe('open');
});

// Since d75dabe70 the corner handles sit 4.75 px outside the drawn text frame; the page surface clips its overlays,
// so at the right page edge the NE/SE handles were cut off and the pointer hit the page: such a frame could not be
// pulled by its right corners. At every page edge the handles stay whole on the page and take the pointer.
test('a text frame at the page edge keeps its corner handles visible and grabbable', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const path = testInfo.outputPath('resize-edge.pdf');
  await fixture(path);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const selector = `.oo-pdf-textbox[data-source-text="${TEXT}"], .oo-pdf-textbox[data-current-text="${TEXT}"]`;
  const frame = page.locator(selector).first();
  await expect(frame).toBeVisible({ timeout: 30_000 });
  await frame.click();
  await expect(frame).toHaveClass(/is-selected/);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;

  // Pull the east edge past the page's right edge: the frame stops at the page.
  const pull = async (handleName: string, dx: number, dy: number) => {
    await scrollClearOfFloatingToolbar(page, frame);
    const handle = (await frame.locator(`.oo-pdf-resize.${handleName}`).boundingBox())!;
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + dx / 2, start.y + dy / 2, { steps: 4 });
    await page.mouse.move(start.x + dx, start.y + dy, { steps: 4 });
    await page.mouse.up();
  };
  await pull('se', sheet.x + sheet.width + 80 - ((await frame.boundingBox())!.x + (await frame.boundingBox())!.width), 30);
  await expect.poll(async () => {
    const box = (await frame.boundingBox())!;
    return sheet.x + sheet.width - (box.x + box.width);
  }, { message: 'the frame reaches the right page edge', timeout: 20_000 }).toBeLessThan(3);
  await expect(frame).toHaveClass(/is-selected/);
  await scrollClearOfFloatingToolbar(page, frame);
  await page.screenshot({ path: testInfo.outputPath('edge-handles.png'), clip: {
    x: sheet.x + sheet.width - 260, y: (await frame.boundingBox())!.y - 40, width: 300, height: 140 } });

  // Every corner handle lies whole on the page, and its centre takes the pointer.
  const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  for (const handleName of ['nw', 'ne', 'se', 'sw']) {
    const handle = (await frame.locator(`.oo-pdf-resize.${handleName}`).boundingBox())!;
    expect(handle.x + handle.width, `${handleName} handle inside the right page edge`).toBeLessThanOrEqual(surface.x + surface.width + 0.5);
    const hit = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element?.closest('.oo-pdf-resize')?.className || element?.className?.toString() || element?.tagName || '';
    }, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 });
    expect(hit, `${handleName} handle takes the pointer at its centre`).toContain(`oo-pdf-resize ${handleName}`);
  }

  // And it really pulls: the NE corner moved left and up makes the frame narrower and higher.
  const before = (await frame.boundingBox())!;
  await pull('ne', -60, -20);
  await expect.poll(async () => (await frame.boundingBox())!.width, { timeout: 20_000 })
    .toBeLessThan(before.width - 40);
  const after = (await frame.boundingBox())!;
  expect(after.height, 'the NE corner also moves the top edge').toBeGreaterThan(before.height + 10);
  expect(Math.abs(after.x - before.x), 'the west edge stays').toBeLessThan(2);
});
