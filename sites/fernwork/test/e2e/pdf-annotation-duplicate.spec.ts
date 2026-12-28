import { expect, Page, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { openPdfTools, uploadPdf, openLayers, selectAllObjects, clickDocTab, layerMenuItem } from './util';

async function createSquareAnnotationFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 420]);
  const appearance = document.context.flateStream(
    'q 0.08 0.42 0.88 rg 0 0 180 140 re f Q',
    {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 180, 140],
      Resources: {},
    },
  );
  const appearanceRef = document.context.register(appearance);
  const annotationRef = document.context.register(document.context.obj({
    Type: 'Annot',
    Subtype: 'Square',
    NM: 'duplicate-square',
    Rect: [100, 150, 280, 290],
    C: [0.08, 0.42, 0.88],
    IC: [0.08, 0.42, 0.88],
    F: 4,
    AP: { N: appearanceRef },
  }));
  page.node.set(PDFName.of('Annots'), document.context.obj([annotationRef]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function transactionCount(page: Page) {
  return page.evaluate(() => ((window as any).__fernworkPdfSession?.transactionLog || []).length);
}

async function oneCommit(page: Page, action: () => Promise<unknown>) {
  const beforeRevision = await revision(page);
  const beforeTransactions = await transactionCount(page);
  await action();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect.poll(() => transactionCount(page), { timeout: 30_000 }).toBe(beforeTransactions + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

async function openSquareLayer(page: Page) {
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Rect');
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'Rect' }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  return row.locator('xpath=..');
}

async function exportTo(page: Page, destination: string) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(destination);
  return destination;
}

type AnnotationDescriptor = { ref: string; subtype: string; rect: number[] };

async function annotationDescriptors(path: string): Promise<AnnotationDescriptor[]> {
  const document = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  const annotsValue = document.getPage(0).node.get(PDFName.of('Annots'));
  const annots = annotsValue ? document.context.lookup(annotsValue) : null;
  expect(annots).toBeInstanceOf(PDFArray);
  return (annots as PDFArray).asArray().map(ref => {
    const annotation = document.context.lookup(ref);
    expect(annotation).toBeInstanceOf(PDFDict);
    const rect = (annotation as PDFDict).lookup(PDFName.of('Rect'));
    expect(rect).toBeInstanceOf(PDFArray);
    return {
      ref: ref.toString(),
      subtype: (annotation as PDFDict).get(PDFName.of('Subtype'))?.toString() || '',
      rect: (rect as PDFArray).asArray().map(value => (value as PDFNumber).asNumber()),
    };
  });
}

function renderedPixels(path: string) {
  return execFileSync('mutool', ['draw', '-q', '-r', '96', '-F', 'pam', '-o', '-', path, '1'], {
    maxBuffer: 12 * 1024 * 1024,
  });
}

function renderHash(path: string) {
  return createHash('sha256').update(renderedPixels(path)).digest('hex');
}

function expectDuplicatedGeometry(descriptors: AnnotationDescriptor[]) {
  expect(descriptors).toHaveLength(2);
  expect(new Set(descriptors.map(item => item.ref)).size).toBe(2);
  expect(descriptors.map(item => item.subtype)).toEqual(['/Square', '/Square']);
  expect(descriptors.map(item => item.rect)).toContainEqual([100, 150, 280, 290]);
  expect(descriptors.map(item => item.rect)).toContainEqual([116, 134, 296, 274]);
}

test.describe('native annotation duplication', () => {
  test.afterEach(async ({ page }, info) => {
    if (info.status === info.expectedStatus) return;
    console.log('ANNOTATION_DUPLICATE_FAILURE', await page.evaluate(() => ({
      session: (window as any).__fernworkPdfSession,
      error: (window as any).__fernworkLastLivePdfError,
      transitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
      transaction: (window as any).__fernworkLastLivePdfTransaction,
      toasts: [...document.querySelectorAll('.toast')].map(node => node.textContent),
    })));
    console.log('ANNOTATION_DUPLICATE_DURABLE_HISTORY', await page.evaluate(async () => {
      const read = (name: string, store: string) => new Promise<any[]>(resolve => {
        const request = indexedDB.open(name);
        request.onerror = () => resolve([]);
        request.onsuccess = () => {
          const db = request.result;
          const rows = db.transaction(store, 'readonly').objectStore(store).getAll();
          rows.onsuccess = () => { db.close(); resolve(rows.result); };
          rows.onerror = () => { db.close(); resolve([]); };
        };
      });
      const workspace = (await read('oo-pdf-workbench', 'workspaces'))[0];
      const doc = workspace?.docs?.find((doc: any) => doc.id === workspace.activeDocId);
      return { past: doc?.historyPast?.map((entry: any) => entry.__historyTransition),
        future: doc?.historyFuture?.map((entry: any) => entry.__historyTransition),
        journal: (await read('oo-pdf-engine-journal', 'sessions')).flatMap((row: any) => row.entries?.map((entry: any) => ({
          status: entry.status, label: entry.label, revision: entry.committedRevision, rejection: entry.rejection,
          commands: entry.commands, uiTransition: entry.uiTransition,
        })) || []) };
    }));
  });
  test('Duplicate writes a distinct annotation and one Undo/Redo survives export and reopen', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('annotation-source.pdf');
    await createSquareAnnotationFixture(source);
    await resetAndOpen(page, source);

    const layer = await openSquareLayer(page);
    const duplicate = await layerMenuItem(layer, 'Duplicate');
    await expect(duplicate).toBeEnabled();
    await oneCommit(page, () => duplicate.click());

    const duplicated = await exportTo(page, testInfo.outputPath('annotation-duplicated.pdf'));
    expectDuplicatedGeometry(await annotationDescriptors(duplicated));
    expect(renderHash(duplicated)).not.toBe(renderHash(source));

    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const undone = await exportTo(page, testInfo.outputPath('annotation-undone.pdf'));
    expect(await annotationDescriptors(undone)).toHaveLength(1);
    expect(renderHash(undone)).toBe(renderHash(source));

    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    const redone = await exportTo(page, testInfo.outputPath('annotation-redone.pdf'));
    expectDuplicatedGeometry(await annotationDescriptors(redone));
    expect(renderHash(redone)).toBe(renderHash(duplicated));

    await uploadPdf(page, redone);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const reopened = await exportTo(page, testInfo.outputPath('annotation-reopened.pdf'));
    expectDuplicatedGeometry(await annotationDescriptors(reopened));
    expect(renderHash(reopened)).toBe(renderHash(duplicated));
  });

  test('Ctrl+C and Ctrl+V use the same kernel-backed annotation duplicate path', async ({ page }, testInfo) => {
    const source = testInfo.outputPath('annotation-clipboard-source.pdf');
    await createSquareAnnotationFixture(source);
    await resetAndOpen(page, source);
    const layer = await openSquareLayer(page);
    await layer.locator('.oo-pdf-layer-row').click();

    await page.keyboard.press('Control+c');
    await oneCommit(page, () => page.keyboard.press('Control+v'));
    const pasted = await exportTo(page, testInfo.outputPath('annotation-pasted.pdf'));
    expectDuplicatedGeometry(await annotationDescriptors(pasted));
  });
});
