import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, selectAllObjects,
  uploadPdf } from './util';

// A page-changing MOVE cannot use the same-page coalesced transform queue.
// These tests exercise its direct native command through real pointer input.
const artifactRoot = path.resolve('test/artifacts/drag-queued-direct-placement');
const pageSize = { width: 460, height: 330 };
const textSelector = '.oo-pdf-textbox[data-source-text*="MOVE TEXT"]';
let crossPagePdf = '';
let singlePagePdf = '';

test.beforeAll(async ({}, info) => {
  const artifacts = path.join(artifactRoot, `worker-${info.workerIndex}`);
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath,
    ['test/helpers/create-drag-composition-fixture.mjs', artifacts, 'text-over-raster']);
  const metadata = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
  singlePagePdf = metadata.cases['text-over-raster'].references.p0;
  const document = await PDFDocument.load(readFileSync(singlePagePdf));
  document.addPage([pageSize.width, pageSize.height]);
  crossPagePdf = path.join(artifacts, 'queued-text-cross-page.pdf');
  writeFileSync(crossPagePdf, await document.save({ useObjectStreams: false }));
});

async function openCase(page: Page, filename: string) {
  await page.setViewportSize({ width: 1440, height: 1600 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, filename);
  await expect(page.locator('.oo-pdf-viewport'))
    .toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const first = page.locator('.oo-pdf-page-surface').first();
  await expect(first.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  const text = first.locator(textSelector).first();
  await expect(text).toBeVisible();
  await text.click();
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  // Selection can cycle overlapping objects for 450 ms after a tap.
  await page.waitForTimeout(500);
  return { first, text };
}

async function installCommitGate(page: Page) {
  await page.evaluate(() => {
    const state = { commits: [] as Array<{ resolve: () => void;
      reject: (error: Error) => void }>, dependentCancels: 0 };
    window.addEventListener('oo-pdf-cancel-dependent-drag', () => {
      state.dependentCancels += 1;
    });
    (window as any).__queuedPlacementGate = state;
    (window as any).__fernworkPdfDragCommitGate = () =>
      new Promise<void>((resolve, reject) => state.commits.push({ resolve, reject }));
  });
}

const gateCount = (page: Page) => page.evaluate(() =>
  (window as any).__queuedPlacementGate?.commits.length || 0);
const revision = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision || 0));

async function releaseCommit(page: Page, index: number, reject = false) {
  await page.evaluate(async ({ index, reject }) => {
    const gate = (window as any).__queuedPlacementGate.commits[index];
    if (!gate) throw new Error(`Missing native commit gate ${index}`);
    if (!reject) { gate.resolve(); return; }
    const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
    const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
    const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
      import(orchestratorUrl), import(protocolUrl),
    ]);
    gate.reject(new PdfEngineError(EngineErrorCode.REVISION_CONFLICT,
      'queued placement predecessor rejected by test'));
  }, { index, reject });
}

async function dragSamePage(page: Page, text: Locator, surface: Locator,
  deltaPdfX: number, release = true) {
  const box = await text.boundingBox();
  const pageBox = await surface.boundingBox();
  expect(box && pageBox).toBeTruthy();
  const scale = pageBox!.width / pageSize.width;
  const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaPdfX * scale, y, { steps: 8 });
  if (release) await page.mouse.up();
}

async function dragToSecondPage(page: Page, text: Locator, first: Locator,
  second: Locator, targetPdfX: number) {
  const box = await text.boundingBox();
  const source = await first.boundingBox();
  const target = await second.boundingBox();
  expect(box && source && target).toBeTruthy();
  const scale = target!.width / pageSize.width;
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  const end = { x: target!.x + targetPdfX * scale + box!.width / 2,
    y: target!.y + (start.y - source!.y) };
  const viewport = await page.locator('.oo-pdf-viewport').boundingBox();
  expect(viewport).toBeTruthy();
  expect(end.y).toBeGreaterThan(viewport!.y + 10);
  expect(end.y).toBeLessThan(viewport!.y + viewport!.height - 10);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await page.mouse.up();
}

async function pdfTextXByPage(bytes: Buffer) {
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const positions: number[][] = [];
    for (let index = 1; index <= document.numPages; index += 1) {
      const content = await (await document.getPage(index)).getTextContent();
      positions.push((content.items as any[])
        .filter(item => String(item.str || '').includes('MOVE TEXT'))
        .map(item => Number(item.transform[4])));
    }
    return positions;
  } finally { await document.destroy(); }
}

test('queued same-object text crossing pages lands at the actual pointer position',
  async ({ page }, info) => {
    test.setTimeout(120_000);
    const { first, text } = await openCase(page, crossPagePdf);
    const second = page.locator('.oo-pdf-page-surface').nth(1);
    await expect(second.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await installCommitGate(page);
    await dragSamePage(page, text, first, 80);
    await expect.poll(() => gateCount(page)).toBe(1);
    const optimistic = await text.boundingBox();
    const firstBox = await first.boundingBox();
    expect(optimistic && firstBox).toBeTruthy();
    expect((optimistic!.x - firstBox!.x) / (firstBox!.width / pageSize.width))
      .toBeGreaterThan(130);

    // The page change forces the direct MOVE route while the first native
    // same-object commit is still awaiting its acknowledgement.
    await dragToSecondPage(page, text, first, second, 185);
    await releaseCommit(page, 0);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page)).toBe(2);
    await releaseCommit(page, 1);
    await expect.poll(() => revision(page)).toBe(2);
    await expect(first).toHaveAttribute('data-shown-revision', '2', { timeout: 30_000 });
    await expect(second).toHaveAttribute('data-shown-revision', '2', { timeout: 30_000 });
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `queued-text-cross-${info.workerIndex}`);
    const positions = await pdfTextXByPage(exported.bytes);
    writeFileSync(info.outputPath('queued-text-cross-page-positions.json'),
      JSON.stringify({ positions, targetX: 185 }, null, 2));
    expect(positions).toHaveLength(2);
    expect(positions[0]).toHaveLength(0);
    expect(positions[1]).toHaveLength(1);
    expect(positions[1][0]).toBeCloseTo(185, 0);
  });

test('a predecessor rejection cancels its still-active dependent drag before release',
  async ({ page }, info) => {
    test.setTimeout(120_000);
    const { first, text } = await openCase(page, singlePagePdf);
    await installCommitGate(page);
    await dragSamePage(page, text, first, 80);
    await expect.poll(() => gateCount(page)).toBe(1);
    await dragSamePage(page, text, first, 60, false);
    await releaseCommit(page, 0, true);
    await expect.poll(() => page.evaluate(() =>
      (window as any).__queuedPlacementGate.dependentCancels)).toBeGreaterThan(0);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      return (runtime?.pendingCommits?.size || 0) +
        (runtime?.pendingObjectEdits?.size || 0);
    })).toBe(0);
    // The transform queue has a 75 ms idle flush. Pass that bounded window
    // before asserting that pointerup did not enqueue a canceled C.
    await page.waitForTimeout(160);
    expect(await gateCount(page)).toBe(1);
    expect(await revision(page)).toBe(0);
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `rejected-dependent-text-${info.workerIndex}`);
    const positions = await pdfTextXByPage(exported.bytes);
    writeFileSync(info.outputPath('rejected-dependent-text-positions.json'),
      JSON.stringify({ positions, dependentCancels: await page.evaluate(() =>
        (window as any).__queuedPlacementGate.dependentCancels) }, null, 2));
    expect(positions).toHaveLength(1);
    expect(positions[0]).toHaveLength(1);
    expect(positions[0][0]).toBeCloseTo(65, 0);
  });
