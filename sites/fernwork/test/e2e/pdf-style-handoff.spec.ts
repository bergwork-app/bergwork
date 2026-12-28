import { test, expect, Page, Locator, TestInfo } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, openLayers, privatePdf, MISSING_PRIVATE_PDF, privateText } from './util';
import { startHandoffSampling, HANDOFF_CLEAN_CSS, type HandoffResult } from './commit-handoff-sampler';
import { fixturePdf } from './support/everyday';

// Rückmeldung 2026-11-12: beim Umstellen auf fett oder kursiv springt das Bild noch A style change
// (B, I, U, S, font, size, colour, and their Undo/Redo; from Properties, the mini toolbar or Ctrl+B/I/U) must not
// show a picture in another renderer: from the click on, every frame shows the old line until the first new picture,
// and from then on only the new one (the settled tile after the commit). Stricter than pdf-commit-handoff's oracle,
// which only forbids a return to the old picture: here every frame in between (the browser's substitute font, the old
// size moved, both lines over each other) counts too. Frame by frame over the screencast, CPU throttled ×4.

const THROTTLE = Number(process.env.HANDOFF_CPU_THROTTLE || 4);
const DENSE_PLAN_A = privatePdf('dense-plan-a');
const CAD_PLAN = privatePdf('cad-plan');
const CAD_PLAN_LABEL = process.env.FERNWORK_LAGEPLAN_LABEL || '788.70';

async function simplePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 300]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 40, y: 240, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 40, y: 180, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 40, y: 120, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 260, y: 40, width: 120, height: 50, color: rgb(0.2, 0.4, 0.8) });
  return pdf.save({ useObjectStreams: false });
}

// The mini toolbar stays clickable but invisible (it sits just above the line, in the sampled clip).
const STYLE_CLEAN_CSS = `${HANDOFF_CLEAN_CSS}
.oo-pdf-mini-toolbar { visibility: visible !important; opacity: 0 !important; }`;

async function openFixture(page: Page, path: string, { miniToolbar = true } = {}) {
  await page.goto('/');
  await page.evaluate(mini => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off');
      if (!mini) localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  }, miniToolbar);
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.addStyleTag({ content: STYLE_CLEAN_CSS });
}

async function simpleFixture(page: Page, testInfo: TestInfo) {
  const fixture = testInfo.outputPath('style-simple.pdf');
  writeFileSync(fixture, await simplePdf());
  await openFixture(page, fixture);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function settled(page: Page, from: number) {
  await expect.poll(() => revision(page), { timeout: 90_000 }).toBeGreaterThan(from);
  // The committed picture's overlays are gone, or the editor is open again and PDFium draws it (PDF-A15 step 2b: a
  // style on characters while editing goes on in the PDFium-drawn editor, whose overlays are the line).
  await expect.poll(() => page.evaluate(() => !document.querySelector('canvas[data-text-edit-overlay]') ||
    !!document.querySelector('textarea[data-text-edit-renderer="pdfium"]')), { timeout: 60_000 }).toBe(true);
  await page.waitForTimeout(2500);
}

type Jump = { at: number; kind: 'between' | 'back'; toBefore: number; toAfter: number };
type StyleVerdict = { change: number; captured: number; firstNewMs: number | null; jumps: Jump[] };

// Every frame from the click on is the old picture (until the first new one) or the new one; anything else is a jump.
// "Same" allows a few pixels for antialiasing at tile edges (the PDFium overlay over a tile is pixel-equal).
function strictVerdict(result: HandoffResult): StyleVerdict {
  const tolerance = Math.max(6, Math.round(result.change * 0.04));
  const from = Math.max(0, result.markedAt);
  const markAt = result.frames[from]?.at ?? 0;
  const jumps: Jump[] = [];
  let firstNew: number | null = null;
  for (const frame of result.frames.slice(from)) {
    const isNew = frame.toAfter <= tolerance;
    const isOld = frame.toBefore <= tolerance;
    if (isNew) { firstNew ??= frame.at - markAt; continue; }
    if (isOld && firstNew == null) continue;
    jumps.push({ at: frame.at - markAt, kind: isOld ? 'back' : 'between', toBefore: frame.toBefore, toAfter: frame.toAfter });
  }
  return { change: result.change, captured: result.capturedFrames, firstNewMs: firstNew, jumps };
}

function report(testInfo: TestInfo, name: string, result: HandoffResult) {
  const verdict = strictVerdict(result);
  const description = JSON.stringify({ ...verdict, jumps: verdict.jumps.slice(0, 6), jumpCount: verdict.jumps.length });
  testInfo.annotations.push({ type: `style ${name}`, description });
  console.log(`[style-handoff] ${testInfo.title} / ${name}: ${description}\n  ${result.frames.slice(Math.max(0, result.markedAt))
    .map(frame => `${frame.at}:${frame.toBefore}/${frame.toAfter}`).join(' ')}`);
  if (result.before) writeFileSync(testInfo.outputPath(`${name}-before.png`), result.before);
  if (result.after) writeFileSync(testInfo.outputPath(`${name}-after.png`), result.after);
  if (result.filmstrip) writeFileSync(testInfo.outputPath(`${name}-filmstrip.png`), result.filmstrip);
  return verdict;
}

async function clipOf(target: Locator, { grow = 1.7, above = 6, below = 16 } = {}) {
  const box = (await target.boundingBox())!;
  const viewport = target.page().viewportSize()!;
  const x = Math.max(0, box.x - 16);
  const y = Math.max(0, box.y - above);
  return { x, y, width: Math.min(viewport.width - x, box.width * grow + 32), height: Math.min(viewport.height - y, box.height + above + below) };
}

type Sample = (name: string, act: () => Promise<void>) => Promise<void>;

// `clip`: fixed, or measured at each sample (Properties take room from the page, which then moves).
type Clip = { x: number; y: number; width: number; height: number };
function sampler(page: Page, clip: Clip | (() => Promise<Clip>), testInfo: TestInfo,
  verdicts: Record<string, StyleVerdict>): Sample {
  return async (name, act) => {
    const from = await revision(page);
    await page.waitForTimeout(300);
    const run = await startHandoffSampling(page, { clip: typeof clip === 'function' ? await clip() : clip, cpuThrottle: THROTTLE });
    await run.mark();
    await act();
    verdicts[name] = report(testInfo, name, await run.finish({ settle: () => settled(page, from) }));
  };
}

const jumpsOf = (verdicts: Record<string, StyleVerdict>) =>
  Object.fromEntries(Object.entries(verdicts).map(([name, verdict]) => [name, verdict.jumps.length]));
const none = (verdicts: Record<string, StyleVerdict>) => Object.fromEntries(Object.keys(verdicts).map(name => [name, 0]));

async function miniToolbar(page: Page) {
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeAttached({ timeout: 15_000 });
  return bar;
}

// Undo may end the selection, a click on a selected line opens the editor: select it afresh.
async function reselect(page: Page, line: Locator, { touch = false } = {}) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  if (!touch) await page.mouse.move(2, 2);
  await page.waitForTimeout(700);
  if (touch) await line.tap();
  else await line.click();
  await expect(line).toHaveClass(/is-selected/u);
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0);
}

const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).first().click();
const redo = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true }).first().click();

// B, I, U, S from the mini toolbar of a selected line, each followed by Undo and Redo.
async function toolbarStyles(page: Page, line: Locator, testInfo: TestInfo, styles = ['Bold', 'Italic', 'Underline', 'Strikethrough']) {
  await line.scrollIntoViewIfNeeded();
  const clip = await clipOf(line);
  const verdicts: Record<string, StyleVerdict> = {};
  const sample = sampler(page, clip, testInfo, verdicts);
  for (const style of styles) {
    await reselect(page, line);
    const bar = await miniToolbar(page);
    await page.waitForTimeout(800);
    await sample(`toolbar-${style}`, () => bar.getByRole('button', { name: style, exact: true }).click());
    await sample(`toolbar-${style}-undo`, () => undo(page));
    await sample(`toolbar-${style}-redo`, () => redo(page));
    await sample(`toolbar-${style}-undo-2`, () => undo(page));
  }
  return verdicts;
}

test.describe('style changes: no frame between the old and the new line (Rückmeldung 2026-11-12)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('mini toolbar, editor closed: Bold, Italic, Underline, Strikethrough with Undo and Redo', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    const verdicts = await toolbarStyles(page, line, testInfo);
    expect(verdicts['toolbar-Bold'].captured, 'the screencast saw the change').toBeGreaterThan(1);
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });

  // A font of the file: the line stays a line, its letters are made bold (pdf-editor/text/own-style-font.js).
  test('mini toolbar, a font of the file: Bold, Italic with Undo and Redo', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await openFixture(page, fixturePdf('office-report'));
    const line = page.locator('.oo-pdf-textbox[data-source-text^="Zusammengestellt"]').first();
    await zoomTo(page, line, 200);
    const verdicts = await toolbarStyles(page, line, testInfo, ['Bold', 'Italic']);
    for (const name of ['toolbar-Bold', 'toolbar-Italic']) expect(verdicts[name].change, `${name} changed the line`).toBeGreaterThan(20);
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });

  test('Properties, editor closed: Bold, Italic, size, colour, with Undo and Redo', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await line.scrollIntoViewIfNeeded();
    const properties = async () => {
      await reselect(page, line);
      const inspector = await openLayers(page, 'Properties');
      const layer = inspector.locator('.oo-pdf-layer-item.is-active');
      await expect(layer).toBeVisible();
      // The page moves aside for the panel: sample once it stands still.
      const sheetX = async () => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.x;
      let last = NaN;
      await expect.poll(async () => { const x = await sheetX(); await page.waitForTimeout(250); const still = x === last; last = x; return still; },
        { timeout: 10_000 }).toBe(true);
      await page.waitForTimeout(300);
      return layer;
    };
    const verdicts: Record<string, StyleVerdict> = {};
    // Around the line on the sheet (baseline at 180 pt, 18 pt; a size change makes it larger).
    const sample = sampler(page, async () => {
      const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
      const scale = sheet.width / 420;
      return { x: sheet.x + 30 * scale, y: sheet.y + (300 - 180 - 26) * scale, width: 260 * scale, height: 40 * scale };
    }, testInfo, verdicts);
    const toggle = async (name: string) => {
      const layer = await properties();
      const control = layer.getByRole('checkbox', { name, exact: true }).or(layer.getByRole('button', { name, exact: true }))
        .first();
      await sample(`props-${name}`, () => control.click());
    };
    const field = async (name: string, label: string, value: string) => {
      const layer = await properties();
      const input = layer.getByRole('textbox', { name: label, exact: true });
      await sample(`props-${name}`, async () => { await input.fill(value); await input.press('Enter'); });
    };
    await toggle('Bold');
    await sample('props-Bold-undo', () => undo(page));
    await sample('props-Bold-redo', () => redo(page));
    await sample('props-Bold-undo-2', () => undo(page));
    await toggle('Italic');
    await sample('props-Italic-undo', () => undo(page));
    await field('size', 'Rich text size', '24');
    await sample('props-size-undo', () => undo(page));
    await field('colour', 'Rich text color', '#2050d0');
    await sample('props-colour-undo', () => undo(page));
    for (const [name, verdict] of Object.entries(verdicts)) expect(verdict.change, `${name} changed the line`).toBeGreaterThan(20);
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });

  test('Properties font list: a chosen face, and its Undo', async ({ page }, testInfo) => {
    // Hovering a face in the list previews it over the line (nothing is committed yet). PDFium draws that preview from
    // the command the click commits (font-hover-preview-jumps-on-choose; before, the browser drew it in its own font and
    // the glyphs changed once more when PDFium's picture came), and holds it after the click until the page painted.
    test.setTimeout(420_000);
    await fontListChoice(page, testInfo, 'Times', 'Times');
  });

  test('Properties font list: a bundled library face, and its Undo', async ({ page }, testInfo) => {
    // A library face is embedded from its font file: the hover registers that file first, as the click does.
    test.setTimeout(420_000);
    await fontListChoice(page, testInfo, 'Archivo', 'Archivo');
  });

  test('Ctrl+B, I, U on selected characters while editing (mini toolbar shortcuts)', async ({ page }, testInfo) => {
    // Styling characters turns the line into a rich text frame; the editor closes for the commit and goes on in the
    // PDFium-drawn editor (PDF-A15 step 2b), which draws the frame from the commit's own writer.
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await line.scrollIntoViewIfNeeded();
    const clip = await clipOf(line);
    await line.dblclick();
    const field = page.locator('.oo-pdf-textbox textarea');
    await expect(field).toBeFocused({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    const verdicts: Record<string, StyleVerdict> = {};
    const sample = sampler(page, clip, testInfo, verdicts);
    for (const key of ['b', 'i', 'u']) {
      await field.evaluate(node => { (node as HTMLTextAreaElement).focus(); (node as HTMLTextAreaElement).setSelectionRange(0, 5); });
      await page.waitForTimeout(400);
      await sample(`ctrl-${key}`, () => page.keyboard.press(`Control+${key}`));
    }
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });
});

test.describe('style changes on a phone: no frame between the old and the new line', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test('phone, mini toolbar: Bold and Italic with Undo', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await line.scrollIntoViewIfNeeded();
    const clip = await clipOf(line);
    const verdicts: Record<string, StyleVerdict> = {};
    const sample = sampler(page, clip, testInfo, verdicts);
    for (const style of ['Bold', 'Italic']) {
      await reselect(page, line, { touch: true });
      const bar = await miniToolbar(page);
      await page.waitForTimeout(800);
      await sample(`phone-${style}`, () => bar.getByRole('button', { name: style, exact: true }).tap());
      await sample(`phone-${style}-undo`, () => undo(page));
    }
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });
});

test.describe('style changes on the user\'s plans', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('dense plan A page 1: Bold, Italic, Underline from the mini toolbar, Undo and Redo', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await openFixture(page, DENSE_PLAN_A);
    const id = await page.locator(`.oo-pdf-textbox[data-source-text="${privateText('dense-plan-a', 'title')}"]`).first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 200);
    const verdicts = await toolbarStyles(page, line, testInfo, ['Bold', 'Italic', 'Underline']);
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });

  test('CAD plan: Bold on a turned CAD label', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await openFixture(page, CAD_PLAN);
    const id = await page.locator(`.oo-pdf-textbox[data-source-text^="${CAD_PLAN_LABEL}"]`).first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 300);
    // Bold only: after it the plan pauses editing (Inbox 2026-11-12, w11-style: the label's binding is lost, also
    // before the style fix), so there is no Undo to sample.
    await line.scrollIntoViewIfNeeded();
    const verdicts: Record<string, StyleVerdict> = {};
    const sample = sampler(page, await clipOf(line), testInfo, verdicts);
    await reselect(page, line);
    const bar = await miniToolbar(page);
    await page.waitForTimeout(800);
    await sample('toolbar-Bold', () => bar.getByRole('button', { name: 'Bold', exact: true }).click());
    expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  });
});

async function zoomTo(page: Page, target: Locator, percent: number) {
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
  for (let step = 0; step < 40; step += 1) {
    if (Number(String(await level.textContent()).replace('%', '')) >= percent) break;
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -240);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
  }
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
}

// Properties › Font of "Zweite Zeile Welt": hover the face `option` (found by `search`), sample its click and Undo.
async function fontListChoice(page: Page, testInfo: TestInfo, search: string, option: string) {
  await simpleFixture(page, testInfo);
  const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
  await line.scrollIntoViewIfNeeded();
  const properties = async () => {
    await reselect(page, line);
    const inspector = await openLayers(page, 'Properties');
    const layer = inspector.locator('.oo-pdf-layer-item.is-active');
    await expect(layer).toBeVisible();
    // The page moves aside for the panel: sample once it stands still.
    const sheetX = async () => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.x;
    let last = NaN;
    await expect.poll(async () => { const x = await sheetX(); await page.waitForTimeout(250); const still = x === last; last = x; return still; },
      { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(300);
    return layer;
  };
  const verdicts: Record<string, StyleVerdict> = {};
  // Around the line on the sheet (baseline at 180 pt, 18 pt; a wider face makes it longer).
  const sample = sampler(page, async () => {
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const scale = sheet.width / 420;
    return { x: sheet.x + 30 * scale, y: sheet.y + (300 - 180 - 26) * scale, width: 260 * scale, height: 40 * scale };
  }, testInfo, verdicts);
  // Sampled from the click on the face, so the hover preview is the "before" picture.
  const fontLayer = await properties();
  await fontLayer.getByRole('combobox', { name: 'Font', exact: true }).first().click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill(search);
  const face = picker.getByRole('option', { name: option, exact: true }).first();
  await face.hover();
  // PDFium's picture of the hovered face is up over the tiles (not a browser one).
  await expect(page.locator('.oo-pdf-font-hover-layer canvas[data-text-edit-overlay]').first()).toBeAttached({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || [])
    .some((entry: any) => entry.fontHover && entry.supported && entry.route === 'frame')), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(1500);
  await sample('props-font', () => face.click());
  await sample('props-font-undo', () => undo(page));
  expect(jumpsOf(verdicts)).toEqual(none(verdicts));
  // The hovered face is the committed one: the picture before the click is the settled page after it.
  expect(verdicts['props-font'].change, 'the preview showed what the click committed').toBeLessThanOrEqual(6);
  expect(verdicts['props-font-undo'].change, 'Undo gave the old face back').toBeGreaterThan(20);
}

// How long the hovered face takes to show (font-hover-preview-jumps-on-choose): from the list's hover event to the
// frame with PDFium's picture, per face in turn (a library face waits for the pointer to rest and its file first).
async function hoverLatency(page: Page, value: string) {
  return page.evaluate(async face => {
    const log = ((window as any).__fernworkTextEditPreviewLog ||= []);
    const from = log.length;
    const startedAt = performance.now();
    window.dispatchEvent(new CustomEvent('oo-pdf-font-hover', { detail: { value: face } }));
    while (performance.now() - startedAt < 15_000) {
      const entry = log.slice(from).find((item: any) => item.fontHover && (item.paintedAt || item.supported === false));
      if (entry) {
        return { face, ms: entry.paintedAt ? Math.round(entry.paintedAt - startedAt) : null, supported: entry.supported !== false,
          route: entry.route || '', reason: entry.reason || '', sentMs: Math.round(entry.requestedAt - startedAt),
          writeMs: Math.round(Number(entry.timing?.writeMs ?? -1)), renderMs: Math.round(Number(entry.timing?.renderMs ?? -1)) };
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return { face, ms: null, supported: false, reason: 'timeout' };
  }, value);
}

async function measureHover(page: Page, line: Locator, label: string) {
  await reselect(page, line);
  await page.waitForTimeout(1000);
  const results: Awaited<ReturnType<typeof hoverLatency>>[] = [];
  for (const face of ['times', 'courier', 'lib:archivo', 'times', 'courier']) {
    const result = await hoverLatency(page, face);
    console.log(`[font-hover] ${label} ${face}: picture after ${result.ms} ms (sent at ${result.sentMs} ms, write ${result.writeMs} ms, render ${result.renderMs} ms, ${result.route || result.reason})`);
    results.push(result);
    await page.waitForTimeout(400);
  }
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('oo-pdf-font-hover', { detail: { value: '', now: true } })));
  for (const result of results) expect(result.supported, `${label} ${result.face}: ${result.reason}`).toBe(true);
  return results;
}

test.describe('font list hover: how long PDFium takes to show the face', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a short page', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await simpleFixture(page, testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await line.scrollIntoViewIfNeeded();
    await measureHover(page, line, 'short page');
  });

  test('dense plan A page 1', { tag: '@private-slow' }, async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await openFixture(page, DENSE_PLAN_A);
    const id = await page.locator(`.oo-pdf-textbox[data-source-text="${privateText('dense-plan-a', 'title')}"]`).first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await line.scrollIntoViewIfNeeded();
    await measureHover(page, line, 'dense plan A p. 1');
  });
});
