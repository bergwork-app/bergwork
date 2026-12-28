// Dense pages (audit K3 "DOM per object"; interne Notiz main-thread-overlay): a page with thousands
// of objects mounts a node only for the objects near the pointer, the selected and the edited ones; a geometry index
// finds them (interaction/object-hit-index.js). The one hit rule (selection-stack.js) reads those nodes as before, so
// hover, click, the stack chip, "Objects here", Alt+click, drag and a touch tap behave as on a small page. The stack
// checks run the selection fixture with every page treated as dense (`oo-pdf-dense-overlay = always`).
import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { deviceOptions, editorState, gotoEditor, openPdf } from './support/editor';
import { decodePng } from '../helpers/drag-composition-pixels';
import { selectionFixture, SELECTION_STACK } from './support/selection-fixtures.mjs';

test.use({ trace: 'off', video: 'off' });

const PAGE = { w: 842, h: 595 };
// 60 × 40 small squares (2 400 path objects, above the dense threshold of 1 500) and a red block to move.
const GRID = { cols: 60, rows: 40, size: 5, pitch: 12, x0: 40, y0: 40 };
const BLOCK = { x: 620, y: 470, w: 120, h: 80 };

async function denseGridFixture(path: string, grid = GRID) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.w, PAGE.h]);
  const ops: string[] = ['0 0.4 0.6 rg'];
  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      ops.push(`${grid.x0 + col * grid.pitch} ${grid.y0 + row * grid.pitch} ${grid.size} ${grid.size} re f`);
    }
  }
  ops.push(`1 0 0 rg ${BLOCK.x} ${BLOCK.y} ${BLOCK.w} ${BLOCK.h} re f`);
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(ops.join('\n'))));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function startEditPdf(page: Page, tap = false) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await (tap ? main.tap() : main.click());
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
}

/** Screen point of a PDF point (origin bottom left) on page `index`. */
async function at(page: Page, point: { x: number, y: number }, index = 0) {
  const box = (await page.locator('.oo-pdf-sheet').nth(index).boundingBox())!;
  const scale = box.width / PAGE.w;
  return { x: box.x + point.x * scale, y: box.y + (PAGE.h - point.y) * scale };
}

const mounted = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-native-object').count();

async function selectedNode(page: Page) {
  return page.evaluate(() => {
    const node = [...document.querySelectorAll('.oo-pdf-viewport [data-selection-key]')]
      .find(item => item.classList.contains('is-selected') || item.getAttribute('aria-pressed') === 'true');
    return node ? { key: node.getAttribute('data-selection-key'), label: node.getAttribute('aria-label') || '' } : null;
  });
}

const chipCount = async (page: Page) =>
  (await page.locator('.oo-pdf-stack-chip .oo-ui-stack-count').textContent().catch(() => ''))?.trim() || '';

test.describe('a dense page mounts only the objects near the pointer', () => {
  test('hover, click, drag, marquee and zoom on 2 400 objects', { tag: '@critical' }, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const file = testInfo.outputPath('dense-grid.pdf');
    await denseGridFixture(file);
    await gotoEditor(page);
    await openPdf(page, file, { timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.[0]?.objectCount || 0),
      { timeout: 60_000 }).toBeGreaterThan(2400);
    await startEditPdf(page);
    await page.waitForTimeout(500);
    expect(await mounted(page), 'no node per object before the pointer comes').toBeLessThan(50);

    // Hover: the square under the pointer gets its node and its hover outline.
    const square = await at(page, { x: GRID.x0 + 10 * GRID.pitch + GRID.size / 2, y: GRID.y0 + 10 * GRID.pitch + GRID.size / 2 });
    await page.mouse.move(square.x, square.y);
    await page.mouse.move(square.x + 0.5, square.y + 0.5);
    const hovered = await page.evaluate(([x, y]) =>
      document.elementFromPoint(x, y)?.closest('.oo-pdf-native-object')?.getAttribute('data-selection-key') || null, [square.x + 0.5, square.y + 0.5]);
    expect(hovered, 'the square under the pointer has a node').toBeTruthy();
    expect(await mounted(page)).toBeLessThan(50);
    await page.mouse.click(square.x + 0.5, square.y + 0.5);
    await expect.poll(async () => (await selectedNode(page))?.key).toBe(hovered);

    // Drag the red block: it is mounted on the way, moves, and its Undo puts it back. It is pressed above the grid:
    // at its centre lies a 5 pt square of the grid, which a click selects (the smallest area wins), and the press
    // then grabbed that square's corner handle and resized the square instead of moving the block (PDF-F55 review).
    const block = await at(page, { x: BLOCK.x + BLOCK.w / 2, y: BLOCK.y + BLOCK.h - 12 });
    await page.mouse.move(block.x, block.y, { steps: 4 });
    await page.mouse.click(block.x, block.y);
    await expect.poll(async () => (await selectedNode(page))?.label).toMatch(/Shape|Rectangle/);
    const blockScale = (await page.locator('.oo-pdf-sheet').first().boundingBox())!.width / PAGE.w;
    await expect.poll(async () => (await page.locator('.oo-pdf-viewport .oo-pdf-native-object.is-selected').first().boundingBox())?.width,
      { message: 'the block, not a square under it, is selected' }).toBeCloseTo(BLOCK.w * blockScale, 0);
    const past = (await editorState(page)).history?.past ?? 0;
    // Red in the page's pixels at a screen point (a screenshot of a few pixels; overlays hidden by the clip size).
    const redAt = async (x: number, y: number) => {
      const { rgba } = decodePng(await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } }));
      return rgba[0] > 200 && rgba[1] < 80;
    };
    const leftEdge = await at(page, { x: BLOCK.x + 6, y: BLOCK.y + BLOCK.h / 2 });
    await page.mouse.down();
    await page.mouse.move(block.x + 30, block.y + 20, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await editorState(page)).history?.past ?? 0, { timeout: 30_000 }).toBeGreaterThan(past);
    expect((await selectedNode(page))?.key, 'the moved block stays selected').toBeTruthy();
    // The page shows the block at its new place: its former left edge is white, the same edge moved along is red.
    await expect.poll(() => redAt(leftEdge.x, leftEdge.y), { timeout: 30_000 }).toBe(false);
    await expect.poll(() => redAt(leftEdge.x + 30, leftEdge.y + 20), { timeout: 30_000 }).toBe(true);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await editorState(page)).history?.past ?? 0, { timeout: 30_000 }).toBe(past);
    await expect.poll(() => redAt(leftEdge.x, leftEdge.y), { timeout: 30_000 }).toBe(true);

    // Marquee over the top left corner of the grid reads the objects as data: the nine squares inside, mounted or not.
    // It starts well away from the grid: a press within a few pixels of a square takes the square (stroke reach).
    await page.keyboard.press('Escape');
    const top = GRID.y0 + (GRID.rows - 1) * GRID.pitch + GRID.size;
    const from = await at(page, { x: GRID.x0 - 16, y: top + 16 });
    const to = await at(page, { x: GRID.x0 + 3 * GRID.pitch - 3, y: top - 3 * GRID.pitch + 3 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await editorState(page)).selection?.count || 0).toBe(9);

    // Zooming in and out mounts nothing more.
    await page.keyboard.press('Escape');
    const viewport = (await page.locator('.oo-pdf-viewport').boundingBox())!;
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
    for (const direction of [-1, 1]) {
      await page.keyboard.down('Control');
      for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, direction * 50);
      await page.keyboard.up('Control');
      await page.waitForTimeout(600);
      expect(await mounted(page), `zoom ${direction < 0 ? 'in' : 'out'}`).toBeLessThan(80);
    }
  });
});

test.describe('the hit rule on a page treated as dense (PDF-A17)', () => {
  test.use({ ...deviceOptions('desktop') });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-pdf-dense-overlay', 'always'); } catch {}
    });
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page);
  });

  test('click, chip, Alt+click, Objects here', async ({ page }) => {
    const point = await at(page, SELECTION_STACK.at);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await selectedNode(page))?.label).toBe('PDF text: GA');
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    await page.keyboard.down('Alt');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Alt');
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
    // The chip's arrows work after the pointer went to the chip and back over other objects.
    await page.locator('.oo-pdf-stack-chip').getByRole('button', { name: 'Object above' }).click();
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    await page.locator('.oo-pdf-stack-chip').getByRole('button', { name: 'Object below' }).click();
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    const item = page.locator('.oo-pdf-context-menu').getByRole('menuitem', { name: /Objects here \(3\)/ });
    await expect(item).toBeVisible();
    await item.click();
    const rows = page.locator('.oo-ui-stack-list [role="menuitemradio"]');
    await expect(rows).toHaveCount(3);
    await rows.nth(2).click();
    await expect.poll(() => chipCount(page)).toBe('3 / 3');
  });

  test('a small object under a large zone is the click target, and hover shows it', async ({ page }) => {
    await page.locator('.oo-pdf-sheet').nth(1).scrollIntoViewIfNeeded();
    const point = await at(page, SELECTION_STACK.manhole, 1);
    await page.mouse.move(point.x, point.y);
    await page.mouse.move(point.x + 1, point.y + 1);
    await page.waitForTimeout(200);
    const hovered = await page.evaluate(([x, y]) => {
      const marked = document.querySelector('.is-hover-target');
      if (marked) return marked.getAttribute('data-selection-key');
      return document.elementFromPoint(x, y)?.closest('[data-selection-key]')?.getAttribute('data-selection-key') || null;
    }, [point.x + 1, point.y + 1]);
    const ranked = await page.evaluate(([x, y]) => (window as any).__fernworkPdfStackAt(x, y), [point.x + 1, point.y + 1]);
    expect(hovered, 'hover shows the first object of the hit rule').toBe(ranked[0].key);
    await page.mouse.click(point.x + 1, point.y + 1);
    await expect.poll(async () => (await selectedNode(page))?.key).toBe(hovered);
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
  });
});

// A click that comes before the worker has described the page waits for its objects and is then replayed at its point
// (PDF-P3). On dense plan A page 2 the replay ran in the first frame after the objects were rendered, before the effect
// that mounts objects at the pointer was installed: it hit the page canvas, a marquee of no size, and selected nothing
// (`pdf-time-budgets` › "dense plan A: move"). The replay now mounts the objects at its point itself. The worker's
// inspection is held here until the click is in, so the click always comes first, on 45 000 objects (below the
// progressive ceiling of 50 000). The frame order depends on how long the page renders: this page did not hit it before
// the fix, the dense plan A case did.
test('a click before a dense page is inspected selects the object under it', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const held: [Worker, unknown[]][] = [];
    (window as any).__holdInspection = true;
    (window as any).__releaseInspection = () => {
      (window as any).__holdInspection = false;
      for (const [worker, args] of held.splice(0)) Worker.prototype.postMessage.apply(worker, args as any);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: any[]) {
      if ((window as any).__holdInspection && args[0]?.type === 'inspectPage') { held.push([this, args]); return; }
      return post.apply(this, args as any);
    };
  });
  const file = testInfo.outputPath('dense-grid-45k.pdf');
  await denseGridFixture(file, { cols: 250, rows: 180, size: 1, pitch: 2, x0: 40, y0: 40 });
  await gotoEditor(page);
  await openPdf(page, file, { timeout: 120_000 });
  await startEditPdf(page);
  expect(await page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.inspectedPageCount || 0),
    'the page is not inspected before the click').toBe(0);
  const block = await at(page, { x: BLOCK.x + BLOCK.w / 2, y: BLOCK.y + BLOCK.h - 12 });
  await page.mouse.click(block.x, block.y);
  await page.waitForTimeout(300);
  await page.evaluate(() => (window as any).__releaseInspection());
  await expect.poll(async () => (await selectedNode(page))?.label, { timeout: 20_000 }).toMatch(/Shape|Rectangle/);
  const scale = (await page.locator('.oo-pdf-sheet').first().boundingBox())!.width / PAGE.w;
  await expect.poll(async () => (await page.locator('.oo-pdf-viewport .oo-pdf-native-object.is-selected').first().boundingBox())?.width,
    { message: 'the block is selected' }).toBeCloseTo(BLOCK.w * scale, 0);
  expect(await mounted(page), 'the page mounts only the objects near the pointer').toBeLessThan(200);
});

test('a touch tap on a dense page selects without a hover first', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...deviceOptions('phone'), viewport: { width: 390, height: 740 }, baseURL,
    storageState: { cookies: [], origins: [{ origin: baseURL!, localStorage: [
      { name: 'oo-cookie-dismissed-v1', value: '1' }, { name: 'oo-pdf-dense-overlay', value: 'always' }] }] } });
  const page = await context.newPage();
  try {
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page, true);
    const point = await at(page, SELECTION_STACK.at);
    await page.locator('.oo-pdf-viewport').evaluate((viewport: HTMLElement, y) => { viewport.scrollTop += y - 300; }, point.y);
    const target = await at(page, SELECTION_STACK.at);
    await page.touchscreen.tap(target.x, target.y);
    const card = page.locator('.oo-pdf-phone-card');
    await expect(card).toBeVisible();
    await expect(card.locator('.oo-ui-stack-count')).toHaveText('1 / 3');
  } finally {
    await context.close();
  }
});

// A medium-sized plan can already exceed the DOM budget: each filled path has a hit
// surface and a separate outline. Keep the same budget as the private ultrawide plan.
test('956 paths on an ultrawide sheet stay below the DOM budget and remain selectable', async ({ page }, testInfo) => {
  const file = testInfo.outputPath('wide-grid.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([4200, 620]);
  const ops = ['0 0.4 0.6 rg'];
  for (let i = 0; i < 956; i++) {
    // 560 paths in the left window and the remaining 396 at the far end of the plan.
    const n = i < 560 ? i : i - 560;
    ops.push(`${(i < 560 ? 40 : 3300) + (n % 28) * 26} ${40 + Math.floor(n / 28) * 26} 18 18 re f`);
  }
  sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(ops.join('\n'))));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 400; i++) {
    sheet.drawText(String(i), { font, size: 7, x: 810 + i % 20 * 19, y: 40 + Math.floor(i / 20) * 26 });
  }
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, file);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.[0]?.objectCount)).toBe(956 + 400);
  await startEditPdf(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  for (const right of [false, true]) {
    await surface.evaluate((el, right) => {
      el.scrollIntoView({ block: 'center', inline: right ? 'end' : 'start', behavior: 'instant' });
    }, right);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(surface.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-scale', /\d/);
    const rect = (await surface.boundingBox())!;
    const scale = rect.width / 4200;
    const x = rect.x + ((right ? 3300 : 40) + 10 * 26 + 9) * scale;
    const y = rect.y + (620 - 309) * scale;

    await page.mouse.move(x, y);
    await page.mouse.move(x + 0.5, y + 0.5);
    const key = await page.evaluate(([x, y]) =>
      document.elementFromPoint(x, y)?.closest('.oo-pdf-native-object')?.getAttribute('data-selection-key'), [x, y]);
    const counts = await page.evaluate(() => ({
      total: document.querySelectorAll('*').length,
      paths: document.querySelectorAll('.oo-pdf-native-object.type-path').length,
      textNodes: document.querySelectorAll('.oo-pdf-textbox, .oo-pdf-textbox *').length,
      pathNodes: document.querySelectorAll('.oo-pdf-native-object.type-path, .oo-pdf-native-object.type-path *').length,
      outlines: document.querySelectorAll('.oo-pdf-native-path-outline, .oo-pdf-native-path-outline *').length,
    }));
    console.log('wide-grid', { right, ...counts });
    expect.soft(counts.total, JSON.stringify(counts)).toBeLessThan(5000);
    // Keep every visible hit target keyboard reachable. Only the hovered and
    // selected paths need the extra SVG with the two outline strokes.
    expect.soft(counts.paths).toBeGreaterThanOrEqual(right ? 396 : 560);
    expect.soft(counts.outlines).toBeLessThanOrEqual(6);
    // An idle square needs only the accessible owner, the hit SVG and its
    // path. The inspector already shows the type, even during a drag.
    const idle = await surface.locator('.oo-pdf-native-object.type-path:not(.is-selected):not(:hover)').evaluateAll(nodes =>
      nodes.map(node => ({ named: !!node.getAttribute('aria-label') && !!node.getAttribute('title'),
        size: node.querySelectorAll('*').length + 1 })));
    expect(idle.length).toBeGreaterThan(300);
    expect(idle.every(item => item.named)).toBe(true);
    expect.soft(Math.max(...idle.map(item => item.size))).toBe(3);
    await expect(surface.locator('.oo-pdf-native-object.type-path:hover > .oo-pdf-native-path-outline')).toBeVisible();
    expect(key).toBeTruthy();
    await page.mouse.click(x, y);
    await expect.poll(async () => (await selectedNode(page))?.key).toBe(key);
    await page.screenshot({ path: testInfo.outputPath(right ? 'right.png' : 'left.png') });
    if (!right) {
      const paths = surface.locator('.oo-pdf-native-object.type-path');
      // An imperative drag can mark a path outside the selection and hover.
      const moving = paths.nth(4);
      const outline = moving.locator('.oo-pdf-native-path-outline');
      await expect(outline).toHaveCount(0);
      await moving.evaluate(node => node.classList.add('is-dragging'));
      await expect(outline).toBeVisible();
      await moving.evaluate(node => node.classList.remove('is-dragging'));
      await expect(outline).toHaveCount(0);
      await paths.first().focus();
      for (const index of [1, 2]) {
        await page.keyboard.press('Tab');
        // The selected path's rotation button is itself a keyboard stop.
        if (await paths.nth(index - 1).locator('.oo-pdf-rotate-handle:focus').count()) await page.keyboard.press('Tab');
        await expect(paths.nth(index)).toBeFocused();
        await expect(paths.nth(index).locator('.oo-pdf-native-path-outline')).toBeVisible();
      }
    }
  }
});
