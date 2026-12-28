// Kind verlauf (28.11.): the history follows the order of the inputs while style changes still run. Notes
// quick-styles-merge-undo-steps (U, red, B, blue quickly: four Undo steps, one per change) and
// early-undo-after-first-style-undoes-other-line (Ctrl+Z 0.2 s after a fresh line's first style change takes that
// change back, not another line's step). The third note, history-order-style-then-drag, is
// pdf-writer-line-frame.spec.ts "rahmen 3c". A LibreOffice Writer export, shipped defaults.
import { expect, test, type Page } from '@playwright/test';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  PAGE_H, PAGE_W, TAG, clickBar, deselect, faceOf, find, mouseClick, nativeObjects, note, openEveryday, openProperties, pointOn, rendered, settle,
  type NativeObject,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

let shot = 0;
/** Whether the rendered page shows a line across at least half the text's width inside its box (an underline). */
async function underlined(page: Page, b: NativeObject['bounds']) {
  const image = await rendered(page, `u-${shot++}`);
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  const x0 = Math.max(0, Math.floor((b.left - 3) * sx)), x1 = Math.min(image.width, Math.ceil((b.right + 3) * sx));
  const y0 = Math.max(0, Math.floor((PAGE_H - b.top - 3) * sy)), y1 = Math.min(image.height, Math.ceil((PAGE_H - b.bottom + 3) * sy));
  for (let py = y0; py < y1; py += 1) {
    let run = 0, longest = 0;
    for (let px = x0; px < x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) longest = Math.max(longest, ++run); else run = 0;
    }
    if (longest >= (x1 - x0) * 0.5) return true;
  }
  return false;
}
async function stateOf(page: Page, start: string) {
  const line = find(await nativeObjects(page), start);
  return { fill: line.fill, bold: (await faceOf(page, start)).some(n => /bold/i.test(n)), under: await underlined(page, line.bounds) };
}
const COLOUR_WELL = '.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], '
  + '.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]';
const colourWell = (page: Page) => page.locator(COLOUR_WELL).first();
// Found and filled in one step: between two, Underline made the line a frame, its colour field was drawn anew, and the value
// went to the one that had left the page (the "lost blue" of the night runs; a person's picker holds the row).
async function pick(page: Page, value: string) {
  await page.evaluate(([selector, v]) => {
    const input = document.querySelector(selector) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, [COLOUR_WELL, value] as const);
}
async function clickPanel(page: Page, label: string) {
  const box = await page.locator('.oo-pdf-inspector').filter({ visible: true }).first().locator(`[aria-label="${label}"]`)
    .filter({ visible: true }).first().boundingBox({ timeout: 5000 });
  await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 0 });
}

test('verlauf 1 U, red, B, blue quickly in Properties: four Undo steps, newest first', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const start = 'Zusammengestellt';
  const s0 = await stateOf(page, start);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), start), 0.5), { wait: 900 });
  await openProperties(page);
  await colourWell(page).waitFor({ state: 'attached', timeout: 5000 });
  await settle(page);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; (window as any).__fernworkTextWaits = []; });
  await clickPanel(page, 'Underline');
  await page.waitForTimeout(120);
  await pick(page, '#c00000');
  await page.waitForTimeout(120);
  await clickPanel(page, 'Bold');
  await page.waitForTimeout(120);
  await pick(page, '#1f5fbf');
  await page.waitForTimeout(4000);
  await settle(page);
  const done = await stateOf(page, start);
  note('verlauf1-trace', await page.evaluate(() => ({
    style: ((window as any).__fernworkStyleTrace || []).map((t: any) => [t.at, t.step, t.kind || t.name || t.decoration || t.trait || t.reason || '',
      JSON.stringify(t.args ?? t.value ?? ''), t.busy ?? '', t.refused || ''].join(' ')),
    waits: ((window as any).__fernworkTextWaits || []).map((t: any) => `${t.kind} ${t.at}`),
  })));
  await deselect(page);
  const steps: Awaited<ReturnType<typeof stateOf>>[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1500);
    await settle(page);
    steps.push(await stateOf(page, start));
  }
  note('verlauf1', { s0, done, steps, toasts: recorder.toasts.map(t => `${t.type}: ${t.text}`) });
  expect({ fill: done.fill, bold: done.bold, under: done.under }, 'all four changes landed').toEqual({ fill: '#1f5fbf', bold: true, under: true });
  expect(steps.map(s => ({ fill: s.fill, bold: s.bold, under: s.under })), JSON.stringify({ s0, done, steps })).toEqual([
    { fill: '#c00000', bold: true, under: true },
    { fill: '#c00000', bold: false, under: true },
    { fill: s0.fill, bold: false, under: true },
    { fill: s0.fill, bold: false, under: false },
  ]);
});

test('verlauf 2 Ctrl+Z 0.2 s after a fresh line\'s first U takes that U back; the other line stays bold', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const a = 'Projektleitung', b = 'Zusammengestellt';
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), a), 0.5), { wait: 900 });
  expect(await clickBar(page, 'Bold', { wait: 1500 }), 'the bar has Bold').toBe(true);
  await deselect(page);
  const a1 = await stateOf(page, a), b0 = await stateOf(page, b);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), b), 0.5), { wait: 900 });
  const box = await page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('[aria-label="Underline"]').first().boundingBox({ timeout: 1500 });
  await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 0 });
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(3000);
  await settle(page);
  const a2 = await stateOf(page, a), b2 = await stateOf(page, b);
  note('verlauf2', { a1, b0, a2, b2 });
  expect(a1.bold, 'the first line is bold before').toBe(true);
  expect({ aBold: a2.bold, bUnderlined: b2.under }, JSON.stringify({ a1, b0, a2, b2 })).toEqual({ aBold: true, bUnderlined: false });
});
