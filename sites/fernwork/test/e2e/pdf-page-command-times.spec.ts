// Page commands and their Undo on a dense plan, timed against PDF-XChange on the same machine (PDF-F15, XC-4). The
// plan has a cover page in front of a dense map. Each command is timed from the click (Undo: from Ctrl+Z) until
//   visible  the page panel and the sheets show the new page order (count, rotation)
//   usable   no busy notice, Select enabled, and a click on a known object of the map selects that object (the time
//            of the first such click alone is logged as "click selected after")
//   done     the engine has the new revision and every painted sheet shows it (the finished picture)
// PDF-XChange 11.1 (2026-11-05, same machine): delete page 1 of dense plan A done after 0.28 s, its Undo 0.18 s.
// Measured times go to test-results/system-checks/page-command-times.md.
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { gotoEditor, openPdf, DENSE_PLAN_A, denseTwoPageFixture, editorState, busyNotices, appendReport, resetChrome } from './support/editor';

test.use({ trace: 'off', video: 'off' });

const step = (text: string) => console.log(`[page-command-times] ${new Date().toISOString().slice(11, 23)} ${text}`);
const fmt = (ms: number) => Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : 'never';

async function until(page: Page, check: () => Promise<boolean>, limit: number) {
  const start = Date.now();
  while (Date.now() - start < limit) {
    if (await check()) return Date.now() - start;
    await page.waitForTimeout(20);
  }
  return Infinity;
}

const free = async (page: Page) => (await busyNotices(page)).length === 0 &&
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled();

const engineRevision = (page: Page) => page.evaluate(() =>
  Number((globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.engine?.revision ?? -1));

/** True once every sheet that shows a raster shows `revision` or later. */
const allShown = (page: Page, revision: number) => page.evaluate(min => {
  const sheets = [...document.querySelectorAll('.oo-pdf-sheet')];
  const shown = sheets.map(sheet => Number((sheet.querySelector('[data-shown-revision]') as HTMLElement | null)?.dataset.shownRevision
    ?? (sheet as HTMLElement).dataset.shownRevision ?? -1));
  return shown.length > 0 && shown.some(value => value >= 0) && shown.every(value => value < 0 || value >= min);
}, revision);

async function workerQuiet(page: Page, timeout = 120_000) {
  await expect.poll(() => page.evaluate(() => {
    const entries = (globalThis as any).__fernworkDebugLog?.entries || [];
    const last = [...entries].reverse().find((entry: any) => entry.event === 'engine.response');
    return !last || Date.now() - last.t > 800;
  }), { timeout, intervals: [200] }).toBe(true);
}

async function settled(page: Page) {
  await expect.poll(() => free(page), { timeout: 120_000 }).toBe(true);
  await workerQuiet(page);
  await page.waitForTimeout(3_000);
  await workerQuiet(page);
}

const pagesDrawer = (page: Page) => page.locator('.oo-pdf-drawer.is-open');

async function openPagesPanel(page: Page) {
  const pages = page.locator('.oo-pdf-topbar-pages-control');
  if (await pages.getAttribute('aria-pressed') !== 'true') await pages.click();
  await expect(pagesDrawer(page)).toBeVisible();
}

const thumbCount = (page: Page) => pagesDrawer(page).getByRole('button', { name: /^Page \d+$/ }).count();

/** A point on the map (fractions of its sheet) and what a click there selects. */
interface Target { pageId: string; fx: number; fy: number; key: string }

/** The selected object, as one comparable string (empty when nothing is selected). */
const selectionKey = async (page: Page) => {
  const selection = (await editorState(page)).selection;
  if (!selection) return '';
  // A native object's source ID names the page's index ("<page>:object:p1:o42"), which a page command changes: the
  // same object is the same page ID and object index.
  const samePlace = (value: unknown) => typeof value === 'string' ? value.replace(/:object:p\d+:o/u, ':object:o') : value;
  const { type, id, sourceId, stableId, count } = selection;
  return JSON.stringify({ type, id: samePlace(id), sourceId: samePlace(sourceId), stableId, count });
};

async function sheetIndexOf(page: Page, pageId: string) {
  return page.evaluate(id => [...document.querySelectorAll('.oo-pdf-sheet')]
    .findIndex(sheet => (sheet as HTMLElement).dataset.pageId === id), pageId);
}

async function clickAt(page: Page, target: Target) {
  const index = await sheetIndexOf(page, target.pageId);
  if (index < 0) return false;
  const sheet = page.locator('.oo-pdf-sheet').nth(index);
  await sheet.scrollIntoViewIfNeeded();
  let box = await sheet.boundingBox();
  if (!box) return false;
  let point = { x: box.x + box.width * target.fx, y: box.y + box.height * target.fy };
  // A tall sheet counts as in view while only its top shows. After a page command the map's middle lay 4 px under the
  // window (click at y 724, viewport to 720): the click hit nothing and the step waited 60 s (13.12., rotate-on-dense-
  // plan-sometimes-never-usable). Only when the point is not on this sheet, bring it to the viewport's middle first.
  const scrolled = await page.evaluate(({ x, y, index }) => {
    const sheetNode = document.querySelectorAll('.oo-pdf-sheet')[index];
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
    if (!sheetNode || !viewport || document.elementFromPoint(x, y)?.closest('.oo-pdf-sheet') === sheetNode) return false;
    const r = viewport.getBoundingClientRect();
    viewport.scrollBy(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    return true;
  }, { ...point, index });
  if (scrolled) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    box = await sheet.boundingBox();
    if (!box) return false;
    point = { x: box.x + box.width * target.fx, y: box.y + box.height * target.fy };
    console.log(`[page-command-times] click point scrolled into view: ${Math.round(point.x)},${Math.round(point.y)}`);
  }
  await page.mouse.click(point.x, point.y);
  return point;
}

/** Where the map is and what lies under a click point: the page's mounted objects against the inspection's answer. */
const layoutAt = (page: Page, pageId: string, point: { x: number; y: number } | null) => page.evaluate(({ id, at }) => {
  const round = (r: DOMRect) => [r.x, r.y, r.width, r.height].map(Math.round).join(',');
  const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
  const sheets = [...document.querySelectorAll('.oo-pdf-sheet')] as HTMLElement[];
  const sheet = sheets.find(node => node.dataset.pageId === id);
  const objects = sheet ? [...sheet.querySelectorAll('.oo-pdf-native-object')] : [];
  const g = globalThis as any;
  const under = at ? objects.filter(node => {
    const r = node.getBoundingClientRect();
    return at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom;
  }).length : -1;
  const top = at ? document.elementFromPoint(at.x, at.y) : null;
  const chain: string[] = [];
  for (let node = top; node && chain.length < 3; node = node.parentElement) chain.push(String(node.className || node.tagName).split(' ')[0]);
  return `viewport ${viewport ? round(viewport.getBoundingClientRect()) : '-'} scroll ${viewport?.scrollLeft},${viewport?.scrollTop}; ` +
    `sheets ${sheets.map(node => round(node.getBoundingClientRect())).join(' | ')}; zoom ${g.__fernworkDebugLog?.snapshot?.()?.pdf?.zoom}, tool ${g.__fernworkDebugLog?.snapshot?.()?.pdf?.tool}, ` +
    `focus ${String(document.activeElement?.className || document.activeElement?.tagName).slice(0, 40)}, open ` +
    `${JSON.stringify([...document.querySelectorAll('[aria-expanded="true"], [role="dialog"], [role="menu"]')].map(node => String(node.className).split(' ')[0]))}; ` +
    (at ? `point ${Math.round(at.x)},${Math.round(at.y)}: mounted ${objects.length}, under ${under}, element ${chain.join('<')}, ` +
      `dom ${JSON.stringify((g.__fernworkPdfStackAt?.(at.x, at.y) || []).slice(0, 2).map((e: any) => e.key))}, ` +
      `data ${JSON.stringify((g.__fernworkPdfNativeStackAt?.(at.x, at.y) || []).slice(0, 2).map((e: any) => e.key))}, ` +
      `domFull ${JSON.stringify((g.__fernworkPdfStackAt?.(at.x, at.y) || []).slice(0, 4))}, ` +
      `dataFull ${JSON.stringify((g.__fernworkPdfNativeStackAt?.(at.x, at.y) || []).slice(0, 4))}, ` +
      `rects ${JSON.stringify(Object.fromEntries([...new Set([...(g.__fernworkPdfStackAt?.(at.x, at.y) || []).slice(0, 3),
        ...(g.__fernworkPdfNativeStackAt?.(at.x, at.y) || []).slice(0, 3)].map((e: any) => e.key))].map(key => {
        const node = document.querySelector(`[data-selection-key="${CSS.escape(key)}"]`);
        return [key, node ? round(node.getBoundingClientRect()) + ' ' + (node.getAttribute('data-object-index') || node.getAttribute('data-source-id') || '') : 'unmounted'];
      })))}, ` +
      `pending presses ${document.querySelectorAll('.oo-pdf-press-pending').length}, toasts ` +
      `${JSON.stringify([...document.querySelectorAll('.toast')].map(node => (node.textContent || '').trim().slice(0, 80)))}, log ` +
      JSON.stringify((g.__fernworkDebugLog?.entries || []).filter((e: any) => /deferred-press|toast|inspect|error|fail/i.test(e.event))
        .slice(-8).map((e: any) => `${e.event} ${JSON.stringify(e.data ?? '').slice(0, 160)}`)) : '');
}, { id: pageId, at: point });

async function selectTool(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
}

/** Finds a point on the map whose click selects one object, on the settled document. */
async function findTarget(page: Page, pageId: string): Promise<Target> {
  await selectTool(page);
  // The dense synthetic page offers its first 1000 objects (the bottom rows) before "Load more".
  for (const fy of [0.5, 0.94, 0.42, 0.58, 0.35]) {
    for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7]) {
      await page.keyboard.press('Escape');
      await clickAt(page, { pageId, fx, fy, key: '' });
      const hit = await until(page, async () => !!await selectionKey(page), 3_000);
      const key = await selectionKey(page);
      console.log(`[page-command-times] probe ${fx},${fy}: ${key || 'nothing'}`);
      if (Number.isFinite(hit) && key) {
        await page.keyboard.press('Escape');
        return { pageId, fx, fy, key };
      }
    }
  }
  await page.screenshot({ path: test.info().outputPath('no-target.png') });
  throw new Error('no selectable object found on the map');
}

interface Timing { visible: number; free: number; usable: number; done: number }

/** Times one step started by `act`; `visibleCheck` says when the page panel and sheets show its result. */
async function timeStep(page: Page, target: Target, act: () => Promise<void>, visibleCheck: () => Promise<boolean>,
  shotName: string): Promise<Timing> {
  const revisionBefore = await engineRevision(page);
  const started = Date.now();
  await act();
  const visible = await until(page, visibleCheck, 20_000);
  step(`visible ${visible}`);
  if (!Number.isFinite(visible)) await page.screenshot({ path: test.info().outputPath(`not-visible-${Date.now()}.png`) });
  const since = () => Date.now() - started;
  // A user clicks the map as soon as it is there: the click must select the same object as before the command.
  let freeAt = Infinity, usable = Infinity, selectedAt = Infinity, clicked = 0;
  let lastBusy = '';
  let lastPoint: { x: number; y: number } | null = null, diagnosed = false;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (!Number.isFinite(freeAt) && await free(page)) freeAt = since();
    if (!Number.isFinite(freeAt)) lastBusy = await page.evaluate(() => {
      const status = document.querySelector('.oo-pdf-apply-status')?.textContent?.trim();
      const busy = [...document.querySelectorAll('.oo-pdf-session-notice, .oo-pdf-busy, [aria-busy="true"]')]
        .map(node => node.className.toString().split(' ')[0]).join(',');
      return `${status ? `status "${status}"` : 'no status'}; busy: ${busy || 'none'}`;
    });
    const key = await selectionKey(page);
    if (key === target.key && !Number.isFinite(selectedAt)) selectedAt = since();
    if (key === target.key && Number.isFinite(freeAt)) { usable = since(); break; }
    if (key && key !== target.key && process.env.PAGE_COMMAND_KEYS) step(`selected ${key}, expected ${target.key}`);
    if (key !== target.key) {
      if (Date.now() - clicked > 600) {
        await page.keyboard.press('Escape');
        lastPoint = await clickAt(page, target) || null;
        clicked = Date.now();
      }
      // A click that has not selected the object for 3 s: what lies under it (the page's mounted objects, the hit
      // rule's answer and the inspection's) and where the map is.
      if (!diagnosed && since() > 3_000) {
        diagnosed = true;
        // Diagnostics only: a failure here must not turn a slow step into a red test.
        await layoutAt(page, target.pageId, lastPoint)
          .then(layout => step(`not selected after 3 s (selection ${key || 'none'}, expected ${target.key}): ${layout}`))
          .catch(error => step(`not selected after 3 s (selection ${key || 'none'}), diagnostics failed: ${error}`));
        await page.screenshot({ path: test.info().outputPath(`not-selected-${shotName.replace(/[^\w.-]+/gu, '-')}.png`) })
          .catch(() => {});
      }
    }
    await page.waitForTimeout(20);
  }
  const doneAfter = await until(page, async () => {
    const revision = await engineRevision(page);
    return revision > revisionBefore && await free(page) && await allShown(page, revision);
  }, 60_000);
  const done = Number.isFinite(doneAfter) ? since() : Infinity;
  const timing = await page.evaluate(() => ({ ...((window as any).__fernworkLastLivePdfTransaction?.timing || {}),
    history: (window as any).__fernworkLastPdfHistoryTiming || null }));
  console.log(`[page-command-times] timing ${JSON.stringify(timing)}; click selected after ${selectedAt} ms; last busy: ${lastBusy}`);
  await shot(page, shotName);
  await page.keyboard.press('Escape');
  return { visible, free: freeAt, usable, done };
}

const sheetAspect = (page: Page, index: number) => page.locator('.oo-pdf-sheet').nth(index).evaluate(sheet => {
  const r = sheet.getBoundingClientRect();
  return r.width / Math.max(1, r.height);
});

async function drawerAction(page: Page, action: string) {
  await openPagesPanel(page);
  await pagesDrawer(page).getByRole('button', { name: 'Page 1', exact: true }).click();
  const button = pagesDrawer(page).getByRole('button', { name: action, exact: true });
  await button.hover();
  return button;
}

async function runPaletteCommand(page: Page, label: string) {
  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('.oo-pdf-command-palette');
  await expect(palette).toBeVisible();
  await palette.locator('input').fill(label);
  return palette.getByRole('option', { name: label }).first();
}

const COMMANDS: { name: string; prepare(page: Page): Promise<() => Promise<void>>; count: (n: number) => number; rotates?: boolean }[] = [
  { name: 'delete page 1', count: n => n - 1,
    prepare: async page => { const b = await drawerAction(page, 'Delete page'); return () => b.click({ noWaitAfter: true }); } },
  { name: 'insert a blank page before page 1', count: n => n + 1,
    prepare: async page => {
      await openPagesPanel(page);
      await pagesDrawer(page).getByRole('button', { name: 'Page 1', exact: true }).click();
      const option = await runPaletteCommand(page, 'Insert blank page before this one');
      return () => option.click({ noWaitAfter: true });
    } },
  { name: 'rotate page 1', count: n => n, rotates: true,
    prepare: async page => {
      await openPagesPanel(page);
      await pagesDrawer(page).getByRole('button', { name: 'Page 1', exact: true }).click();
      const option = await runPaletteCommand(page, 'Rotate page right');
      return () => option.click({ noWaitAfter: true });
    } },
  { name: 'move page 1 down', count: n => n,
    prepare: async page => { const b = await drawerAction(page, 'Move down'); return () => b.click({ noWaitAfter: true }); } },
];

/** PAGE_COMMAND_SHOTS=1: a screenshot once a step is done (the click of `timeStep` has selected the map's object). */
async function shot(page: Page, name: string) {
  if (!process.env.PAGE_COMMAND_SHOTS) return;
  await page.screenshot({ path: test.info().outputPath(`${name.replace(/[^\w.-]+/gu, '-')}.png`) });
}

// PAGE_COMMAND_ONLY=<part of a name> times only those commands; PAGE_COMMAND_KEYS=1 logs every other selection.
async function timeCommands(page: Page, name: string) {
  await settled(page);
  const state = await editorState(page);
  const before = state.document!.pageCount;
  const mapPageId = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('.oo-pdf-sheet')] as HTMLElement[];
    return sheets[sheets.length - 1]?.dataset.pageId || '';
  });
  expect(mapPageId).not.toBe('');
  const target = await findTarget(page, mapPageId);
  const lines: string[] = [];
  for (const command of COMMANDS) {
    if (process.env.PAGE_COMMAND_ONLY && !command.name.includes(process.env.PAGE_COMMAND_ONLY)) continue;
    step(`${command.name}: reset`);
    await resetChrome(page);
    await settled(page);
    step(`${command.name}: settled`);
    const aspect = await sheetAspect(page, 0);
    await selectTool(page);
    const go = await command.prepare(page);
    step(`${command.name}: prepared; ${await layoutAt(page, target.pageId, null).catch(error => `layout failed: ${error}`)}`);
    const after = command.count(before);
    const shows = async (count: number, rotated: boolean) => (await editorState(page)).document?.pageCount === count &&
      await thumbCount(page) === count &&
      (!command.rotates || (Math.abs((await sheetAspect(page, 0)) - aspect) > 0.05) === rotated);
    const forward = await timeStep(page, target, go, () => shows(after, true), `${name}-${command.name}`);
    step(`${command.name}: forward ${JSON.stringify(forward)}`);
    await settled(page);
    step(`${command.name}: settled after forward`);
    await openPagesPanel(page);
    const back = await timeStep(page, target, () => page.keyboard.press('Control+z'), () => shows(before, false),
      `${name}-${command.name}-undo`);
    const line = `${name}: ${command.name}: visible ${fmt(forward.visible)}, free ${fmt(forward.free)}, usable ${fmt(forward.usable)}, ` +
      `done ${fmt(forward.done)}; undo visible ${fmt(back.visible)}, free ${fmt(back.free)}, usable ${fmt(back.usable)}, done ${fmt(back.done)}`;
    console.log(`[page-command-times] ${line}`);
    appendReport('page-command-times', line);
    lines.push(line);
    expect((await editorState(page)).document?.pageCount, line).toBe(before);
  }
  await test.info().attach('times.txt', { body: lines.join('\n'), contentType: 'text/plain' });
  return lines;
}

test.describe('page command times', () => {
  test('dense synthetic page (52 000 objects) behind a cover page', async ({ page }) => {
    test.setTimeout(600_000);
    await gotoEditor(page);
    await openPdf(page, await denseTwoPageFixture(), { timeout: 120_000 });
    await timeCommands(page, 'system-dense-2p.pdf');
  });

  test('dense plan A: cover letter in front of the dense map', async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await gotoEditor(page);
    await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
    await timeCommands(page, 'dense-plan-a');
  });
});
