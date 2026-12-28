// Objects stacked at one point (PDF-A17, variant A) and the phone's selection card (PDF-F14, variant A).
// One hit rule decides click, hover, the stack list, Alt+click and N: a line near the pointer before the inside of an
// area, the smallest area first, a page-sized plan image or scan never by a click. The chip "name n / m" with ↑ ↓ and a
// list sits next to the selection (desktop) or in the selection card (phone); the old "click again to cycle" hint is
// gone. Fixture: support/selection-fixtures.mjs.
import { existsSync } from 'node:fs';
import { test, expect, Page } from '@playwright/test';
import { deviceOptions, gotoEditor, openPdf, editorState } from './support/editor';
import { selectionFixture, SELECTION_STACK } from './support/selection-fixtures.mjs';
import { privatePdf, MISSING_PRIVATE_PDF } from './util';

type Point = { x: number; y: number };
const CAD_PLAN = privatePdf('cad-plan');

async function startEditPdf(page: Page, tap = false) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await (tap ? main.tap() : main.click());
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
}

async function at(page: Page, point: Point, pageIndex = 0) {
  const sheet = page.locator('.oo-pdf-sheet').nth(pageIndex);
  const box = (await sheet.boundingBox())!;
  const scale = box.width / 842;
  return { x: box.x + point.x * scale, y: box.y + (595 - point.y) * scale };
}

/** The selected object's node: its label and kind. */
async function selectedNode(page: Page) {
  return page.evaluate(() => {
    const node = [...document.querySelectorAll('.oo-pdf-viewport [data-selection-key]')]
      .find(item => item.classList.contains('is-selected') || item.getAttribute('aria-pressed') === 'true');
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return { key: node.getAttribute('data-selection-key'), label: node.getAttribute('aria-label') || '', area: rect.width * rect.height,
      fullPage: node.classList.contains('is-full-page-object') };
  });
}

/** Alt+click (Alt+Shift+click): Playwright's mouse.click has no modifiers, so the keys are held around it. */
async function altClick(page: Page, point: Point, shift = false) {
  await page.keyboard.down('Alt');
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(point.x, point.y);
  if (shift) await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
}

async function chipCount(page: Page) {
  return (await page.locator('.oo-pdf-stack-chip .oo-ui-stack-count').textContent().catch(() => ''))?.trim() || '';
}

async function insideViewport(page: Page, selector: string) {
  return page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().width > 0).every(node => {
    const r = node.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
  }));
}

test.describe('stacked objects on the desktop (PDF-A17)', () => {
  test.use({ ...deviceOptions('desktop') });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page);
  });

  test('a click takes the text, Alt+click goes down the stack and the chip follows; no "click again" hint', { tag: '@critical' }, async ({ page }) => {
    const point = await at(page, SELECTION_STACK.at);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await selectedNode(page))?.label).toBe('PDF text: GA');
    await expect(page.locator('.oo-pdf-stack-chip')).toBeVisible();
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    expect(await insideViewport(page, '.oo-pdf-stack-chip'), 'chip inside the window').toBe(true);
    await expect(page.locator('.oo-pdf-hit-cycle-hint')).toHaveCount(0);
    await expect(page.getByText(/click again to cycle/)).toHaveCount(0);

    await altClick(page, point);
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
    const second = await selectedNode(page);
    expect(second?.label).not.toBe('PDF text: GA');
    await altClick(page, point);
    await expect.poll(() => chipCount(page)).toBe('3 / 3');
    await altClick(page, point, true);
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
    expect((await selectedNode(page))?.key).toBe(second?.key);
    // The arrows of the chip and N / Shift+N.
    await page.locator('.oo-pdf-stack-chip').getByRole('button', { name: 'Object above' }).click();
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    await expect(page.locator('.oo-pdf-stack-chip').getByRole('button', { name: 'Object above' })).toBeDisabled();
    await page.mouse.move(point.x + 300, point.y - 200);
    // Text is selected: N types into it. Step to a shape first, then N works.
    await page.locator('.oo-pdf-stack-chip').getByRole('button', { name: 'Object below' }).click();
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
    await page.keyboard.press('n');
    await expect.poll(() => chipCount(page)).toBe('3 / 3');
    await page.keyboard.press('Shift+N');
    await expect.poll(() => chipCount(page)).toBe('2 / 3');
  });

  test('the hit rule: a line near the pointer before the area under it, the inside of an area otherwise', async ({ page }) => {
    const edge = await at(page, SELECTION_STACK.garageEdge);
    await page.mouse.click(edge.x, edge.y);
    const garage = await selectedNode(page);
    expect(garage?.label, 'the garage outline').toMatch(/Shape|Path/);
    const parkingPoint = await at(page, SELECTION_STACK.parking);
    await page.keyboard.press('Escape');
    await page.mouse.click(parkingPoint.x, parkingPoint.y);
    await expect.poll(async () => (await selectedNode(page))?.key).not.toBe(garage?.key);
    const parking = await selectedNode(page);
    expect(parking!.area, 'the parking area is larger than the garage').toBeGreaterThan(garage!.area);
  });

  test('a small object under a large zone is the click target, and hover shows it; the scan is never clicked', { tag: '@critical' }, async ({ page }) => {
    const manhole = await at(page, SELECTION_STACK.manhole, 1);
    await page.locator('.oo-pdf-sheet').nth(1).scrollIntoViewIfNeeded();
    const point = await at(page, SELECTION_STACK.manhole, 1);
    void manhole;
    await page.mouse.move(point.x, point.y);
    await page.mouse.move(point.x + 1, point.y + 1);
    await page.waitForTimeout(200);
    // What shows the hover outline: the hover target where the hit rule overrides the topmost object, else the topmost.
    const hovered = await page.evaluate(([x, y]) => {
      const marked = document.querySelector('.is-hover-target');
      if (marked) return marked.getAttribute('data-selection-key');
      return document.elementFromPoint(x, y)?.closest('[data-selection-key]')?.getAttribute('data-selection-key') || null;
    }, [point.x + 1, point.y + 1]);
    const ranked = await page.evaluate(([x, y]) => (window as any).__fernworkPdfStackAt(x, y), [point.x + 1, point.y + 1]);
    expect(hovered, 'hover shows the first object of the hit rule').toBe(ranked[0].key);
    await page.mouse.click(point.x + 1, point.y + 1);
    await expect.poll(async () => (await selectedNode(page))?.key).toBe(hovered);
    expect((await selectedNode(page))!.area).toBeLessThan(2000);
    // The stack: manhole, zone, scan (the scan is listed, never clicked).
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    await page.locator('.oo-pdf-stack-chip .oo-ui-stack-name').click();
    const rows = page.locator('.oo-ui-stack-list [role="menuitemradio"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(2)).toContainText('page image');
    await rows.nth(1).hover();
    await expect(page.locator('.oo-pdf-viewport .is-stack-preview')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-viewport .is-stack-preview > .oo-pdf-native-path-outline')).toBeVisible();
    expect(await insideViewport(page, '.oo-ui-stack-list'), 'list inside the window').toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('.oo-ui-stack-list')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-viewport .is-stack-preview')).toHaveCount(0);

    const scanOnly = await at(page, SELECTION_STACK.scanOnly, 1);
    await page.mouse.click(scanOnly.x, scanOnly.y);
    await page.waitForTimeout(400);
    expect(await selectedNode(page), 'a click on the scan selects nothing').toBeNull();
    await altClick(page, scanOnly);
    await expect.poll(async () => (await selectedNode(page))?.fullPage, { message: 'Alt+click reaches the scan' }).toBe(true);
  });

  test('Alt over a stack on the selection previews the next object; elsewhere Alt shows distances', async ({ page }) => {
    const point = await at(page, SELECTION_STACK.at);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    await page.mouse.move(point.x + 1, point.y);
    await page.keyboard.down('Alt');
    await page.mouse.move(point.x + 2, point.y);
    await expect(page.locator('.oo-ui-pointer-chip')).toContainText('Alt+click');
    await expect(page.locator('.oo-pdf-viewport .is-stack-preview')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-alt-distances-label')).toHaveCount(0);
    const far = await at(page, { x: 700, y: 520 });
    await page.mouse.move(far.x, far.y, { steps: 3 });
    await expect(page.locator('.oo-pdf-viewport .is-stack-preview')).toHaveCount(0);
    await expect.poll(() => page.locator('.oo-pdf-alt-distances-label').count()).toBeGreaterThan(0);
    await page.keyboard.up('Alt');
  });

  test('the context menu lists the objects here with the same list', async ({ page }) => {
    const point = await at(page, SELECTION_STACK.at);
    await page.mouse.click(point.x, point.y);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    const item = page.locator('.oo-pdf-context-menu').getByRole('menuitem', { name: /Objects here \(3\)/ });
    await expect(item).toBeVisible();
    await expect(page.locator('.oo-pdf-context-menu').getByText('Select object below')).toHaveCount(0);
    await item.click();
    const rows = page.locator('.oo-ui-stack-list [role="menuitemradio"]');
    await expect(rows).toHaveCount(3);
    await rows.nth(2).click();
    await expect.poll(() => chipCount(page)).toBe('3 / 3');
  });
});

// A press that comes while the page's objects are on the page but its text rows are not (PDF-P3): the text rows come
// from a later PDF.js pass, on a busy machine after the shapes are drawn. A click on the label then landed on the shape
// under it and took the shape (the critical runs of 11/12 Nov 2026 with four workers: "Shape", the card "2 / 3").
// PDF.js's text pass is held here until the press is in, so the press always comes first.
async function holdTextPass(page: Page) {
  await page.addInitScript(() => {
    const held: [Worker, unknown[]][] = [];
    let holding = true;
    (window as any).__heldTextContent = () => held.length;
    (window as any).__releaseTextContent = () => {
      holding = false;
      for (const [worker, args] of held.splice(0)) Worker.prototype.postMessage.apply(worker, args as any);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: any[]) {
      if (holding && args[0]?.action === 'GetTextContent') { held.push([this, args]); return; }
      return post.apply(this, args as any);
    };
  });
}

/** The garage and the parking area are on the page at the point, the label's text row is not; the text pass is held. */
async function onlyShapesAt(page: Page, point: Point) {
  // U1c: with the PDFium text source the label is a line of the page's inspection, there with the shapes: the press
  // never comes before it, and the click must take it all the same.
  const state = () => page.evaluate(([x, y]) => {
    const pdfium = Boolean(document.querySelector('.oo-pdf-textbox[data-source-id*=":txt:native:"]'));
    return { pdfium, ok: (window as any).__fernworkPdfStackAt(x, y).length === (pdfium ? 3 : 2) };
  }, [point.x, point.y]);
  await expect.poll(async () => (await state()).ok).toBe(true);
  if (!(await state()).pdfium) {
    expect(await page.evaluate(() => (window as any).__heldTextContent()), 'the text pass is held').toBeGreaterThan(0);
  }
}

test.describe('a press before the text rows are read (PDF-P3)', () => {
  test.use({ ...deviceOptions('desktop') });
  test('a click on the label before its text row exists takes the text, not the shape under it', { tag: '@critical' }, async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await holdTextPass(page);
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page);
    const point = await at(page, SELECTION_STACK.at);
    await onlyShapesAt(page, point);
    await page.mouse.click(point.x, point.y);
    await page.evaluate(() => (window as any).__releaseTextContent());
    await expect.poll(async () => (await selectedNode(page))?.label).toBe('PDF text: GA');
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''), 'the shape under the press is not focused')
      .not.toBe('Shape');
    // The list marks the text as the click's first hit, as for a press after the text rows.
    await page.locator('.oo-pdf-stack-chip .oo-ui-stack-name').click();
    await expect(page.locator('.oo-ui-stack-list [role="menuitemradio"]').filter({ hasText: 'first hit' })).toContainText('GA');
  });

  // Review F7 (U1c part 2): with the PDFium text source the label comes with the page's inspection, so the test above
  // no longer presses before the text exists. Here the page's inspection (and the PDF.js text pass) are held: the press
  // comes before any object or line of the page, with the switch off and on, and must take the text all the same.
  test('a click on the label before the page is inspected takes the text, not the shape under it', { tag: '@critical' }, async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
      const w = window as any;
      const held: (() => void)[] = [];
      w.__holdInspections = false;
      w.__heldInspections = () => held.length;
      w.__releaseInspections = () => { w.__holdInspections = false; for (const send of held.splice(0)) send(); };
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, ...args: any[]) {
        if (w.__holdInspections && args[0]?.type === 'inspectPage') { held.push(() => post.apply(this, args as any)); return; }
        return post.apply(this, args as any);
      };
    });
    await holdTextPass(page);
    await gotoEditor(page);
    await page.evaluate(() => { (window as any).__holdInspections = true; });
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(await selectionFixture());
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
      return !!canvas && canvas.width > 0;
    }, undefined, { timeout: 60_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
    await startEditPdf(page);
    const point = await at(page, SELECTION_STACK.at);
    expect(await page.evaluate(() => (window as any).__heldInspections()), 'the page inspection is held').toBeGreaterThan(0);
    expect(await page.evaluate(([x, y]) => (window as any).__fernworkPdfStackAt(x, y).length, [point.x, point.y]),
      'nothing of the page is known at the press').toBe(0);
    await page.mouse.click(point.x, point.y);
    expect((await editorState(page)).selection, 'the press waits').toBeNull();
    await page.evaluate(() => { (window as any).__releaseInspections(); (window as any).__releaseTextContent(); });
    await expect.poll(async () => (await selectedNode(page))?.label, { timeout: 30_000 }).toBe('PDF text: GA');
    await expect.poll(() => chipCount(page)).toBe('1 / 3');
    expect((await editorState(page)).selection?.type).toBe('text');
  });

  test('a tap on the label before its text row exists takes the text: the card says 1 / 3', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ ...deviceOptions('phone'), viewport: { width: 390, height: 740 }, baseURL,
      storageState: { cookies: [], origins: [{ origin: baseURL!, localStorage: [{ name: 'oo-cookie-dismissed-v1', value: '1' }] }] } });
    const page = await context.newPage();
    try {
      await holdTextPass(page);
      await gotoEditor(page);
      await openPdf(page, await selectionFixture());
      await startEditPdf(page, true);
      const point = await at(page, SELECTION_STACK.at);
      await page.locator('.oo-pdf-viewport').evaluate((viewport: HTMLElement, y) => { viewport.scrollTop += y - 300; }, point.y);
      const target = await at(page, SELECTION_STACK.at);
      await onlyShapesAt(page, target);
      await page.touchscreen.tap(target.x, target.y);
      await page.evaluate(() => (window as any).__releaseTextContent());
      const card = page.locator('.oo-pdf-phone-card');
      await expect(card).toBeVisible();
      await expect(card.locator('.oo-ui-stack-count')).toHaveText('1 / 3');
      expect((await editorState(page)).selection?.type).toBe('text');
    } finally {
      await context.close();
    }
  });
});

test.describe('stacked objects on a phone: the selection card (PDF-F14)', () => {
  for (const width of [390, 320]) {
    test(`one card with the stack and the tools, nothing covered, ${width} px`, width === 390 ? { tag: '@critical' } : {}, async ({ browser, baseURL }) => {
      const context = await browser.newContext({ ...deviceOptions('phone'), viewport: { width, height: 740 }, baseURL,
        storageState: { cookies: [], origins: [{ origin: baseURL!, localStorage: [{ name: 'oo-cookie-dismissed-v1', value: '1' }] }] } });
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
        // Between the two taps of a double tap the card lets the finger through to the page (tap-pause.js, 320 ms).
        await expect(page.locator('.oo-pdf-phone-card.is-fresh')).toHaveCount(0);
        expect(await insideViewport(page, '.oo-pdf-phone-card'), 'card inside the window').toBe(true);
        expect((await card.textContent()) || '', 'touch texts never say click').not.toMatch(/click/i);
        // One surface: no docked mini toolbar or Properties peek on top of the card.
        await expect(page.locator('.oo-pdf-mini-toolbar:not(.is-in-card)').filter({ visible: true })).toHaveCount(0);
        await expect(page.locator('.oo-pdf-inspector.is-sheet-peek')).toHaveCount(0);
        // Every control of the card is reachable: elementFromPoint at its centre hits it.
        // (Controls scrolled out of the card's tool row are not on screen; the row says so with its fading edge.)
        const covered = await card.locator('button').evaluateAll(nodes => nodes.filter(node => {
          const r = node.getBoundingClientRect();
          if (!r.width) return false;
          const row = node.closest('.oo-ui-card-tools')?.getBoundingClientRect();
          if (row && (r.left + r.width / 2 < row.left || r.left + r.width / 2 > row.right)) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !(hit && (hit === node || node.contains(hit)));
        }).map(node => node.getAttribute('aria-label') || node.textContent));
        expect(covered, 'covered controls in the card').toEqual([]);
        const before = (await editorState(page)).selection?.sourceId;
        await card.getByRole('button', { name: 'Object below' }).tap();
        await expect.poll(async () => (await editorState(page)).selection?.sourceId).not.toBe(before);
        await expect(card.locator('.oo-ui-stack-count')).toHaveText('2 / 3');
        // The list opens inside the window and says nothing about clicking.
        await card.locator('.oo-ui-stack-name').tap();
        const list = page.locator('.oo-ui-stack-list');
        await expect(list).toBeVisible();
        await page.waitForTimeout(300);
        expect(await insideViewport(page, '.oo-ui-stack-list')).toBe(true);
        expect((await list.textContent()) || '').not.toMatch(/click/i);
        await list.locator('[role="menuitemradio"]').nth(0).tap();
        await expect(card.locator('.oo-ui-stack-count')).toHaveText('1 / 3');
        // Pulled up, the card becomes the Properties sheet: the card goes away, the sheet keeps the stack switcher.
        await card.locator('.oo-ui-card-head').getByRole('button', { name: 'Show properties' }).tap();
        await expect(page.locator('.oo-pdf-inspector.is-sheet')).toBeVisible();
        await expect(page.locator('.oo-pdf-phone-card')).toHaveCount(0);
        await expect(page.locator('.oo-pdf-inspector .oo-ui-stack-count')).toHaveText('1 / 3');
        await expect(page.locator('.oo-pdf-mini-toolbar:not(.is-in-card)').filter({ visible: true })).toHaveCount(0);
      } finally {
        await context.close();
      }
    });
  }
});

test.describe('the hit rule on the CAD plan (PDF-A17, private)', () => {
  test.use({ ...deviceOptions('desktop') });
  test('a click on the diagonal road takes its outline, never the sheet frame, and hover agrees', async ({ page }) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(180_000);
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await gotoEditor(page);
    await openPdf(page, CAD_PLAN!, { timeout: 150_000 });
    const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
    await level.click();
    await page.getByRole('button', { name: /Fit width/ }).filter({ visible: true }).first().click();
    await page.waitForTimeout(800);
    await startEditPdf(page);
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    const point = { x: sheet.x + 1680 * sheet.width / 5105.28, y: sheet.y + 1217 * sheet.width / 5105.28 };
    await page.mouse.move(point.x - 2, point.y);
    await page.mouse.move(point.x, point.y);
    await page.waitForTimeout(300);
    const hovered = await page.locator('.is-hover-target').getAttribute('data-selection-key').catch(() => null);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await selectedNode(page))?.key ?? null).not.toBeNull();
    const selected = await selectedNode(page);
    expect(selected!.fullPage, 'not a page-sized object').toBe(false);
    if (hovered) expect(selected!.key, 'hover showed what the click selected').toBe(hovered);
    await expect(page.locator('.oo-pdf-stack-chip')).toBeVisible();
    await page.locator('.oo-pdf-stack-chip .oo-ui-stack-name').click();
    const first = page.locator('.oo-ui-stack-list [role="menuitemradio"]').filter({ hasText: 'first hit' });
    await expect(first).toHaveAttribute('aria-checked', 'true');
  });
});
