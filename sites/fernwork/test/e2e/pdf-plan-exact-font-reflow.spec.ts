import { expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { privatePdf, clickAndDownload, MISSING_PRIVATE_PDF, privateText } from './util';
import { openRealPdf } from './real-pdf-util';

const PLAN_PDF = privatePdf('cad-plan');
const TITLE = privateText('cad-plan', 'company');

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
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

function targetFontProvenance(path: string, expectedText: string) {
  const report = JSON.parse(execFileSync(
    process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, expectedText],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  )) as {
    matches: Array<{ text: string; bounds: { left: number; bottom: number; right: number; top: number } | null;
      children: Array<{ text: string; baseFont: string; origin: number[]; fontSize: number }> }>;
    topLevelTexts: Array<{ text: string; baseFont: string; origin: number[]; fontSize: number }>;
  };
  const normalized = (value: string) => value.replace(/\s+/gu, '');
  const topLevel = report.topLevelTexts.filter(item => normalized(item.text) === normalized(expectedText));
  if (topLevel.length === 1) {
    return { kind: 'top-level', text: topLevel[0].text, bounds: null, children: topLevel };
  }
  const frames = report.matches.filter(item => normalized(item.text) === normalized(expectedText));
  expect(frames, `one native text frame for ${JSON.stringify(expectedText)}`).toHaveLength(1);
  return { kind: 'frame', text: frames[0].text, bounds: frames[0].bounds, children: frames[0].children };
}

function expectExactArialFrame(
  report: ReturnType<typeof targetFontProvenance>,
  expectedText: string,
  expectedFontSize: number,
) {
  expect(report.kind).toBe('frame');
  expect(report.text.replace(/\s+/gu, '')).toBe(expectedText.replace(/\s+/gu, ''));
  expect(report.children.length).toBeGreaterThan(1);
  expect(report.children.every(child => /Arial-BoldMT/iu.test(child.baseFont))).toBe(true);
  expect(report.children.some(child => /Helvetica/iu.test(child.baseFont))).toBe(false);
  report.children.forEach(child => {
    expect(child.origin.every(Number.isFinite)).toBe(true);
    expect(child.fontSize).toBeCloseTo(expectedFontSize, 4);
  });
  expect(new Set(report.children.map(child => child.origin[1].toFixed(3))).size).toBeGreaterThan(1);
  expect(report.bounds).toBeTruthy();
  expect(report.bounds!.right - report.bounds!.left).toBeGreaterThan(0);
}

async function resizeFromSouthEast(page: Page, target: Locator, dx: number, dy: number) {
  await target.focus();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  const handle = target.locator('.oo-pdf-resize.se');
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  expect(box).toBeTruthy();
  const hit = await handle.evaluate((node, point) => {
    const candidate = document.elementFromPoint(point.x, point.y) as HTMLElement | null;
    return {
      ownsHit: candidate === node || node.contains(candidate),
      tag: candidate?.tagName || '',
      className: candidate?.className || '',
      sourceId: candidate?.closest<HTMLElement>('[data-source-id]')?.dataset.sourceId || '',
      ariaLabel: candidate?.getAttribute('aria-label') || '',
    };
  }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
  expect(hit.ownsHit, `resize handle hit target: ${JSON.stringify(hit)}`).toBe(true);
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + dx, box!.y + box!.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

async function narrowFromSouthEast(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  await resizeFromSouthEast(page, target, -Math.max(8, box!.width * 0.45), 18);
}

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

test('original plan nonembedded Arial reflows through resize, history, export and cold reopen', async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
  await openRealPdf(page, PLAN_PDF);
  const originalPdfText = targetFontProvenance(PLAN_PDF, TITLE);
  expect(originalPdfText.kind).toBe('top-level');
  expect(originalPdfText.children[0].baseFont).toMatch(/Arial-BoldMT/i);

  const title = await sourceTextBox(page, TITLE);
  await title.focus();
  await expect(title).toHaveAttribute('aria-pressed', 'true');
  const initial = await geometry(title);

  // Establish native history before promotion into a multiline frame.
  let before = await revision(page);
  await title.press('ArrowRight');
  await waitForCommit(page, before);
  const moved = await geometry(title);
  expect(moved.left).toBeGreaterThan(initial.left);

  before = await revision(page);
  await narrowFromSouthEast(page, title);
  await waitForCommit(page, before);
  const firstResize = await geometry(title);
  expect(firstResize.width).toBeLessThan(moved.width);
  expect(firstResize.height).toBeGreaterThanOrEqual(moved.height);
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toHaveCount(0);
  const exportButton = page.getByRole('button', { name: 'Save PDF', exact: true });
  await expect(exportButton).toBeEnabled();
  const firstExport = await clickAndDownload(page, () => exportButton.click(), 'plan-after-arial-reflow-1');
  expectExactArialFrame(targetFontProvenance(firstExport.path, TITLE), TITLE,
    originalPdfText.children[0].fontSize);

  // A second width-only resize must keep using the same source font and size.
  before = await revision(page);
  await resizeFromSouthEast(page, title, -Math.max(6, firstResize.width * 0.12), 12);
  await waitForCommit(page, before);
  const secondResize = await geometry(title);
  expect(secondResize.width).toBeLessThan(firstResize.width);
  const secondExport = await clickAndDownload(page, () => exportButton.click(), 'plan-after-arial-reflow-2');
  expectExactArialFrame(targetFontProvenance(secondExport.path, TITLE), TITLE,
    originalPdfText.children[0].fontSize);

  before = await revision(page);
  await page.keyboard.press('Control+z');
  await waitForCommit(page, before);
  expect(await geometry(title)).toEqual(firstResize);
  const undoExport = await clickAndDownload(page, () => exportButton.click(), 'plan-after-arial-reflow-undo');
  expectExactArialFrame(targetFontProvenance(undoExport.path, TITLE), TITLE,
    originalPdfText.children[0].fontSize);

  before = await revision(page);
  await page.keyboard.press('Control+Shift+z');
  await waitForCommit(page, before);
  expect(await geometry(title)).toEqual(secondResize);
  const redoExport = await clickAndDownload(page, () => exportButton.click(), 'plan-after-arial-reflow-redo');
  expectExactArialFrame(targetFontProvenance(redoExport.path, TITLE), TITLE,
    originalPdfText.children[0].fontSize);

  const health = await page.evaluate(() => ({
    status: (window as any).__fernworkPdfSession?.status,
    exportBlocked: (window as any).__fernworkPdfSession?.exportBlocked === true,
    viewportStatus: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    paused: [...document.querySelectorAll<HTMLElement>('.oo-pdf-session-notice')]
      .some(node => /editing and export paused/i.test(node.textContent || '')),
  }));
  expect(health).toEqual({ status: 'open', exportBlocked: false, viewportStatus: 'open', paused: false });
  await expect(exportButton).toBeEnabled();
  await openRealPdf(page, redoExport.path);
  const coldTitle = await sourceTextBox(page, TITLE);
  const coldBefore = await geometry(coldTitle);
  before = await revision(page);
  await resizeFromSouthEast(page, coldTitle, -Math.max(5, coldBefore.width * 0.08), 8);
  await waitForCommit(page, before);
  expect((await geometry(coldTitle)).width).toBeLessThan(coldBefore.width);
  const coldExport = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'plan-after-arial-reflow-cold-resize');
  expectExactArialFrame(targetFontProvenance(coldExport.path, TITLE), TITLE,
    originalPdfText.children[0].fontSize);
});
