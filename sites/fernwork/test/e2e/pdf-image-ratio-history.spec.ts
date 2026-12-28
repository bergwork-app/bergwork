import { expect, Locator, Page, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, saveWorkspaceFromSettings } from './util';

const TEXT_A = 'RATIO HISTORY A';
const TEXT_B = 'RATIO HISTORY B';

async function installWorkerRequestAudit(page: Page) {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    (window as any).__ratioHistoryWorkerRequests = [];
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      (window as any).__ratioHistoryWorkerRequests.push({
        type: message?.type || null,
        resourceKind: message?.payload?.kind || null,
        retainAsResource: message?.payload?.retainAsResource === true,
        commandTypes: (message?.payload?.commands || []).map((command: any) => command?.type || null),
      });
      post.call(this, message, transfer);
    };
  });
}

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText(TEXT_A, { x: 72, y: 680, size: 22, font, color: rgb(0.1, 0.1, 0.1) });
  page.drawText(TEXT_B, { x: 72, y: 610, size: 20, font, color: rgb(0.2, 0.1, 0.1) });
  const image = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(image, { x: 320, y: 500, width: 120, height: 80 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

function textObject(page: Page, text: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(text)}]`);
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForRevision(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function nudge(page: Page, object: Locator) {
  const before = await revision(page);
  await object.focus();
  await object.press('ArrowRight');
  await waitForRevision(page, before);
}

async function imageKeepRatio(page: Page) {
  const image = page.locator('.oo-pdf-imagebox').first();
  await expect(image).toBeVisible({ timeout: 30_000 });
  await image.click();
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  const active = inspector.locator('.oo-pdf-layer-item.is-active');
  const sourceId = await image.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  await expect(active).toHaveAttribute('data-layer-key', `image:${sourceId}`);
  const row = active.locator('.oo-pdf-layer-row');
  await expect(row).toBeVisible();
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  await openPropertySection(active, 'Appearance');
  const checkbox = active.getByLabel('Keep proportions', { exact: true });
  await expect(checkbox).toBeVisible();
  return checkbox;
}

async function listedImageKeepRatio(page: Page, layerKey: string) {
  const inspector = page.locator('.oo-pdf-inspector');
  await expect(inspector).toBeVisible();
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.getAttribute('aria-selected') !== 'true') await original.click();
  const item = inspector.locator(`.oo-pdf-layer-item[data-layer-key=${JSON.stringify(layerKey)}]`);
  const row = item.locator('.oo-pdf-layer-row');
  await expect(row).toBeVisible();
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  await openPropertySection(item, 'Appearance');
  const checkbox = item.getByLabel('Keep proportions', { exact: true });
  await expect(checkbox).toBeVisible();
  return checkbox;
}

type DurableHistory = {
  past: number;
  future: number;
  kernelBackedPast: number;
  transitions: Array<boolean | null>;
};

async function liveHistory(page: Page): Promise<DurableHistory> {
  return page.evaluate(() => {
    const host = document.querySelector('#pdf-workbench-root') as any;
    const containerKey = host && Object.keys(host).find(key => key.startsWith('__reactContainer$'));
    const root = containerKey ? host[containerKey] : null;
    const documentId = String((window as any).__fernworkPdfSession?.documentId || '');
    const pending = root ? [root] : [];
    while (pending.length) {
      const fiber: any = pending.pop();
      if (fiber.child) pending.push(fiber.child);
      if (fiber.sibling) pending.push(fiber.sibling);
      for (let hook = fiber.memoizedState; hook && typeof hook === 'object'; hook = hook.next) {
        const value = hook.memoizedState;
        if (!Array.isArray(value)) continue;
        const document = value.find(candidate => (
          candidate?.id === documentId && Array.isArray(candidate.historyPast)
        ));
        if (!document) continue;
        const historyPast = document.historyPast || [];
        return {
          past: historyPast.length,
          future: (document.historyFuture || []).length,
          kernelBackedPast: historyPast.filter((snapshot: any) => (
            snapshot?.__historyTransition?.kernelBacked === true
          )).length,
          transitions: historyPast.map((snapshot: any) => (
            typeof snapshot?.__historyTransition?.kernelBacked === 'boolean'
              ? snapshot.__historyTransition.kernelBacked
              : null
          )),
        };
      }
    }
    throw new Error('Could not locate the active document history in the React state tree.');
  });
}

async function durableHistory(page: Page): Promise<DurableHistory> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const workspace = await new Promise<any>((resolve, reject) => {
        const request = database.transaction('workspaces', 'readonly')
          .objectStore('workspaces').get('default');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const document = workspace?.docs?.find((candidate: any) => candidate.id === workspace.activeDocId)
        || workspace?.docs?.[0];
      const historyPast = document?.historyPast || [];
      return {
        past: historyPast.length,
        future: (document?.historyFuture || []).length,
        kernelBackedPast: historyPast.filter((snapshot: any) => (
          snapshot?.__historyTransition?.kernelBacked === true
        )).length,
        transitions: historyPast.map((snapshot: any) => (
          typeof snapshot?.__historyTransition?.kernelBacked === 'boolean'
            ? snapshot.__historyTransition.kernelBacked
            : null
        )),
      };
    } finally {
      database.close();
    }
  });
}

async function pdfTextMatrix(bytes: Buffer | Uint8Array, text: string): Promise<number[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const content = await (await document.getPage(1)).getTextContent();
    const matches = content.items.filter((item: any) => String(item.str || '') === text);
    expect(matches, `${text} must occur exactly once in exported PDF`).toHaveLength(1);
    return [...matches[0].transform];
  } finally {
    await document.destroy();
  }
}

function expectMatrix(actual: number[], expected: number[], label: string) {
  expect(actual).toHaveLength(6);
  expect(expected).toHaveLength(6);
  for (let index = 0; index < 6; index += 1) {
    expect(actual[index], `${label} matrix[${index}]`).toBeCloseTo(expected[index], 5);
  }
}

async function exportedTextMatrix(page: Page, text: string, name: string) {
  return pdfTextMatrix((await exportPdf(page, name)).bytes, text);
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    name,
  );
}

async function expectNoUnavailableUndo(page: Page) {
  await expect(page.getByText(/Live PDF undo is not available/i)).toHaveCount(0);
}

test('image Keep proportions stays UI-only between an exact native Undo and Redo', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('ratio-history-source.pdf');
  await createFixture(fixture);
  const sourceMatrix = await pdfTextMatrix(readFileSync(fixture), TEXT_A);
  await installWorkerRequestAudit(page);
  await resetAndOpen(page, fixture);

  const text = textObject(page, TEXT_A);
  await expect(text).toBeVisible({ timeout: 30_000 });
  await nudge(page, text);
  const movedMatrix = await exportedTextMatrix(page, TEXT_A, 'ratio-history-moved');
  expect(movedMatrix[4]).toBeCloseTo(sourceMatrix[4] + 1, 5);
  for (let index = 0; index < 6; index += 1) {
    if (index !== 4) expect(movedMatrix[index]).toBeCloseTo(sourceMatrix[index], 5);
  }

  const historyAfterNative = await liveHistory(page);
  const keepRatio = await imageKeepRatio(page);
  await expect(keepRatio).toBeChecked();
  await keepRatio.uncheck();
  await expect(keepRatio).not.toBeChecked();
  await expect.poll(() => liveHistory(page)).toMatchObject({
    past: historyAfterNative.past + 1,
    kernelBackedPast: historyAfterNative.kernelBackedPast,
  });

  const beforeRatioUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(await imageKeepRatio(page)).toBeChecked();
  expect(await revision(page)).toBe(beforeRatioUndo);
  await expectNoUnavailableUndo(page);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-history-after-ratio-undo'),
    movedMatrix,
    'UI-only Undo preserves native text A',
  );

  const beforeNativeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, beforeNativeUndo);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-history-after-native-undo'),
    sourceMatrix,
    'next Undo restores native text A',
  );

  const beforeNativeRedo = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForRevision(page, beforeNativeRedo);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-history-after-native-redo'),
    movedMatrix,
    'native Redo restores text A move',
  );
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(await imageKeepRatio(page)).not.toBeChecked();
  expect(await revision(page)).toBe(beforeNativeRedo + 1);
  await expectNoUnavailableUndo(page);

  const imageSourceId = await page.locator('.oo-pdf-imagebox').first().getAttribute('data-source-id');
  expect(imageSourceId).toBeTruthy();
  const image = page.locator('.oo-pdf-imagebox').first();
  const imageBeforeX = await image.evaluate(node => parseFloat((node as HTMLElement).style.left));
  await page.evaluate(() => { (window as any).__ratioHistoryWorkerRequests = []; });
  await nudge(page, image);
  const imageMovedX = await image.evaluate(node => parseFloat((node as HTMLElement).style.left));
  expect(imageMovedX).toBeCloseTo(imageBeforeX + 1, 4);
  const moveAudit = await page.evaluate(() => ({
    requests: (window as any).__ratioHistoryWorkerRequests,
    lastEffects: ((window as any).__fernworkPdfSession?.transactionLog || []).at(-1)?.effects || [],
  }));
  const applyCommands = moveAudit.requests
    .filter((request: any) => request.type === 'applyTransaction')
    .flatMap((request: any) => request.commandTypes);
  expect(applyCommands).toEqual(['object.transform']);
  // A pure coalesced transform has an exact inverse matrix and therefore does
  // not take or transfer a whole-document snapshot for Undo.
  expect(moveAudit.requests.filter((request: any) => request.type === 'checkpoint' && request.retainAsResource))
    .toHaveLength(0);
  expect(moveAudit.requests.filter((request: any) => request.type === 'putResource')).toEqual([]);
  expect(moveAudit.lastEffects.map((effect: any) => effect.action)).toEqual(['object.transform']);
  await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-imagebox')).toHaveAttribute('data-source-id', imageSourceId!);
  await expect(await listedImageKeepRatio(page, `image:${imageSourceId}`)).not.toBeChecked();
  await expect(page.locator('.oo-pdf-inspector .oo-pdf-layer-item[data-layer-key^="image:"]')).toHaveCount(1);

  const beforeImageUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, beforeImageUndo);
  await expect.poll(() => image.evaluate(node => parseFloat((node as HTMLElement).style.left)))
    .toBeCloseTo(imageBeforeX, 4);
  const beforeImageRedo = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForRevision(page, beforeImageRedo);
  await expect.poll(() => image.evaluate(node => parseFloat((node as HTMLElement).style.left)))
    .toBeCloseTo(imageMovedX, 4);
});

test('image Keep proportions can Undo and Redo before any native transaction', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('ratio-no-native-source.pdf');
  await createFixture(fixture);
  const sourceBytes = readFileSync(fixture);
  await resetAndOpen(page, fixture);

  const keepRatio = await imageKeepRatio(page);
  await keepRatio.uncheck();
  await expect(keepRatio).not.toBeChecked();
  await expect.poll(() => liveHistory(page)).toMatchObject({
    past: 1,
    kernelBackedPast: 0,
  });
  expect(await revision(page)).toBe(0);
  expect((await exportPdf(page, 'ratio-only-export')).bytes.equals(sourceBytes)).toBe(true);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(await imageKeepRatio(page)).toBeChecked();
  expect(await revision(page)).toBe(0);
  await expectNoUnavailableUndo(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(await imageKeepRatio(page)).not.toBeChecked();
  expect(await revision(page)).toBe(0);

  const project = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    'ratio-only-project',
  );
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await reopened.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'ratio-only-project.fwdoc',
      mimeType: 'application/vnd.fernwork.pdf-project+json',
      buffer: project.bytes,
    });
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status', 'open', { timeout: 30_000 },
    );
    await selectAllObjects(reopened);
    await expect(await imageKeepRatio(reopened)).not.toBeChecked();
    expect((await exportPdf(reopened, 'ratio-only-project-pdf')).bytes.equals(sourceBytes)).toBe(true);
  } finally {
    await context.close();
  }
});

test('ratio history survives another object commit and recovery while busy input is gated', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const evidenceDir = testInfo.outputPath('image-inspector');
  mkdirSync(evidenceDir, { recursive: true });
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__holdNextRatioHistoryCommit) {
        (window as any).__holdNextRatioHistoryCommit = false;
        const worker = this;
        (window as any).__releaseRatioHistoryCommit = () => {
          (window as any).__releaseRatioHistoryCommit = null;
          post.call(worker, message, transfer);
        };
        return;
      }
      post.call(this, message, transfer);
    };
  });
  const fixture = testInfo.outputPath('ratio-recovery-source.pdf');
  await createFixture(fixture);
  const sourceA = await pdfTextMatrix(readFileSync(fixture), TEXT_A);
  const sourceB = await pdfTextMatrix(readFileSync(fixture), TEXT_B);
  await resetAndOpen(page, fixture);

  await nudge(page, textObject(page, TEXT_A));
  const movedA = await exportedTextMatrix(page, TEXT_A, 'ratio-recovery-a-moved');
  const keepRatio = await imageKeepRatio(page);
  const imageLayerKey = await keepRatio.locator(
    'xpath=ancestor::div[contains(@class, "oo-pdf-layer-item")]',
  ).getAttribute('data-layer-key');
  expect(imageLayerKey).toBeTruthy();
  await page.locator('.oo-pdf-inspector').screenshot({
    path: join(evidenceDir, 'normal.png'),
  });
  await keepRatio.uncheck();
  await expect(keepRatio).not.toBeChecked();

  const beforeB = await revision(page);
  await textObject(page, TEXT_B).focus();
  await page.evaluate(() => { (window as any).__holdNextRatioHistoryCommit = true; });
  await textObject(page, TEXT_B).press('ArrowRight');
  await expect(page.locator('.oo-pdf-shell')).toHaveClass(/is-live-committing/);
  const busyKeepRatio = await listedImageKeepRatio(page, imageLayerKey!);
  await expect(busyKeepRatio).toBeDisabled();
  await page.locator('.oo-pdf-inspector').screenshot({
    path: join(evidenceDir, 'held-disabled.png'),
  });
  await page.evaluate(() => (window as any).__releaseRatioHistoryCommit());
  await waitForRevision(page, beforeB);
  const movedB = await exportedTextMatrix(page, TEXT_B, 'ratio-recovery-b-moved');

  await expect.poll(() => durableHistory(page), { timeout: 10_000 }).toMatchObject({
    past: 3,
    kernelBackedPast: 2,
    transitions: [true, false, true],
  });
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const recoveredRatio = await imageKeepRatio(page);
  await expect(recoveredRatio).not.toBeChecked();

  let beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, beforeUndo);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_B, 'ratio-recovery-undo-b'),
    sourceB,
    'Undo after recovery restores text B',
  );
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-recovery-a-still-moved'),
    movedA,
    'Undo of text B retains text A',
  );
  await expect(await imageKeepRatio(page)).not.toBeChecked();

  beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(await imageKeepRatio(page)).toBeChecked();
  expect(await revision(page)).toBe(beforeUndo);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-recovery-ratio-undo'),
    movedA,
    'recovered UI-only Undo retains text A',
  );

  beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, beforeUndo);
  expectMatrix(
    await exportedTextMatrix(page, TEXT_A, 'ratio-recovery-undo-a'),
    sourceA,
    'final Undo restores text A',
  );
  expect(movedB[4]).toBeCloseTo(sourceB[4] + 1, 5);
});
