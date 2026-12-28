import { expect, test, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { DENSE_PLAN_A, denseFixture, gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { MISSING_PRIVATE_PDF, openToolbarPopover, selectPdfTool } from './util';
import { decodePng, type DecodedPng } from '../helpers/drag-composition-pixels';
import { SHAPE_FRAME_OFF } from './support/selection-chrome';

// Rückmeldung 2026-12-22: shapes should behave like in PowerPoint. The committed shape is PDFium's in the page's tiles, so
// while it was dragged only its frame moved and the shape jumped at release. Now it is lifted off the page and follows
// the pointer (interaction/annotation-lift.js): never at its old place, never twice, and no jump at release.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function draw(page: Page, tool: string, from: Point, to: Point) {
  await selectPdfTool(page, tool);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
const box = async (page: Page, type: string, index = 0) => (await page.locator(`.oo-pdf-object.type-${type}`).nth(index).boundingBox())!;
// The frames, handles and bars over the page are not the picture that is compared.
const CHROME = `${SHAPE_FRAME_OFF} .oo-pdf-object, .oo-pdf-multi-selection { outline-color: transparent !important; box-shadow: none !important; background: transparent !important; border-color: transparent !important }
  .oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-arrow-endpoint, .oo-pdf-mini-toolbar, .oo-pdf-selection-actions, .oo-pdf-stack-chip,
  .oo-pdf-pointer-chip, [class*="snap"], [class*="guide"], [class*="outline"] { opacity: 0 !important }`;
async function picture(page: Page, clip: Box) {
  return decodePng(await page.screenshot({ clip: { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.width), height: Math.round(clip.height) }, scale: 'css' }));
}
/** Dark pixels (the shapes are black, the paper is white). */
const ink = (image: DecodedPng, threshold = 140) => {
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) if (image.rgba[i] < threshold && image.rgba[i + 2] < threshold) count += 1;
  return count;
};
const difference = (a: DecodedPng, b: DecodedPng) => {
  let changed = 0, largest = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    const delta = Math.max(...[0, 1, 2].map(channel => Math.abs(a.rgba[i + channel] - b.rgba[i + channel])));
    largest = Math.max(largest, delta);
    if (delta > 96) changed += 1;
  }
  return { changed, largest };
};
const grown = (r: Box, by: number) => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });
const lifted = (page: Page, timeout = 5_000) => expect.poll(() => page.evaluate(() =>
  [...document.querySelectorAll('.oo-pdf-annotation-lift-picture canvas')].some(node => getComputedStyle(node.parentElement!.parentElement!).opacity === '1')),
{ message: 'PDFium has drawn the page without the shape', timeout }).toBe(true);

async function start(page: Page) {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await page.addStyleTag({ content: CHROME });
  return recorder;
}
/** The frames after the release until the page has painted the commit: the shape is at its new place in every one. */
async function releaseFrames(page: Page, clip: Box) {
  await page.mouse.up();
  const frames: DecodedPng[] = [];
  for (let index = 0; index < 6; index += 1) frames.push(await picture(page, clip));
  await waitIdle(page);
  await expect(page.locator('[data-annotation-lift]')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-annotation-lift-picture')).toHaveCount(0);
  frames.push(await picture(page, clip));
  return frames;
}

for (const type of ['Rect', 'Ellipse', 'Arrow'] as const) {
  test(`${type}: the shape itself moves with the pointer and stays where it is let go`, { tag: type === 'Rect' ? '@critical' : undefined }, async ({ page }, info) => {
    const recorder = await start(page);
    await draw(page, type, await at(page, 0.55, 0.12), await at(page, 0.7, 0.17));
    const old = await box(page, type.toLowerCase());
    // Freshly drawn it is selected: a drag from inside moves it.
    const grab = { x: old.x + old.width / 2, y: old.y + old.height / 2 };
    const oldInk = ink(await picture(page, grown(old, 4)));
    expect(oldInk).toBeGreaterThan(60);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 4, grab.y + 9, { steps: 2 });
    await page.mouse.move(grab.x + 7, grab.y + 110, { steps: 8 });
    await lifted(page);
    const now = await box(page, type.toLowerCase());
    expect(now.y - old.y).toBeGreaterThan(90);
    const held = await picture(page, grown(now, 4));
    await page.screenshot({ path: info.outputPath('ziehen.png') });
    expect(ink(await picture(page, grown(old, 4))), 'no shape at the old place').toBeLessThan(oldInk * 0.1);
    expect(ink(held), 'the shape is under the pointer').toBeGreaterThan(oldInk * 0.8);
    const frames = await releaseFrames(page, grown(now, 4));
    const report = frames.map(frame => difference(held, frame));
    await info.attach('loslassen', { body: JSON.stringify(report), contentType: 'application/json' });
    for (const [index, { changed }] of report.entries()) expect(changed, `frame ${index} after the release looks as before it`).toBeLessThan(oldInk * 0.06);
    // Undo puts it back, Escape during the next drag too.
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    expect(ink(await picture(page, grown(old, 4)))).toBeGreaterThan(oldInk * 0.8);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 5, grab.y + 100, { steps: 8 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await waitIdle(page);
    await expect(page.locator('[data-annotation-lift], .oo-pdf-annotation-lift-picture')).toHaveCount(0);
    expect(ink(await picture(page, grown(old, 4)))).toBeGreaterThan(oldInk * 0.8);
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
  });
}

test('turning and resizing show the shape itself, with its own stroke width', { tag: '@critical' }, async ({ page }, info) => {
  await start(page);
  // High enough for handles in the middle of its sides.
  await draw(page, 'Rect', await at(page, 0.55, 0.2), await at(page, 0.7, 0.29));
  const old = await box(page, 'rect');
  const corner = { x: old.x + old.width + 10, y: old.y + old.height + 10 };
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x - 20, corner.y + 30, { steps: 4 });
  await page.mouse.move(corner.x - 45, corner.y + 45, { steps: 5 });
  await lifted(page);
  let now = grown(await box(page, 'rect'), 6);
  let held = await picture(page, now);
  await page.screenshot({ path: info.outputPath('drehen.png') });
  let frames = await releaseFrames(page, now);
  let report = frames.map(frame => difference(held, frame));
  await info.attach('drehen', { body: JSON.stringify(report), contentType: 'application/json' });
  const oldInk = ink(held);
  for (const [index, { changed }] of report.entries()) expect(changed, `turn, frame ${index}`).toBeLessThan(oldInk * 0.08);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  // Undo leaves it unselected: a click on its edge brings the handles back.
  await page.mouse.click(old.x + old.width / 3, old.y + 1);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
  await page.mouse.move(old.x + old.width - 1, old.y + old.height / 2);
  await page.mouse.down();
  await page.mouse.move(old.x + old.width + 70, old.y + old.height / 2, { steps: 8 });
  await lifted(page);
  now = grown(await box(page, 'rect'), 6);
  expect(now.width - 12 - old.width, 'the side handle widens it').toBeGreaterThan(50);
  held = await picture(page, now);
  await page.screenshot({ path: info.outputPath('groesse.png') });
  frames = await releaseFrames(page, now);
  report = frames.map(frame => difference(held, frame));
  await info.attach('groesse', { body: JSON.stringify(report), contentType: 'application/json' });
  for (const [index, { changed }] of report.entries()) expect(changed, `resize, frame ${index}`).toBeLessThan(ink(held) * 0.06);
});

test('several shapes move, scale and turn together as one picture', async ({ page }, info) => {
  await start(page);
  await draw(page, 'Rect', await at(page, 0.5, 0.12), await at(page, 0.6, 0.16));
  await draw(page, 'Ellipse', await at(page, 0.66, 0.12), await at(page, 0.78, 0.17));
  await draw(page, 'Arrow', await at(page, 0.5, 0.21), await at(page, 0.75, 0.23));
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  const rect = await box(page, 'rect'), ellipse = await box(page, 'ellipse'), arrow = await box(page, 'arrow');
  await page.mouse.click(rect.x + rect.width / 2, rect.y + 1);
  await page.keyboard.down('Shift');
  await page.mouse.click(ellipse.x + ellipse.width / 2, ellipse.y + 1);
  await page.mouse.click(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(3);
  const frame = async () => (await page.locator('.oo-pdf-multi-selection').boundingBox())!;
  const gesture = async (name: string, from: Point, to: Point, share: number) => {
    const old = grown(await frame(), 10);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await lifted(page);
    await expect(page.locator('[data-annotation-lift]')).toHaveCount(3);
    const boxes = await Promise.all(['rect', 'ellipse', 'arrow'].map(type => box(page, type)));
    const x = Math.min(old.x, ...boxes.map(b => b.x)) - 6, y = Math.min(old.y, ...boxes.map(b => b.y)) - 6;
    const clip = { x, y, width: Math.max(old.x + old.width, ...boxes.map(b => b.x + b.width)) + 6 - x, height: Math.max(old.y + old.height, ...boxes.map(b => b.y + b.height)) + 6 - y };
    const held = await picture(page, clip);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    const report = (await releaseFrames(page, clip)).map(next => difference(held, next));
    await info.attach(name, { body: JSON.stringify(report), contentType: 'application/json' });
    for (const [index, { changed }] of report.entries()) expect(changed, `${name}, frame ${index}`).toBeLessThan(ink(held) * share);
  };
  await gesture('schieben', { x: rect.x + rect.width / 2, y: rect.y + 1 }, { x: rect.x + rect.width / 2 + 8, y: rect.y + 61 }, 0.06);
  let b = await frame();
  await gesture('skalieren', { x: b.x + b.width, y: b.y + b.height }, { x: b.x + b.width + 40, y: b.y + b.height + 40 }, 0.08);
  b = await frame();
  await gesture('drehen', { x: b.x + b.width + 11, y: b.y + b.height + 11 }, { x: b.x + b.width - 25, y: b.y + b.height + 50 }, 0.08);
});

test('with Ctrl the original stays in sight while the copy follows the pointer', async ({ page }, info) => {
  await start(page);
  await draw(page, 'Rect', await at(page, 0.55, 0.12), await at(page, 0.7, 0.17));
  const old = await box(page, 'rect');
  const oldInk = ink(await picture(page, grown(old, 4)));
  await page.mouse.move(old.x + 20, old.y + 20);
  await page.mouse.down();
  await page.keyboard.down('Control');
  await page.mouse.move(old.x + 25, old.y + 130, { steps: 8 });
  await expect.poll(async () => ink(await picture(page, grown(old, 4)))).toBeGreaterThan(oldInk * 0.9);
  const now = await box(page, 'rect');
  expect(ink(await picture(page, grown(now, 4)))).toBeGreaterThan(oldInk * 0.8);
  await page.screenshot({ path: info.outputPath('kopieren.png') });
  await page.mouse.up();
  await page.keyboard.up('Control');
  await waitIdle(page);
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);
  for (const place of [old, now]) expect(ink(await picture(page, grown(place, 4)))).toBeGreaterThan(oldInk * 0.8);
});

for (const kind of ['Distance', 'Dimension chain'] as const) {
  test(`${kind}: line, ends, extension lines and value move with the pointer`, async ({ page }, info) => {
    await start(page);
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: kind, exact: true }).click();
    await page.keyboard.down('Alt');
    for (const fx of kind === 'Distance' ? [0.55, 0.85] : [0.55, 0.68, 0.85]) {
      const point = await at(page, fx, 0.2);
      await page.mouse.move(point.x, point.y, { steps: 3 });
      await page.mouse.click(point.x, point.y);
    }
    await page.keyboard.up('Alt');
    if (kind !== 'Distance') await page.keyboard.press('Enter');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    await page.keyboard.press('Escape');
    const grab = await at(page, 0.6, 0.2), left = await at(page, 0.53, 0.2), right = await at(page, 0.87, 0.2);
    await page.addStyleTag({ content: '.oo-pdf-measure-outline, .oo-pdf-measure-handle, .oo-pdf-measure-hit, .oo-pdf-measure-chip, .oo-pdf-measure-readout { opacity: 0 !important }' });
    const oldPlace = { x: left.x, y: grab.y - 22, width: right.x - left.x, height: 30 };
    const red = (image: DecodedPng) => { let count = 0; for (let i = 0; i < image.rgba.length; i += 4) if (image.rgba[i] > 170 && image.rgba[i + 1] < 130) count += 1; return count; };
    await page.mouse.move(2, 2);
    const before = red(await picture(page, oldPlace));
    expect(before).toBeGreaterThan(50);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x, grab.y - 30, { steps: 4 });
    await page.mouse.move(grab.x + 3, grab.y - 70, { steps: 5 });
    await lifted(page);
    await expect(page.locator('[data-measure-live] text')).toHaveCount(kind === 'Distance' ? 1 : 2);
    const clip = { x: left.x, y: grab.y - 105, width: right.x - left.x, height: 115 };
    const held = await picture(page, clip);
    await page.screenshot({ path: info.outputPath('mass-ziehen.png') });
    // The extension lines cross the old place; the line and the value have left it.
    expect(red(await picture(page, oldPlace))).toBeLessThan(before * 0.45);
    await page.mouse.up();
    const frames: DecodedPng[] = [];
    for (let index = 0; index < 6; index += 1) frames.push(await picture(page, clip));
    await waitIdle(page);
    await expect(page.locator('[data-measure-live], .oo-pdf-annotation-lift-picture')).toHaveCount(0);
    frames.push(await picture(page, clip));
    await page.screenshot({ path: info.outputPath('mass-danach.png') });
    const report = frames.map(frame => difference(held, frame));
    await info.attach('mass', { body: JSON.stringify(report), contentType: 'application/json' });
    for (const [index, { changed }] of report.entries()) expect(changed, `frame ${index}`).toBeLessThan(red(held) * 0.12);
  });
}

test('on a turned page, a translucent filled shape and a highlight look the same while they are held', async ({ page }, info) => {
  const document = await PDFDocument.create();
  const sheet = document.addPage([500, 700]);
  sheet.setRotation(degrees(90));
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let row = 0; row < 12; row += 1) sheet.drawText('Text below the shapes to see through', { x: 60 + row * 30, y: 80, size: 14, font, rotate: degrees(90) });
  const file = info.outputPath('gedreht.pdf');
  writeFileSync(file, await document.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, file);
  await page.addStyleTag({ content: CHROME });
  await selectPdfTool(page, 'Rect');
  await page.locator('.oo-ui-bar').getByRole('checkbox', { name: 'Fill' }).check();
  await page.locator('.oo-ui-bar').getByLabel('Opacity').fill('40');
  await page.keyboard.press('Enter');
  await draw(page, 'Rect', await at(page, 0.3, 0.3), await at(page, 0.5, 0.5));
  const old = await box(page, 'rect');
  await page.mouse.move(old.x + 30, old.y + 30);
  await page.mouse.down();
  await page.mouse.move(old.x + 60, old.y + 80, { steps: 6 });
  await lifted(page);
  const now = grown(await box(page, 'rect'), 4);
  const held = await picture(page, now);
  await page.screenshot({ path: info.outputPath('gedreht.png') });
  const report = (await releaseFrames(page, now)).map(frame => difference(held, frame));
  await info.attach('gedreht', { body: JSON.stringify(report), contentType: 'application/json' });
  for (const [index, { changed }] of report.entries()) expect(changed, `frame ${index}`).toBeLessThan(120);
});

for (const plan of [{ name: 'dense page', file: async () => denseFixture() }, { name: 'private plan', file: async () => DENSE_PLAN_A, private: true }]) {
  test(`${plan.name}: moving stays fluid and the worker is asked once`, { tag: plan.private ? '@private-slow' : undefined }, async ({ page }, info) => {
    test.setTimeout(300_000);
    const file = await plan.file();
    test.skip(!!plan.private && !existsSync(file), MISSING_PRIVATE_PDF);
    await gotoEditor(page);
    await openPdf(page, file);
    await waitIdle(page);
    const viewport = page.viewportSize()!, surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const middle = { x: (Math.max(surface.x, 0) + Math.min(surface.x + surface.width, viewport.width)) / 2, y: (Math.max(surface.y, 120) + Math.min(surface.y + surface.height, viewport.height)) / 2 };
    await draw(page, 'Rect', { x: middle.x - 60, y: middle.y - 40 }, { x: middle.x + 60, y: middle.y + 40 });
    await page.evaluate(() => {
      const w = window as any; w.__fernworkTextEditPreviewLog = []; w.__gaps = []; let last = performance.now();
      const tick = (now: number) => { w.__gaps.push(now - last); last = now; w.__raf = requestAnimationFrame(tick); }; w.__raf = requestAnimationFrame(tick);
    });
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    for (let step = 1; step <= 60; step += 1) await page.mouse.move(middle.x + step * 2, middle.y + step);
    await lifted(page, 30_000);
    // Once more, later: the worker has read the page with the new shape by then.
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await waitIdle(page);
    await page.waitForTimeout(6000);
    // Escape took the selection too: the unfilled shape is taken at its edge.
    const shape = await box(page, 'rect');
    const edge = { x: shape.x + shape.width / 2, y: shape.y + 1 };
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    for (let step = 1; step <= 60; step += 1) await page.mouse.move(edge.x + step * 2, edge.y + step);
    await lifted(page, 30_000).catch(async error => {
      const log = await page.evaluate(() => ({ picked: document.querySelectorAll('.oo-pdf-object.is-selected').length, held: document.querySelectorAll('[data-annotation-lift]').length,
        lifts: (window as any).__fernworkTextEditPreviewLog.filter((entry: any) => entry.annotationLift) }));
      console.log(`ZIEHEN ${plan.name} NICHT ANGEHOBEN ${JSON.stringify(log).slice(0, 1500)}`);
      throw error;
    });
    const numbers = await page.evaluate(() => {
      const w = window as any; cancelAnimationFrame(w.__raf);
      const lifts = w.__fernworkTextEditPreviewLog.filter((entry: any) => entry.annotationLift);
      const gaps = [...w.__gaps].sort((a: number, b: number) => a - b);
      return { lifts: lifts.length, waitedMs: lifts.map((entry: any) => Math.round(entry.receivedAt - entry.requestedAt)), // Whole in the worker, with reading the page anew after the commit (a cold page).
        workerMs: lifts.map((entry: any) => Math.round(entry.timing?.totalMs || 0)), renderMs: lifts.map((entry: any) => Math.round(entry.timing?.renderMs || 0)),
        queuedMs: lifts.map((entry: any) => Math.round((entry.timing?.startedAtEpoch || 0) - performance.timeOrigin - entry.requestedAt)),
        medianGap: Math.round(gaps[Math.floor(gaps.length / 2)]), p95Gap: Math.round(gaps[Math.floor(gaps.length * 0.95)]), largestGap: Math.round(gaps.at(-1)), frames: gaps.length };
    });
    if (!plan.private) await page.screenshot({ path: info.outputPath('dicht.png') });
    await info.attach('zahlen', { body: JSON.stringify(numbers), contentType: 'application/json' });
    console.log(`ZIEHEN ${plan.name} ${JSON.stringify(numbers)}`);
    await page.mouse.up();
    await waitIdle(page);
    await expect(page.locator('[data-annotation-lift], .oo-pdf-annotation-lift-picture')).toHaveCount(0);
    expect(numbers.lifts, 'PDFium draws the page once per gesture').toBe(2);
  });
}
