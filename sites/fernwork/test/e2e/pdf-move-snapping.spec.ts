import { expect, Page, test } from '@playwright/test';
import { resolve } from 'node:path';
import { clickAndDownload, openPdfTools, uploadPdf, validatePdfWithExternalReaders, selectAllObjects, rotatePage, openGuideToggles } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function expectCriticalNoticesDuringGesture(page: Page) {
  await page.evaluate(async () => {
    const modulePath = '/assets/toast.js';
    const { showToast } = await import(modulePath);
    showToast('Gesture warning remains visible', 'warning', 60_000);
    showToast('Gesture error remains visible', 'error', 60_000);
  });
  await expect(page.locator('.toast-warning').filter({ hasText: 'Gesture warning remains visible' })).toBeVisible();
  await expect(page.locator('.toast-error').filter({ hasText: 'Gesture error remains visible' })).toBeVisible();
}

async function expectLabelsClearSelectionControls(page: Page) {
  const labels = page.locator('.oo-pdf-snap-distance-label');
  expect(await labels.count()).toBeGreaterThan(0);
  const viewport = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  for (const label of await labels.all()) {
    const box = (await label.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(viewport.y);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.y + viewport.height);
    expect(box.x).toBeGreaterThanOrEqual(viewport.x);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.x + viewport.width);
  }
  const overlap = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.oo-pdf-snap-distance-label')].map(node => node.getBoundingClientRect());
    const controls = [...document.querySelectorAll('[data-interaction-draft="active"] .oo-pdf-rotate-handle, [data-interaction-draft="active"] .oo-pdf-resize')]
      .map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0);
    return labels.some(label => controls.some(control => label.left < control.right && label.right > control.left &&
      label.top < control.bottom && label.bottom > control.top));
  });
  expect(overlap, 'distance feedback must not obscure a rotate or resize handle').toBe(false);
}

async function exportText(page: Page, name: string) {
  const download = await clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, name);
  validatePdfWithExternalReaders(download.path);
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(download.bytes), isEvalSupported: false,
    standardFontDataUrl: `${resolve('tools/vendor/pdf-runtime/standard_fonts')}/` }).promise;
  try {
    const first = await pdf.getPage(1);
    const items = (await first.getTextContent()).items.filter((item: any) => item.str === 'Hello World');
    expect(items).toHaveLength(1);
    const viewport = first.getViewport({ scale: 1 });
    return { matrix: items[0].transform as number[], width: viewport.width as number,
      display: pdfjs.Util.transform(viewport.transform, items[0].transform) as number[] };
  } finally { await pdf.destroy(); }
}

// Snap is a toggle in the Guides popover of the canvas toolbar (narrow
// phones: in the "More document actions" menu).
async function setSnapping(page: Page) {
  const { panel, close } = await openGuideToggles(page);
  const toggle = panel.getByRole('button', { name: 'Snap', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await close();
}

for (const angle of [0, 90]) {
  test(`snapping at page ${angle} keeps preview, native export, Ctrl, Shift and Undo consistent`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    if (angle) {
      const before = await revision(page);
      await rotatePage(page, 'right');
      await expect.poll(() => revision(page)).toBe(before + 1);
      await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    }
    await setSnapping(page);
    const baseline = await exportText(page, `snap-${angle}-before`);
    const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').first();
    await text.scrollIntoViewIfNeeded();
    await text.click();
    await expect(text).toHaveClass(/is-selected/);
    const paper = page.locator('.oo-pdf-page-surface').first();
    const box = (await text.boundingBox())!;
    const sheet = (await paper.boundingBox())!;
    const zoom = sheet.width / baseline.width;
    const rawDx = sheet.x + sheet.width / 2 - box.x + 3;
    const rawDy = 34;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const before = await revision(page);
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('Completed export notice', 'success', 60_000);
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + rawDx, y + rawDy, { steps: 8 });
    await expect(paper.locator('[data-pdf-snap-guide="x"][data-snap-target="page"]')).toBeVisible();
    const snapped = (await text.boundingBox())!;
    expect(snapped.x).toBeCloseTo(sheet.x + sheet.width / 2, 0);
    const distance = paper.locator('[data-pdf-snap-distance="x"]');
    await expect(distance).toBeVisible();
    await expect(distance).toContainText(/\d+(?:\.\d+)? pt/);
    const topGap = (snapped.y - sheet.y) / zoom;
    const bottomGap = (sheet.y + sheet.height - snapped.y - snapped.height) / zoom;
    expect(Number(await distance.getAttribute('data-distance-pt'))).toBeCloseTo(Math.min(topGap, bottomGap), 0);
    expect(await revision(page)).toBe(before);
    await expect(page.locator('.toast-success').filter({ hasText: 'Completed export notice' })).toBeHidden();
    await expectLabelsClearSelectionControls(page);
    await page.screenshot({ path: info.outputPath(`snap-${angle}-guides.png`) });
    await expectCriticalNoticesDuringGesture(page);

    await page.keyboard.down('Alt');
    await page.mouse.move(x + rawDx + 0.25, y + rawDy);
    await expect(paper.locator('[data-pdf-snap-guide]')).toHaveCount(0);
    await expect(paper.locator('[data-pdf-snap-distance]')).toHaveCount(0);
    expect((await text.boundingBox())!.x).toBeCloseTo(box.x + rawDx + 0.25, 0);
    await page.keyboard.up('Alt');
    await page.keyboard.down('Shift');
    await page.mouse.move(x + rawDx, y + rawDy);
    expect((await text.boundingBox())!.y).toBeCloseTo(box.y, 0);
    await expect(paper.locator('[data-pdf-snap-guide="y"]')).toHaveCount(0);
    await page.keyboard.up('Shift');
    await page.mouse.move(x + rawDx, y + rawDy + 0.25);
    const finalPreview = (await text.boundingBox())!;
    await page.mouse.up();
    await expect(page.locator('.toast-success').filter({ hasText: 'Completed export notice' })).toBeVisible();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await expect(paper.locator('[data-pdf-snap-guide]')).toHaveCount(0);
    await expect(paper.locator('[data-pdf-snap-distance]')).toHaveCount(0);
    const after = await exportText(page, `snap-${angle}-after`);
    for (let index = 0; index < 4; index++) expect(after.matrix[index]).toBeCloseTo(baseline.matrix[index], 5);
    expect(after.display[4] - baseline.display[4]).toBeCloseTo((finalPreview.x - box.x) / zoom, 1);
    expect(after.display[5] - baseline.display[5]).toBeCloseTo((finalPreview.y - box.y) / zoom, 1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(page)).toBe(before + 2);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    const undone = await exportText(page, `snap-${angle}-undo`);
    for (let index = 0; index < 6; index++) expect(undone.matrix[index]).toBeCloseTo(baseline.matrix[index], 5);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  });
}

test.describe('phone snapping', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('direct mobile setting, real touch snap, native export and touch cancellation', async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await setSnapping(page);
    const baseline = await exportText(page, 'snap-phone-before');
    const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').first();
    await text.scrollIntoViewIfNeeded();
    await text.tap();
    await expect(text).toHaveClass(/is-selected/);
    const paper = page.locator('.oo-pdf-page-surface').first();
    const box = (await text.boundingBox())!, sheet = (await paper.boundingBox())!;
    const zoom = sheet.width / baseline.width;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const rawDx = sheet.x + sheet.width / 2 - box.x + 3, rawDy = 24;
    const cdp = await page.context().newCDPSession(page);
    let touchId = 1;
    const point = (x: number, y: number) => ({ id: touchId, x: Math.round(x), y: Math.round(y), radiusX: 2, radiusY: 2, force: 1 });
    const before = await revision(page);
    try {
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('Completed export notice', 'success', 60_000);
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(x, y)] });
    for (let step = 1; step <= 8; step++) {
      await page.waitForTimeout(18);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x + rawDx * step / 8, y + rawDy * step / 8)] });
    }
    await expect(paper.locator('[data-pdf-snap-guide="x"][data-snap-target="page"]')).toBeVisible();
    const preview = (await text.boundingBox())!;
    expect(preview.x).toBeCloseTo(sheet.x + sheet.width / 2, 0);
    await expect(paper.locator('[data-pdf-snap-distance="x"]')).toBeVisible();
    await expect(page.locator('.toast-success').filter({ hasText: 'Completed export notice' })).toBeHidden();
    await expectLabelsClearSelectionControls(page);
    expect(await revision(page)).toBe(before);
    await page.screenshot({ path: info.outputPath('snap-phone-guides.png') });
    await expectCriticalNoticesDuringGesture(page);
    await page.waitForTimeout(18);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.toast-success').filter({ hasText: 'Completed export notice' })).toBeVisible();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await expect(paper.locator('[data-pdf-snap-guide]')).toHaveCount(0);
    await expect(paper.locator('[data-pdf-snap-distance]')).toHaveCount(0);
    const after = await exportText(page, 'snap-phone-after');
    for (let index = 0; index < 4; index++) expect(after.matrix[index]).toBeCloseTo(baseline.matrix[index], 5);
    expect(after.display[4] - baseline.display[4]).toBeCloseTo((preview.x - box.x) / zoom, 1);
    expect(after.display[5] - baseline.display[5]).toBeCloseTo((preview.y - box.y) / zoom, 1);
    const committedBox = (await text.boundingBox())!;
    const px = committedBox.x + committedBox.width / 2, py = committedBox.y + committedBox.height / 2;
    touchId += 1;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(px, py)] });
    await page.waitForTimeout(18);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(px + 22, py + 18)] });
    await page.waitForTimeout(18);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(paper.locator('[data-pdf-snap-guide]')).toHaveCount(0);
    await expect(paper.locator('[data-pdf-snap-distance]')).toHaveCount(0);
    expect(await revision(page)).toBe(before + 1);
    const cancelled = await exportText(page, 'snap-phone-cancel');
    for (let index = 0; index < 6; index++) expect(cancelled.matrix[index]).toBeCloseTo(after.matrix[index], 5);
    const beforeUndo = await revision(page);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap();
    await expect.poll(() => revision(page)).toBe(beforeUndo + 1);
    const undone = await exportText(page, 'snap-phone-undone');
    for (let index = 0; index < 6; index++) expect(undone.matrix[index]).toBeCloseTo(baseline.matrix[index], 5);
    } finally {
      await cdp.detach();
    }
  });
});
