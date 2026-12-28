import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { decodePng } from '../helpers/drag-composition-pixels';
import { DENSE_PLAN_A, gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { calibrateLine, setScale } from './support/measure-ui';
import { availableCommand, clickAndDownload, externalPdf, extractPdfText, fixturePath, missingExternalPdf, MISSING_PRIVATE_PDF, openToolbarPopover, selectPdfTool } from './util';

// Rückmeldung 2026-12-22, drawing like in PowerPoint and dimensions like in CAD: on real files, with a real mouse, what is
// drawn, turned, scaled and measured looks the same after saving and opening again, stays editable, and another program
// (Poppler) draws it too. The office report always; the private plan where it is, the public files once loaded.
test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1440, height: 900 } });

// Public files of other programs (external-pdfs.json): a survey map with a scale of its own, a Word document, a PowerPoint
// presentation. A missing one is counted as skipped, never left out in silence.
const PUBLIC = ['external-usgs-hunters-point.pdf', 'external-ohchr-udhr-ger.pdf', 'external-nasa-20150023115.pdf'];
const FILES = ['office-report', DENSE_PLAN_A, ...PUBLIC.map(name => externalPdf('', name))];
type Point = { x: number; y: number };

async function open(page: Page, info: TestInfo, file: string) {
  let path = file;
  if (file === 'office-report') {
    path = info.outputPath('office-report.pdf');
    writeFileSync(path, Buffer.from(readFileSync(fixturePath('office-report.pdf.base64'), 'utf8'), 'base64'));
  }
  test.skip(!existsSync(path), path === DENSE_PLAN_A ? MISSING_PRIVATE_PDF : missingExternalPdf(path));
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  return recorder;
}
/** A point of the page's visible part, clear of the floating bars. */
async function at(page: Page, fx: number, fy: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const left = Math.max(box.x, 40), right = Math.min(box.x + box.width, 1400), top = Math.max(box.y, 250), bottom = Math.min(box.y + box.height, 740);
  return { x: left + (right - left) * fx, y: top + (bottom - top) * fy };
}
async function drag(page: Page, from: Point, to: Point, ...keys: string[]) {
  await page.mouse.move(from.x, from.y);
  for (const key of keys) await page.keyboard.down(key);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  for (const key of keys) await page.keyboard.up(key);
  await waitIdle(page);
}
const draw = async (page: Page, tool: string, a: [number, number], b: [number, number], ...keys: string[]) => {
  await selectPdfTool(page, tool);
  await drag(page, await at(page, ...a), await at(page, ...b), ...keys);
};
/** What the shapes are on screen: type, unturned box and turn. */
const shapes = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.oo-pdf-object')]
  .filter(node => /type-(rect|ellipse|arrow)/.test(node.className)).map(node => {
    const r = node.getBoundingClientRect(), turn = new DOMMatrix(getComputedStyle(node).transform);
    return { type: /type-(\w+)/.exec(node.className)![1], cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
      w: Math.round(node.offsetWidth), h: Math.round(node.offsetHeight), turn: Math.round(Math.atan2(turn.b, turn.a) * 180 / Math.PI) };
  }).sort((a, b) => a.type.localeCompare(b.type)));
async function calm(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 450);
  // Without the keyboard's focus ring (orange after Ctrl+Z on a shape that is not selected).
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); document.querySelectorAll('.toast').forEach(node => node.remove()); });
  await waitIdle(page);
  await page.waitForTimeout(900);
}
/** The page itself, without the bars. */
async function picture(page: Page) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const x = Math.max(box.x, 20), y = Math.max(box.y, 175);
  return page.screenshot({ clip: { x, y, width: Math.min(box.x + box.width, 1420) - x, height: Math.min(box.y + box.height, 750) - y } });
}
function differing(a: Buffer, b: Buffer) {
  const [p, q] = [decodePng(a), decodePng(b)];
  expect([q.width, q.height]).toEqual([p.width, p.height]);
  let count = 0;
  for (let i = 0; i < p.rgba.length; i += 4) {
    if (Math.max(Math.abs(p.rgba[i] - q.rgba[i]), Math.abs(p.rgba[i + 1] - q.rgba[i + 1]), Math.abs(p.rgba[i + 2] - q.rgba[i + 2])) > 90) count += 1;
  }
  return count / (p.width * p.height);
}
async function saveAndReopen(page: Page, info: TestInfo, name: string) {
  await calm(page);
  const before = await picture(page);
  writeFileSync(info.outputPath(`${name}-1-vorher.png`), before);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const path = info.outputPath(`${name}.pdf`);
  writeFileSync(path, bytes);
  if (availableCommand('pdftoppm', ['-v'])) execFileSync('pdftoppm', ['-r', '100', '-f', '1', '-l', '1', '-png', '-singlefile', path, info.outputPath(`${name}-3-poppler`)]);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await calm(page);
  const after = await picture(page);
  writeFileSync(info.outputPath(`${name}-2-neu-geoeffnet.png`), after);
  return { path, difference: differing(before, after) };
}
const edge = (page: Page, type: string) => page.locator(`.oo-pdf-object.type-${type}`).first().boundingBox().then(r => (type === 'arrow'
  ? { x: r!.x + r!.width / 2, y: r!.y + r!.height / 2 } : { x: r!.x + r!.width * 0.5, y: r!.y + 1 }));

for (const file of FILES) {
  const label = file === DENSE_PLAN_A ? 'private plan' : basename(file);

  test(`shapes turned and scaled together survive the file: ${label}`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const recorder = await open(page, info, file);
    await draw(page, 'Rect', [0.2, 0.2], [0.4, 0.4]);
    // One shape turned with the mouse from just outside its corner.
    const rect = (await page.locator('.oo-pdf-object.type-rect').boundingBox())!;
    const c = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const grab = { x: rect.x + rect.width + 12, y: rect.y - 12 };
    const turn = (degrees: number, p: Point, o: Point) => { const r = degrees * Math.PI / 180; const [dx, dy] = [p.x - o.x, p.y - o.y];
      return { x: o.x + dx * Math.cos(r) - dy * Math.sin(r), y: o.y + dx * Math.sin(r) + dy * Math.cos(r) }; };
    await drag(page, grab, turn(30, grab, c), 'Shift');
    expect((await shapes(page))[0].turn).toBe(30);
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await expect.poll(async () => (await shapes(page))[0].turn).toBe(0);
    await page.keyboard.press('Control+Shift+z');
    await waitIdle(page);
    await expect.poll(async () => (await shapes(page))[0].turn).toBe(30);
    await draw(page, 'Ellipse', [0.55, 0.25], [0.7, 0.4]);
    await draw(page, 'Arrow', [0.3, 0.6], [0.6, 0.6], 'Shift');

    await selectPdfTool(page, 'Select');
    await calm(page);
    await page.mouse.click(...Object.values(await edge(page, 'ellipse')) as [number, number]);
    await page.keyboard.down('Shift');
    await page.mouse.click(...Object.values(await edge(page, 'arrow')) as [number, number]);
    await page.mouse.click(c.x + (rect.height / 2) * Math.sin(Math.PI / 6), c.y - (rect.height / 2) * Math.cos(Math.PI / 6));
    await page.keyboard.up('Shift');
    const frame = page.locator('.oo-pdf-multi-selection');
    await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(3);
    await expect(page.locator('.oo-pdf-textbox.is-selected, .oo-pdf-native-object.is-selected')).toHaveCount(0);
    let f = (await frame.boundingBox())!;
    await drag(page, { x: f.x, y: f.y }, { x: f.x + f.width * 0.2, y: f.y + f.height * 0.2 });
    const smaller = (await frame.boundingBox())!;
    expect(Math.abs(smaller.x + smaller.width - f.x - f.width)).toBeLessThan(5);
    expect(smaller.width / f.width).toBeCloseTo(0.8, 1);
    f = smaller;
    const o = { x: f.x + f.width / 2, y: f.y + f.height / 2 }, zone = { x: f.x + f.width + 12, y: f.y - 12 };
    await drag(page, zone, turn(45, zone, o), 'Shift');
    const now = await shapes(page);
    expect(now.map(shape => [shape.type, shape.turn])).toEqual([['arrow', 0], ['ellipse', 45], ['rect', 75]]);
    await page.screenshot({ path: info.outputPath('formen-0-gedreht.png') });

    const { difference } = await saveAndReopen(page, info, 'formen');
    expect(difference).toBeLessThan(0.002);
    const back = await shapes(page);
    now.forEach((shape, index) => {
      expect(back[index].type).toBe(shape.type);
      expect(Math.abs(back[index].turn - shape.turn)).toBeLessThanOrEqual(1);
      for (const key of ['cx', 'cy'] as const) expect(Math.abs(back[index][key] - shape[key]), `${shape.type} ${key}`).toBeLessThanOrEqual(3);
    });
    // Still a shape: selected by its ink, moved, undone.
    const line = await edge(page, 'arrow');
    await drag(page, line, { x: line.x + 40, y: line.y + 30 }, 'Alt');
    const moved = (await shapes(page))[0];
    expect([moved.cx - back[0].cx, moved.cy - back[0].cy].map(Math.round)).toEqual([40, 30]);
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });

  test(`dimensions survive the file and stay editable: ${label}`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const recorder = await open(page, info, file);
    const tool = async (name: string) => (await openToolbarPopover(page, 'Markup')).getByRole('button', { name, exact: true }).click();
    const click = async (fx: number, fy: number) => { const p = await at(page, fx, fy); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); };
    await page.keyboard.up('Alt');
    await tool('Distance');
    await page.keyboard.down('Alt');
    await click(0.2, 0.3); await click(0.7, 0.3);
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await tool('Dimension chain');
    await page.keyboard.down('Alt');
    for (const x of [0.2, 0.4, 0.8]) await click(x, 0.6);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Enter');
    await waitIdle(page);
    const hits = page.locator('.oo-pdf-measure-hit');
    const values = async () => {
      await selectPdfTool(page, 'Select');
      const out: number[] = [];
      for (const [fx, fy] of [[0.28, 0.3], [0.25, 0.6]] as [number, number][]) {
        const p = await at(page, fx, fy);
        await page.mouse.click(p.x, p.y);
        out.push(parseFloat((await page.locator('.oo-pdf-measure-chip strong').innerText()).replace(/\s/g, '').replace(',', '.')));
        await page.keyboard.press('Escape');
      }
      return out;
    };
    const written = () => page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.transactionId);
    const measured = await written();
    await tool('Distance');
    await setScale(page, '100', 'existing');
    await page.keyboard.press('Escape');
    await expect.poll(written, { timeout: 60_000 }).not.toBe(measured); // the values change once the scale is written
    const at100 = await values();
    expect(at100[1] / at100[0]).toBeCloseTo(0.6 / 0.5, 1);
    await tool('Distance');
    await setScale(page, '200', 'existing');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await values()).map((value, index) => Math.round(value / at100[index] * 100) / 100), { timeout: 60_000 }).toEqual([2, 2]);
    // One Undo takes the scale and every value back.
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    expect(await values()).toEqual(at100);
    await page.keyboard.press('Control+Shift+z');
    await waitIdle(page);
    await tool('Calibrate scale');
    await page.keyboard.down('Alt');
    await calibrateLine(page, { a: await at(page, 0.2, 0.3), b: await at(page, 0.7, 0.3) }, '77.77', 'm', 'existing');
    await page.keyboard.up('Alt');
    await expect.poll(async () => (await values())[0]).toBeCloseTo(77.77, 1);
    const calibrated = await values();

    // The line up and out, parallel.
    const grab = await at(page, 0.28, 0.3);
    await page.mouse.click(grab.x, grab.y);
    await drag(page, grab, { x: grab.x + 30, y: grab.y - 45 }, 'Alt');
    await page.screenshot({ path: info.outputPath('masse-0-parallel.png') });
    const { path, difference } = await saveAndReopen(page, info, 'masse');
    expect(difference).toBeLessThan(0.002);
    await expect(hits).toHaveCount(2);
    if (availableCommand('mutool', ['-v'])) {
      const text = execFileSync('mutool', ['draw', '-q', '-F', 'txt', path, '1']).toString();
      expect(text.replace(',', '.')).toContain('77.7');
    }
    // Opened again: the value, a point dragged with its value following, a new scale.
    const line = { x: grab.x, y: grab.y - 45 };
    await page.mouse.click(line.x, line.y);
    const value = async () => parseFloat((await page.locator('.oo-pdf-measure-chip strong').innerText()).replace(',', '.'));
    expect(await value()).toBeCloseTo(calibrated[0], 1);
    const end = await at(page, 0.7, 0.3), start = await at(page, 0.2, 0.3);
    await drag(page, end, { x: end.x + (end.x - start.x) * 0.2, y: end.y }, 'Alt');
    await expect.poll(value).toBeCloseTo(calibrated[0] * 1.2, 0);
    await page.screenshot({ path: info.outputPath('masse-4-weiter-bearbeitet.png') });
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}

test('text inside an unfilled shape is clicked and changed as before; only the edge is the shape', async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page, info, 'office-report');
  await selectPdfTool(page, 'Select');
  const lines = await page.locator('.oo-pdf-textbox').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { id: (node as HTMLElement).dataset.sourceId!, text: (node as HTMLElement).dataset.sourceText!.trim(), x: r.x, y: r.y, w: r.width, h: r.height }; })
    .filter(r => r.y > 330 && r.y < 620 && r.w > 200));
  const line = lines[0];
  await selectPdfTool(page, 'Rect');
  await drag(page, { x: line.x - 20, y: line.y - 40 }, { x: line.x + 260, y: line.y + line.h + 40 });
  await calm(page);
  const on = { x: line.x + 60, y: line.y + line.h / 2 };
  await page.mouse.click(on.x, on.y);
  const box = page.locator(`.oo-pdf-textbox[data-source-id="${line.id}"]`);
  await expect(box).toHaveClass(/is-selected/);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(0);
  await page.mouse.dblclick(on.x, on.y);
  await expect(box.locator('textarea')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' neu');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'text-in-shape');
  const plain = (text: string) => text.replace(/\s+/gu, '');
  expect(plain(await extractPdfText(bytes))).toContain(plain(`${line.text} neu`));
  await calm(page);
  await page.mouse.click(line.x + 100, line.y - 40);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('text-in-form.png') });
});

test('Undo and Redo through shapes, a dimension and a text change mixed, then edited on', async ({ page }, info) => {
  test.setTimeout(180_000);
  const recorder = await open(page, info, 'office-report');
  const history = async () => page.evaluate(() => {
    const pdf = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf || {};
    return [pdf.history?.past, pdf.history?.future];
  });
  // What the page holds: shapes, dimensions, the changed line.
  const look = async () => { await calm(page); return picture(page); };
  const steps: Buffer[] = [await look()];
  const step = async (run: () => Promise<unknown>) => { await run(); await waitIdle(page); steps.push(await look()); };
  await step(() => draw(page, 'Rect', [0.2, 0.55], [0.4, 0.7]));
  await step(async () => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Distance', exact: true }).click();
    await page.keyboard.down('Alt');
    for (const x of [0.2, 0.7]) { const p = await at(page, x, 0.85); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
  });
  await step(async () => {
    const line = (await page.locator('.oo-pdf-textbox[data-source-text*="Stand:"]').first().boundingBox())!;
    await page.mouse.dblclick(line.x + line.width / 2, line.y + line.height / 2);
    await page.keyboard.press('End');
    await page.keyboard.type(' x');
    await page.keyboard.press('Escape');
  });
  await step(async () => {
    const rect = await edge(page, 'rect');
    await drag(page, rect, { x: rect.x + 90, y: rect.y + 10 }, 'Alt');
  });
  const [past] = await history();
  expect(past).toBe(4);
  for (let index = 3; index >= 0; index -= 1) {
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    expect(differing(steps[index], await look()), `Undo to step ${index}`).toBeLessThan(0.0015);
  }
  for (let index = 1; index <= 4; index += 1) {
    await page.keyboard.press('Control+Shift+z');
    await waitIdle(page);
    expect(differing(steps[index], await look()), `Redo to step ${index}`).toBeLessThan(0.0015);
  }
  // Everything is still the object it was: shape, dimension and line change again.
  const rect = await edge(page, 'rect');
  await drag(page, rect, { x: rect.x - 40, y: rect.y }, 'Alt');
  // The rectangle is still selected: its bar leaves the dimension under it free to be taken.
  const grab = await at(page, 0.3, 0.85);
  await page.mouse.click(grab.x, grab.y);
  await expect(page.locator('.oo-pdf-measure-chip')).toBeVisible();
  await drag(page, grab, { x: grab.x, y: grab.y - 40 }, 'Alt');
  await expect.poll(async () => (await history())[0]).toBe(6);
  await page.screenshot({ path: info.outputPath('gemischt.png') });
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
  expect(recorder.errors).toEqual([]);
});
