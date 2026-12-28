import { expect, test, type Locator, type Page } from '@playwright/test';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { labelsFixture } from './support/editor';

// Umbau U2c2: the page reads each text line's edit from the text-object store, one subscription per key
// (model/text-object-store.js), instead of a map over all lines that is rebuilt on every change of any edit. On a
// labelled plan (system-labels.pdf: 3000 labels and 3000 framed shapes, like CAD plan) a text change and a style
// change re-render the changed line only. Counted with the debug counter `__fernworkTextItemRenders` from the click
// that commits the change until the page is quiet again.

test.use({ trace: 'off', video: 'off' });

type Renders = { total: number; keys: Record<string, number> };

async function open(page: Page, path: string) {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function quiet(page: Page) {
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.oo-pdf-session-notice, .oo-pdf-busy, [aria-busy="true"]')]
    .filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 &&
      !node.classList.contains('oo-pdf-progressive-inspection'); }).length), { timeout: 60_000 }).toBe(0);
  await page.waitForTimeout(1500);
}

const resetRenders = (page: Page) => page.evaluate(() => {
  (window as any).__fernworkTextItemRenders = { total: 0, keys: {} };
  (window as any).__fernworkPageContentRenders = { total: 0, pages: {} };
});
const readRenders = (page: Page): Promise<Renders> => page.evaluate(() => (window as any).__fernworkTextItemRenders);
// Umbau U2d: the drafts the text-object stores hold; null where the build has none (before U2d).
type Draft = { docId: string; key: string; kind: string; settled: boolean };
const drafts = (page: Page): Promise<Draft[] | null> =>
  page.evaluate(() => (window as any).__fernworkTextDrafts?.() ?? null);
const readPageRenders = (page: Page): Promise<number> =>
  page.evaluate(() => Number((window as any).__fernworkPageContentRenders?.total || 0));

/** Runs `act`, waits until the page is quiet, and returns the text lines that rendered meanwhile. */
async function rendersOf(page: Page, act: () => Promise<unknown>) {
  await quiet(page);
  await resetRenders(page);
  await act();
  await quiet(page);
  return readRenders(page);
}

async function labelLine(page: Page, text: string): Promise<{ id: string; line: Locator }> {
  const id = String(await page.locator(`.oo-pdf-textbox[data-source-text^="${text}"]`).first().getAttribute('data-source-id'));
  return { id, line: page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`) };
}

test('a text change and a style change on a labelled plan render only the changed line', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await open(page, await labelsFixture());
  await quiet(page);
  const lines = await page.locator('.oo-pdf-sheet .oo-pdf-textbox').count();
  expect(lines).toBeGreaterThan(1000);
  const report: Record<string, unknown> = { lines };
  const check = (name: string, renders: Renders, own: string[]) => {
    const keys = Object.keys(renders.keys);
    const others = keys.filter(key => !own.includes(key));
    report[name] = { total: renders.total, lines: keys.length, others: others.length, sample: others.slice(0, 5) };
    return others;
  };

  // Text: double click, type, commit with Ctrl+Enter (the count starts at the commit).
  const text = await labelLine(page, 'L1831 ');
  await text.line.scrollIntoViewIfNeeded();
  await text.line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await page.keyboard.press('End');
  await page.keyboard.type(' N', { delay: 50 });
  await page.waitForTimeout(800);
  // Umbau U2d3: what is typed is the line's text draft in the store.
  const typingDrafts = await drafts(page);
  const textRenders = await rendersOf(page, () => page.keyboard.press('Control+Enter'));
  await expect(text.line).toHaveAttribute('data-current-text', 'L1831 1,5m N');
  const textOthers = check('text', textRenders, [text.id]);

  // Style: select another label, then Bold in the mini toolbar (the count starts at the click on Bold).
  const style = await labelLine(page, 'L1745 ');
  await page.keyboard.press('Escape');
  await style.line.scrollIntoViewIfNeeded();
  await style.line.click();
  await expect(style.line).toHaveClass(/is-selected/u);
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeAttached({ timeout: 15_000 });
  await quiet(page);
  const boldButton = bar.getByRole('button', { name: 'Bold', exact: true });
  const styleRenders = await rendersOf(page, () => boldButton.click());
  await expect(boldButton).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  const selectedNow = await page.locator('.oo-pdf-sheet .oo-pdf-textbox.is-selected').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-source-id') || ''));
  const styleOthers = check('style', styleRenders, [style.id, ...selectedNow]);

  const parity = await page.evaluate(() => (window as any).__fernworkTextStoreParity?.());
  report.parity = parity && { ok: parity.ok, keys: parity.keys };
  report.typingDrafts = typingDrafts;
  const leftDrafts = await drafts(page);
  report.leftDrafts = leftDrafts;
  console.log(`[u2c2] renders ${JSON.stringify(report)}`);
  testInfo.annotations.push({ type: 'renders', description: JSON.stringify(report) });
  expect(textOthers, 'lines re-rendered by a text change besides the changed one').toEqual([]);
  expect(styleOthers, 'lines re-rendered by Bold besides the styled one').toEqual([]);
  expect(parity?.ok, 'text-object store = doc.textEdits').toBe(true);
  expect(parity?.keys).toBeGreaterThanOrEqual(2);
  if (typingDrafts) {
    expect(typingDrafts.filter(draft => draft.key === text.id && draft.kind === 'text'), 'the typing is a draft').toHaveLength(1);
    expect(leftDrafts, 'no draft stays after the commit').toEqual([]);
  }
});

// Umbau U2d: a drag of a text line keeps its draft out of the page. While the pointer moves, the moved line renders a
// fixed number of times however long the drag is, no other line renders, and the page content (PdfPageContent, which
// loops over all 3000 lines) does not render. The numbers are counts, not times: a hard limit. The limits are what
// `fd760496` (before U2d) rendered in the cloud, 8 runs: while moving the line 2, other lines 0, the page 0 (once 1: an
// inspection landed during the move; a draft that rendered the page would render it once per step, 12 times); from
// the drop until quiet the line 4, other lines 0. A later stage may lower them, never raise them. The page's renders
// from the drop until quiet are reported, not limited: they follow the commit's inspection and tiles, whose timing
// varies (10–12 alone, 13–14 with five specs beside it, the same code).
const DRAG_STEPS = 12;
const DRAG_LIMITS = { movingOwn: 2, movingOthers: 0, movingPage: 1, dropOwn: 4, dropOthers: 0 };

test('a text line dragged on a labelled plan keeps its draft out of the page', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await open(page, await labelsFixture());
  await quiet(page);
  const target = await labelLine(page, 'L1702 ');
  await target.line.scrollIntoViewIfNeeded();
  await target.line.click();
  await expect(target.line).toHaveClass(/is-selected/u);
  await quiet(page);
  const before = await target.line.boundingBox();
  expect(before).not.toBeNull();
  const x = before!.x + before!.width / 2, y = before!.y + before!.height / 2;

  await resetRenders(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 48, y + 36, { steps: DRAG_STEPS });
  await page.waitForTimeout(300);
  const moving = await readRenders(page);
  const movingPage = await readPageRenders(page);
  const movingDrafts = await drafts(page);
  await resetRenders(page);
  await page.mouse.up();
  await quiet(page);
  const drop = await readRenders(page);
  const dropPage = await readPageRenders(page);
  const after = await target.line.boundingBox();
  expect(after, 'the dragged line is still on the page').not.toBeNull();
  const leftDrafts = await drafts(page);

  const others = (renders: Renders) => Object.keys(renders.keys).filter(key => key !== target.id);
  const report = {
    steps: DRAG_STEPS,
    moved: { dx: Math.round(after!.x - before!.x), dy: Math.round(after!.y - before!.y) },
    moving: { own: moving.keys[target.id] || 0, others: others(moving).length, sample: others(moving).slice(0, 5),
      page: movingPage },
    drop: { own: drop.keys[target.id] || 0, others: others(drop).length, sample: others(drop).slice(0, 5),
      page: dropPage },
    movingDrafts, leftDrafts,
  };
  console.log(`[u2d] drag renders ${JSON.stringify(report)}`);
  testInfo.annotations.push({ type: 'drag-renders', description: JSON.stringify(report) });
  expect(Math.abs(report.moved.dx - 48), 'the line moved with the pointer').toBeLessThanOrEqual(4);
  expect(Math.abs(report.moved.dy - 36), 'the line moved with the pointer').toBeLessThanOrEqual(4);
  expect(report.moving.own, 'renders of the moved line while the pointer moves').toBeLessThanOrEqual(DRAG_LIMITS.movingOwn);
  expect(report.moving.others, 'other lines rendered while the pointer moves').toBeLessThanOrEqual(DRAG_LIMITS.movingOthers);
  expect(report.moving.page, 'page content renders while the pointer moves').toBeLessThanOrEqual(DRAG_LIMITS.movingPage);
  expect(report.drop.own, 'renders of the moved line from the drop until quiet').toBeLessThanOrEqual(DRAG_LIMITS.dropOwn);
  expect(report.drop.others, 'other lines rendered by the drop').toBeLessThanOrEqual(DRAG_LIMITS.dropOthers);
  if (movingDrafts) {
    // Umbau U2d1: the frame of the drag is the line's draft in the store; after the drop none stays behind.
    expect(movingDrafts.filter(draft => draft.key === target.id && draft.kind === 'geometry' && !draft.settled),
      'the drag is a draft while the pointer moves').toHaveLength(1);
    expect(leftDrafts, 'no draft stays after the drop').toEqual([]);
    // A drag cancelled with Escape leaves no draft either (a left one made the next drag start from it,
    // pdf-drag-page-edge "the page edge catches a line").
    const held = (await target.line.boundingBox())!;
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
    await page.mouse.down();
    await page.mouse.move(held.x + held.width / 2 + 40, held.y + held.height / 2 + 20, { steps: 6 });
    const heldDrafts = await drafts(page);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await quiet(page);
    expect(heldDrafts?.filter(draft => draft.key === target.id), 'the held drag is a draft').toHaveLength(1);
    expect(await drafts(page), 'no draft stays after Escape').toEqual([]);
  }
});
