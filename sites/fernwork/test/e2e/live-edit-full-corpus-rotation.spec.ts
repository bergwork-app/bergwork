import { privateAlias } from '../support/private-docs.mjs';
import { test, expect, Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ARTIFACTS, clickAndDownload, openPdfTools, uploadPdf, selectAllObjects, selectableTypeState, clickDocTab, openPagesPanel } from './util';

const PDF_DIR = join(process.cwd(), 'test', 'pdfs');
const OUT_DIR = join(ARTIFACTS, 'live-edit-full-corpus-rotation');
const CORPUS = (existsSync(PDF_DIR) ? readdirSync(PDF_DIR) : [])
  .filter(name => /\.pdf$/i.test(name))
  .sort((left, right) => left.localeCompare(right, 'de'));

async function resetAndOpen(page: Page, fileName: string) {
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
  await uploadPdf(page, join(PDF_DIR, fileName));
  await selectAllObjects(page);
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 45_000 },
  ).toBe('open');
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.length || 0),
    { timeout: 45_000 },
  ).toBeGreaterThan(0);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12_000 });
}

async function nativePageRotations(path: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(readFileSync(path)),
    useWorker: false,
    isEvalSupported: false,
  }).promise;
  try {
    const rotations: number[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      rotations.push(Number((await document.getPage(pageNumber)).rotate || 0));
    }
    return rotations;
  } finally {
    await document.destroy();
  }
}

async function rotateAllRight(page: Page, expectedRotations: number[]) {
  const previousTransactionId = await page.evaluate(() => (
    (window as any).__fernworkLastPdfRotationNormalize?.transactionId || ''
  ));
  await page.getByRole('button', { name: /^Rotate all right$/ }).click();
  try {
    await expect.poll(async () => page.evaluate(({ previousTransactionId, expectedRotations }) => {
    const rotation = (window as any).__fernworkLastPdfRotationNormalize;
    if (!rotation?.transactionId || rotation.transactionId === previousTransactionId) return false;
    return rotation.normalEditPath === 'semantic-kernel-session' &&
      Number(rotation.committedRevision || 0) > 0 &&
      Array.isArray(rotation.pages) &&
      rotation.pages.length === expectedRotations.length &&
      rotation.pages.every((item: any, index: number) => (
        Number(item.rotation || 0) === expectedRotations[index]
      ));
    }, { previousTransactionId, expectedRotations }), { timeout: 45_000 }).toBe(true);
  } catch (error) {
    console.log('[corpus-rotation-failure]', JSON.stringify(await page.evaluate(() => {
      const state = window as any;
      const rotation = state.__fernworkLastPdfRotationNormalize;
      return {
        rotation: rotation ? { ...rotation, pages: undefined, pageCount: rotation.pages?.length,
          firstPages: rotation.pages?.slice(0, 3), lastPages: rotation.pages?.slice(-3) } : null,
        session: { status: state.__fernworkPdfSession?.status, revision: state.__fernworkPdfSession?.revision,
          error: state.__fernworkPdfSession?.error },
        transitionError: state.__fernworkLastLivePdfUiTransitionError,
        recovery: state.__fernworkPdfRecovery,
        shell: [...(document.querySelector('.oo-pdf-shell')?.attributes || [])]
          .filter(attribute => attribute.name.startsWith('data-')).map(attribute => [attribute.name, attribute.value]),
        notices: [...document.querySelectorAll('.toast')].map(node => node.textContent),
      };
    })));
    throw error;
  }
  await expect(page.getByRole('status').filter({ hasText: /Rotating page|Applying .*change/ })).toHaveCount(0, {
    timeout: 45_000,
  });
  await expect.poll(() => page.evaluate(() => {
    const session = (window as any).__fernworkPdfSession;
    const shell = document.querySelector('.oo-pdf-shell');
    return session?.status === 'open' &&
      shell?.getAttribute('data-page-structure-busy') === 'false' &&
      shell?.getAttribute('data-live-commit-count') === '0' &&
      !(window as any).__fernworkLastLivePdfUiTransitionError &&
      !(window as any).__fernworkPdfRecovery?.editingBlocked;
  }), { timeout: 45_000 }).toBe(true);
  const rotation = await page.evaluate(() => (window as any).__fernworkLastPdfRotationNormalize);
  expect(rotation?.normalEditPath).toBe('semantic-kernel-session');
  expect(Number(rotation?.committedRevision || 0)).toBeGreaterThan(0);
  expect(rotation?.pages).toHaveLength(expectedRotations.length);
  expect(rotation.pages.map((item: any) => Number(item.rotation || 0))).toEqual(expectedRotations);
  return rotation;
}

async function renderedPageHealth(page: Page) {
  return page.locator('.oo-pdf-sheet').first().evaluate((sheet: HTMLElement) => {
    const surface = sheet.querySelector<HTMLElement>('.oo-pdf-page-surface');
    const canvas = sheet.querySelector<HTMLCanvasElement>('canvas[data-render-engine="pdfium-session"]') ||
      sheet.querySelector<HTMLCanvasElement>('canvas');
    if (!surface || !canvas) return null;
    const surfaceRect = surface.getBoundingClientRect();
    const context = canvas.getContext('2d');
    let checksum = 0;
    let sampled = 0;
    if (context && canvas.width > 0 && canvas.height > 0) {
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const stride = Math.max(4, Math.floor(pixels.length / 1024 / 4) * 4);
      for (let offset = 0; offset < pixels.length; offset += stride) {
        checksum = (checksum + pixels[offset] * 3 + pixels[offset + 1] * 5 + pixels[offset + 2] * 7 + pixels[offset + 3]) % 2147483647;
        sampled += 1;
      }
    }
    const editable = [...sheet.querySelectorAll<HTMLElement>(
      '.oo-pdf-textbox, .oo-pdf-imagebox, .oo-pdf-native-object, .oo-pdf-object',
    )].filter(node => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });
    const overflowNodes = editable.filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.right < surfaceRect.left - 3 ||
        rect.left > surfaceRect.right + 3 ||
        rect.bottom < surfaceRect.top - 3 ||
        rect.top > surfaceRect.bottom + 3;
    });
    return {
      cssWidth: surfaceRect.width,
      cssHeight: surfaceRect.height,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      checksum,
      sampled,
      editableCount: editable.length,
      overflow: overflowNodes.length,
      overflowDetails: overflowNodes.map(node => {
        const rect = node.getBoundingClientRect();
        return {
          className: node.className,
          sourceId: node.dataset.sourceId || '',
          objectType: node.dataset.objectType || '',
          x: rect.x - surfaceRect.x,
          y: rect.y - surfaceRect.y,
          width: rect.width,
          height: rect.height,
        };
      }),
    };
  });
}

test.describe.serial('full local PDF corpus rotation audit', () => {
  test.beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

  test.beforeEach(async ({ page }) => {
    // Observe the actual transport without delaying or replacing any request.
    // Preserve phase timings even when immediate history/export fails.
    await page.addInitScript(() => {
      const audit = { phase: 'open', requests: [] as any[], stages: [] as any[] };
      (window as any).__corpusWorkerTiming = audit;
      const NativeWorker = window.Worker;
      (window as any).Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (!String(url).includes('pdfium-worker')) return;
          const pending = new Map<string, any>();
          const send = this.postMessage.bind(this) as (...args: any[]) => void;
          this.postMessage = (...args: any[]) => {
            const request = args[0];
            if (typeof request?.requestId === 'string') pending.set(request.requestId, {
              type: request.type, phase: audit.phase, startMs: performance.now(),
            });
            return send(...args);
          };
          this.addEventListener('message', event => {
            const request = pending.get(event.data?.requestId);
            if (!request) return;
            pending.delete(event.data.requestId);
            audit.requests.push({ ...request, durationMs: performance.now() - request.startMs,
              success: event.data.success, revision: event.data.revision });
          });
        }
      };
    });
  });

  test.afterEach(async ({ page }, info) => {
    const audit = await page.evaluate(() => (window as any).__corpusWorkerTiming).catch(() => null);
    if (audit) {
      const path = info.outputPath('corpus-worker-timings.json');
      writeFileSync(path, JSON.stringify(audit, null, 2));
      await info.attach('corpus-worker-timings', { contentType: 'application/json', path });
    }
  });

  for (const [index, fileName] of CORPUS.entries()) {
    const alias = privateAlias(fileName, index);
    test(`keeps every page editable through every page rotation: ${alias}`, async ({ page }) => {
      test.setTimeout(240_000);
      await resetAndOpen(page, fileName);
      const safeName = alias.replaceAll(' ', '-');
      const initialRotations = await nativePageRotations(join(PDF_DIR, fileName));
      const summary = await page.evaluate(() => (window as any).__fernworkPdfInspectionSummary);
      expect(summary.pages.length).toBeGreaterThan(0);
      expect(summary.totalPageCount).toBe(initialRotations.length);
      expect(summary.pages.every((item: any) => item.objectCount >= 0)).toBe(true);

      const filterBar = page.locator('.oo-pdf-object-filter-bar');
      await expect(await selectableTypeState(filterBar, 'Paths')).toBe(true);
      await expect(await selectableTypeState(filterBar, 'Markup')).toBe(true);

      // Open the Pages drawer; its page actions (Rotate all right) sit below
      // the thumbnails.
      await openPagesPanel(page);
      const rotateAllButton = page.getByRole('button', { name: /^Rotate all right$/ });
      await rotateAllButton.scrollIntoViewIfNeeded();
      await expect(rotateAllButton).toBeInViewport();
      await page.locator('.oo-pdf-sheet').first().scrollIntoViewIfNeeded();
      const initialHealth = await renderedPageHealth(page);
      expect(initialHealth?.overflow).toBe(0);
      await page.locator('.oo-pdf-sheet').first().screenshot({
        path: join(OUT_DIR, `${safeName}-rotation-0.png`),
      });
      const rotations = [{ quarterTurn: 0, expectedRotations: initialRotations, health: initialHealth }];
      for (let quarterTurn = 1; quarterTurn <= 3; quarterTurn += 1) {
        const expectedRotations = initialRotations.map(rotation => (
          (rotation + quarterTurn * 90) % 360
        ));
        const result = await rotateAllRight(page, expectedRotations);
        expect(result.pages.map((item: any) => Number(item.rotation || 0))).toEqual(expectedRotations);
        await page.locator('.oo-pdf-sheet').first().scrollIntoViewIfNeeded();
        await expect(page.locator('.oo-pdf-sheet').first().locator('canvas:visible').first()).toBeVisible({ timeout: 45_000 });
        // The text layer follows the rotated raster once the page is re-inspected.
        await expect.poll(async () => (await renderedPageHealth(page))?.overflow ?? -1, { timeout: 15_000 }).toBe(0);
        const health = await renderedPageHealth(page);
        expect(health).toBeTruthy();
        expect(health!.cssWidth).toBeGreaterThan(40);
        expect(health!.cssHeight).toBeGreaterThan(40);
        expect(health!.canvasWidth).toBeGreaterThan(40);
        expect(health!.canvasHeight).toBeGreaterThan(40);
        expect(health!.sampled).toBeGreaterThan(0);
        if (health!.overflow) console.log('[corpus-overflow]', alias, quarterTurn, health!.overflowDetails);
        expect(health!.overflow).toBe(0);
        rotations.push({ quarterTurn, expectedRotations, health });
        await page.locator('.oo-pdf-sheet').first().screenshot({
          path: join(OUT_DIR, `${safeName}-rotation-${quarterTurn * 90}.png`),
        });
      }

      // Export a non-zero rotation and reopen it. This catches UI-only page
      // transforms that never reached the native page dictionary.
      const expectedExportRotations = initialRotations.map(rotation => (
        (rotation + 270) % 360
      ));
      console.log(`[corpus-stage] ${alias}: rotations complete`);
      const drawer = page.locator('.oo-pdf-drawer');
      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(drawer).not.toHaveClass(/is-open/);
      console.log(`[corpus-stage] ${alias}: drawer closed`);
      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `full-corpus-rotation-${safeName}`,
      );
      console.log(`[corpus-stage] ${alias}: exported`);
      expect(await nativePageRotations(exported.path)).toEqual(expectedExportRotations);

      // One user Undo must reverse the entire last all-pages transaction,
      // including documents larger than the generic 256-command budget.
      await page.evaluate(() => {
        const audit = (window as any).__corpusWorkerTiming;
        audit.phase = 'undo';
        audit.stages.push({ phase: 'undo-start', timeMs: performance.now() });
      });
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      const undone = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `full-corpus-rotation-undo-${safeName}`,
      );
      expect(await nativePageRotations(undone.path)).toEqual(initialRotations.map(rotation => (
        (rotation + 180) % 360
      )));
      await page.evaluate(() => {
        const audit = (window as any).__corpusWorkerTiming;
        audit.stages.push({ phase: 'undo-export-complete', timeMs: performance.now() });
        audit.phase = 'redo';
        audit.stages.push({ phase: 'redo-start', timeMs: performance.now() });
      });
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      const redone = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `full-corpus-rotation-redo-${safeName}`,
      );
      expect(await nativePageRotations(redone.path)).toEqual(expectedExportRotations);
      await page.evaluate(() => {
        const audit = (window as any).__corpusWorkerTiming;
        audit.stages.push({ phase: 'redo-export-complete', timeMs: performance.now() });
        audit.phase = 'reopen';
      });
      await uploadPdf(page, exported.path);
      console.log(`[corpus-stage] ${alias}: uploaded export`);
      await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
      await expect.poll(
        () => page.evaluate((previousDocumentId) => {
          const current = (window as any).__fernworkPdfInspectionSummary;
          return current?.documentId && current.documentId !== previousDocumentId
            ? current.totalPageCount || 0
            : 0;
        }, summary.documentId),
        { timeout: 45_000 },
      ).toBe(initialRotations.length);
      const reopened = await page.evaluate(() => (window as any).__fernworkPdfInspectionSummary);
      for (const inspectedPage of reopened.pages) {
        expect(Number(inspectedPage.rotation || 0)).toBe(expectedExportRotations[inspectedPage.pageIndex]);
      }
      const reopenedHealth = await renderedPageHealth(page);
      expect(reopenedHealth?.overflow).toBe(0);
      await page.locator('.oo-pdf-sheet').first().screenshot({
        path: join(OUT_DIR, `${safeName}-rotation-reopened.png`),
      });

      writeFileSync(join(OUT_DIR, `${safeName}-audit.json`), JSON.stringify({
        fileName: alias,
        inventory: summary,
        rotations,
        exportRotation: expectedExportRotations,
        reopened,
        reopenedHealth,
      }, null, 2));
    });
  }
});
