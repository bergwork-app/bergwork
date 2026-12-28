import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectAllObjects } from './util';

const OBJECT_COUNT = 50_050;
const TARGET_INDEX = 1_200;

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function createHighObjectFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 420]);
  const operators: string[] = [];
  for (let index = 0; index < OBJECT_COUNT; index += 1) {
    if (index === TARGET_INDEX) {
      // The second inspection batch contains one isolated, comfortably sized
      // target. Every other path stays on the right half of the page so a real
      // pointer gesture cannot accidentally resolve a densely overlapping peer.
      operators.push('q 0.88 0.16 0.12 rg 55 70 48 28 re f Q');
      continue;
    }
    const x = 300 + (index % 280);
    const y = 10 + (Math.floor(index / 280) % 390);
    operators.push(`q 0.12 0.28 0.46 rg ${x} ${y} .2 .2 re f Q`);
  }
  page.node.addContentStream(document.context.register(
    document.context.flateStream(operators.join('\n')),
  ));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function pathOperatorCount(bytes: Buffer | Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const operators = await (await document.getPage(1)).getOperatorList();
    return operators.fnArray.filter((operation: number) => operation === pdfjs.OPS.constructPath).length;
  } finally {
    await document.destroy();
  }
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
}

async function dragBy(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + dx, box!.y + box!.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  return box!;
}

test('pages beyond the inspection ceiling remain complete while later objects load, edit and undo', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const source = testInfo.outputPath('progressive-high-object-source.pdf');
  await createHighObjectFixture(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', {
    timeout: 60_000,
  });
  await selectAllObjects(page);

  const surface = page.locator('.oo-pdf-page-surface').first();
  // Since PDF-F22 (2026-11-05, design review of wave 2a) the notice sits in the job dock under the top bar, a fixed layer
  // outside the page: it neither covers the page's objects nor moves the page.
  const notice = page.locator('.oo-pdf-job-dock .oo-pdf-progressive-inspection');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(/1(?:,|\.)000 of 50(?:,|\.)050 page objects/u);
  await expect(notice).toContainText('The complete page remains visible and exports unchanged.');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await notice.evaluate(node => getComputedStyle(node.closest('.oo-pdf-job-dock')!).position)).toBe('fixed');
  const surfaceBeforeLoading = await surface.boundingBox();
  expect(surfaceBeforeLoading).toBeTruthy();
  await notice.screenshot({ path: testInfo.outputPath('progressive-object-notice-dark.png') });

  const target = surface.locator(
    `.oo-pdf-native-object[data-object-type="path"][data-object-index="${TARGET_INDEX}"]`,
  );
  await expect(target).toHaveCount(0);

  const untouched = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'progressive-high-object-untouched',
  );
  expect(await pathOperatorCount(untouched.bytes)).toBe(OBJECT_COUNT);

  await notice.getByRole('button', { name: 'Load more editable objects' }).click();
  await expect(notice).toContainText(/2(?:,|\.)000 of 50(?:,|\.)050 page objects/u, { timeout: 30_000 });
  await expect(target).toHaveCount(1);
  const surfaceAfterLoading = await surface.boundingBox();
  expect(surfaceAfterLoading).toEqual(surfaceBeforeLoading);

  await target.focus();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  const originalBox = await dragBy(page, target, 32, 18);
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  const movedBox = await target.boundingBox();
  expect(movedBox).toBeTruthy();
  expect(movedBox!.x - originalBox.x).toBeCloseTo(32, 0);
  expect(movedBox!.y - originalBox.y).toBeCloseTo(18, 0);
  await expect(notice).toContainText(/2(?:,|\.)000 of 50(?:,|\.)050 page objects/u);

  const moved = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'progressive-high-object-moved',
  );
  expect(await pathOperatorCount(moved.bytes)).toBe(OBJECT_COUNT);

  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeUndo + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(target).toHaveCount(1);
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => {
    const undoneBox = await target.boundingBox();
    return undoneBox ? { x: undoneBox.x, y: undoneBox.y } : null;
  }, { timeout: 30_000 }).toEqual({ x: originalBox.x, y: originalBox.y });

  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'progressive-high-object-undone',
  );
  expect(await pathOperatorCount(undone.bytes)).toBe(OBJECT_COUNT);
});
