// Diagnosis "text loss after several commits" (docs/pdf/UMBAU-2026-11.md, U4, "Diagnose Textverlust"): a measuring
// point, not a check. The editor bundle is a copy with read-only trace points (support/text-loss-instrument.mjs; the
// source stays as it is): which rich-text document and which texts a text commit takes, which path Bold/Italic of the
// bar takes and where a rich-text command is refused. Shipped defaults, the Writer export office-report, real mouse
// and keyboard. Per step: the traces, the bar's style trace, toasts, the field's text while typing and the native text
// of the line afterwards. It runs only when asked for (it builds its own bundle, about 15 s):
// FW_TV_MEASURE=1 npx playwright test pdf-text-loss-diagnosis --project=chromium --workers=1
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { recordToasts, shippedDefaults } from './support/editor';
import { barControl, clickBar, deselect, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn, writeJson } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off', serviceWorkers: 'block' });
test.setTimeout(300_000);
test.skip(!process.env.FW_TV_MEASURE, 'a measuring point (diagnosis text loss): set FW_TV_MEASURE=1');

const INSTR = path.resolve(process.env.FW_TV_INSTR_DIR || 'test-results/text-loss-instrumented-shell');

test.beforeAll(() => {
  if (!process.env.FW_TV_MEASURE) return;
  execFileSync(process.execPath, [path.resolve('test/e2e/support/text-loss-instrument.mjs'), '--out', INSTR], { stdio: 'inherit' });
});

async function openTraced(page: Page) {
  await page.route('**/tools/vendor/pdf-tools/oo-pdf-tools.js*', route => route.fulfill({ path: path.join(INSTR, 'shell', 'oo-pdf-tools.js'), contentType: 'text/javascript' }));
  await page.route('**/tools/vendor/pdf-tools/chunks/**', route => {
    const file = path.join(INSTR, 'shell', 'chunks', new URL(route.request().url()).pathname.split('/chunks/')[1] || '');
    return existsSync(file) ? route.fulfill({ path: file, contentType: 'text/javascript' }) : route.continue();
  });
}

const take = (page: Page) => page.evaluate(() => {
  const w = window as any;
  return { trace: (w.__tvTrace || []).splice(0).filter((t: any) => !t.skip), style: (w.__fernworkStyleTrace || []).splice(0) };
});

type Step = { label: string; act: (page: Page, start: string) => Promise<Record<string, unknown>> };
const typing = (text: string): Step => ({
  label: `type "${text.trim()}"`,
  act: async (page, start) => {
    const o = find(await nativeObjects(page), start);
    await mouseDblclick(page, await pointOn(page, o, 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    const field = await page.evaluate(() => { const e = document.activeElement as any; return typeof e?.value === 'string' ? e.value : e?.isContentEditable ? e.textContent : null; });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    return { field };
  },
});
const style = (label: string): Step => ({
  label,
  act: async (page, start) => {
    const o = find(await nativeObjects(page), start);
    await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
    const pressed = () => barControl(page, label).getAttribute('aria-pressed', { timeout: 1500 }).catch(() => null);
    const before = await pressed();
    const control = await barControl(page, label).evaluate((e: any) => ({ disabled: e.disabled === true, ariaDisabled: e.getAttribute('aria-disabled'), title: e.getAttribute('title'), cls: e.className })).catch(() => null);
    expect(await clickBar(page, label, { wait: 1500 }), `the bar has ${label}`).toBeTruthy();
    return { pressedBefore: before, pressedAfter: await pressed(), control };
  },
});

async function run(page: Page, start: string, steps: Step[], file: string) {
  await openTraced(page);
  const toasts = await recordToasts(page);
  await openEveryday(page, 'office-report');
  await deselect(page);
  await take(page);
  const rows: any[] = [{ step: 0, label: 'original', text: find(await nativeObjects(page), start).text }];
  for (const [index, step] of steps.entries()) {
    const before = toasts.toasts.length;
    const seen = await step.act(page, start);
    await deselect(page);
    const { trace, style: styleTrace } = await take(page);
    rows.push({ step: index + 1, label: step.label, seen, text: find(await nativeObjects(page), start).text,
      toasts: toasts.toasts.slice(before).map(t => `${t.type}: ${t.text}`), trace, style: styleTrace });
    writeJson(`${file}.json`, rows);
  }
  note(file, rows.map(r => ({ step: r.step, label: r.label, text: r.text, toasts: r.toasts })));
}

test('diagnosis A19: type, then Bold, Italic from the bar', async ({ page }) => {
  await run(page, 'Projektleitung', [typing(' X'), style('Bold'), style('Italic')], 'tv-a19');
});

test('diagnosis A18 and text loss: U, type, type, U, type', async ({ page }) => {
  await run(page, 'Projektleitung', [style('Underline'), typing(' X'), typing(' Y'), style('Underline'), typing(' Z')], 'tv-a18');
});

test('diagnosis header: U, type, Bold', async ({ page }) => {
  await run(page, 'NORDLICHT PLANUNG', [style('Underline'), typing(' X'), style('Bold')], 'tv-header');
});
