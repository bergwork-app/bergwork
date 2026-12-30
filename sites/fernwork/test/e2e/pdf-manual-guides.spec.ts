import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, validatePdfWithExternalReaders, selectAllObjects, rotatePage, selectDrawerTool, saveWorkspaceFromSettings } from './util';

async function createFixture(path: string) {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([612, 792]);
  first.drawText('GUIDE TARGET', { x: 110, y: 620, size: 20, color: rgb(0.1, 0.2, 0.3) });
  pdf.addPage([612, 792]).drawText('PAGE TWO', { x: 90, y: 650, size: 18 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  return openPlacement(page);
}

// Ruler units, adding guides and exact positions: the "Guides & rulers"
// panel of the tools drawer (phones too).
async function openPlacement(page: Page) {
  await selectDrawerTool(page, 'Guides & rulers');
  const placement = page.locator('.oo-pdf-drawer .oo-pdf-placement-panel');
  await expect(placement).toBeVisible();
  return placement;
}

// The drawer covers the canvas; close it before working on the page.
async function closePlacement(page: Page) {
  if (await page.locator('.oo-pdf-drawer.is-open').count()) await page.locator('.oo-pdf-drawer .oo-pdf-drawer-head').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.oo-pdf-drawer.is-open')).toHaveCount(0);
}

const firstSheet = (page: Page) => page.locator('.oo-pdf-sheet[data-page-index="0"]');

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, options: { alt?: boolean } = {}) {
  await page.mouse.move(from.x, from.y);
  if (options.alt) await page.keyboard.down('Alt');
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  if (options.alt) await page.keyboard.up('Alt');
}

async function textMatrix(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  try {
    const text = await (await pdf.getPage(1)).getTextContent();
    const item: any = text.items.find((candidate: any) => candidate.str === 'GUIDE TARGET');
    expect(item).toBeTruthy();
    return item.transform as number[];
  } finally { await pdf.destroy(); }
}

test.describe('Manual rulers and drawing guides', () => {
  test('ruler drag, guide move/cancel/keyboard/delete and project roundtrip stay editor-only', async ({ page, browser }, info) => {
    test.setTimeout(120_000);
    const fixture = info.outputPath('manual-guides.pdf');
    await createFixture(fixture);
    const original = readFileSync(fixture);
    const placement = await openFixture(page, fixture);
    const baseline = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'manual-guides-baseline');
    expect(baseline.bytes.equals(original)).toBe(true);
    validatePdfWithExternalReaders(baseline.path);
    await placement.getByRole('checkbox', { name: 'Show rulers' }).check();
    await placement.getByRole('checkbox', { name: 'Show drawing guides' }).check();
    await placement.getByLabel('Ruler units').selectOption('mm');
    await closePlacement(page);
    const initialRevision = await revision(page);

    const sheet = firstSheet(page);
    const ruler = sheet.getByRole('button', { name: /Top ruler \(mm\)/ });
    const rulerBox = await ruler.boundingBox();
    const overlayBox = await sheet.locator('.oo-pdf-placement-overlay').boundingBox();
    expect(rulerBox && overlayBox).toBeTruthy();
    await drag(page, { x: rulerBox!.x + 150, y: rulerBox!.y + rulerBox!.height / 2 },
      { x: overlayBox!.x + 150, y: overlayBox!.y + 180 });
    const line = sheet.locator('[data-pdf-manual-guide]');
    await expect(line).toHaveCount(1);
    await expect(line).toHaveClass(/axis-y/);
    const originalPosition = Number(await line.getAttribute('data-guide-position'));
    expect(originalPosition).toBeGreaterThan(100);
    expect(await revision(page)).toBe(initialRevision);

    const handle = sheet.locator('.oo-pdf-guide-handle.axis-y');
    const handleBox = await handle.boundingBox();
    expect(handleBox).toBeTruthy();
    await page.mouse.move(handleBox!.x + 10, handleBox!.y + 22);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + 10, handleBox!.y + 100, { steps: 5 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(line).toHaveAttribute('data-guide-position', String(originalPosition));

    // Grabbing away from the handle center must preserve the guide under the
    // pointer and apply only the actual page-space delta (screen delta / zoom).
    const committedHandleBox = await handle.boundingBox();
    const pageSurfaceBox = await sheet.locator('.oo-pdf-page-surface').boundingBox();
    expect(committedHandleBox && pageSurfaceBox).toBeTruthy();
    const zoom = pageSurfaceBox!.width / 612;
    const screenDelta = 37;
    const offCenter = { x: committedHandleBox!.x + 7, y: committedHandleBox!.y + 5 };
    await page.mouse.move(offCenter.x, offCenter.y);
    await page.mouse.down();
    await expect(line).toHaveAttribute('data-guide-position', String(originalPosition));
    await page.mouse.move(offCenter.x, offCenter.y + screenDelta, { steps: 6 });
    await page.mouse.up();
    const movedPosition = originalPosition + screenDelta / zoom;
    await expect.poll(async () => Number(await line.getAttribute('data-guide-position'))).toBeCloseTo(movedPosition, 4);
    await handle.focus();
    await handle.press('Shift+ArrowDown');
    await expect.poll(async () => Number(await line.getAttribute('data-guide-position'))).toBeCloseTo(movedPosition + 10, 4);
    expect(await revision(page)).toBe(initialRevision);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => Number(await line.getAttribute('data-guide-position'))).toBeCloseTo(movedPosition, 4);
    expect(await revision(page)).toBe(initialRevision);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(async () => Number(await line.getAttribute('data-guide-position'))).toBeCloseTo(movedPosition + 10, 4);
    expect(await revision(page)).toBe(initialRevision);

    const pdf = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'manual-guides-only');
    expect(pdf.bytes.equals(baseline.bytes)).toBe(true);
    validatePdfWithExternalReaders(pdf.path);
    const project = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), 'manual-guides-project');
    const model = JSON.parse(project.bytes.toString('utf8'));
    const stored = Object.values(model.docs[0].layoutGuides || {}).flat() as any[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ axis: 'y' });
    expect(stored[0].position).toBeCloseTo(movedPosition + 10, 4);

    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, acceptDownloads: true });
    try {
      const reopened = await context.newPage();
      await reopened.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(reopened, 'document');
      await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
        name: 'manual-guides.fwdoc', mimeType: 'application/vnd.fernwork.pdf-project+json', buffer: project.bytes,
      });
      await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      const reopenedLayers = reopened.locator('[data-pdf-layers-trigger="true"]:visible').first();
      if (await reopenedLayers.getAttribute('aria-pressed') !== 'true') await reopenedLayers.click();
      const reopenedPlacement = await openPlacement(reopened);
      await reopenedPlacement.getByRole('checkbox', { name: 'Show drawing guides' }).check();
      await closePlacement(reopened);
      const reopenedGuide = firstSheet(reopened).locator('[data-pdf-manual-guide]');
      await expect(reopenedGuide).toHaveCount(1);
      await expect.poll(async () => Number(await reopenedGuide.getAttribute('data-guide-position')))
        .toBeCloseTo(movedPosition + 10, 4);
      const roundtrip = await clickAndDownload(reopened,
        () => reopened.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'manual-guides-roundtrip');
      expect(roundtrip.bytes.equals(original)).toBe(true);
      validatePdfWithExternalReaders(roundtrip.path);
    } finally { await context.close(); }

    await handle.focus();
    await handle.press('Delete');
    await expect(line).toHaveCount(0);
    expect(await revision(page)).toBe(initialRevision);
  });

  test('page rotation projects canonical guide axis and position without a guide history PDF mutation', async ({ page }, info) => {
    const fixture = info.outputPath('rotated-guide.pdf');
    await createFixture(fixture);
    const placement = await openFixture(page, fixture);
    await placement.getByRole('button', { name: 'Add vertical guide' }).click();
    await closePlacement(page);
    const line = firstSheet(page).locator('[data-pdf-manual-guide]');
    await expect(line).toHaveClass(/axis-x/);
    await expect(line).toHaveAttribute('data-guide-position', '306');
    const before = await revision(page);
    await rotatePage(page, 'right');
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(line).toHaveClass(/axis-y/);
    await expect(line).toHaveAttribute('data-guide-position', '306');
    const project = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), 'rotated-guide-project');
    const guides = Object.values(JSON.parse(project.bytes.toString('utf8')).docs[0].layoutGuides).flat() as any[];
    expect(guides).toHaveLength(1);
    expect(guides[0]).toMatchObject({ axis: 'x', position: 306 });
  });

  test('a native text object snaps to a visible manual guide while Ctrl bypasses snapping', async ({ page }, info) => {
    test.setTimeout(90_000);
    const fixture = info.outputPath('guide-snap.pdf');
    await createFixture(fixture);
    const originalMatrix = await textMatrix(readFileSync(fixture));
    const placement = await openFixture(page, fixture);
    await placement.getByRole('checkbox', { name: 'Snap to edges and centers' }).check();
    await placement.getByRole('button', { name: 'Add vertical guide' }).click();
    const position = placement.getByLabel('Vertical guide 1 (pt)');
    await position.fill('243');
    await position.press('Enter');
    await closePlacement(page);
    await selectAllObjects(page);
    const sheet = firstSheet(page);
    const target = sheet.locator('.oo-pdf-textbox[data-source-text="GUIDE TARGET"]');
    await target.click();
    const guide = sheet.locator('[data-pdf-manual-guide].axis-x');
    const guideId = await guide.getAttribute('data-pdf-manual-guide');
    const guideBox = await guide.boundingBox();
    const targetBox = await target.boundingBox();
    expect(guideBox && targetBox).toBeTruthy();
    const before = await revision(page);
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(guideBox!.x + 3, targetBox!.y + targetBox!.height / 2, { steps: 8 });
    await expect(sheet.locator(`.oo-pdf-snap-guide[data-snap-target="guide:${guideId}"]`)).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(before + 1);
    const snapped = await target.boundingBox();
    expect(Math.min(Math.abs(snapped!.x - guideBox!.x), Math.abs(snapped!.x + snapped!.width / 2 - guideBox!.x),
      Math.abs(snapped!.x + snapped!.width - guideBox!.x))).toBeLessThan(1.5);
    const snappedRevision = await revision(page);
    await page.keyboard.down('Alt');
    await page.mouse.move(snapped!.x + snapped!.width / 2, snapped!.y + snapped!.height / 2);
    await page.mouse.down();
    await page.mouse.move(guideBox!.x + 4, snapped!.y + snapped!.height / 2, { steps: 8 });
    await expect(sheet.locator('.oo-pdf-snap-guide')).toHaveCount(0);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect.poll(() => revision(page)).toBe(snappedRevision + 1);
    const free = await target.boundingBox();
    expect(Math.min(Math.abs(free!.x - guideBox!.x), Math.abs(free!.x + free!.width / 2 - guideBox!.x),
      Math.abs(free!.x + free!.width - guideBox!.x))).toBeGreaterThan(1.5);
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'manual-guide-snapped');
    const movedMatrix = await textMatrix(exported.bytes);
    for (let index = 0; index < 4; index += 1) expect(movedMatrix[index]).toBeCloseTo(originalMatrix[index], 5);
  });

  test.describe('touch-enabled mobile guide controls', () => {
    test.use({ isMobile: true, hasTouch: true });
    for (const width of [320, 390]) test(`mobile ${width}px exposes usable ruler and guide controls`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 760 });
    const fixture = info.outputPath(`mobile-guides-${width}.pdf`);
    await createFixture(fixture);
    const placement = await openFixture(page, fixture);
    await placement.getByRole('checkbox', { name: 'Show rulers' }).check();
    await placement.getByRole('button', { name: 'Add vertical guide' }).click();
    await closePlacement(page);
    const layers = page.locator('[data-pdf-layers-trigger="true"]:visible').first();
    if (await layers.getAttribute('aria-pressed') === 'true') await layers.click();
    const sheet = firstSheet(page);
    const ruler = sheet.getByRole('button', { name: /Left ruler/ });
    const handle = sheet.locator('.oo-pdf-guide-handle');
    const rulerBox = await ruler.boundingBox();
    expect(rulerBox).toBeTruthy();
    expect(rulerBox!.width).toBeGreaterThanOrEqual(44);
    expect(rulerBox!.height).toBeGreaterThanOrEqual(44);
    expect(rulerBox!.x).toBeGreaterThanOrEqual(0);
    expect(rulerBox!.x + rulerBox!.width).toBeLessThanOrEqual(width);
    expect(rulerBox!.y).toBeLessThan(760);
    expect(rulerBox!.y + rulerBox!.height).toBeGreaterThan(0);
    const handleBox = await handle.boundingBox();
    expect(handleBox).toBeTruthy();
    expect(handleBox!.width).toBeGreaterThanOrEqual(44);
    expect(handleBox!.height).toBeGreaterThanOrEqual(44);
    expect(handleBox!.x).toBeGreaterThanOrEqual(0);
    expect(handleBox!.y).toBeGreaterThanOrEqual(0);
    expect(handleBox!.x + handleBox!.width).toBeLessThanOrEqual(width);
    expect(handleBox!.y + handleBox!.height).toBeLessThanOrEqual(760);
    if (width === 390) {
      const session = await page.context().newCDPSession(page);
      // A raw touch does not wait for the guide insertion or the drawer's closing motion.
      const topRuler = sheet.getByRole('button', { name: /Top ruler/ });
      await expect(topRuler).toHaveAttribute('aria-disabled', 'false');
      await topRuler.tap({ trial: true, position: { x: 100, y: 22 } });
      const topRulerBox = await topRuler.boundingBox();
      const overlay = await sheet.locator('.oo-pdf-placement-overlay').boundingBox();
      expect(topRulerBox && overlay).toBeTruthy();
      const start = { x: topRulerBox!.x + 100, y: topRulerBox!.y + 22 };
      const end = { x: overlay!.x + 100, y: overlay!.y + 120 };
      const beforeTouchRevision = await revision(page);
      try {
      // A second contact represents a pinch/multi-touch intent. It must cancel
      // the in-progress ruler draft rather than accidentally committing it.
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...end, id: 1 }] });
      await expect(sheet.locator('.oo-pdf-guide-feedback')).toBeVisible();
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
        { ...end, id: 1 }, { x: end.x + 40, y: end.y + 40, id: 2 },
      ] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(sheet.locator('.oo-pdf-guide-feedback')).toHaveCount(0);
      await expect(sheet.locator('[data-pdf-manual-guide]')).toHaveCount(1);
      expect(await revision(page)).toBe(beforeTouchRevision);
      await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap();
      await expect(sheet.locator('[data-pdf-manual-guide]')).toHaveCount(0);
      expect(await revision(page)).toBe(beforeTouchRevision);
      // Phones keep Redo in the More menu (Save takes its place in the top bar, d9bde9e9).
      const more = page.getByRole('button', { name: 'More document actions', exact: true });
      await more.tap();
      await page.locator('.oo-pdf-topbar-more').getByRole('button', { name: 'Redo', exact: true }).tap();
      await more.tap();
      await expect(page.getByRole('button', { name: 'Redo', exact: true })).toHaveCount(0);
      await expect(sheet.locator('[data-pdf-manual-guide]')).toHaveCount(1);
      await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
      const repeatedTopRuler = sheet.getByRole('button', { name: /Top ruler/ });
      await expect(repeatedTopRuler).toHaveAttribute('aria-disabled', 'false');
      const repeatedTopRulerBox = await repeatedTopRuler.boundingBox();
      const repeatedOverlay = await sheet.locator('.oo-pdf-placement-overlay').boundingBox();
      expect(repeatedTopRulerBox && repeatedOverlay).toBeTruthy();
      const repeatedStart = { x: repeatedTopRulerBox!.x + 100, y: repeatedTopRulerBox!.y + 22 };
      const repeatedEnd = { x: repeatedOverlay!.x + 100, y: repeatedOverlay!.y + 120 };
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...repeatedStart, id: 3 }] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...repeatedEnd, id: 3 }] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(sheet.locator('[data-pdf-manual-guide]')).toHaveCount(2);
      } finally {
        await session.detach();
      }
    }
    await page.screenshot({ path: info.outputPath(`manual-guides-${width}.png`), fullPage: true });
    });
  });
});
