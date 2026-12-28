import { expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { privatePdf, clickAndDownload, MISSING_PRIVATE_PDF, privateText } from './util';
import { openRealPdf } from './real-pdf-util';

const PLAN_PDF = privatePdf('cad-plan');
const TITLE = privateText('cad-plan', 'company');

type NativeText = { text: string; baseFont: string; origin: number[]; fontSize: number };

function exactTopLevelText(path: string, expectedText: string) {
  const report = JSON.parse(execFileSync(
    process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, expectedText],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  )) as { topLevelTexts: NativeText[] };
  const normalized = (value: string) => value.replace(/\s+/gu, '');
  const matches = report.topLevelTexts.filter(item => normalized(item.text) === normalized(expectedText));
  expect(matches, `one top-level native text object for ${JSON.stringify(expectedText)}`).toHaveLength(1);
  return matches[0];
}

async function sourceTextBox(page: Page, needle: string) {
  await expect.poll(() => page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    nodes.some(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text)))
  ), needle), { timeout: 30_000 }).toBe(true);
  const sourceId = await page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    (nodes.find(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text))) as HTMLElement | undefined)
      ?.dataset.sourceId || ''
  ), needle);
  return page.locator(`.oo-pdf-textbox[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
}

async function geometry(target: Locator) {
  return target.evaluate((node: HTMLElement) => ({
    left: Number.parseFloat(node.style.left),
    top: Number.parseFloat(node.style.top),
    width: Number.parseFloat(node.style.width),
    height: Number.parseFloat(node.style.height),
  }));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function undoAndWait(page: Page) {
  const before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function redoAndWait(page: Page) {
  const before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

test('original plan rapid text nudges coalesce before export and undo/redo exact geometry once', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
  await page.addInitScript(() => {
    const nativePostMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, options: StructuredSerializeOptions | Transferable[] = {}) {
      const serializeOptions = Array.isArray(options) ? { transfer: options } : options;
      if (message?.type === 'applyTransaction' && (window as any).__delayNextPlanNudge) {
        (window as any).__delayNextPlanNudge = false;
        const captured = structuredClone(message);
        window.setTimeout(() => nativePostMessage.call(this, captured, serializeOptions), 450);
        return;
      }
      nativePostMessage.call(this, message, serializeOptions);
    };
  });
  await openRealPdf(page, PLAN_PDF);

  const sourceNative = exactTopLevelText(PLAN_PDF, TITLE);
  expect(sourceNative.baseFont).toMatch(/Arial-BoldMT/i);
  const title = await sourceTextBox(page, TITLE);
  await title.focus();
  await expect(title).toHaveAttribute('aria-pressed', 'true');
  const initialUi = await geometry(title);
  const initialRevision = await revision(page);
  const initialTransactions = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.transactionLog?.length || 0));

  await page.evaluate(() => { (window as any).__delayNextPlanNudge = true; });
  await title.evaluate(node => {
    for (const [key, shiftKey] of [['ArrowRight', false], ['ArrowDown', false], ['ArrowRight', true]] as const) {
      node.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    }
  });

  // Do not wait for any revision: Export itself must drain all queued native
  // commits and preserve their input order.
  const movedExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'plan-rapid-nudges',
  );
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(initialRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.transactionLog?.length || 0))).toBe(initialTransactions + 1);
  const coalescedEffectCount = await page.evaluate(index =>
    ((window as any).__fernworkPdfSession?.transactionLog?.[index]?.effects || []).length,
  initialTransactions);
  expect(coalescedEffectCount).toBe(1);
  const movedNative = exactTopLevelText(movedExport.path, TITLE);
  expect(movedNative.baseFont).toMatch(/Arial-BoldMT/i);
  expect(movedNative.fontSize).toBeCloseTo(sourceNative.fontSize, 4);
  expect(movedNative.origin[0]).toBeCloseTo(sourceNative.origin[0] + 11, 4);
  expect(movedNative.origin[1]).toBeCloseTo(sourceNative.origin[1] - 1, 4);

  const finalUi = await geometry(title);
  expect(finalUi.left).toBeGreaterThan(initialUi.left);
  expect(finalUi.top).toBeGreaterThan(initialUi.top);
  expect([finalUi.width, finalUi.height]).toEqual([initialUi.width, initialUi.height]);

  // The burst owns one semantic-kernel transaction and one UI history entry.
  await undoAndWait(page);
  expect(await geometry(title)).toEqual(initialUi);

  const restoredExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'plan-rapid-nudges-undone',
  );
  const restoredNative = exactTopLevelText(restoredExport.path, TITLE);
  expect(restoredNative.baseFont).toMatch(/Arial-BoldMT/i);
  expect(restoredNative.fontSize).toBeCloseTo(sourceNative.fontSize, 4);
  expect(restoredNative.origin[0]).toBeCloseTo(sourceNative.origin[0], 4);
  expect(restoredNative.origin[1]).toBeCloseTo(sourceNative.origin[1], 4);

  await redoAndWait(page);
  expect(await geometry(title)).toEqual(finalUi);
  const redoneExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'plan-rapid-nudges-redone',
  );
  const redoneNative = exactTopLevelText(redoneExport.path, TITLE);
  expect(redoneNative.origin[0]).toBeCloseTo(sourceNative.origin[0] + 11, 4);
  expect(redoneNative.origin[1]).toBeCloseTo(sourceNative.origin[1] - 1, 4);
});
