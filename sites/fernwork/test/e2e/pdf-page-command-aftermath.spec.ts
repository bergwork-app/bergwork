// After a page command, everything still works (PDF-T8, against PDF-F16 and PDF-F17): after deleting, moving,
// rotating or inserting a page, each kind of write is done once on a page whose index changed (change text, place a
// measurement, set a scale, calibrate, place a stamp) without an error, and zooming in brings sharp tiles.
//
// "Sharp" is read from the editor's tile layer, not guessed from pixels: the page canvas says
// data-tile-covered="true" once tiles of the current zoom and document revision cover the visible part, and every
// visible tile carries its data-render-scale, which must reach zoom × devicePixelRatio (a blurry page is the scaled
// overview without tiles, or tiles of an older scale).
//
// Runs on the synthetic 3-page plan (always) and on the private dense plan dense-plan-a (PDF-F15/F16/F17).
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { scaleButton, setScale } from './support/measure-ui';
import { selectionFixture } from './support/selection-fixtures.mjs';
import { gotoEditor, openPdf, planFixture, mixedSizesFixture, shippedDefaults, DENSE_PLAN_A, recordToasts, Recorder, editorState, waitIdle, zoomTo, resetChrome, appendReport } from './support/editor';

test.use({ trace: 'off', video: 'off' });

const nextPaint = (page: Page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Screen point at a fraction of a page sheet (independent of the page's size and rotation). */
async function sheetPoint(page: Page, index: number, fx: number, fy: number) {
  const sheet = page.locator('.oo-pdf-sheet').nth(index);
  await sheet.scrollIntoViewIfNeeded();
  await nextPaint(page);
  const box = await sheet.boundingBox();
  if (!box) throw new Error(`page ${index + 1} not on screen`);
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

async function choose(page: Page, group: 'add' | 'markup', label: string) {
  const host = `.oo-pdf-tool-group-${group}`;
  const trigger = page.locator(`${host} > .oo-pdf-chrome-button[aria-haspopup]`).first();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: label, exact: true }).click();
}

async function goToPage(page: Page, number: number) {
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill(String(number));
  await field.press('Enter');
  await expect.poll(async () => (await editorState(page)).pageIndex).toBe(number - 1);
}

async function pagesPanelAction(page: Page, pageNumber: number, action: 'Delete page' | 'Move down') {
  const pages = page.locator('.oo-pdf-topbar-pages-control');
  if (await pages.getAttribute('aria-pressed') !== 'true') await pages.click();
  const drawer = page.locator('.oo-pdf-drawer.is-open');
  await drawer.getByRole('button', { name: `Page ${pageNumber}`, exact: true }).click();
  await drawer.getByRole('button', { name: action, exact: true }).click();
  await drawer.locator('.oo-pdf-drawer-head [aria-label="Close"]').click();
}

async function runPaletteCommand(page: Page, label: string) {
  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('.oo-pdf-command-palette');
  await expect(palette).toBeVisible();
  await palette.locator('input').fill(label);
  await palette.getByRole('option', { name: label }).first().click();
}

function report(name: string, problems: string[]) {
  const text = problems.length ? `${name}:\n${problems.map(line => `  - ${line}`).join('\n')}` : `${name}: ok`;
  appendReport('page-command-aftermath', text);
  void test.info().attach('aftermath.txt', { body: text, contentType: 'text/plain' });
}

interface PageCommand {
  name: string;
  /** Runs the command; returns the index of the page the writes go to (one whose index changed). */
  run(page: Page): Promise<number>;
  pagesAfter: number;
}

const COMMANDS: PageCommand[] = [
  { name: 'delete the first page', pagesAfter: 2, run: async page => { await pagesPanelAction(page, 1, 'Delete page'); return 0; } },
  { name: 'move the first page down', pagesAfter: 3, run: async page => { await pagesPanelAction(page, 1, 'Move down'); return 0; } },
  { name: 'rotate the first page', pagesAfter: 3, run: async page => {
    await goToPage(page, 1);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Rotate page right', exact: true }).click();
    return 0;
  } },
  { name: 'insert a blank page before the first', pagesAfter: 4, run: async page => {
    await goToPage(page, 1);
    await runPaletteCommand(page, 'Insert blank page before this one');
    return 1;
  } },
];

interface Write { name: string; run(page: Page, index: number): Promise<void> }

/** Measurement items drawn on one page (stamps are measure items with is-stamp). */
const itemsOn = (page: Page, index: number, stamp: boolean) =>
  page.locator('.oo-pdf-sheet').nth(index).locator(stamp ? '.oo-pdf-measure-item.is-stamp' : '.oo-pdf-measure-item:not(.is-stamp)').count();

async function placeMeasurement(page: Page, index: number) {
  await choose(page, 'markup', 'Distance');
  const before = await itemsOn(page, index, false);
  const a = await sheetPoint(page, index, 0.3, 0.62);
  const b = await sheetPoint(page, index, 0.62, 0.62);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  // On the page it was drawn on, not on the page that had this index before the command.
  await expect.poll(() => itemsOn(page, index, false), { timeout: 60_000, message: 'measurement shown on its page' }).toBeGreaterThan(before);
}

const WRITES: Write[] = [
  { name: 'change text', run: async (page, index) => {
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
    const sheet = page.locator('.oo-pdf-sheet').nth(index);
    await sheet.scrollIntoViewIfNeeded();
    // The synthetic plan has its own text line; a real plan takes its first editable text.
    const box = sheet.locator('.oo-pdf-textbox[data-source-text^="Editable text line"], .oo-pdf-textbox[data-source-text]').first();
    await expect(box).toBeVisible({ timeout: 20_000 });
    const before = await page.evaluate(() => Number((globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.engine?.revision ?? 0));
    await box.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await editor.evaluate((node: HTMLTextAreaElement) => { node.setSelectionRange(0, 0); document.execCommand('insertText', false, 'Checked: '); });
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.engine?.revision ?? 0),
      { timeout: 60_000 }).toBeGreaterThan(before);
  } },
  { name: 'place a measurement', run: placeMeasurement },
  { name: 'set the scale 1:500', run: async (page, index) => {
    await sheetPoint(page, index, 0.5, 0.5);
    await choose(page, 'markup', 'Distance');
    // The measurement placed before is there: the scale asks whether it changes too.
    await setScale(page, '500', 'existing');
    await expect(scaleButton(page)).toContainText('1 : 500', { timeout: 60_000 });
    await page.keyboard.press('Escape');
  } },
  { name: 'calibrate', run: async (page, index) => {
    await choose(page, 'markup', 'Calibrate scale');
    const a = await sheetPoint(page, index, 0.3, 0.7);
    const b = await sheetPoint(page, index, 0.6, 0.7);
    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);
    const dialog = page.getByRole('dialog', { name: 'Calibrate scale' });
    await dialog.getByRole('textbox', { name: 'Real length' }).fill('25');
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 120_000 });
  } },
  { name: 'place a stamp', run: async (page, index) => {
    await choose(page, 'markup', 'Stamp');
    const before = await itemsOn(page, index, true);
    const point = await sheetPoint(page, index, 0.5, 0.35);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => itemsOn(page, index, true), { timeout: 120_000, message: 'stamp shown on its page' }).toBeGreaterThan(before);
  } },
];

/** Runs every write; returns one line per write that failed or showed an error. */
async function runWrites(page: Page, recorder: Recorder, index: number, idleTimeout: number) {
  const problems: string[] = [];
  for (const write of WRITES) {
    recorder.toasts.splice(0);
    recorder.errors.splice(0);
    try {
      await resetChrome(page);
      await write.run(page, index);
      await waitIdle(page, idleTimeout);
    } catch (error) {
      problems.push(`${write.name}: did not complete (${String((error as Error).message).split('\n')[0].slice(0, 160)})`);
    }
    const bad = recorder.toasts.filter(toast => toast.type === 'error' || toast.type === 'warning');
    for (const toast of bad) problems.push(`${write.name}: ${toast.type} toast "${toast.text.slice(0, 160)}"`);
    for (const error of recorder.errors) problems.push(`${write.name}: page error ${error.slice(0, 160)}`);
  }
  await resetChrome(page);
  return problems;
}

/** Zooms in on the page and waits for sharp tiles; returns a problem line or null. */
async function zoomInIsSharp(page: Page, index: number, zoom: number, timeout: number) {
  await page.locator('.oo-pdf-sheet').nth(index).scrollIntoViewIfNeeded();
  const reached = await zoomTo(page, zoom);
  try {
    await expect.poll(() => page.evaluate(() => {
      const ratio = window.devicePixelRatio || 1;
      const state = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf;
      const viewport = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
      const sheets = [...document.querySelectorAll('.oo-pdf-sheet')].filter(sheet => {
        const r = sheet.getBoundingClientRect();
        return r.bottom > viewport.top && r.top < viewport.bottom && r.right > viewport.left && r.left < viewport.right;
      });
      if (!sheets.length) return 'no page on screen';
      for (const sheet of sheets) {
        const canvas = sheet.querySelector('.oo-pdf-page-canvas') as HTMLElement | null;
        if (!canvas) return 'no page canvas';
        if (canvas.dataset.tileCovered !== 'true') return `page not covered by tiles (data-tile-covered=${canvas.dataset.tileCovered})`;
        const tiles = [...sheet.querySelectorAll<HTMLElement>('.oo-pdf-page-tile.is-ready[data-render-priority="visible"]')];
        if (!tiles.length) return 'no ready tiles';
        const low = tiles.find(tile => Number(tile.dataset.renderScale) < state.zoom * ratio * 0.9);
        if (low) return `tile at render scale ${low.dataset.renderScale} for zoom ${state.zoom} × dpr ${ratio}`;
      }
      return 'sharp';
    }), { timeout, intervals: [250, 500, 1000] }).toBe('sharp');
    return null;
  } catch (error) {
    const last = String((error as Error).message).match(/Received: "([^"]+)"/)?.[1] ?? 'not sharp';
    return `zoom ${Math.round(reached * 100)} %: ${last} after ${timeout / 1000} s`;
  }
}

test.describe('after page commands, synthetic plan', () => {
  test('baseline without a page command: every write works and zooming is sharp', async ({ page }) => {
    test.setTimeout(150_000);
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, await planFixture());
    const problems = await runWrites(page, recorder, 0, 30_000);
    const blur = await zoomInIsSharp(page, 0, 4, 20_000);
    const all = [...problems, ...(blur ? [blur] : [])];
    report('baseline (no page command)', all);
    expect(all).toEqual([]);
  });

  for (const command of COMMANDS) {
    test(`${command.name}, then zoom in and every write`, /^(delete|move|rotate)/.test(command.name) ? { tag: '@critical' } : {}, async ({ page }) => {
      test.setTimeout(180_000);
      const recorder = await recordToasts(page);
      await gotoEditor(page);
      await openPdf(page, await planFixture());
      const index = await command.run(page);
      await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(command.pagesAfter);
      // Zoom in at once, as a user checking the result would; sharp tiles must come (PDF-F16).
      const blur = await zoomInIsSharp(page, index, 4, 20_000);
      await zoomTo(page, 1);
      await waitIdle(page, 60_000);
      const commandErrors = recorder.toasts.filter(toast => toast.type === 'error').map(toast => `${command.name}: error toast "${toast.text}"`);
      const problems = await runWrites(page, recorder, index, 30_000);
      const all = [...commandErrors, ...(blur ? [blur] : []), ...problems];
      report(command.name, all);
      expect(all, all.join('\n')).toEqual([]);
    });
  }
});

test.describe('after page commands, dense private plan', () => {
  test('dense plan A: delete the first page, then zoom in and every write', { tag: '@private-slow' }, async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(600_000);
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
    await pagesPanelAction(page, 1, 'Delete page');
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(1);
    // Zoom in at once; on this plan the tiles never come (PDF-F16).
    const blur = await zoomInIsSharp(page, 0, 4, 60_000);
    await zoomTo(page, 1);
    // The delete's own commit time is PDF-F15 (pdf-time-budgets.spec.ts); here only what follows counts.
    await waitIdle(page, 180_000).catch(() => {});
    const problems = await runWrites(page, recorder, 0, 90_000);
    const all = [...(blur ? [blur] : []), ...problems];
    report('dense-plan-a: delete the first page', all);
    expect(all, all.join('\n')).toEqual([]);
  });
});

// PDF-F38: a page command and its Undo leave no selection that was not there before: no object selected, no selection frame
// (visible or not) and no mini toolbar on any page.
const FIXTURES: { name: string; path: () => Promise<string> | string }[] = [
  { name: 'plan', path: planFixture },
  { name: 'selection fixture (page-sized image on page 2)', path: selectionFixture },
];
if (existsSync(DENSE_PLAN_A)) FIXTURES.push({ name: 'dense plan A', path: () => DENSE_PLAN_A });
for (const fixture of FIXTURES) {
  for (const command of ['delete page 2', 'rotate page 2 right']) {
    test(`Undo of "${command}" leaves no selection: ${fixture.name}`, { tag: fixture.name === 'plan' ? ['@critical'] : [] }, async ({ browser, baseURL }) => {
      test.setTimeout(240_000);
      const context = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!), viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      await gotoEditor(page);
      await openPdf(page, await fixture.path(), { timeout: 120_000 });
      const nothingSelected = async () => page.evaluate(() => {
        const state = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf;
        const frames = [...document.querySelectorAll('.oo-pdf-viewport .is-selected, .oo-pdf-multi-selection, .oo-pdf-shape-frame')]
          .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0).length;
        return { selection: state?.selection ?? null, frames, bars: document.querySelectorAll('.oo-pdf-mini-toolbar').length };
      });
      // With Edit PDF on, as in the session that found it.
      await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
      await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.tool)).toBe('select');
      expect(await nothingSelected(), 'nothing selected at the start').toEqual({ selection: null, frames: 0, bars: 0 });
      const pages = (await editorState(page)).document!.pageCount;
      if (command.startsWith('delete')) {
        // The Pages panel: click page 2, press Delete (the key, as a user does).
        await page.locator('.oo-pdf-topbar-pages-control').click();
        await page.locator('.oo-pdf-drawer.is-open').getByRole('button', { name: 'Page 2', exact: true }).click();
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(pages - 1);
      } else {
        await goToPage(page, 2);
        await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Rotate page right', exact: true }).click();
        await waitIdle(page, 120_000);
      }
      await waitIdle(page, 120_000).catch(() => {});
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await editorState(page)).history?.future, { timeout: 60_000 }).toBeGreaterThan(0);
      await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(pages);
      await waitIdle(page, 120_000).catch(() => {});
      await page.waitForTimeout(800);
      expect(await nothingSelected(), 'after Undo no object is selected and no frame is left').toEqual({ selection: null, frames: 0, bars: 0 });
      await context.close();
    });
  }
}

// Inbox 2026-11-05 (1c): Reload after a page command. The workspace keeps the document and a journal; after the command the
// document shows the post-command file, while the journal replays the command from revision 0 on the file it began with.
// Opening the session on the post-command file failed ("The last page of a PDF cannot be deleted", later "Native page
// topology requires an exact retained rollback snapshot") and the session did not reopen. Property: after any page command
// (also after its Undo, two of them, or one and a text edit) and a reload the same document comes back (same page count),
// its session is open, no error is shown, and every kind of write works once more.
async function reloadThenEveryWrite(page: Page, recorder: Recorder, name: string, pagesAfter: number, index: number,
  /** Checked after the reload, before the writes; returns a problem line or null. */
  restored: () => Promise<string | null> = async () => null) {
  await waitIdle(page, 60_000);
  // Let the workspace write its record, as a user who reloads a moment later.
  await page.waitForTimeout(2_000);
  recorder.toasts.splice(0);
  recorder.errors.splice(0);
  await page.reload();
  const problems: string[] = [];
  try {
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 45_000 });
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(pagesAfter);
    await waitIdle(page, 60_000);
  } catch (error) {
    const status = await page.locator('.oo-pdf-viewport').getAttribute('data-pdf-session-status').catch(() => null);
    problems.push(`after the reload the session is "${status}" with ${(await editorState(page)).document?.pageCount ?? 'no'} pages instead of open with ${pagesAfter}`);
  }
  for (const toast of recorder.toasts.filter(item => item.type === 'error' || item.type === 'warning')) problems.push(`${toast.type} toast after the reload: "${toast.text.slice(0, 160)}"`);
  for (const error of recorder.errors) problems.push(`page error after the reload: ${error.slice(0, 160)}`);
  if (!problems.length) {
    const missing = await restored();
    if (missing) problems.push(missing);
  }
  if (!problems.length) problems.push(...await runWrites(page, recorder, index, 30_000));
  report(`${name}, reload`, problems);
  expect(problems, problems.join('\n')).toEqual([]);
}

async function openForReload(page: Page) {
  const recorder = await recordToasts(page);
  page.on('dialog', dialog => dialog.accept().catch(() => {}));
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  return recorder;
}

test.describe('reload after page commands, synthetic plan', () => {
  for (const command of COMMANDS) {
    test(`${command.name}, reload, then every write`, async ({ page }) => {
      test.setTimeout(240_000);
      const recorder = await openForReload(page);
      const index = await command.run(page);
      await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(command.pagesAfter);
      await reloadThenEveryWrite(page, recorder, command.name, command.pagesAfter, index);
    });
  }

  test('delete the first page, Undo, reload, then every write', async ({ page }) => {
    test.setTimeout(240_000);
    const recorder = await openForReload(page);
    await COMMANDS[0].run(page);
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(2);
    await waitIdle(page, 60_000);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(3);
    await reloadThenEveryWrite(page, recorder, 'delete the first page, Undo', 3, 1);
  });

  test('two page commands (move the first page down, delete the first page), reload, then every write', async ({ page }) => {
    test.setTimeout(240_000);
    const recorder = await openForReload(page);
    await COMMANDS[1].run(page);
    await waitIdle(page, 60_000);
    await COMMANDS[0].run(page);
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(2);
    await reloadThenEveryWrite(page, recorder, 'move the first page down, delete the first page', 2, 0);
  });

  test('delete the first page and change text, reload: the text change comes back', async ({ page }) => {
    test.setTimeout(240_000);
    const recorder = await openForReload(page);
    await COMMANDS[0].run(page);
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 30_000 }).toBe(2);
    await waitIdle(page, 60_000);
    await WRITES[0].run(page, 0);
    const changed = () => page.locator('.oo-pdf-sheet').nth(0).locator('.oo-pdf-textbox[data-current-text^="Checked: "]');
    await expect(changed()).toHaveCount(1, { timeout: 30_000 });
    await resetChrome(page);
    await reloadThenEveryWrite(page, recorder, 'delete the first page and change text', 2, 0, async () => {
      // Text boxes are shown in Edit PDF.
      await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
      try {
        await expect(changed()).toHaveCount(1, { timeout: 30_000 });
        return null;
      } catch {
        return 'after the reload the changed text line is not on the first page';
      } finally {
        await resetChrome(page);
      }
    });
  });
});


// Seen in the Florian session 2026-11-11 (report 2026-11-11_1214/01): after deleting page 1 of dense plan A and its Undo the dense map
// (page 2) showed the bitmap of page 1, stretched to the map's landscape sheet. The plan fixture's three equal pages hide that. Property:
// after a page command and after its Undo every sheet shows the picture of its own page: the aspect ratio of the page canvas is the
// aspect ratio of its sheet.
async function stretchedSheets(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll('.oo-pdf-sheet')].flatMap(sheet => {
    const box = sheet.getBoundingClientRect();
    const canvas = sheet.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    if (!canvas || !canvas.width || !canvas.height || !box.width || !box.height) return [];
    const ratio = (box.width / box.height) / (canvas.width / canvas.height);
    return Math.abs(ratio - 1) > 0.03
      ? [`page ${Number((sheet as HTMLElement).dataset.pageIndex) + 1}: sheet ${Math.round(box.width)}x${Math.round(box.height)}, its picture ${canvas.width}x${canvas.height}`] : [];
  }));
}
async function sheetsShowTheirPages(page: Page, when: string, timeout = 30_000) {
  let last: string[] = [];
  await expect.poll(async () => { last = await stretchedSheets(page); return last.length; }, { timeout, intervals: [500, 1000], message: `${when}: every sheet shows its own page` }).toBe(0)
    .catch(() => { throw new Error(`${when}: sheets with a stretched picture: ${last.join('; ')}`); });
}

test.describe('every sheet shows its own page after a page command and its Undo', () => {
  for (const command of COMMANDS) {
    test(`${command.name}, then Undo and Redo: pages of different size`, /^delete/.test(command.name) ? { tag: '@critical' } : {}, async ({ page }) => {
      test.setTimeout(240_000);
      await gotoEditor(page);
      await openPdf(page, await mixedSizesFixture());
      await command.run(page);
      await waitIdle(page, 60_000);
      await sheetsShowTheirPages(page, `after "${command.name}"`);
      await page.locator('.oo-pdf-viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(3);
      await waitIdle(page, 60_000).catch(() => {});
      await sheetsShowTheirPages(page, `after Undo of "${command.name}"`);
      await page.keyboard.press('Control+y');
      await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(command.pagesAfter);
      await waitIdle(page, 60_000).catch(() => {});
      await sheetsShowTheirPages(page, `after Redo of "${command.name}"`);
    });
  }

  test('dense plan A: measure, delete page 1, measure, Undo twice (the session sequence)', { tag: '@private-slow' }, async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(600_000);
    await gotoEditor(page);
    await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
    await goToPage(page, 2);
    await waitIdle(page, 120_000).catch(() => {});
    await placeMeasurement(page, 1);
    await waitIdle(page, 120_000).catch(() => {});
    await resetChrome(page);
    await pagesPanelAction(page, 1, 'Delete page');
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 60_000 }).toBe(1);
    await waitIdle(page, 180_000).catch(() => {});
    await placeMeasurement(page, 0);
    await waitIdle(page, 180_000).catch(() => {});
    await resetChrome(page);
    await page.keyboard.press('Control+z');
    await waitIdle(page, 180_000).catch(() => {});
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await editorState(page)).document?.pageCount, { timeout: 120_000 }).toBe(2);
    await waitIdle(page, 180_000).catch(() => {});
    await sheetsShowTheirPages(page, 'after both Undo', 60_000);
  });
});
