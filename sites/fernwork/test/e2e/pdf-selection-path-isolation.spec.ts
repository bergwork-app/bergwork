import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, fixturePath, openPdfTools, parsePdf, pathBar, pathMenuItem, resetAppState, uploadPdf, selectAllObjects, setSelectableType, clickDocTab } from './util';

// Where the stack switcher and "Edit path points" live: their own chips, or the object's mini toolbar when it is on
// (shipped default, project default-ux; pdf-tools-shell miniToolbarExtras, design review).
const STACK_COUNT = '.oo-pdf-stack-chip .oo-ui-stack-count, .oo-pdf-mini-toolbar .oo-ui-stack-count';
const EDIT_PATH_POINTS = '.oo-pdf-path-edit-trigger:not(.is-locked):visible, .oo-pdf-mini-toolbar .oo-pdf-mini-edit-points:visible';

async function createOverlapFixture(path: string) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.drawText('OVERLAP FRONT', { x: 90, y: 690, size: 22, color: rgb(0.05, 0.2, 0.7) });
  sheet.drawText('OVERLAP BACK', { x: 90, y: 690, size: 22, color: rgb(0.75, 0.1, 0.1) });
  sheet.drawText('ADDITIVE TARGET', { x: 90, y: 610, size: 20, color: rgb(0.05, 0.5, 0.2) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function openSelectionFixture(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect.poll(() => page.locator('.oo-pdf-textbox').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function dispatchPointer(
  page: Page,
  selector: string,
  type: string,
  init: Record<string, unknown>,
) {
  await page.locator(selector).evaluate((node, payload) => {
    node.dispatchEvent(new PointerEvent(payload.type, {
      bubbles: true,
      cancelable: true,
      pointerId: 91,
      isPrimary: true,
      ...payload.init,
    }));
  }, { type, init });
}

test.describe('PDF object-selection and path-isolation regressions', () => {
  test('cycles overlap, Shift-adds, exposes focus and nudges by keyboard', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('selection-overlap.pdf');
    await createOverlapFixture(fixture);
    await openSelectionFixture(page, fixture);

    const overlaps = page.locator('.oo-pdf-textbox[data-source-text^="OVERLAP"]');
    await expect(overlaps).toHaveCount(2);
    const hit = await overlaps.evaluateAll(nodes => {
      const [a, b] = nodes.map(node => (node as HTMLElement).getBoundingClientRect());
      return {
        x: Math.max(a.left, b.left) + Math.min(a.right, b.right) / 2 - Math.max(a.left, b.left) / 2,
        y: Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom) / 2 - Math.max(a.top, b.top) / 2,
      };
    });
    await page.mouse.click(hit.x, hit.y);
    const firstId = await page.locator('.oo-pdf-textbox.is-selected').getAttribute('data-source-id');
    expect(firstId).toBeTruthy();
    // Stacked objects (PDF-A17): the switcher shows "1 / 2"; Alt+click goes to the next one, whenever the user likes.
    // With the mini toolbar (the shipped default, project default-ux) the switcher is part of it, else a chip of its own.
    await expect(page.locator(STACK_COUNT)).toHaveText('1 / 2');
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await page.keyboard.down('Alt');
    await page.mouse.click(hit.x, hit.y);
    await page.keyboard.up('Alt');
    await expect(page.locator('.oo-pdf-textbox.is-selected'))
      .not.toHaveAttribute('data-source-id', firstId || '');
    const secondId = await page.locator('.oo-pdf-textbox.is-selected').getAttribute('data-source-id');
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(firstId);

    // Alt+click wraps around the stack.
    await page.keyboard.down('Alt');
    await page.mouse.click(hit.x, hit.y);
    await page.keyboard.up('Alt');
    await expect(page.locator('.oo-pdf-textbox.is-selected'))
      .toHaveAttribute('data-source-id', firstId || '');
    await page.keyboard.down('Alt');
    await page.mouse.click(hit.x, hit.y);
    await page.keyboard.up('Alt');
    await expect(page.locator('.oo-pdf-textbox.is-selected'))
      .toHaveAttribute('data-source-id', secondId || '');

    const additive = page.locator('.oo-pdf-textbox[data-source-text="ADDITIVE TARGET"]').first();
    await additive.click({ modifiers: ['Shift'] });
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(2);

    const selectedBeforeMove = await page.locator('.oo-pdf-textbox.is-selected').evaluateAll(nodes =>
      nodes.map(node => ({
        id: (node as HTMLElement).dataset.sourceId,
        left: parseFloat((node as HTMLElement).style.left || '0'),
      })),
    );
    const revisionBeforeMove = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
      timeout: 30_000,
    }).toBe(revisionBeforeMove + 1);
    const selectedAfterMove = await page.locator('.oo-pdf-textbox.is-selected').evaluateAll(nodes =>
      nodes.map(node => ({
        id: (node as HTMLElement).dataset.sourceId,
        left: parseFloat((node as HTMLElement).style.left || '0'),
      })),
    );
    for (const beforeItem of selectedBeforeMove) {
      const afterItem = selectedAfterMove.find(item => item.id === beforeItem.id);
      expect(afterItem?.left).toBeCloseTo(beforeItem.left + 1, 1);
    }
    const revisionBeforeUndo = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
      timeout: 30_000,
    }).toBe(revisionBeforeUndo + 1);

    await additive.focus();
    await expect(additive).toBeFocused();
    await expect(additive).toHaveAttribute('role', 'button');
    await expect(additive).toHaveAttribute('aria-label', /ADDITIVE TARGET/);
    const before = await additive.boundingBox();
    await additive.press('ArrowRight');
    await expect.poll(async () => (await additive.boundingBox())?.x || 0, { timeout: 30_000 })
      .toBeGreaterThan((before?.x || 0) + 0.5);
    await setSelectableType(page, 'Text', false);
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);
  });

  test('pointercancel and Escape restore the draft without committing movement', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('selection-cancel.pdf');
    await createOverlapFixture(fixture);
    await openSelectionFixture(page, fixture);
    const object = page.locator('.oo-pdf-textbox[data-source-text="ADDITIVE TARGET"]').first();
    const selector = '.oo-pdf-textbox[data-source-text="ADDITIVE TARGET"]';
    const base = await object.boundingBox();
    expect(base).toBeTruthy();

    await dispatchPointer(page, selector, 'pointerdown', { clientX: base!.x + 10, clientY: base!.y + 8, pointerType: 'mouse', buttons: 1 });
    await dispatchPointer(page, selector, 'pointermove', { clientX: base!.x + 70, clientY: base!.y + 38, pointerType: 'mouse', buttons: 1 });
    await dispatchPointer(page, selector, 'pointercancel', { clientX: base!.x + 70, clientY: base!.y + 38, pointerType: 'mouse', buttons: 0 });
    await expect.poll(() => page.locator('[data-interaction-draft="active"]').count()).toBe(0);
    const afterCancel = await object.boundingBox();
    expect(afterCancel!.x).toBeCloseTo(base!.x, 1);
    expect(afterCancel!.y).toBeCloseTo(base!.y, 1);

    await dispatchPointer(page, selector, 'pointerdown', { clientX: base!.x + 10, clientY: base!.y + 8, pointerType: 'mouse', buttons: 1 });
    await dispatchPointer(page, selector, 'pointermove', { clientX: base!.x + 65, clientY: base!.y + 33, pointerType: 'mouse', buttons: 1 });
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('[data-interaction-draft="active"]').count()).toBe(0);
    const afterEscape = await object.boundingBox();
    expect(afterEscape!.x).toBeCloseTo(base!.x, 1);
    expect(afterEscape!.y).toBeCloseTo(base!.y, 1);

    await dispatchPointer(page, selector, 'pointerdown', { clientX: base!.x + 10, clientY: base!.y + 8, pointerType: 'mouse', buttons: 1 });
    await dispatchPointer(page, selector, 'pointermove', { clientX: base!.x + 58, clientY: base!.y + 28, pointerType: 'mouse', buttons: 1 });
    await dispatchPointer(page, selector, 'lostpointercapture', { clientX: base!.x + 58, clientY: base!.y + 28, pointerType: 'mouse', buttons: 0 });
    await expect.poll(() => page.locator('[data-interaction-draft="active"]').count()).toBe(0);
    const afterLostCapture = await object.boundingBox();
    expect(afterLostCapture!.x).toBeCloseTo(base!.x, 1);
    expect(afterLostCapture!.y).toBeCloseTo(base!.y, 1);
  });

  test('touch tap deselects and touch drag creates a marquee selection', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('selection-touch.pdf');
    await createOverlapFixture(fixture);
    await openSelectionFixture(page, fixture);
    const target = page.locator('.oo-pdf-textbox[data-source-text="ADDITIVE TARGET"]').first();
    await target.click();
    await expect(target).toHaveClass(/is-selected/);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();

    const blankX = surfaceBox!.x + surfaceBox!.width * 0.75;
    const blankY = surfaceBox!.y + surfaceBox!.height * 0.72;
    await dispatchPointer(page, '.oo-pdf-page-surface', 'pointerdown', { clientX: blankX, clientY: blankY, pointerType: 'touch', buttons: 1 });
    await dispatchPointer(page, '.oo-pdf-page-surface', 'pointerup', { clientX: blankX, clientY: blankY, pointerType: 'touch', buttons: 0 });
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);

    const targetBox = await target.boundingBox();
    const startX = targetBox!.x - 8;
    const startY = targetBox!.y - 8;
    const endX = targetBox!.x + targetBox!.width + 8;
    const endY = targetBox!.y + targetBox!.height + 8;
    await dispatchPointer(page, '.oo-pdf-page-surface', 'pointerdown', { clientX: startX, clientY: startY, pointerType: 'touch', buttons: 1 });
    await dispatchPointer(page, '.oo-pdf-page-surface', 'pointermove', { clientX: endX, clientY: endY, pointerType: 'touch', buttons: 1 });
    await expect(page.locator('.oo-pdf-selection-marquee')).toBeVisible();
    await dispatchPointer(page, '.oo-pdf-page-surface', 'pointerup', { clientX: endX, clientY: endY, pointerType: 'touch', buttons: 0 });
    await expect(target).toHaveClass(/is-selected/);
  });

  test('isolates one path, commits atomically, undoes/redoes, exports and reopens', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(150_000);
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('true-edit-vector-logo.pdf'));
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    const pathCandidate = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(pathCandidate).toBeVisible({ timeout: 30_000 });
    const pathSourceId = await pathCandidate.getAttribute('data-source-id');
    expect(pathSourceId).toBeTruthy();
    // Selection changes native-object z-order. Pin the semantic object instead
    // of keeping a dynamic `.first()` locator that may point at another path
    // immediately after focus.
    const path = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-source-id=${JSON.stringify(pathSourceId)}]`,
    );
    await path.focus();
    await expect(path).toHaveClass(/is-selected/);
    // The mini toolbar (shipped default) carries "Edit points" and hides the chip's "Edit path points" (one surface).
    await page.locator(EDIT_PATH_POINTS).click();

    const editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    await expect(editor).toBeVisible();
    await expect(page.locator('.oo-pdf-page-surface')).toHaveClass(/is-path-isolation/);
    let point = editor.locator('.oo-pdf-path-point.is-anchor').first();
    await expect(point).toBeVisible();
    await expect(editor.locator('.oo-pdf-path-point:focus')).toHaveCount(1);

    const toolbar = pathBar(page);
    // The bar repositions after a resize; wait for it to settle inside the window instead of measuring once.
    const assertPathUiFits = () => expect.poll(() => toolbar.evaluate(node => {
      const rect = (node as HTMLElement).getBoundingClientRect();
      return rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight
        ? 'fits'
        : `${Math.round(rect.left)},${Math.round(rect.top)}-${Math.round(rect.right)},${Math.round(rect.bottom)} in ${window.innerWidth}x${window.innerHeight}`;
    })).toBe('fits');
    for (const viewport of [
      { width: 760, height: 900 },
      { width: 700, height: 900 },
      { width: 640, height: 700 },
      { width: 390, height: 844 },
      { width: 640, height: 320 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(toolbar).toBeVisible();
      await assertPathUiFits();
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.evaluate(() => (window as any).OOTheme?.set?.('light'));
    const lightUi = await editor.evaluate(node => {
      const shell = node.closest('.oo-pdf-shell') as HTMLElement;
      const toolbarNode = document.querySelector('[role="toolbar"][aria-label="Edit path"]') as HTMLElement;
      const anchor = node.querySelector('.oo-pdf-path-point.is-anchor') as HTMLElement;
      return {
        accent: getComputedStyle(shell).getPropertyValue('--pdf-accent').trim(),
        toolbarBackground: getComputedStyle(toolbarNode).backgroundColor,
        anchorBackground: getComputedStyle(anchor).backgroundColor,
      };
    });
    // The tools' accent "Graphit" (Rückmeldung 2026-12-18); on the always-white page, marks and handles take the selection blue.
    expect(lightUi.accent).toBe('#3f3f46');
    expect(lightUi.anchorBackground).toBe('rgb(37, 99, 235)');
    await page.evaluate(() => (window as any).OOTheme?.set?.('dark'));
    const darkToolbarBackground = await toolbar.evaluate(node => getComputedStyle(node).backgroundColor);
    expect(darkToolbarBackground).not.toBe(lightUi.toolbarBackground);
    await page.evaluate(() => (window as any).OOTheme?.set?.('light'));

    await point.focus();
    const focusedPointIndex = await point.getAttribute('data-path-point-index');
    await point.press('Tab');
    const nextFocusedPointIndex = await page.evaluate(() => (
      document.activeElement as HTMLElement | null
    )?.dataset.pathPointIndex || '');
    expect(nextFocusedPointIndex).not.toBe(focusedPointIndex);
    point = editor.locator('.oo-pdf-path-point.is-anchor').first();

    // Every structural action in the compact path toolbar is reversible before
    // the editor creates its single native-PDF transaction.
    await point.focus();
    const convertSegment = toolbar.getByRole('button', { name: 'Line / Bezier' });
    await expect(convertSegment).toBeEnabled();
    const pointCountBeforeConvert = await editor.locator('.oo-pdf-path-point').count();
    await convertSegment.click();
    await expect(editor.locator('.oo-pdf-path-point')).toHaveCount(pointCountBeforeConvert + 2);
    point = editor.locator('.oo-pdf-path-point.is-anchor').first();
    await point.focus();
    await expect(convertSegment).toBeEnabled();
    await convertSegment.click();
    await expect(editor.locator('.oo-pdf-path-point')).toHaveCount(pointCountBeforeConvert);

    const subpathStart = editor.locator('.oo-pdf-path-point.is-subpath').first();
    await subpathStart.focus();
    let closeToggle = await pathMenuItem(page, /^(Open|Close) path$/);
    await expect(closeToggle).toBeEnabled();
    const closeLabelBefore = (await closeToggle.textContent() || '').trim();
    await closeToggle.click();
    closeToggle = await pathMenuItem(page, /^(Open|Close) path$/);
    await expect(closeToggle).not.toHaveText(closeLabelBefore);
    await closeToggle.click();
    closeToggle = await pathMenuItem(page, /^(Open|Close) path$/);
    await expect(closeToggle).toHaveText(closeLabelBefore);
    await page.keyboard.press('Escape');
    await expect(editor).toBeVisible();

    const pointOrderBeforeReverse = await editor.locator('.oo-pdf-path-point').evaluateAll(nodes =>
      nodes.map(node => (node as HTMLElement).getAttribute('style')),
    );
    const reverse = await pathMenuItem(page, 'Reverse');
    await expect(reverse).toBeEnabled();
    await reverse.click();
    await expect.poll(() => editor.locator('.oo-pdf-path-point').evaluateAll(nodes =>
      nodes.map(node => (node as HTMLElement).getAttribute('style')),
    )).not.toEqual(pointOrderBeforeReverse);
    await editor.locator('.oo-pdf-path-point.is-subpath').first().focus();
    await (await pathMenuItem(page, 'Reverse')).click();

    point = editor.locator('.oo-pdf-path-point.is-anchor').first();
    const pointBefore = await point.getAttribute('style');
    await point.focus();
    await point.press('ArrowRight');
    await expect.poll(() => point.getAttribute('style')).not.toBe(pointBefore);
    const pointCountBeforeSplit = await editor.locator('.oo-pdf-path-point').count();
    const splitSegment = toolbar.getByRole('button', { name: 'Split segment' });
    await expect(splitSegment).toBeEnabled();
    await splitSegment.click();
    await expect.poll(() => editor.locator('.oo-pdf-path-point').count())
      .toBeGreaterThan(pointCountBeforeSplit);
    const deleteSegment = toolbar.getByRole('button', { name: 'Delete segment' });
    await expect(deleteSegment).toBeEnabled();
    await deleteSegment.click();
    await expect(editor.locator('.oo-pdf-path-point')).toHaveCount(pointCountBeforeSplit);

    const beforeRevision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await toolbar.getByRole('button', { name: 'Apply path' }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRevision);
    const report = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
    expect(report?.activeEngine).toBe('pdfium-wasm');
    expect(report?.summary?.trueObjectEdits).toBe(1);
    expect(report?.summary?.unsupported).toBe(0);

    let revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 }).toBeGreaterThan(revision);
    revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 }).toBeGreaterThan(revision);

    const exported = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'path-isolation');
    expect((await parsePdf(exported.bytes)).getPageCount()).toBe(1);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]').first()).toBeVisible({ timeout: 30_000 });
  });
});
