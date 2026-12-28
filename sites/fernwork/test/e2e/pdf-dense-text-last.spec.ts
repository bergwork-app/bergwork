// U1c part 2, review finding F7: a command on a page over the 50 000-object batch limit. The map of dense plan B is
// too slow for that (its first edit waits ~250 s for the page content regeneration check), so a generated page just
// over the limit (system-dense-text-last.pdf: 50 040 strokes, then three text lines, which lie in the page's last batch):
// a click on a text, a drag, Undo. The text comes from the page's text-only inspection: only that text moves, and Undo
// puts the page back as it was. (U1d2: the PDF.js text source, whose drag was refused here, is gone.)
import { test, expect, type Page } from '@playwright/test';
import { gotoEditor, openPdf, editorState, busyNotices, denseTextLastFixture, denseTextLastTwoPagesFixture, labelsFixture } from './support/editor';
import { decodePng, type DecodedPng } from '../helpers/drag-composition-pixels';
import { DENSE_TEXT_LAST } from './support/system-fixtures.mjs';
import { SHAPE_FRAME_OFF } from './support/selection-chrome';

test.use({ trace: 'off', video: 'off' });

type Box = { x: number; y: number; width: number; height: number };

async function workerQuiet(page: Page, timeout = 120_000) {
  await expect.poll(() => page.evaluate(() => {
    const entries = (globalThis as any).__fernworkDebugLog?.entries || [];
    const last = [...entries].reverse().find((entry: any) => entry.event === 'engine.response');
    return !last || Date.now() - last.t > 800;
  }), { timeout, intervals: [200] }).toBe(true);
}

async function idle(page: Page, timeout: number) {
  await expect.poll(() => busyNotices(page), { timeout, intervals: [200, 500, 1000] }).toEqual([]);
  await workerQuiet(page, timeout);
}

const textBox = (page: Page, text: string) =>
  page.locator(`.oo-pdf-sheet .oo-pdf-textbox[data-source-text^="${text}"]`).first();

/** The page as drawn, without selection chrome and without messages over it. */
async function picture(page: Page): Promise<{ png: DecodedPng; clip: Box }> {
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
  const clip = (await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox())!;
  const chrome = await page.addStyleTag({ content: `${SHAPE_FRAME_OFF} .oo-pdf-page-surface *::before { box-shadow: none !important; } .oo-pdf-page-surface *:not(canvas):not(img) { outline-color: transparent !important;
    border-color: transparent !important; box-shadow: none !important; background: transparent !important; }
    [class*="toast"] { visibility: hidden !important; }` });
  const buffer = await page.screenshot({ clip });
  await chrome.evaluate(node => (node as Element).remove());
  return { png: decodePng(new Uint8Array(buffer)), clip };
}

/** Pixels that differ, outside the allowed screen boxes (+ margin px). */
function changedPixels(a: { png: DecodedPng; clip: Box }, b: { png: DecodedPng; clip: Box }, allowed: Box[] = [], margin = 6) {
  expect(b.png.width).toBe(a.png.width);
  expect(b.png.height).toBe(a.png.height);
  let count = 0;
  let first: { x: number; y: number } | null = null;
  for (let y = 0; y < a.png.height; y += 1) for (let x = 0; x < a.png.width; x += 1) {
    const i = (y * a.png.width + x) * 4;
    const d = Math.max(Math.abs(a.png.rgba[i] - b.png.rgba[i]), Math.abs(a.png.rgba[i + 1] - b.png.rgba[i + 1]),
      Math.abs(a.png.rgba[i + 2] - b.png.rgba[i + 2]));
    if (d <= 48) continue;
    const sx = a.clip.x + x, sy = a.clip.y + y;
    if (allowed.some(box => sx >= box.x - margin && sx <= box.x + box.width + margin && sy >= box.y - margin &&
      sy <= box.y + box.height + margin)) continue;
    count += 1;
    first ??= { x: sx, y: sy };
  }
  return { count, first };
}


/** Every object of the page, all batches (read after the test's actions: loading them changes what is bound). */
async function allObjects(page: Page) {
  return page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const objects: any[] = [];
    for (let cursor: number | null = 0; cursor != null;) {
      const answer = await engine.inspectPage({ pageIndex: 0, objectCursor: cursor, objectBatchSize: 1000 });
      for (const o of answer.objects) if (!o.nested) objects.push({ type: o.typeName, text: String(o.text || '').trim(),
        left: o.bounds.left, bottom: o.bounds.bottom, right: o.bounds.right, top: o.bounds.top });
      cursor = answer.inspectionBatch?.nextCursor ?? null;
    }
    return objects;
  });
}

/** The page's objects are the generated ones, each where the fixture put it. */
function expectGeneratedPage(objects: any[]) {
  const paths = objects.filter(o => o.type === 'path');
  const texts = objects.filter(o => o.type === 'text');
  expect(objects.length, 'every object of the page').toBe(DENSE_TEXT_LAST.paths + DENSE_TEXT_LAST.texts.length);
  expect(paths.length).toBe(DENSE_TEXT_LAST.paths);
  const misplaced = paths.filter((o, i) => Math.abs(o.left - (20 + (i % 400) * 2)) > 0.5 ||
    Math.abs(o.bottom - (30 + Math.floor(i / 400) * 4)) > 0.5);
  expect(misplaced.slice(0, 3), `${misplaced.length} strokes not where they were drawn`).toEqual([]);
  expect(texts.map(o => o.text)).toEqual(DENSE_TEXT_LAST.texts.map(t => t.text));
  texts.forEach((o, i) => {
    expect(Math.abs(o.left - DENSE_TEXT_LAST.texts[i].x), `${o.text} left`).toBeLessThan(1);
    expect(Math.abs(o.bottom - DENSE_TEXT_LAST.texts[i].y), `${o.text} bottom`).toBeLessThan(4);
  });
}

test('F7: on a page just over the batch limit a dragged text moves alone, and Undo puts it back', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  // The debug runtime: every object of the page read through the engine at the end.
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await openPdf(page, await denseTextLastFixture(), { timeout: 180_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first(),
    'the page is inspected in batches').toBeVisible({ timeout: 120_000 });
  await idle(page, 120_000);
  const target = textBox(page, 'Beschriftung Mitte');
  await expect(target).toBeVisible({ timeout: 60_000 });
  const others = ['Beschriftung Nord', 'Beschriftung Ost'];
  const othersBefore = await Promise.all(others.map(text => textBox(page, text).boundingBox()));
  const from = (await target.boundingBox())!;
  const before = await picture(page);

  const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000 }).not.toBeNull();
  expect(await page.evaluate(() => document.querySelector('.oo-pdf-sheet .is-selected')?.getAttribute('aria-label') || ''),
    'the click selects the text').toContain('Beschriftung Mitte');
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const historyBefore = JSON.stringify((await editorState(page)).history);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y - 30, { steps: 20 });
  await page.mouse.up();
  const draggedAt = Date.now();
  // Committed, or refused with a message.
  const outcome = () => page.evaluate(([before, since]) => {
    const refused = ((globalThis as any).__fernworkDebugLog?.entries || [])
      .filter((entry: any) => entry.t >= since && entry.event === 'pdf.user-facing-error-mapped')
      .map((entry: any) => `${entry.data?.code}: ${entry.data?.error}`);
    return Number((window as any).__fernworkPdfSession?.revision || 0) > before ? 'committed' : refused.length ? refused.join(' | ') : '';
  }, [revision, draggedAt - 2_000]);
  await expect.poll(outcome, { timeout: 300_000, intervals: [250, 1000] }).not.toBe('');

  expect(await outcome(), 'the drag is committed').toBe('committed');
  const commitSeconds = (Date.now() - draggedAt) / 1000;
  test.info().annotations.push({ type: 'commit', description: `drag committed after ${commitSeconds.toFixed(1)} s` });
  console.log(`[dense text last] drag committed after ${commitSeconds.toFixed(1)} s`);
  await idle(page, 300_000);
  const to = (await target.boundingBox())!;
  expect(Math.abs(to.x - from.x - 60), `moved right ${JSON.stringify({ from, to })}`).toBeLessThan(4);
  expect(Math.abs(to.y - from.y + 30), `moved up ${JSON.stringify({ from, to })}`).toBeLessThan(4);
  const moved = await picture(page);
  const dragDiff = changedPixels(before, moved, [from, to]);
  expect(dragDiff, 'nothing but the text changed on the page').toEqual({ count: 0, first: null });
  const othersAfter = await Promise.all(others.map(text => textBox(page, text).boundingBox()));
  expect(othersAfter, 'the other texts stay').toEqual(othersBefore);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => {
    const box = await target.boundingBox();
    return box ? Math.abs(box.x - from.x) + Math.abs(box.y - from.y) : Infinity;
  }, { timeout: 300_000 }).toBeLessThan(1.5);
  await idle(page, 300_000);
  const undone = await picture(page);
  expect(changedPixels(before, undone), 'Undo puts the page back as it was').toEqual({ count: 0, first: null });
  expectGeneratedPage(await allObjects(page));
});

// Umbau U1d3: a page over the batch limit whose line list does not come (its text-only inspection fails here) shows
// its PDF.js rows, locked until the line. A click goes on once that request has ended and may select a row, but
// nothing binds a row to an object by its text and position (no bindSemanticText without a line's member ids, which
// before U1d1/U1d3 bound the row by text search), and a drag on it changes nothing on the page.
test('U1d3: on a page over the batch limit without its line list the PDF.js rows are locked (no text search, a drag changes nothing)', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    w.__guessBinds = [];
    w.__textOnlyFailed = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (message?.type === 'inspectPage' && message?.payload?.textOnly === true) {
        // A page that is not there: the worker answers with an error, as when the text-only inspection fails.
        w.__textOnlyFailed += 1;
        message = { ...message, payload: { ...message.payload, pageId: '__no_page__', pageIndex: 99_999 } };
      }
      if (message?.type === 'bindSemanticText' && !message?.payload?.memberStableIds?.length) {
        w.__guessBinds.push(String(message?.payload?.sourceText || ''));
      }
      return post.call(this, message, ...rest);
    };
  });
  await gotoEditor(page);
  await openPdf(page, await denseTextLastFixture(), { timeout: 180_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first(),
    'the page is inspected in batches').toBeVisible({ timeout: 120_000 });
  await idle(page, 120_000);
  expect(await page.evaluate(() => (window as any).__textOnlyFailed), 'the text-only inspection was asked for').toBeGreaterThan(0);
  const target = textBox(page, 'Beschriftung Mitte');
  await expect(target).toBeVisible({ timeout: 60_000 });
  expect(await target.getAttribute('data-source-id'), 'a PDF.js row (no line list)').not.toContain(':txt:native:');
  const from = (await target.boundingBox())!;
  const before = await picture(page);
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(1500);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y - 30, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(3000);
  await idle(page, 120_000);
  const guessBinds = await page.evaluate(() => (window as any).__guessBinds);
  const after = await picture(page);
  const result = { guessBinds, revision, revisionAfter: await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)) };
  console.log(`[dense text last U1d3] ${JSON.stringify(result)}`);
  expect(guessBinds, 'no row bound by its text').toEqual([]);
  expect(result.revisionAfter, 'no commit').toBe(revision);
  await expect.poll(async () => {
    const box = await target.boundingBox();
    return box ? Math.abs(box.x - from.x) + Math.abs(box.y - from.y) : Infinity;
  }, { timeout: 30_000, message: 'the row is where it was' }).toBeLessThan(1.5);
  expect(changedPixels(before, after), 'the page looks as before').toEqual({ count: 0, first: null });
  expectGeneratedPage(await allObjects(page));
});

/** Every text-only inspection fails while `window.__failTextOnly` is true (counted in `__textOnlyRequests`). */
async function failTextOnlyInspections(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    w.__failTextOnly = true;
    w.__textOnlyRequests = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (message?.type === 'inspectPage' && message?.payload?.textOnly === true) {
        w.__textOnlyRequests += 1;
        // A page that is not there: the worker answers with an error, as when the text-only inspection fails.
        if (w.__failTextOnly) message = { ...message, payload: { ...message.payload, pageId: '__no_page__', pageIndex: 99_999 } };
      }
      return post.call(this, message, ...rest);
    };
  });
}

// F2 (review U1d, U1d4): the rows of a page whose line list could not be read are visibly locked (the lock badge of a
// locked object, no drag), and pressing one says what the user can do: "Load again", which reads the page's text once
// more; then the row is the PDFium line, under its key, and no longer locked.
test('F2: rows locked because the page\'s text lines could not be read show the lock and offer Load again', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await failTextOnlyInspections(page);
  await gotoEditor(page);
  await openPdf(page, await denseTextLastFixture(), { timeout: 180_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await idle(page, 120_000);
  expect(await page.evaluate(() => (window as any).__textOnlyRequests), 'the text-only inspection was asked for').toBeGreaterThan(0);
  const target = textBox(page, 'Beschriftung Mitte');
  await expect(target).toBeVisible({ timeout: 60_000 });
  expect(await target.getAttribute('data-source-id'), 'a PDF.js row (no line list)').not.toContain(':txt:native:');
  // Review U1d4 (Leitstand): before anything is pressed, the page says it once, with Load again; no row is marked.
  // Session U1d4 A: the notice stands in the job dock under the top bar and names its page.
  const pageNotice = page.locator('.oo-pdf-job-dock .oo-pdf-page-text-notice');
  await expect(pageNotice, 'one notice for the page').toHaveCount(1, { timeout: 30_000 });
  await expect(pageNotice).toContainText('The text of page 1 could not be read, so its lines are locked.');
  await expect(pageNotice.getByRole('button', { name: 'Load again' })).toBeVisible();
  // The rows carry is-locked (no drag, no editor); the lock is drawn only on a selected one (theme: .is-locked.is-selected).
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-textbox.is-locked.is-selected'), 'no row shows the lock before a press')
    .toHaveCount(0);

  const from = (await target.boundingBox())!;
  const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.click(at.x, at.y);
  // Locked, as the user sees it: the lock badge of a selected locked object.
  await expect(target, 'the row is locked').toHaveClass(/\bis-locked\b/u, { timeout: 30_000 });
  await expect(target).toHaveClass(/\bis-selected\b/u);
  const hint = page.locator('.toast').filter({ hasText: 'could not be read' });
  await expect(hint, 'the hint says why and what to do').toBeVisible({ timeout: 10_000 });
  await expect(hint).toContainText('The text of this page could not be read, so its lines are locked. Choose Load again to read it once more.');
  const loadAgain = hint.getByRole('button', { name: 'Load again' });
  await expect(loadAgain).toBeVisible();
  // A notice with an action stays until it is used or closed (session U1d4 A: it vanished after a few seconds).
  await page.waitForTimeout(11_000);
  await expect(hint, 'the hint with Load again is still there').toBeVisible();

  // The second request succeeds: the row becomes the line, unlocked.
  await page.evaluate(() => { (window as any).__failTextOnly = false; });
  const requests = await page.evaluate(() => (window as any).__textOnlyRequests);
  await loadAgain.click();
  await expect.poll(() => page.evaluate(() => (window as any).__textOnlyRequests), { timeout: 30_000 }).toBeGreaterThan(requests);
  const line = textBox(page, 'Beschriftung Mitte');
  await expect.poll(async () => String(await line.getAttribute('data-source-id')), { timeout: 120_000, message: 'the PDFium line' })
    .toContain(':txt:native:');
  await expect(line).not.toHaveClass(/\bis-locked\b/u);
  await expect(pageNotice, 'the page notice is gone with the lines').toHaveCount(0);
});

// Session U1d4 finding B (interne Notiz bold-on-locked-line-wrong-advice): B, I and U on a row locked because its
// page's text could not be read name that reason and Load again, or the bar shows them locked; never "Not all objects
// of this page are loaded yet" (that points to the wrong button) and never a red error.
test('F2: Bold on a row locked for unread text points to Load again, not to more objects', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await failTextOnlyInspections(page);
  await gotoEditor(page);
  await openPdf(page, await denseTextLastFixture(), { timeout: 180_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await idle(page, 120_000);
  const target = textBox(page, 'Beschriftung Mitte');
  await expect(target).toBeVisible({ timeout: 60_000 });
  const from = (await target.boundingBox())!;
  await page.mouse.click(from.x + from.width / 2, from.y + from.height / 2);
  await expect(target, 'the row is locked').toHaveClass(/\bis-locked\b/u, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const toasts = () => page.locator('.toast').evaluateAll(nodes => nodes.map(node => ({
    text: (node.textContent || '').trim(), className: node.className })));
  // The same three in the mini toolbar (if it shows for the row) and in Properties.
  const checks = [...['Bold', 'Italic', 'Underline'].map(command => ({ command, where: 'mini toolbar' })),
    ...['Bold', 'Italic', 'Underline'].map(command => ({ command, where: 'Properties' }))];
  for (const { command, where } of checks) {
    if (where === 'Properties' && !await page.locator('.oo-pdf-shell.has-inspector').count()) {
      const button = (await page.getByRole('button', { name: 'Properties', exact: true }).first().boundingBox())!;
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
      await expect(page.locator('.oo-pdf-shell.has-inspector .oo-pdf-inspector').first()).toBeVisible();
      await page.waitForTimeout(1500);
    }
    const bold = page.locator(where === 'Properties' ? '.oo-pdf-shell.has-inspector .oo-pdf-inspector:not(.is-headless)'
      : '.oo-pdf-mini-toolbar').filter({ visible: true }).first()
      .locator(`button[aria-label="${command}"]`).first();
    const offered = await bold.isVisible().catch(() => false);
    const state = offered ? await bold.evaluate(node => ({ disabled: (node as HTMLButtonElement).disabled ||
      node.getAttribute('aria-disabled') === 'true', title: node.getAttribute('title') || '' })) : null;
    if (offered && !state!.disabled) {
      const box = (await bold.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(1500);
    }
    const shown = await toasts();
    console.log(`[locked ${where} ${command}] ${JSON.stringify({ offered, state, shown, waits: await page.evaluate(() => (window as any).__fernworkTextWaits || []) })}`);
    expect(shown.filter(t => /Not all objects|Load more editable objects|not matched to a PDF object/u.test(t.text)),
      `${where} ${command} does not give the wrong advice`).toEqual([]);
    expect(shown.filter(t => /\berror\b/u.test(t.className)), `${where} ${command}: no red error`).toEqual([]);
    if (offered && state!.disabled) expect(state!.title, `${where} ${command} locked, with the reason`).toMatch(/could not be read|Load again/u);
    else if (offered) expect(shown.map(t => t.text).join(' | '), `${where} ${command} names the reason`).toMatch(/could not be read.*Load again/u);
  }
  // The hint belongs to this document: opening another one takes it away (it stayed, over a document read in full).
  await openPdf(page, await labelsFixture(), { timeout: 120_000 });
  await page.waitForTimeout(1000);
  expect((await toasts()).filter(t => /could not be read/u.test(t.text)), 'another document: the hint is gone').toEqual([]);
});

// Review U1d4, findings 1 and 2: two pages whose text could not be read. Their hints have the same text and become one
// notice, so "Load again" reads every page that failed, not only the first one pressed; and when the new request fails
// too, a notice says so (before, the rows just stayed locked, without a word).
test('F2: Load again reads every page whose text failed and says so when it fails again', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await failTextOnlyInspections(page);
  await gotoEditor(page);
  await openPdf(page, await denseTextLastTwoPagesFixture(), { timeout: 240_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  const sheets = page.locator('.oo-pdf-sheet');
  const row = (index: number) => sheets.nth(index).locator('.oo-pdf-textbox[data-source-text^="Beschriftung Mitte"]').first();
  const press = async (index: number) => {
    await row(index).scrollIntoViewIfNeeded();
    await idle(page, 180_000);
    expect(await row(index).getAttribute('data-source-id'), `page ${index + 1}: a PDF.js row`).not.toContain(':txt:native:');
    const box = (await row(index).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(row(index), `page ${index + 1}: the row is locked`).toHaveClass(/\bis-locked\b/u, { timeout: 30_000 });
  };
  await press(0);
  await press(1);
  const hint = page.locator('.toast').filter({ hasText: 'could not be read' });
  await expect(hint).toHaveCount(1);

  // Load again while the text still cannot be read: both pages are asked once more, and a notice says it failed again.
  const requests = await page.evaluate(() => (window as any).__textOnlyRequests);
  await hint.getByRole('button', { name: 'Load again' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__textOnlyRequests), { timeout: 60_000,
    message: 'both pages asked again' }).toBe(requests + 2);
  const again = page.locator('.toast').filter({ hasText: 'still could not be read' });
  await expect(again, 'the failure is reported again').toBeVisible({ timeout: 60_000 });
  await expect(again).toContainText('The text of pages 1 and 2 still could not be read, so their lines stay locked. ' +
    'Choose Load again to try once more.');
  await page.waitForTimeout(11_000);
  await expect(again, 'the notice with Load again stays until it is used').toBeVisible();

  // Then it succeeds: both pages get their lines.
  await page.evaluate(() => { (window as any).__failTextOnly = false; });
  await again.getByRole('button', { name: 'Load again' }).click();
  for (const index of [0, 1]) {
    await expect.poll(async () => String(await row(index).getAttribute('data-source-id')), { timeout: 180_000,
      message: `page ${index + 1}: the PDFium line` }).toContain(':txt:native:');
    await expect(row(index)).not.toHaveClass(/\bis-locked\b/u);
  }
});

/** Whether `node` is on screen and the topmost element at its left, middle and right (nothing lies over it). */
async function uncoveredOnScreen(locator: ReturnType<Page['locator']>) {
  return locator.evaluate(node => {
    const r = node.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= innerHeight || r.width <= 0) return 'off-screen';
    const y = r.top + r.height / 2;
    const free = [r.left + 6, r.left + r.width / 2, r.right - 6].every(x => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && node.contains(hit));
    });
    return free ? 'free' : 'covered';
  });
}

// Session U1d4, finding A: the dense pages' "… page objects are available" banners sit at the top of the window. The
// notice of each page whose text could not be read, and its Load again, stay readable and reachable under them, when
// the file opens and with page 2 scrolled to the top (before, the banners covered the notice and its button).
test('F2: the page notices and their Load again are not covered by the object banners', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await failTextOnlyInspections(page);
  await gotoEditor(page);
  await openPdf(page, await denseTextLastTwoPagesFixture(), { timeout: 240_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await idle(page, 180_000);
  await expect(page.locator('.oo-pdf-job-dock .oo-pdf-progressive-inspection').first(), 'the object banner is shown')
    .toBeVisible({ timeout: 60_000 });
  const notices = page.locator('.oo-pdf-page-text-notice');
  await expect(notices.first()).toContainText('could not be read', { timeout: 60_000 });
  const check = async (when: string) => {
    let onScreen = 0;
    for (let index = 0; index < await notices.count(); index += 1) {
      const notice = notices.nth(index);
      const state = await uncoveredOnScreen(notice);
      if (state === 'off-screen') continue;
      onScreen += 1;
      expect(state, `${when}: notice ${index + 1} is not covered`).toBe('free');
      expect(await uncoveredOnScreen(notice.getByRole('button', { name: 'Load again' })),
        `${when}: Load again of notice ${index + 1} can be pressed`).toBe('free');
    }
    expect(onScreen, `${when}: a notice is on screen`).toBeGreaterThan(0);
  };
  await check('opened');
  await page.locator('.oo-pdf-sheet').nth(1).evaluate(node => node.scrollIntoView({ block: 'start' }));
  await idle(page, 180_000);
  await check('page 2 at the top');
});

// A refused move on a paged page: the text's binding fails in the worker (as when its objects are no longer where the
// line list says). The user sees exactly one message, in plain words; the worker's own text goes to the log only
// (before, two yellow warnings with the raw engine text stood next to the message).
test('a refused move on a paged page says one plain message, no engine text', { tag: '@slow' }, async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    w.__failedBinds = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (message?.type === 'bindSemanticText') {
        w.__failedBinds += 1;
        message = { ...message, payload: { ...message.payload, carrierStableId: '__gone__', memberStableIds: ['__gone__'] } };
      }
      return post.call(this, message, ...rest);
    };
  });
  await gotoEditor(page);
  await openPdf(page, await denseTextLastFixture(), { timeout: 180_000 });
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first(),
    'the page is inspected in batches').toBeVisible({ timeout: 120_000 });
  await idle(page, 120_000);
  const target = textBox(page, 'Beschriftung Mitte');
  await expect(target).toBeVisible({ timeout: 60_000 });
  const from = (await target.boundingBox())!;
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(1500);
  const dragStart = await page.evaluate(() => Date.now());
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y - 30, { steps: 20 });
  await page.mouse.up();
  const toasts = page.locator('.toast:not(.removing)');
  await expect(toasts.first(), 'the refusal is said').toBeVisible({ timeout: 120_000 });
  await page.waitForTimeout(3000);
  await idle(page, 120_000);
  const shown = await toasts.allInnerTexts();
  // Every message since the drag, also one that faded already (the debug log keeps them).
  const said = await page.evaluate(since => ((globalThis as any).__fernworkDebugLog?.entries || [])
    .filter((entry: any) => entry.t >= since && entry.event === 'toast').map((entry: any) => String(entry.data?.message || '')), dragStart);
  const result = { failedBinds: await page.evaluate(() => (window as any).__failedBinds), shown, said,
    revisionAfter: await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)) };
  console.log(`[dense refused move] ${JSON.stringify(result)}`);
  expect(result.failedBinds, 'the binding was asked for (and failed)').toBeGreaterThan(0);
  expect(result.revisionAfter, 'nothing was committed').toBe(revision);
  expect([...shown, ...said].filter(text => /bound|binding|stable ?id|pdfium|carrier|epoch|locator|descriptor/iu.test(text)),
    'no engine text in a message').toEqual([]);
  expect(said, 'exactly one message').toHaveLength(1);
  expect(shown, 'and it stays readable').toHaveLength(1);
});
