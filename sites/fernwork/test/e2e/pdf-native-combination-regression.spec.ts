import { expect, Locator, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, rgb } from 'pdf-lib';
import { createPdfToolkit } from 'pdfstudio';
import { clickAndDownload, extractPdfText, fixturePath, openPdfTools, pathBar, parsePdf, switchTab, uploadPdf, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, selectAllObjects, setSelectableType, clickDocTab, chooseOptimizationMode } from './util';

type CssRect = { x: number; y: number; w: number; h: number };

async function createCombinationFixture(path: string) {
  const formSource = await PDFDocument.create();
  const formPage = formSource.addPage([180, 110]);
  formPage.drawRectangle({
    x: 0,
    y: 0,
    width: 180,
    height: 110,
    color: rgb(0.06, 0.32, 0.84),
  });
  formPage.drawText('FORM BLOCK', { x: 26, y: 45, size: 19, color: rgb(1, 1, 1) });

  const document = await PDFDocument.create();
  document.setTitle('Combination fixture');
  document.setAuthor('Fernwork regression');
  const page = document.addPage([612, 792]);
  page.drawText('COMBINATION NATIVE TEXT', {
    x: 72,
    y: 700,
    size: 21,
    color: rgb(0.08, 0.08, 0.08),
  });
  page.drawRectangle({
    x: 72,
    y: 520,
    width: 155,
    height: 88,
    color: rgb(0.9, 0.94, 0.99),
    borderColor: rgb(0.08, 0.28, 0.72),
    borderWidth: 4,
  });
  const image = await document.embedPng(
    readFileSync(`${process.cwd()}/test/fixtures/images/img-blue.png`),
  );
  page.drawImage(image, { x: 325, y: 520, width: 105, height: 78 });
  const embeddedPage = await document.embedPage(formPage);
  page.drawPage(embeddedPage, { x: 250, y: 320, width: 180, height: 110 });

  const form = document.getForm();
  const field = form.createTextField('combination.field');
  field.setText('Interactive before flatten');
  field.addToPage(page, { x: 72, y: 190, width: 220, height: 28 });
  form.updateFieldAppearances();
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, fixture: string, showPaths = false) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  if (showPaths) {
    await setSelectableType(page, 'Paths', true);
  }
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await closeDrawerIfOpen(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForRevision(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.getByRole('status').filter({ hasText: /Rotating page|Applying .*change/ }))
    .toHaveCount(0, { timeout: 30_000 });
}

async function editNativeText(page: Page, sourceText: string, replacement: string) {
  const text = page.locator(`.oo-pdf-textbox[data-source-text*="${sourceText}"]`).first();
  await expect(text).toBeVisible({ timeout: 30_000 });
  await text.dblclick();
  const before = await revision(page);
  await text.locator('textarea').fill(replacement);
  await text.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);
  await expect(page.locator(`.oo-pdf-textbox[data-current-text="${replacement}"]`).first()).toBeVisible();
}

async function closeDrawerIfOpen(page: Page) {
  const drawer = page.locator('.oo-pdf-drawer').first();
  if (await drawer.evaluate(node => node.classList.contains('is-open')).catch(() => false)) {
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawer).not.toHaveClass(/is-open/);
  }
}

async function cssRect(locator: Locator): Promise<CssRect> {
  return locator.evaluate((node: HTMLElement) => ({
    x: Number.parseFloat(node.style.left || '0'),
    y: Number.parseFloat(node.style.top || '0'),
    w: Number.parseFloat(node.style.width || '0'),
    h: Number.parseFloat(node.style.height || '0'),
  }));
}

async function largestObject(locator: Locator) {
  const count = await locator.count();
  expect(count).toBeGreaterThan(0);
  let largest = locator.first();
  let largestArea = -1;
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    const rect = await cssRect(candidate);
    const area = rect.w * rect.h;
    if (area > largestArea) {
      largest = candidate;
      largestArea = area;
    }
  }
  const sourceId = await largest.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  return locator.page().locator(`.oo-pdf-native-object[data-source-id=${JSON.stringify(sourceId)}]`);
}

async function objectClosestTo(locator: Locator, target: { x: number; y: number }) {
  // Native-object inspection is asynchronous after importing/reopening a PDF.
  // Wait for the first inspected object instead of sampling the DOM once while
  // the session is already open but its object layer is still being populated.
  await expect.poll(() => locator.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  const count = await locator.count();
  let closest = locator.first();
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    const rect = await cssRect(candidate);
    const distance = Math.hypot(rect.x - target.x, rect.y - target.y);
    if (distance < closestDistance) {
      closest = candidate;
      closestDistance = distance;
    }
  }
  const sourceId = await closest.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  return locator.page().locator(`.oo-pdf-native-object[data-source-id=${JSON.stringify(sourceId)}]`);
}

async function nudgeBy(page: Page, locator: Locator, horizontal: number, vertical: number) {
  await locator.scrollIntoViewIfNeeded();
  await locator.focus();
  await expect(locator).toHaveAttribute('aria-pressed', 'true');
  const moves: Array<[string, number]> = [
    [horizontal < 0 ? 'Shift+ArrowLeft' : 'Shift+ArrowRight', Math.abs(horizontal)],
    [vertical < 0 ? 'Shift+ArrowUp' : 'Shift+ArrowDown', Math.abs(vertical)],
  ];
  for (const [key, count] of moves) {
    for (let index = 0; index < count; index += 1) {
      const before = await revision(page);
      await page.keyboard.press(key);
      await waitForRevision(page, before);
    }
  }
}

function widgetCount(pdf: PDFDocument) {
  let count = 0;
  for (const page of pdf.getPages()) {
    const annotsRef = page.node.get(PDFName.of('Annots'));
    const annots = annotsRef ? pdf.context.lookup(annotsRef) : null;
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annotation = pdf.context.lookup(annots.get(index));
      if (
        annotation instanceof PDFDict &&
        annotation.get(PDFName.of('Subtype'))?.toString() === '/Widget'
      ) count += 1;
    }
  }
  return count;
}

test.describe('native edit combination regressions', () => {
  test('native text edit + page rotation + metadata survives export, reopen and foreign readers', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('native-rotation-metadata-source.pdf');
    await createCombinationFixture(fixture);
    await resetAndOpen(page, fixture);

    const replacement = 'EDIT ROTATE METADATA REGRESSION';
    await editNativeText(page, 'COMBINATION NATIVE TEXT', replacement);
    const beforeRotation = await revision(page);
    await page.getByRole('button', { name: /^Rotate page right$/ }).click();
    await waitForRevision(page, beforeRotation);

    await switchTab(page, 'metadata');
    await page.getByLabel('Title').fill('Native combination title');
    await page.getByLabel('Author').fill('Combination regression suite');
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'native-edit-rotate-metadata',
    );

    const parsed = await parsePdf(exported.bytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getPage(0).getRotation().angle).toBe(90);
    expect(parsed.getTitle()).toBe('Native combination title');
    expect(parsed.getAuthor()).toBe('Combination regression suite');
    expect(await extractPdfText(exported.bytes)).toContain(replacement);
    expect((await validatePdfWithQpdfWasm(exported.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);

    await closeDrawerIfOpen(page);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await expect(page.locator(`.oo-pdf-textbox[data-source-text*="${replacement}"]`).first())
      .toBeVisible({ timeout: 30_000 });
  });

  test('native Path and Form moves survive flatten and remove AcroForm widgets', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('native-path-form-flatten-source.pdf');
    await createCombinationFixture(fixture);
    await resetAndOpen(page, fixture, true);

    const path = await objectClosestTo(
      page.locator('.oo-pdf-native-object[data-object-type="path"]'),
      { x: 68, y: 180 },
    );
    const form = await largestObject(page.locator('.oo-pdf-native-object[data-object-type="form"]'));
    await expect(path).toBeVisible({ timeout: 30_000 });
    await expect(form).toBeVisible();

    const pathBefore = await cssRect(path);
    await nudgeBy(page, path, 4, 2);
    const pathAfter = await cssRect(path);
    expect(pathAfter.x - pathBefore.x).toBeCloseTo(40, 0);
    expect(pathAfter.y - pathBefore.y).toBeCloseTo(20, 0);

    const formBefore = await cssRect(form);
    await nudgeBy(page, form, -3, 3);
    const formAfter = await cssRect(form);
    expect(formAfter.x - formBefore.x).toBeCloseTo(-30, 0);
    expect(formAfter.y - formBefore.y).toBeCloseTo(30, 0);

    await switchTab(page, 'optimize');
    const flattened = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Flatten', exact: true }).click(),
      'native-path-form-flatten',
    );
    const parsed = await parsePdf(flattened.bytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.catalog.get(PDFName.of('AcroForm'))).toBeUndefined();
    expect(widgetCount(parsed)).toBe(0);
    expect((await validatePdfWithQpdfWasm(flattened.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(flattened.path).length).toBeGreaterThan(0);

    await closeDrawerIfOpen(page);
    await uploadPdf(page, flattened.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    const reopenedPath = await objectClosestTo(
      page.locator('.oo-pdf-native-object[data-object-type="path"]'),
      { x: pathAfter.x, y: pathAfter.y },
    );
    const reopenedForm = await largestObject(page.locator('.oo-pdf-native-object[data-object-type="form"]'));
    await expect(reopenedPath).toBeVisible({ timeout: 30_000 });
    await expect(reopenedForm).toBeVisible();
    const reopenedPathRect = await cssRect(reopenedPath);
    const reopenedFormRect = await cssRect(reopenedForm);
    await testInfo.attach('native-transform-geometry.json', {
      body: JSON.stringify({
        path: { before: pathBefore, liveAfter: pathAfter, reopened: reopenedPathRect },
        form: { before: formBefore, liveAfter: formAfter, reopened: reopenedFormRect },
      }, null, 2),
      contentType: 'application/json',
    });
    expect.soft(Math.abs(reopenedPathRect.x - pathAfter.x)).toBeLessThan(10);
    expect.soft(Math.abs(reopenedPathRect.y - pathAfter.y)).toBeLessThan(10);
    expect.soft(Math.abs(reopenedFormRect.x - formAfter.x)).toBeLessThan(10);
    expect.soft(Math.abs(reopenedFormRect.y - formAfter.y)).toBeLessThan(10);
  });

  test('native text edit survives AES-256 restriction and lossless optimization', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('native-utility-source.pdf');
    await createCombinationFixture(fixture);
    await resetAndOpen(page, fixture);

    const replacement = 'NATIVE UTILITY REGRESSION';
    await editNativeText(page, 'COMBINATION NATIVE TEXT', replacement);
    await switchTab(page, 'security');
    await page.getByLabel('Owner password').fill('combination-owner');
    await page.getByRole('switch', { name: 'Copy text and images' }).uncheck();
    const restricted = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Export protected copy' }).click(),
      'native-edit-restricted',
    );
    const toolkit = await createPdfToolkit();
    const restrictedInfo = await toolkit.getInfo(restricted.bytes, { password: '' });
    expect(restrictedInfo.encrypted).toBe(true);
    expect(restrictedInfo.encryption?.bits).toBe(256);
    expect(restrictedInfo.encryption?.permissions.extract).toBe(false);
    const unlocked = await toolkit.unlock(restricted.bytes, { password: 'combination-owner' });
    expect(await extractPdfText(unlocked)).toContain(replacement);
    expect(validatePdfWithExternalReaders(restricted.path).length).toBeGreaterThan(0);

    await switchTab(page, 'optimize');
    await chooseOptimizationMode(page, 'vector');
    const optimized = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Optimize copy' }).click(),
      'native-edit-lossless-optimized',
    );
    expect(await extractPdfText(optimized.bytes)).toContain(replacement);
    expect((await validatePdfWithQpdfWasm(optimized.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(optimized.path).length).toBeGreaterThan(0);
  });

  test('path point edit + segment split + rotation survives flatten and reopen', async ({ page }) => {
    test.setTimeout(180_000);
    await resetAndOpen(page, fixturePath('true-edit-vector-logo.pdf'), true);
    const candidate = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(candidate).toBeVisible({ timeout: 30_000 });
    const sourceId = await candidate.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    const path = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-source-id=${JSON.stringify(sourceId)}]`,
    );
    await path.focus();
    await page.getByRole('button', { name: 'Edit path points' }).click();
    const editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    const anchor = editor.locator('.oo-pdf-path-point.is-anchor').first();
    await anchor.focus();
    await anchor.press('ArrowRight');
    const beforeSplit = await editor.locator('.oo-pdf-path-point').count();
    await pathBar(page).getByRole('button', { name: 'Split segment' }).click();
    await expect.poll(() => editor.locator('.oo-pdf-path-point').count()).toBeGreaterThan(beforeSplit);
    let before = await revision(page);
    await pathBar(page).getByRole('button', { name: 'Apply path' }).click();
    await waitForRevision(page, before);

    before = await revision(page);
    await page.getByRole('button', { name: /^Rotate page right$/ }).click();
    await waitForRevision(page, before);
    await switchTab(page, 'optimize');
    const flattened = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Flatten', exact: true }).click(),
      'path-points-rotate-flatten',
    );
    const parsed = await parsePdf(flattened.bytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getPage(0).getRotation().angle).toBe(90);
    expect((await validatePdfWithQpdfWasm(flattened.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(flattened.path).length).toBeGreaterThan(0);

    await closeDrawerIfOpen(page);
    await uploadPdf(page, flattened.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]').first())
      .toBeVisible({ timeout: 30_000 });
  });
});
