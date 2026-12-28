// Umbau U1d review F1: a click that comes before the page's line list waits for it (U1d1) while its mark stays at the
// press point on the page. If the user scrolls or zooms meanwhile, the replayed press must hit that page point, the
// clicked line, not whatever now lies under the old screen point.
// The page's whole inspection is held until the test lets it go (only the objects under the pointer are answered,
// XC-6), as in pdf-early-click-line.spec.ts. The page is tall with a distinct line every 40 pt, so after 400 px of
// scrolling or three zoom steps another line (or a gap) lies under the old screen point.
import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const W = 595.28;
const H = 2400;
const LINES = Array.from({ length: 56 }, (_, index) => ({
  label: `Zeile ${String(index + 1).padStart(2, '0')}`,
  x: 72,
  y: H - 60 - index * 40,
}));

async function tallPdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const line of LINES) {
    page.drawText(`${line.label} Hallo Welt Hallo Welt Hallo`, { x: line.x, y: line.y, size: 20, font, color: rgb(0, 0, 0) });
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}

/** Debug flag, held page inspections, and a sampler of every selection (any type) and the click mark. */
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    w.__heldInspections = [];
    w.__holdInspections = true;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (w.__holdInspections && message?.type === 'inspectPage' && message?.payload?.hitPoint == null) {
        w.__heldInspections.push(() => post.call(this, message, ...rest));
        return;
      }
      return post.call(this, message, ...rest);
    };
    w.__releaseInspections = () => {
      w.__holdInspections = false;
      for (const send of w.__heldInspections.splice(0)) send();
    };
    w.__seen = { selections: [] as string[], mark: null };
    const sample = () => {
      const selection = w.__fernworkDebugLog?.snapshot?.()?.pdf?.selection;
      const id = selection ? `${selection.type || '?'}:${selection.sourceId || selection.id || selection.stableId || ''}` : '';
      if (id && w.__seen.selections[w.__seen.selections.length - 1] !== id) w.__seen.selections.push(id);
      const mark = document.querySelector('.oo-pdf-press-pending') as HTMLElement | null;
      const r = mark?.getBoundingClientRect();
      w.__seen.mark = r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function open(page: Page, file: string) {
  await page.setViewportSize({ width: 1400, height: 1100 });
  await page.goto('/tools/pdf-tools#document');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
    return !!canvas && canvas.width > 0;
  }, undefined, { timeout: 120_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 90_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  // 100 %: the tall page is taller than the window, so it can scroll.
  await page.keyboard.press('Shift+Digit0');
  await page.waitForTimeout(600);
}

async function screenPoint(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox())!;
  return { x: box.x + x * box.width / W, y: box.y + (H - y) * box.height / H };
}

/** The line (and a point on its glyphs) whose screen point lies nearest to `targetY`. */
async function lineNear(page: Page, targetY: number) {
  let best: { line: typeof LINES[number]; at: { x: number; y: number } } | null = null;
  for (const line of LINES) {
    const at = await screenPoint(page, line.x + 30, line.y + 7);
    if (!best || Math.abs(at.y - targetY) < Math.abs(best.at.y - targetY)) best = { line, at };
  }
  return best!;
}

const selectedBox = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const box = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox.is-selected[data-source-id]') as HTMLElement | null;
  if (!box) return null;
  const r = box.getBoundingClientRect();
  return { sourceId: box.dataset.sourceId || '', text: box.dataset.sourceText || box.textContent || '',
    hit: x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2 };
}, at);

for (const motion of ['scroll', 'zoom'] as const) {
  test(`U1d F1: an early click, then ${motion === 'scroll' ? '400 px of scrolling' : 'three zoom steps'} while it waits, selects the clicked line`, async ({ page }, testInfo) => {
    const toasts = await recordToasts(page);
    await instrument(page);
    await open(page, await tallPdf(testInfo.outputPath('tall.pdf')));
    expect(await page.evaluate(() => (window as any).__heldInspections.length), 'the page inspection is held').toBeGreaterThan(0);
    const viewport = page.locator('.oo-pdf-viewport');
    const view = (await viewport.boundingBox())!;
    // Below the middle: after scrolling 400 px down (or zooming about the middle) the line is still on screen.
    const { line, at } = await lineNear(page, view.y + view.height / 2 + (motion === 'scroll' ? 220 : 260));
    expect(at.y > view.y + 40 && at.y < view.y + view.height - 40, `the click point ${JSON.stringify(at)} is on screen`).toBe(true);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.mouse.click(at.x, at.y, { delay: 40 });
    await page.waitForTimeout(500);
    const markBefore = await page.evaluate(() => (window as any).__seen.mark);

    if (motion === 'scroll') {
      const top0 = await viewport.evaluate(node => node.scrollTop);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(top0 + 300);
    } else {
      for (let step = 0; step < 3; step += 1) {
        await page.keyboard.press('Control+Equal');
        await page.waitForTimeout(250);
      }
    }
    await page.waitForTimeout(800);
    const moved = await screenPoint(page, line.x + 30, line.y + 7);
    const view2 = (await viewport.boundingBox())!;
    // The test means something only if the clicked line left the old screen point and is still on screen.
    expect(Math.abs(moved.y - at.y), `the line moved on screen (${JSON.stringify(at)} → ${JSON.stringify(moved)})`).toBeGreaterThan(60);
    expect(moved.y > view2.y + 20 && moved.y < view2.y + view2.height - 20, `the moved line ${JSON.stringify(moved)} is on screen`).toBe(true);
    const waiting = await page.evaluate(() => (window as any).__seen);
    await page.screenshot({ path: testInfo.outputPath('1-waiting.png') });

    await page.evaluate(() => (window as any).__releaseInspections());
    await expect.poll(() => selectedBox(page, moved).then(box => box?.sourceId || ''), { timeout: 30_000 }).toContain(':txt:native:');
    await page.waitForTimeout(800);
    await page.screenshot({ path: testInfo.outputPath('2-selected.png') });
    const seen = await page.evaluate(() => (window as any).__seen);
    const box = await selectedBox(page, moved);
    const result = { motion, line: line.label, at, moved, markBefore, markWaiting: waiting.mark, box, selections: seen.selections, toasts: toasts.toasts };
    await testInfo.attach('early-click-follow', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
    console.log(`early-click-follow ${JSON.stringify(result)}`);
    const wrong = [
      markBefore ? '' : 'no mark while the click waited for the lines',
      String(box?.text || '').startsWith(line.label) ? '' : `selected ${JSON.stringify(box?.text)}, clicked ${line.label}`,
      box?.hit ? '' : `the selected line is not at the clicked line's new place: ${JSON.stringify(box)}`,
      seen.selections.length === 1 ? '' : `selections ${JSON.stringify(seen.selections)}`,
      ...toasts.toasts.filter(t => t.type === 'error' || t.type === 'warning').map(t => `hint: ${t.text}`),
    ].filter(Boolean);
    expect(wrong, 'the early click selects the clicked line after the page moved').toEqual([]);
  });
}

for (const change of [false, true]) {
  test(`F2 follows a held click${change ? ' only until the next click' : ' even without the mini toolbar'}`, async ({ page }, info) => {
    await instrument(page);
    if (!change) await page.addInitScript(() => localStorage.setItem('oo-pdf-mini-toolbar', 'off'));
    await open(page, await tallPdf(info.outputPath('held.pdf')));
    const first = await lineNear(page, 430);
    await page.mouse.click(first.at.x, first.at.y);
    await page.keyboard.press('F2');
    await expect(page.locator('.oo-pdf-press-pending')).toBeVisible();
    const last = change ? await lineNear(page, 650) : first;
    if (change) await page.mouse.click(last.at.x, last.at.y);
    await page.evaluate(() => (window as any).__releaseInspections());
    const editor = page.locator('.oo-pdf-textbox textarea');
    if (change) {
      await expect.poll(async () => (await selectedBox(page, last.at))?.text).toContain(last.line.label);
      await expect(editor).toHaveCount(0);
    } else {
      await expect(editor).toHaveValue(new RegExp('^' + first.line.label), { timeout: 15_000 });
      await expect(editor).toBeFocused();
    }
  });
}
