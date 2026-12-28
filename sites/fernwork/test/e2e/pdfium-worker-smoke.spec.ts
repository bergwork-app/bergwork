import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { degrees, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, extractPdfText, fixturePath, openPdfTools, REPO_ROOT, uploadPdf, clickZoom, selectAllObjects, selectPdfTool, selectableTypeState, toggleSelectableType, clickDocTab, openLayers, openPropertySection, layerAction, privatePdf } from './util';
import { tempo } from '../support/tempo';

async function pdfiumWorkerRequest(page: any, message: any) {
  return page.evaluate(async (data: any) => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    const id = `pdfium-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const bytes = new Uint8Array(data.bytes);
    try {
      return await new Promise<any>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('PDFium worker timed out')), 30_000);
        worker.onerror = (event) => {
          window.clearTimeout(timeout);
          reject(new Error(event.message || 'PDFium worker error'));
        };
        worker.onmessage = (event) => {
          if (event.data?.id !== id) return;
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data.result);
          else reject(new Error(event.data?.error || 'PDFium worker returned an error'));
        };
        worker.postMessage({ ...data.message, id, bytes }, [bytes.buffer]);
      });
    } finally {
      worker.terminate();
    }
  }, message);
}

function displayRectFromBounds(bounds: any, pageHeight: number) {
  return {
    x: bounds.left,
    y: pageHeight - bounds.top,
    w: bounds.right - bounds.left,
    h: bounds.top - bounds.bottom,
  };
}

async function pageCanvasInkCount(page: any, rect: { x: number; y: number; w: number; h: number }) {
  return page.locator('.oo-pdf-page-canvas').first().evaluate((canvasNode: HTMLCanvasElement, target) => {
    const context = canvasNode.getContext('2d');
    if (!context) return 0;
    const cssWidth = parseFloat(canvasNode.style.width) || canvasNode.clientWidth || canvasNode.width;
    const cssHeight = parseFloat(canvasNode.style.height) || canvasNode.clientHeight || canvasNode.height;
    const scaleX = canvasNode.width / Math.max(1, cssWidth);
    const scaleY = canvasNode.height / Math.max(1, cssHeight);
    const x = Math.max(0, Math.floor(target.x * scaleX));
    const y = Math.max(0, Math.floor(target.y * scaleY));
    const width = Math.max(1, Math.min(canvasNode.width - x, Math.ceil(target.w * scaleX)));
    const height = Math.max(1, Math.min(canvasNode.height - y, Math.ceil(target.h * scaleY)));
    const pixels = context.getImageData(x, y, width, height).data;
    let ink = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245) ink += 1;
    }
    return ink;
  }, rect);
}

async function createMixedAnnotationFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('STATIC BASE CONTENT - MUST SURVIVE ANNOTATION EDITS', {
    x: 72,
    y: 710,
    size: 12,
    font,
    color: rgb(0.1, 0.1, 0.1),
  });

  const appearance = document.context.flateStream(
    'q BT /F1 16 Tf 0 0 0 rg 8 28 Td (IMPORTED FREETEXT ORIGINAL) Tj ET Q',
    {
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: [0, 0, 328, 60],
      Resources: { Font: { F1: font.ref } },
    },
  );
  const appearanceRef = document.context.register(appearance);
  const freeText = document.context.obj({
    Type: 'Annot',
    Subtype: 'FreeText',
    Rect: [72, 600, 400, 660],
    Contents: PDFHexString.fromText('IMPORTED FREETEXT ORIGINAL'),
    T: PDFHexString.fromText('Imported author'),
    DA: PDFString.of('/F1 16 Tf 0 0 0 rg'),
    AP: { N: appearanceRef },
    C: [1, 1, 0],
    F: 4,
  });
  const defaultAppearance = freeText.get(PDFName.of('DA'));
  expect(defaultAppearance).toBeInstanceOf(PDFString);
  expect((defaultAppearance as PDFString).decodeText()).toBe('/F1 16 Tf 0 0 0 rg');
  const freeTextRef = document.context.register(freeText);
  const popup = document.context.obj({
    Type: 'Annot',
    Subtype: 'Popup',
    Rect: [60, 180, 552, 570],
    Parent: freeTextRef,
    Contents: PDFHexString.fromText('IMPORTED FREETEXT ORIGINAL'),
    Open: false,
  });
  const popupRef = document.context.register(popup);
  freeText.set(PDFName.of('Popup'), popupRef);

  const note = document.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [500, 680, 524, 704],
    Contents: PDFHexString.fromText(
      'This deliberately long imported note must keep a normal note icon size.',
    ),
    T: PDFHexString.fromText('Note author'),
    C: [1, 0.82, 0],
    F: 4,
  });
  const noteRef = document.context.register(note);
  const reply = document.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [468, 646, 492, 670],
    Contents: PDFHexString.fromText('Thread reply preserved without another page icon.'),
    T: PDFHexString.fromText('Reply author'),
    IRT: noteRef,
    RT: 'R',
    F: 4,
  });
  const replyRef = document.context.register(reply);
  const replyPopup = document.context.obj({
    Type: 'Annot',
    Subtype: 'Popup',
    Rect: [320, 500, 560, 620],
    Parent: replyRef,
    Contents: PDFHexString.fromText('Thread reply preserved without another page icon.'),
    Open: false,
  });
  const replyPopupRef = document.context.register(replyPopup);
  reply.set(PDFName.of('Popup'), replyPopupRef);
  page.node.set(PDFName.of('Annots'), document.context.obj([
    freeTextRef,
    popupRef,
    noteRef,
    replyRef,
    replyPopupRef,
  ]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createLargeSessionFixture(path: string) {
  if (existsSync(path) && readFileSync(path).byteLength > 8 * 1024 * 1024) return;
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let pageIndex = 0; pageIndex < 120; pageIndex += 1) {
    const page = document.addPage([595, 842]);
    page.drawText(`Fernwork large-session page ${pageIndex + 1} of 120`, {
      x: 42,
      y: 800,
      size: 14,
      font,
      color: rgb(0.08, 0.08, 0.08),
    });
    for (let column = 0; column < 12; column += 1) {
      const x = 42 + column * 42;
      page.drawLine({
        start: { x, y: 80 },
        end: { x: x + ((pageIndex + column) % 3), y: 770 },
        thickness: 0.5 + ((pageIndex + column) % 3) * 0.25,
        color: rgb(0.05, 0.35 + (column % 4) * 0.1, 0.2),
      });
    }
    for (let row = 0; row < 16; row += 1) {
      page.drawRectangle({
        x: 55 + ((row + pageIndex) % 5) * 4,
        y: 95 + row * 40,
        width: 460 - (row % 4) * 16,
        height: 12,
        color: rgb(0.08 + (row % 5) * 0.04, 0.5, 0.72),
        opacity: 0.45 + (row % 3) * 0.15,
      });
    }
  }
  const payload = new Uint8Array(8 * 1024 * 1024);
  let state = 0x1f123bb5;
  for (let index = 0; index < payload.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    payload[index] = state >>> 24;
  }
  const payloadStream = document.context.stream(payload, {
    Type: PDFName.of('FernworkStressPayload'),
  });
  document.catalog.set(
    PDFName.of('FernworkStressPayload'),
    document.context.register(payloadStream),
  );
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

test.describe('PDFium worker spike', () => {
  test('keeps a 50-page PDF bounded while navigating to the final page', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    const messung = tempo.start();
    const startedAt = Date.now();
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'big.pdf');
    const openDurationMs = Date.now() - startedAt;

    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const opened = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(opened).toMatchObject({
      status: 'open',
      pageCount: 50,
      renderer: 'pdfium-session',
    });
    messung.unter('open 50 pages', openDurationMs, 30_000);
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(50);

    const initialMounted = await page.locator('.oo-pdf-sheet:not(.oo-pdf-sheet-placeholder)').count();
    expect(initialMounted).toBeGreaterThan(0);
    expect(initialMounted).toBeLessThanOrEqual(12);

    const lastSheet = page.locator('.oo-pdf-sheet[data-page-index="49"]');
    await lastSheet.scrollIntoViewIfNeeded();
    await expect.poll(
      () => page.locator(
        '.oo-pdf-sheet[data-page-index="49"]:not(.oo-pdf-sheet-placeholder) .oo-pdf-page-canvas',
      ).count(),
      { timeout: 30_000 },
    ).toBe(1);
    await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '50 / 50' })).toBeVisible();

    const afterNavigation = await page.evaluate(() => ({
      session: (window as any).__fernworkPdfSession,
      mountedPages: document.querySelectorAll(
        '.oo-pdf-sheet:not(.oo-pdf-sheet-placeholder)',
      ).length,
      pageCanvases: document.querySelectorAll('.oo-pdf-page-canvas').length,
    }));
    expect(afterNavigation.session.sessionId).toBe(opened.sessionId);
    expect(afterNavigation.session.pageCount).toBe(50);
    expect(afterNavigation.mountedPages).toBeLessThanOrEqual(12);
    expect(afterNavigation.pageCanvases).toBeLessThanOrEqual(12);
    testInfo.annotations.push({
      type: 'large-pdf',
      description: `50 pages opened in ${openDurationMs} ms; ${afterNavigation.mountedPages} pages mounted at page 50`,
    });
  });

  test('opens an 8 MiB 120-page vector stress PDF in one bounded live session', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const stressPath = join(REPO_ROOT, 'test', 'artifacts', 'large-pdf-session-stress.pdf');
    await createLargeSessionFixture(stressPath);
    const sourceBytes = readFileSync(stressPath);
    const parsed = await PDFDocument.load(sourceBytes, { updateMetadata: false });
    expect(sourceBytes.byteLength).toBeGreaterThan(8 * 1024 * 1024);
    expect(parsed.getPageCount()).toBe(120);

    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    const messung = tempo.start();
    const startedAt = Date.now();
    await openPdfTools(page, 'document');
    await uploadPdf(page, stressPath);
    const openDurationMs = Date.now() - startedAt;
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 45_000 },
    );
    const opened = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(opened).toMatchObject({
      status: 'open',
      pageCount: 120,
      renderer: 'pdfium-session',
    });
    messung.unter('open 120 pages', openDurationMs, 45_000);
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(120);
    expect(await page.locator('.oo-pdf-sheet:not(.oo-pdf-sheet-placeholder)').count())
      .toBeLessThanOrEqual(12);

    const lastSheet = page.locator('.oo-pdf-sheet[data-page-index="119"]');
    await lastSheet.scrollIntoViewIfNeeded();
    await expect.poll(
      () => page.locator(
        '.oo-pdf-sheet[data-page-index="119"]:not(.oo-pdf-sheet-placeholder) .oo-pdf-page-canvas',
      ).count(),
      { timeout: 30_000 },
    ).toBe(1);
    await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '120 / 120' })).toBeVisible();
    const finalState = await page.evaluate(() => ({
      session: (window as any).__fernworkPdfSession,
      mountedPages: document.querySelectorAll(
        '.oo-pdf-sheet:not(.oo-pdf-sheet-placeholder)',
      ).length,
      canvases: document.querySelectorAll('.oo-pdf-page-canvas').length,
    }));
    expect(finalState.session.sessionId).toBe(opened.sessionId);
    expect(finalState.mountedPages).toBeLessThanOrEqual(12);
    expect(finalState.canvases).toBeLessThanOrEqual(12);
    testInfo.annotations.push({
      type: 'large-pdf',
      description: `${sourceBytes.byteLength} bytes / 120 pages opened in ${openDurationMs} ms; ${finalState.mountedPages} pages mounted at page 120`,
    });
  });

  test('uses the live PDFium session as the visible page and tile renderer', async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    const viewport = page.locator('.oo-pdf-viewport');
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await expect(viewport).toHaveAttribute('data-pdf-renderer', 'pdfium-session');
    const pageCanvas = page.locator('.oo-pdf-page-canvas').first();
    await expect(pageCanvas).toHaveAttribute('data-render-engine', 'pdfium-session', { timeout: 30_000 });
    await expect(pageCanvas).toHaveAttribute('data-render-revision', '0');

    const session = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(session).toMatchObject({
      status: 'open',
      revision: 0,
      pageCount: 2,
      renderer: 'pdfium-session',
    });
    expect(session.sessionId).toMatch(/^pdf-session-/);

    for (let index = 0; index < 20; index += 1) {
      await clickZoom(page, 'in');
    }
    const tile = page.locator('.oo-pdf-page-tile').first();
    await expect(tile).toHaveAttribute('data-render-engine', 'pdfium-session', { timeout: 30_000 });
    await expect(tile).toHaveAttribute('data-render-revision', '0');
    const rasterHasInk = await pageCanvas.evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d');
      const pixels = context?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels) return false;
      for (let index = 0; index < pixels.length; index += 400) {
        if (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245) return true;
      }
      return false;
    });
    expect(rasterHasInk).toBe(true);
  });

  test('opens a persisted draft read-only in a second tab while the writer lease is held', async ({ context, page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const documentId = await page.evaluate(() => (window as any).__fernworkPdfSession?.documentId);
    await expect.poll(
      () => page.evaluate(async (expectedId: string) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('oo-pdf-workbench', 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise<boolean>((resolve, reject) => {
            const request = db.transaction('workspaces', 'readonly')
              .objectStore('workspaces')
              .get('default');
            request.onsuccess = () => resolve(
              request.result?.docs?.some((doc: any) => doc.id === expectedId) === true,
            );
            request.onerror = () => reject(request.error);
          });
        } finally {
          db.close();
        }
      }, documentId),
      { timeout: 10_000 },
    ).toBe(true);

    const second = await context.newPage();
    await openPdfTools(second, 'document');
    await expect(second.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'read-only',
      { timeout: 30_000 },
    );
    await expect(second.getByRole('status')).toContainText(/open in another tab/i);
    expect(await second.evaluate(() => (window as any).__fernworkPdfSession?.documentId))
      .toBe(documentId);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
    );
    await second.close();
  });

  test('keeps pointermove in the imperative overlay and commits exactly once on pointerup', async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    const object = page.locator('.oo-pdf-textbox').first();
    await expect(object).toBeVisible({ timeout: 30_000 });
    const box = await object.boundingBox();
    if (!box) throw new Error('Text object has no visible bounds.');
    const messung = tempo.start();
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision,
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      box.x + box.width / 2 + 48,
      box.y + box.height / 2 + 24,
      { steps: 32 },
    );
    const during = await page.evaluate(() => ({
      revision: (window as any).__fernworkPdfSession?.revision,
      metrics: (window as any).__fernworkInteractionDraftMetrics?.(),
      draftCount: document.querySelectorAll('[data-interaction-draft="active"]').length,
    }));
    expect(during.revision).toBe(baseRevision);
    expect(during.draftCount).toBeGreaterThan(0);
    expect(during.metrics.samples).toBeGreaterThanOrEqual(20);
    messung.unter('draft frame p99', during.metrics.p99Ms, 16.7);
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);
    const after = await page.evaluate(() => ({
      metrics: (window as any).__fernworkInteractionDraftMetrics?.(),
      active: document.querySelectorAll('[data-interaction-draft="active"]').length,
      transaction: (window as any).__fernworkLastLivePdfTransaction,
    }));
    expect(after.active).toBe(0);
    expect(after.metrics.activeDrafts).toBe(0);
    expect(after.transaction.normalEditPath).toBe('semantic-kernel-session');
  });

  test('undo and redo use compensating session transactions', async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('SESSION UNDO REDO');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThanOrEqual(baseRevision + 1);
    await page.waitForTimeout(500);
    const editSessionState = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(
      editSessionState.revision,
      JSON.stringify(editSessionState.transactionLog),
    ).toBe(baseRevision + 1);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 2);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'pdfium-session-undo',
    );
    expect(await extractPdfText(undone.bytes)).toContain('Hello World');
    expect(await extractPdfText(undone.bytes)).not.toContain('SESSION UNDO REDO');

    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 3);
    const redone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'pdfium-session-redo',
    );
    expect(await extractPdfText(redone.bytes)).toContain('SESSION UNDO REDO');
  });

  test('shapes mixed-direction text with uploaded fallback fonts and searchable CID output', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fallbackFontDir = join(
      process.cwd(),
      'tools',
      'vendor',
      'pdf-tools',
      'fallback-fonts',
    );
    const arabicFontPath = join(fallbackFontDir, 'NotoNaskhArabic-Regular.ttf');
    const latinFontPath = join(fallbackFontDir, 'NotoSans-Regular.ttf');
    expect(existsSync(arabicFontPath)).toBe(true);
    expect(existsSync(latinFontPath)).toBe(true);
    const sourceBytes = [...readFileSync(fixturePath('text-basic.pdf'))];
    const arabicFontBytes = [...readFileSync(arabicFontPath)];
    const latinFontBytes = [...readFileSync(latinFontPath)];
    await page.goto('/');
    const result = await page.evaluate(async ({
      source,
      arabicFont,
      latinFont,
    }: {
      source: number[];
      arabicFont: number[];
      latinFont: number[];
    }) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `complex-text-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 60_000);
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      const hash = async (bytes: Uint8Array) => {
        const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer);
        return Array.from(new Uint8Array(digest), byte =>
          byte.toString(16).padStart(2, '0')).join('');
      };
      try {
        const input = new Uint8Array(source);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['complex-text-page'] },
        }, [input.buffer]);
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const text = inspected.result.objects.find((object: any) => object.typeName === 'text');
        if (!text) throw new Error('Fixture contains no text object.');
        const resources = [
          {
            bytes: new Uint8Array(arabicFont),
            family: 'Noto Naskh Arabic',
          },
          {
            bytes: new Uint8Array(latinFont),
            family: 'Noto Sans',
          },
        ];
        const hashes: string[] = [];
        for (const resource of resources) {
          const resourceHash = await hash(resource.bytes);
          hashes.push(resourceHash);
          await request({
            type: 'putResource',
            sessionId: opened.sessionId,
            revision: 0,
            payload: {
              hash: resourceHash,
              kind: 'font',
              format: 'ttf',
              family: resource.family,
              bytes: resource.bytes,
            },
          }, [resource.bytes.buffer]);
        }
        const replacement = '\u0645\u0631\u062d\u0628\u0627 Fernwork 123';
        const committed = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 0,
          transactionId: 'tx-complex-text',
          payload: {
            commands: [{
              commandId: 'cmd-complex-text',
              type: 'text.replace',
              targetId: text.stableId,
              payload: {
                text: replacement,
                fontResourceHashes: hashes,
                language: 'ar',
              },
            }],
            resourceHashes: hashes,
          },
        });
        const after = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 1,
          payload: { pageIndex: 0 },
        });
        const rendered = await request({
          type: 'render',
          sessionId: opened.sessionId,
          revision: 1,
          payload: {
            jobId: 'complex-text-render',
            pageIndex: 0,
            pageEpoch: after.result.pageEpoch,
            scale: 2,
          },
        });
        const exported = await request({
          type: 'export',
          sessionId: opened.sessionId,
          revision: 1,
        });
        await request({
          type: 'closeSession',
          sessionId: opened.sessionId,
          revision: 1,
        });
        const fallbackInput = new Uint8Array(source);
        const fallbackOpened = await request({
          type: 'openSession',
          payload: { bytes: fallbackInput, pageIds: ['fallback-text-page'] },
        }, [fallbackInput.buffer]);
        const fallbackInspected = await request({
          type: 'inspectPage',
          sessionId: fallbackOpened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const fallbackTarget = fallbackInspected.result.objects.find(
          (object: any) => object.typeName === 'text',
        );
        const fallbackCommitted = await request({
          type: 'applyTransaction',
          sessionId: fallbackOpened.sessionId,
          revision: 0,
          transactionId: 'tx-complex-text-fallback',
          payload: {
            commands: [{
              commandId: 'cmd-complex-text-fallback',
              type: 'text.replace',
              targetId: fallbackTarget.stableId,
              payload: {
                text: replacement,
                language: 'ar',
              },
            }],
            resourceHashes: [],
          },
        });
        const insertedText = '\u0625\u062f\u0631\u0627\u062c fallback 456 \u0928\u092e\u0938\u094d\u0924\u0947 \u7f16\u8f91';
        const insertedCommitted = await request({
          type: 'applyTransaction',
          sessionId: fallbackOpened.sessionId,
          revision: 1,
          transactionId: 'tx-complex-text-insert-fallback',
          payload: {
            commands: [{
              commandId: 'cmd-complex-text-insert-fallback',
              type: 'object.insert',
              targetId: 'inserted-complex-text',
              payload: {
                pageIndex: 0,
                kind: 'text',
                text: insertedText,
                language: 'ar',
                fontSize: 18,
                bounds: { left: 72, bottom: 500, right: 330, top: 540 },
              },
            }],
            resourceHashes: [],
          },
        });
        const insertedInspected = await request({
          type: 'inspectPage',
          sessionId: fallbackOpened.sessionId,
          revision: 2,
          payload: { pageIndex: 0 },
        });
        const insertedExported = await request({
          type: 'export',
          sessionId: fallbackOpened.sessionId,
          revision: 2,
        });
        const emptiedCommitted = await request({
          type: 'applyTransaction',
          sessionId: fallbackOpened.sessionId,
          revision: 2,
          transactionId: 'tx-complex-text-empty',
          payload: {
            commands: [{
              commandId: 'cmd-complex-text-empty',
              type: 'text.replace',
              targetId: 'inserted-complex-text',
              payload: { text: '' },
            }],
            resourceHashes: [],
          },
        });
        const emptiedInspected = await request({
          type: 'inspectPage',
          sessionId: fallbackOpened.sessionId,
          revision: 3,
          payload: { pageIndex: 0 },
        });
        const fallbackExported = await request({
          type: 'export',
          sessionId: fallbackOpened.sessionId,
          revision: 3,
        });
        await request({
          type: 'closeSession',
          sessionId: fallbackOpened.sessionId,
          revision: 3,
        });
        const bytesToBase64 = (bytes: Uint8Array) => {
          let binary = '';
          for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
          }
          return btoa(binary);
        };
        return {
          committed: committed.result,
          // A validated complex frame is published as editable text; its
          // native carrier is still the Form XObject.
          objectTypes: after.result.objects.map((object: any) => object.nativeTypeName || object.typeName),
          complexTextFrames: after.result.objects
            .filter((object: any) => object.textFrame === true && object.complexText === true)
            .map((object: any) => String(object.text || '')),
          renderedHasInk: (rendered.result.pixels as Uint8Array)
            .some((value: number, index: number) => index % 4 !== 3 && value < 230),
          exportedBase64: bytesToBase64(exported.result.bytes as Uint8Array),
          fallbackEffect: fallbackCommitted.result.effects[0],
          fallbackExportedBase64: bytesToBase64(fallbackExported.result.bytes as Uint8Array),
          insertedEffect: insertedCommitted.result.effects[0],
          insertedBinding: insertedInspected.result.objects.find(
            (object: any) => object.stableId === 'inserted-complex-text',
          ),
          insertedExportedBase64: bytesToBase64(insertedExported.result.bytes as Uint8Array),
          emptiedEffect: emptiedCommitted.result.effects[0],
          emptiedBinding: emptiedInspected.result.objects.find(
            (object: any) => object.stableId === 'inserted-complex-text',
          ),
          insertedText,
          replacement,
        };
      } finally {
        worker.terminate();
      }
    }, {
      source: sourceBytes,
      arabicFont: arabicFontBytes,
      latinFont: latinFontBytes,
    });

    expect(result.committed.effects[0]).toMatchObject({
      fontPolicy: 'harfbuzz-cidtype2-embed',
      shaping: {
        engine: 'HarfBuzz',
        bidi: 'Unicode',
        fontCount: 2,
        searchableToUnicode: true,
      },
    });
    expect(result.committed.effects[0].shaping.glyphCount).toBeGreaterThan(10);
    expect(result.objectTypes).toContain('form');
    expect(result.complexTextFrames).toEqual(['مرحبا Fernwork 123']);
    expect(result.renderedHasInk).toBe(true);
    const readerText = (base64: string, name: string) => {
      const path = testInfo.outputPath(name);
      writeFileSync(path, Buffer.from(base64, 'base64'));
      return execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
    };
    const normalizedExtracted = readerText(result.exportedBase64, 'mixed-direction-uploaded.pdf');
    expect(normalizedExtracted).toContain('Fernwork 123');
    // Poppler wraps the RTL run in explicit RLE/PDF controls and reads it in
    // logical order. The mirrored "ابحرم" this test used to expect was the
    // visible bug: RTL glyphs were placed right to left on top of HarfBuzz's
    // already visual order, so every Arabic word painted backwards.
    expect(normalizedExtracted).toContain('\u202bمرحبا\u202c');
    expect(result.fallbackEffect.fontPolicy).toBe('harfbuzz-cidtype2-fallback-embed');
    expect(result.fallbackEffect.fontFallbacks).toEqual(
      expect.arrayContaining(['Noto Sans', 'Noto Naskh Arabic']),
    );
    expect(result.fallbackEffect.fontWarning).toContain('Text remains editable and searchable');
    const normalizedFallbackExtracted = readerText(result.fallbackExportedBase64, 'mixed-direction-fallback.pdf');
    expect(normalizedFallbackExtracted).toContain('Fernwork 123');
    expect(normalizedFallbackExtracted).toContain('\u202bمرحبا\u202c');
    expect(result.insertedEffect).toMatchObject({
      action: 'insert',
      typeName: 'form',
      fontPolicy: 'harfbuzz-cidtype2-fallback-embed',
      shaping: {
        engine: 'HarfBuzz',
        bidi: 'Unicode',
        searchableToUnicode: true,
      },
    });
    expect(result.insertedEffect.fontFallbacks).toEqual(
      expect.arrayContaining(['Noto Sans', 'Noto Naskh Arabic', 'Noto Sans Devanagari', 'Noto Sans SC Regular']),
    );
    expect(result.insertedEffect.shaping.missingGlyphCount).toBe(0);
    expect(result.insertedBinding).toMatchObject({
      stableId: 'inserted-complex-text',
      typeName: 'text',
      nativeTypeName: 'form',
      textFrame: true,
      text: result.insertedText,
    });
    const normalizedInsertedExtracted = readerText(result.insertedExportedBase64, 'mixed-direction-inserted.pdf');
    expect(normalizedInsertedExtracted).toContain('fallback 456');
    expect(normalizedInsertedExtracted).toContain('\u202bإدراج\u202c');
    expect(normalizedInsertedExtracted).toContain('नमस्ते');
    expect(normalizedInsertedExtracted).toContain('编辑');
    expect(result.emptiedEffect).toMatchObject({
      action: 'text.replace',
      typeName: 'form',
      fontPolicy: 'harfbuzz-empty-editable-form',
      shaping: {
        glyphCount: 0,
      },
    });
    expect(result.emptiedBinding).toMatchObject({
      stableId: 'inserted-complex-text',
      typeName: 'text',
      nativeTypeName: 'form',
      textFrame: true,
      text: '',
    });
    // Empty text keeps the verified font resources available for later refill.
    expect(result.emptiedBinding.fontResourceHashes).toEqual(result.insertedBinding.fontResourceHashes);
    expect(result.emptiedEffect.shaping.fontCount).toBe(result.insertedBinding.fontResourceHashes.length);
    expect(result.emptiedEffect.shaping.fontCount).toBeGreaterThan(0);
    expect(normalizedFallbackExtracted).not.toContain('fallback 456');
  });

  test('keeps complex-script editing available in the UI with a visible fallback-font warning', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    const textObject = page.locator('.oo-pdf-textbox').first();
    await expect(textObject).toBeVisible({ timeout: 30_000 });
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await textObject.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    const replacement = '\u0645\u0631\u062d\u0628\u0627 Fernwork UI 789';
    await editor.fill(replacement);
    await editor.blur();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 60_000 },
    ).toBe(baseRevision + 1);
    await expect(page.locator('.toast-warning')).toContainText(
      /Fallback font embedded.*editable and searchable/i,
      { timeout: 10_000 },
    );
    const effect = await page.evaluate(() => {
      const entries = (window as any).__fernworkPdfSession?.transactionLog || [];
      return entries.flatMap((entry: any) => entry.effects || [])
        .find((candidate: any) => candidate.fontPolicy === 'harfbuzz-cidtype2-fallback-embed');
    });
    expect(effect).toMatchObject({
      fontPolicy: 'harfbuzz-cidtype2-fallback-embed',
      fontFallbacks: expect.arrayContaining(['Noto Sans', 'Noto Naskh Arabic']),
      shaping: {
        engine: 'HarfBuzz',
        bidi: 'Unicode',
        searchableToUnicode: true,
      },
    });
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'complex-ui-fallback',
    );
    // The generic PDF.js helper inserts spaces between every glyph item and
    // does not implement bidi reconstruction. Prove phrase extraction in an
    // independent reader and actual logical-word search after a cold import.
    const extracted = execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' })
      .replace(/\s+/gu, ' ').trim();
    expect(extracted).toContain('Fernwork UI 789');
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await page.getByRole('button', { name: 'Find in PDF', exact: true }).click();
    const search = page.getByPlaceholder('Find in PDF', { exact: true });
    const count = page.locator('.oo-pdf-search-count');
    for (const query of ['Fernwork UI 789', '\u0645\u0631\u062d\u0628\u0627']) {
      await search.fill('');
      await expect(count).toHaveText('');
      await search.fill(query);
      await expect(count).toHaveText('1/1');
    }
  });

  test('new shape overlays become editable native PDF annotations and export from the same session', async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    const initialRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await selectPdfTool(page, 'Rect');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    if (!box) throw new Error('PDF surface is not visible.');
    await page.mouse.move(box.x + 160, box.y + 160);
    await page.mouse.down();
    await page.mouse.move(box.x + 260, box.y + 225, { steps: 8 });
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(initialRevision + 1);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'native-shape-session',
    );
    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(report.normalEditPath).toBe('semantic-kernel-session');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ commandType: 'annotation.set', fidelity: 'true-object-edit' }),
    ]));
    const annotations = await pdfiumWorkerRequest(page, {
      bytes: [...exported.bytes],
      message: { type: 'extractAnnotations', maxPages: 1 },
    });
    expect(annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ subtypeName: 'square' }),
    ]));
  });

  test('imports FreeText and note annotations without popup duplication and keeps layer sliders interactive', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('mixed-freetext-popup-note.pdf');
    await createMixedAnnotationFixture(fixture);
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    await openLayers(page, 'Layers');

    const freeTextLayer = page.locator('.oo-pdf-layer-item', {
      hasText: 'Text: IMPORTED FREETEXT ORIGINAL',
    });
    const noteLayer = page.locator('.oo-pdf-layer-item', {
      hasText: 'Comment: This deliberately long imported note',
    });
    await expect(freeTextLayer).toHaveCount(1, { timeout: 20_000 });
    await expect(noteLayer).toHaveCount(1);
    const importedFreeText = page.locator('.oo-pdf-sheet').first()
      .getByRole('button', { name: 'Text: IMPORTED FREETEXT ORIGINAL', exact: true });
    await expect(importedFreeText).toHaveCount(1);
    await expect(importedFreeText).toBeVisible();
    await expect(page.locator('.oo-pdf-layer-item', { hasText: 'Popup' })).toHaveCount(0);
    await expect(page.locator('.oo-pdf-layer-item', {
      hasText: 'Thread reply preserved without another page icon.',
    })).toHaveCount(0);
    await expect.poll(
      () => pageCanvasInkCount(page, { x: 498, y: 86, w: 28, h: 28 }),
      { timeout: 30_000 },
    ).toBeLessThan(5);
    await expect.poll(
      () => pageCanvasInkCount(page, { x: 466, y: 120, w: 28, h: 28 }),
      { timeout: 30_000 },
    ).toBeLessThan(5);

    const noteObject = page.locator('.oo-pdf-object.type-comment').first();
    const noteBox = await noteObject.boundingBox();
    expect(noteBox).not.toBeNull();
    expect(noteBox!.width).toBeLessThanOrEqual(32);
    expect(noteBox!.height).toBeLessThanOrEqual(32);
    await expect(page.locator('.oo-pdf-comment-marker')).toHaveCount(1);
    await page.getByRole('button', { name: /^Properties$/ }).click();
    const filterBar = page.locator('.oo-pdf-object-filter-bar');
    await toggleSelectableType(filterBar, 'Markup');
    await expect(await selectableTypeState(filterBar, 'Markup')).toBe(false);
    await expect(page.locator('.oo-pdf-object')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-object-layer')).toHaveClass(/is-markup-readonly/);
    await expect(page.locator('.oo-pdf-object .oo-pdf-resize')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-object').first()).toHaveCSS('pointer-events', 'none');
    await expect(await selectableTypeState(filterBar, 'Text')).toBe(true);
    await toggleSelectableType(filterBar, 'Markup');
    await expect(await selectableTypeState(filterBar, 'Markup')).toBe(true);
    await expect(page.locator('.oo-pdf-object')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-object-layer')).not.toHaveClass(/is-markup-readonly/);
    await openLayers(page, 'Layers');

    await noteLayer.locator('.oo-pdf-layer-row').click();
    await openPropertySection(noteLayer, 'Appearance');
    const slider = noteLayer.getByLabel('Opacity');
    await expect(slider).toBeVisible();
    const beforeOrder = await page.locator('.oo-pdf-layer-item').evaluateAll(
      nodes => nodes.map(node => node.getAttribute('data-layer-key')),
    );
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await slider.scrollIntoViewIfNeeded();
    await expect(slider).toBeInViewport();
    const sliderBox = await slider.boundingBox();
    if (!sliderBox) throw new Error('Annotation opacity slider is not visible.');
    const sliderHit = await slider.evaluate((node, point) => {
      const top = document.elementFromPoint(point.x, point.y);
      return top === node || Boolean(top && node.contains(top));
    }, { x: sliderBox.x + sliderBox.width * 0.9, y: sliderBox.y + sliderBox.height / 2 });
    expect(sliderHit).toBe(true);
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.35, sliderBox.y + sliderBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => slider.inputValue()).not.toBe('1');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(baseRevision);
    await expect.poll(() => page.evaluate(() => (
      (window as any).__fernworkPdfDebugRuntime?.pendingCommits?.size || 0
    )), { timeout: 30_000 }).toBe(0);
    const afterOpacityRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    expect(await page.locator('.oo-pdf-layer-item').evaluateAll(
      nodes => nodes.map(node => node.getAttribute('data-layer-key')),
    )).toEqual(beforeOrder);

    const noteColor = noteLayer.getByLabel('Color').and(page.locator('input[type="color"]')).first();
    await expect(noteColor).toBeEnabled();
    await noteColor.fill('#2f6fed');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(afterOpacityRevision);
    await expect.poll(() => page.evaluate(() => (
      (window as any).__fernworkPdfDebugRuntime?.pendingCommits?.size || 0
    )), { timeout: 30_000 }).toBe(0);
    const afterColorRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );

    await openPropertySection(noteLayer, 'Content');
    await noteLayer.getByRole('textbox', { name: 'Comment', exact: true }).fill('EDITED IMPORTED NOTE');
    await page.keyboard.press('Tab');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(afterColorRevision);
    const afterCommentRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    const editedNoteLayer = page.locator('.oo-pdf-layer-item', {
      hasText: 'Comment: EDITED IMPORTED NOTE',
    });
    await editedNoteLayer.getByLabel('Title').fill('Edited note author');
    await page.keyboard.press('Tab');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(afterCommentRevision);

    // Properties lists only the selected note; pick the FreeText in Layers.
    // The selected note's floating comment popover may cover the panel, so
    // minimize it first as a user would.
    const minimizeComment = page.getByRole('button', { name: 'Minimize comment', exact: true });
    if (await minimizeComment.isVisible()) await minimizeComment.click();
    await openLayers(page, 'Layers');
    await freeTextLayer.locator('.oo-pdf-layer-row').click();
    await openPropertySection(freeTextLayer, 'Content');
    const freeTextInput = freeTextLayer.getByRole('textbox', { name: 'Text', exact: true });
    await expect(freeTextInput).toBeDisabled();
    await openPropertySection(freeTextLayer, 'Appearance');
    await expect(freeTextLayer.getByText(/move and opacity keep it/i)).toBeVisible();
    const freeTextOpacity = freeTextLayer.getByLabel('Opacity');
    await freeTextOpacity.focus();
    await freeTextOpacity.press('End');
    await Promise.all(Array.from({ length: 35 }, () => page.keyboard.press('ArrowLeft')));
    await freeTextOpacity.blur();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(baseRevision + 1);
    const editedRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
      'data-render-revision',
      String(editedRevision),
      { timeout: 30_000 },
    );
    const beforeUndo = editedRevision;
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision), { timeout: 30_000 })
      .toBeGreaterThan(beforeUndo);
    await expect(freeTextLayer.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
    await expect(freeTextLayer.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
    await expect(freeTextLayer.getByLabel('Opacity')).toHaveValue('1');
    const beforeRedo = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision), { timeout: 30_000 })
      .toBeGreaterThan(beforeRedo);
    await expect(importedFreeText).toBeVisible();
    const edited = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'mixed-annotation-edited',
    );
    expect(await extractPdfText(edited.bytes)).toContain('STATIC BASE CONTENT');
    const editedAnnotations = await pdfiumWorkerRequest(page, {
      bytes: [...edited.bytes],
      message: { type: 'extractAnnotations', maxPages: 1 },
    });
    expect(editedAnnotations.filter((annotation: any) => annotation.subtypeName === 'freetext'))
      .toEqual([
        expect.objectContaining({
          text: 'IMPORTED FREETEXT ORIGINAL',
          rect: { x: 72, y: 132, w: 328, h: 60 },
          opacity: Math.round(0.65 * 255) / 255,
          color: '#000000',
          fontSize: 16,
          fontFamily: 4,
        }),
      ]);
    const editedNoteAnnotations = editedAnnotations
      .filter((annotation: any) => annotation.subtypeName === 'text');
    expect(editedNoteAnnotations)
      .toEqual([
        expect.objectContaining({
          text: 'EDITED IMPORTED NOTE',
          title: 'Edited note author',
          // The file says 24 × 24 without a picture; PDFium's icon is 20 pt from the lower left corner. Which of the two was read
          // depended on whether the icon had been drawn yet (comment-icon-saved-at-changing-size).
          rect: { x: 500, y: 92, w: 20, h: 20 },
          color: '#2f6fed',
          replyCount: 1,
          replies: [
            expect.objectContaining({ text: 'Thread reply preserved without another page icon.' }),
          ],
        }),
      ]);
    expect(editedNoteAnnotations[0].opacity).toBeGreaterThan(0);
    expect(editedNoteAnnotations[0].opacity).toBeLessThan(1);
    expect(editedAnnotations.some((annotation: any) => annotation.subtypeName === 'popup')).toBe(false);
    const editedDocument = await PDFDocument.load(edited.bytes, { updateMetadata: false });
    expect(editedDocument.getPage(0).node.Annots()?.size()).toBe(5);

    const editedFreeTextLayer = page.locator('.oo-pdf-layer-item', {
      hasText: 'Text: IMPORTED FREETEXT ORIGINAL',
    });
    await expect(editedFreeTextLayer).toHaveCount(1);
    await expect(editedFreeTextLayer).toHaveAttribute('data-layer-key', /^ann:/u);
    await expect(editedFreeTextLayer.getByRole('textbox', { name: 'Text', exact: true })).toBeDisabled();
    const beforeFreeTextDeleteRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await layerAction(editedFreeTextLayer, 'Delete');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeFreeTextDeleteRevision);
    const freeTextDeletedRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
      'data-render-revision',
      String(freeTextDeletedRevision),
      { timeout: 30_000 },
    );
    await expect.poll(
      () => pageCanvasInkCount(page, { x: 60, y: 68, w: 440, h: 35 }),
      { timeout: 30_000 },
    ).toBeGreaterThan(80);
    const deleted = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'mixed-annotation-deleted',
    );
    expect(await extractPdfText(deleted.bytes)).toContain('STATIC BASE CONTENT');
    const remainingAnnotations = await pdfiumWorkerRequest(page, {
      bytes: [...deleted.bytes],
      message: { type: 'extractAnnotations', maxPages: 1 },
    });
    expect(remainingAnnotations.some((annotation: any) => annotation.subtypeName === 'freetext'))
      .toBe(false);
    expect(remainingAnnotations).toEqual([
      expect.objectContaining({
        subtypeName: 'text',
        text: 'EDITED IMPORTED NOTE',
        title: 'Edited note author',
        replyCount: 1,
      }),
    ]);
    const deletedDocument = await PDFDocument.load(deleted.bytes, { updateMetadata: false });
    expect(deletedDocument.getPage(0).node.Annots()?.size()).toBe(3);

    const remainingNoteLayer = page.locator('.oo-pdf-layer-item', {
      hasText: 'Comment: EDITED IMPORTED NOTE',
    });
    // Deleting the selected FreeText emptied Properties; pick the note in Layers.
    await openLayers(page, 'Layers');
    await remainingNoteLayer.locator('.oo-pdf-layer-row').click();
    await layerAction(remainingNoteLayer, 'Delete');
    const threadDeleted = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'mixed-annotation-thread-deleted',
    );
    const threadDeletedDocument = await PDFDocument.load(threadDeleted.bytes, { updateMetadata: false });
    expect(threadDeletedDocument.getPage(0).node.Annots()?.size()).toBe(0);
  });

  test('persists editable appearance colour for notes and linear annotation subtypes', async ({ page }) => {
    const sourceDocument = await PDFDocument.create();
    sourceDocument.addPage([612, 792]);
    const sourceBytes = Array.from(await sourceDocument.save());
    await openPdfTools(page, 'document');
    const exportedBytes = await page.evaluate(async (source: number[]) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `annotation-colour-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      try {
        const bytes = new Uint8Array(source);
        const opened = await request({
          type: 'openSession',
          payload: { bytes, pageIds: ['annotation-colour-page'] },
        }, [bytes.buffer]);
        const definitions = [
          { subtypeName: 'text', bounds: { left: 40, bottom: 700, right: 64, top: 724 },
            contents: 'Colour note', opacity: 0.4 },
          { subtypeName: 'line', bounds: { left: 80, bottom: 650, right: 180, top: 670 },
            line: [80, 650, 180, 670], borderWidth: 2 },
          { subtypeName: 'ink', bounds: { left: 80, bottom: 590, right: 180, top: 620 },
            inkPoints: [[80, 590], [130, 620], [180, 590]], borderWidth: 2 },
          { subtypeName: 'highlight', bounds: { left: 80, bottom: 530, right: 180, top: 550 },
            quadPoints: [80, 550, 180, 550, 80, 530, 180, 530] },
          { subtypeName: 'underline', bounds: { left: 80, bottom: 470, right: 180, top: 490 },
            quadPoints: [80, 490, 180, 490, 80, 470, 180, 470] },
          { subtypeName: 'strikeout', bounds: { left: 80, bottom: 410, right: 180, top: 430 },
            quadPoints: [80, 430, 180, 430, 80, 410, 180, 410] },
        ];
        await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 0,
          transactionId: 'tx-annotation-colour-insert',
          payload: {
            commands: definitions.map((definition, index) => ({
              commandId: `insert-colour-${index}`,
              type: 'annotation.set',
              targetId: `colour-${definition.subtypeName}`,
              payload: { pageIndex: 0, color: '#facc15', ...definition },
            })),
            resourceHashes: [],
          },
        });
        await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 1,
          transactionId: 'tx-annotation-colour-update',
          payload: {
            commands: definitions.map((definition, index) => ({
              commandId: `update-colour-${index}`,
              type: 'annotation.set',
              targetId: `colour-${definition.subtypeName}`,
              payload: { pageIndex: 0, subtypeName: definition.subtypeName, color: '#2f6fed' },
            })),
            resourceHashes: [],
          },
        });
        const exported = await request({
          type: 'export',
          sessionId: opened.sessionId,
          revision: 2,
        });
        await request({
          type: 'closeSession',
          sessionId: opened.sessionId,
          revision: 2,
        });
        return Array.from(exported.result.bytes as Uint8Array);
      } finally {
        worker.terminate();
      }
    }, sourceBytes);

    const annotations = await pdfiumWorkerRequest(page, {
      bytes: exportedBytes,
      message: { type: 'extractAnnotations', maxPages: 1 },
    });
    for (const subtypeName of ['text', 'line', 'ink', 'highlight', 'underline', 'strikeout']) {
      expect(annotations.find((annotation: any) => annotation.subtypeName === subtypeName)).toEqual(
        expect.objectContaining({ subtypeName, color: '#2f6fed' }),
      );
    }
    expect(annotations.find((annotation: any) => annotation.subtypeName === 'text')?.opacity)
      .toBe(Math.round(0.4 * 255) / 255);
  });

  test('text block mode commits deterministic reflow metadata through PDFium', async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(page);
    const textObject = page.locator('.oo-pdf-textbox').first();
    await textObject.click();
    await openLayers(page, 'Properties');
    const blockMode = page.getByLabel('Wrap text in a box');
    await expect(blockMode).toBeVisible({ timeout: 10_000 });
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await blockMode.check();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);
    await expect(blockMode).toBeChecked();
    await expect(blockMode).toBeDisabled();
    await textObject.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Alpha beta gamma delta epsilon zeta');
    await editor.blur();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 2);
    const session = await page.evaluate(() => (window as any).__fernworkPdfSession);
    const effects = session.transactionLog.flatMap((entry: any) => entry.effects || []);
    const frameEffects = effects.filter((entry: any) => entry.action === 'text-block.replace');
    expect(frameEffects).toHaveLength(2);
    expect(frameEffects).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: 'text-block.replace',
        textFrame: expect.objectContaining({
          width: expect.any(Number), height: expect.any(Number), lineCount: expect.any(Number),
        }),
        afterBinding: expect.objectContaining({
          status: 'bound',
          descriptor: expect.objectContaining({
            text: 'Alpha beta gamma delta epsilon zeta', textFrame: true, fontSize: 24,
            block: expect.objectContaining({ overflow: 'visible', fontSize: 24 }),
          }),
        }),
      }),
    ]));
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-block-session',
    );
    expect((await extractPdfText(exported.bytes)).replace(/\s+/gu, ''))
      .toContain('Alphabetagammadeltaepsilonzeta');
  });

  test('keeps one live document for rendering and idempotent revisioned transactions', async ({ page }) => {
    const bytes = [...readFileSync(fixturePath('true-edit-colored-background.pdf'))];

    await page.goto('/');
    const messung = tempo.start();
    const result = await page.evaluate(async (sourceBytes: number[]) => {
      let worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      const pending = new Map<string, {
        resolve: (value: any) => void;
        reject: (reason: unknown) => void;
      }>();
      const attachWorker = () => {
        worker.onmessage = (event) => {
          const waiter = pending.get(event.data?.requestId);
          if (!waiter) return;
          pending.delete(event.data.requestId);
          if (event.data.ok) waiter.resolve(event.data);
          else waiter.reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.onerror = event => {
          for (const waiter of pending.values()) {
            waiter.reject(new Error(event.message || 'PDFium worker error'));
          }
          pending.clear();
        };
      };
      attachWorker();
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `session-${++sequence}`;
        const timeout = window.setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`PDFium session request timed out: ${message.type}`));
        }, 30_000);
        pending.set(requestId, {
          resolve: value => {
            window.clearTimeout(timeout);
            resolve(value);
          },
          reject: reason => {
            window.clearTimeout(timeout);
            reject(reason);
          },
        });
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });

      try {
        const input = new Uint8Array(sourceBytes);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['page-fixture'] },
        }, [input.buffer]);
        const sessionId = opened.sessionId;
        const inspected = await request({
          type: 'inspectPage',
          sessionId,
          revision: 0,
          payload: { pageId: 'page-fixture', pageIndex: 0 },
        });
        const textObject = inspected.result.objects.find((object: any) => object.typeName === 'text');
        const neighbourObject = inspected.result.objects.find(
          (object: any) => object.stableId && object.stableId !== textObject?.stableId,
        );
        if (!textObject?.stableId) throw new Error('Session inspection returned no stable text object.');
        const beforeRender = await request({
          type: 'render',
          sessionId,
          revision: 0,
          payload: {
            pageId: 'page-fixture',
            pageIndex: 0,
            pageEpoch: 0,
            scale: 1,
            jobId: 'render-before',
          },
        });
        const transaction = {
          type: 'applyTransaction',
          sessionId,
          revision: 0,
          transactionId: 'tx-session-text-1',
          payload: {
            commands: [{
              commandId: 'cmd-session-text-1',
              type: 'text.replace',
              targetId: textObject.stableId,
              payload: { text: 'SESSION-42', semanticSourceId: 'fixture:title' },
            }],
            resourceHashes: [],
          },
        };
        const committed = await request(transaction);
        const duplicate = await request(transaction);
        const status = await request({
          type: 'getTransactionStatus',
          sessionId,
          revision: 1,
          transactionId: 'tx-session-text-1',
        });
        let semanticConflict = '';
        if (neighbourObject?.stableId) {
          try {
            await request({
              type: 'applyTransaction',
              sessionId,
              revision: 1,
              transactionId: 'tx-session-wrong-neighbour',
              payload: {
                commands: [{
                  commandId: 'cmd-session-wrong-neighbour',
                  type: 'object.transform',
                  targetId: neighbourObject.stableId,
                  payload: {
                    semanticSourceId: 'fixture:title',
                    bounds: neighbourObject.bounds,
                  },
                }],
                resourceHashes: [],
              },
            });
          } catch (error) {
            semanticConflict = String(error);
          }
        }
        const afterRender = await request({
          type: 'render',
          sessionId,
          revision: 1,
          payload: {
            pageId: 'page-fixture',
            pageIndex: 0,
            pageEpoch: committed.result.pageEpochs['page-fixture'],
            scale: 1,
            jobId: 'render-after',
          },
        });
        const renderDurations: number[] = [];
        for (let renderIndex = 0; renderIndex < 12; renderIndex += 1) {
          const startedAt = performance.now();
          await request({
            type: 'render',
            sessionId,
            revision: 1,
            payload: {
              pageId: 'page-fixture',
              pageIndex: 0,
              pageEpoch: committed.result.pageEpochs['page-fixture'],
              scale: 1.25,
              jobId: `render-budget-${renderIndex}`,
            },
          });
          renderDurations.push(performance.now() - startedAt);
        }
        renderDurations.sort((left, right) => left - right);
        const renderP95Ms = renderDurations[Math.ceil(renderDurations.length * 0.95) - 1];
        const checkpoint = await request({
          type: 'checkpoint',
          sessionId,
          revision: 1,
        });
        const exported = await request({
          type: 'export',
          sessionId,
          revision: 1,
        });
        const checkpointBytes = (checkpoint.result.bytes as Uint8Array).slice();
        worker.terminate();
        worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
        attachWorker();
        const recoveredOpen = await request({
          type: 'openSession',
          payload: {
            bytes: checkpointBytes,
            pageIds: ['page-fixture'],
            bindingSeeds: checkpoint.result.bindings,
          },
        }, [checkpointBytes.buffer]);
        const recoveredInspect = await request({
          type: 'inspectPage',
          sessionId: recoveredOpen.sessionId,
          revision: 0,
          payload: { pageId: 'page-fixture', pageIndex: 0 },
        });
        const recoveredText = recoveredInspect.result.objects.find(
          (object: any) => object.stableId === textObject.stableId,
        );
        const recoveredCommit = await request({
          type: 'applyTransaction',
          sessionId: recoveredOpen.sessionId,
          revision: 0,
          transactionId: 'tx-after-checkpoint-recovery',
          payload: {
            commands: [{
              commandId: 'cmd-after-checkpoint-recovery',
              type: 'text.replace',
              targetId: textObject.stableId,
              payload: { text: 'SESSION-RECOVERED', semanticSourceId: 'fixture:title' },
            }],
            resourceHashes: [],
          },
        });
        const recoveredExport = await request({
          type: 'export',
          sessionId: recoveredOpen.sessionId,
          revision: 1,
        });
        await request({
          type: 'closeSession',
          sessionId: recoveredOpen.sessionId,
          revision: 1,
        });

        return {
          sessionId,
          openedRevision: opened.revision,
          pageCount: opened.result.pageCount,
          stableId: textObject.stableId,
          beforeRender: {
            width: beforeRender.result.width,
            height: beforeRender.result.height,
            byteLength: beforeRender.result.pixels.byteLength,
            revision: beforeRender.result.revision,
          },
          committedRevision: committed.revision,
          duplicateRevision: duplicate.revision,
          pageEpoch: committed.result.pageEpochs['page-fixture'],
          status: status.result.status,
          semanticConflict,
          semanticEffectSourceId: committed.result.effects[0]?.semanticSourceId || '',
          afterRenderRevision: afterRender.result.revision,
          renderP95Ms,
          checkpointRevision: checkpoint.result.revision,
          exportedBytes: Array.from(exported.result.bytes as Uint8Array),
          checkpointBindingCount: checkpoint.result.bindings.length,
          recoveredStableId: recoveredText?.stableId,
          recoveredRevision: recoveredCommit.result.committedRevision,
          recoveredBytes: Array.from(recoveredExport.result.bytes as Uint8Array),
        };
      } finally {
        worker.terminate();
      }
    }, bytes);

    expect(result.sessionId).toMatch(/^pdf-session-/);
    expect(result.openedRevision).toBe(0);
    expect(result.pageCount).toBe(1);
    expect(result.stableId).toMatch(/^pdf-object-/);
    expect(result.beforeRender.width).toBeGreaterThan(0);
    expect(result.beforeRender.height).toBeGreaterThan(0);
    expect(result.beforeRender.byteLength).toBe(
      result.beforeRender.width * result.beforeRender.height * 4,
    );
    expect(result.beforeRender.revision).toBe(0);
    expect(result.committedRevision).toBe(1);
    expect(result.duplicateRevision).toBe(1);
    // Base-14 text is safely mutated in place so Tc/Tw/Tz/Ts survive. Embedded
    // CID/subset fonts still take the structural replacement path and advance
    // the page epoch because PDFium can retain stale glyph-position arrays.
    expect(result.pageEpoch).toBe(0);
    expect(result.status).toBe('committed');
    expect(result.semanticConflict).toContain('already bound to a different Stable ID');
    expect(result.semanticEffectSourceId).toBe('fixture:title');
    expect(result.afterRenderRevision).toBe(1);
    messung.unter('render p95', result.renderP95Ms, 100);
    expect(result.checkpointRevision).toBe(1);
    expect(result.checkpointBindingCount).toBeGreaterThan(0);
    expect(result.recoveredStableId).toBe(result.stableId);
    expect(result.recoveredRevision).toBe(1);
    expect(await extractPdfText(Buffer.from(result.exportedBytes))).toContain('SESSION-42');
    expect(await extractPdfText(Buffer.from(result.recoveredBytes))).toContain('SESSION-RECOVERED');
  });

  test('bounds deleted-object handles to one transaction and takes a rejected move back', async ({ page }) => {
    const fixture = await PDFDocument.create();
    const fixturePage = fixture.addPage([320, 220]);
    const fixtureFont = await fixture.embedFont(StandardFonts.Helvetica);
    fixturePage.drawRectangle({
      x: 36,
      y: 42,
      width: 96,
      height: 54,
      color: rgb(0.2, 0.55, 0.85),
    });
    fixturePage.drawText('Handle lifetime fixture', {
      x: 36,
      y: 154,
      size: 16,
      font: fixtureFont,
      color: rgb(0.1, 0.1, 0.1),
    });
    const bytes = [...await fixture.save({ useObjectStreams: false })];
    await page.goto('/');
    const result = await page.evaluate(async (sourceBytes: number[]) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `deleted-handle-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else {
            const workerError: any = new Error(event.data?.error?.message || 'PDFium worker returned an error');
            workerError.code = event.data?.error?.code || '';
            workerError.details = event.data?.error?.details || null;
            reject(workerError);
          }
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      const openTarget = async () => {
        const input = new Uint8Array(sourceBytes);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['deleted-handle-page'] },
        }, [input.buffer]);
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const target = inspected.result.objects.find((object: any) => (
          object.stableId && !object.nested && object.matrix
        ));
        if (!target) throw new Error('No top-level matrix object found.');
        return { sessionId: opened.sessionId, target };
      };
      const deleteCommand = (targetId: string) => ({
        commandId: `delete-${++sequence}`,
        type: 'object.delete',
        targetId,
        payload: {},
      });
      const restoreCommand = (target: any, matrix?: number[]) => ({
        commandId: `restore-${++sequence}`,
        type: 'object.insert',
        targetId: target.stableId,
        payload: {
          pageIndex: 0,
          restoreDeleted: true,
          snapshot: { typeName: target.typeName },
          ...(matrix ? { matrix } : {}),
        },
      });
      try {
        const standalone = await openTarget();
        const deleted = await request({
          type: 'applyTransaction',
          sessionId: standalone.sessionId,
          revision: 0,
          transactionId: 'standalone-delete',
          payload: { commands: [deleteCommand(standalone.target.stableId)], resourceHashes: [] },
        });
        let lateRestoreError = '';
        try {
          await request({
            type: 'applyTransaction',
            sessionId: standalone.sessionId,
            revision: 1,
            transactionId: 'late-handle-restore',
            payload: { commands: [restoreCommand(standalone.target)], resourceHashes: [] },
          });
        } catch (error) {
          lateRestoreError = String(error);
        }
        await request({ type: 'closeSession', sessionId: standalone.sessionId, revision: 1 });

        const moved = await openTarget();
        const sourceMatrix = moved.target.matrix;
        const movedMatrix = [
          sourceMatrix.a,
          sourceMatrix.b,
          sourceMatrix.c,
          sourceMatrix.d,
          sourceMatrix.e + 12,
          sourceMatrix.f + 7,
        ];
        const movedTransaction = await request({
          type: 'applyTransaction',
          sessionId: moved.sessionId,
          revision: 0,
          transactionId: 'same-transaction-move',
          payload: {
            commands: [
              deleteCommand(moved.target.stableId),
              restoreCommand(moved.target, movedMatrix),
            ],
            resourceHashes: [],
          },
        });
        let consumedHandleError = '';
        try {
          await request({
            type: 'applyTransaction',
            sessionId: moved.sessionId,
            revision: 1,
            transactionId: 'consumed-handle-restore',
            payload: { commands: [restoreCommand(moved.target)], resourceHashes: [] },
          });
        } catch (error) {
          consumedHandleError = String(error);
        }
        await request({ type: 'closeSession', sessionId: moved.sessionId, revision: 1 });

        const rejected = await openTarget();
        let rejectedMoveError: any = null;
        let afterRejection: any = null;
        try {
          await request({
            type: 'applyTransaction',
            sessionId: rejected.sessionId,
            revision: 0,
            transactionId: 'rejected-delete-move',
            payload: {
              commands: [
                deleteCommand(rejected.target.stableId),
                {
                  commandId: 'fail-after-delete',
                  type: 'annotation.set',
                  targetId: 'missing-annotation',
                  payload: { pageIndex: 0, annotationIndex: 999, deleted: true },
                },
                restoreCommand(rejected.target),
              ],
              resourceHashes: [],
            },
          });
        } catch (error) {
          rejectedMoveError = {
            code: (error as any)?.code || '',
            message: (error as Error)?.message || String(error),
            details: (error as any)?.details || null,
          };
        }
        // The document before the change: the deleted object stands where it was, the next change and the export work.
        const place = async (revision: number) => (await request({ type: 'inspectPage', sessionId: rejected.sessionId, revision, payload: { pageIndex: 0 } }))
          .result.objects.find((object: any) => object.stableId === rejected.target.stableId)?.matrix;
        const { a, b, c, d, e, f } = rejected.target.matrix;
        const stood = await place(0);
        await request({
          type: 'applyTransaction',
          sessionId: rejected.sessionId,
          revision: 0,
          transactionId: 'after-rejection',
          payload: {
            commands: [{ commandId: 'after-rejection', type: 'object.transform', targetId: rejected.target.stableId,
              payload: { matrix: [a, b, c, d, e + 1, f] } }],
            resourceHashes: [],
          },
        });
        const exported = await request({ type: 'export', sessionId: rejected.sessionId, revision: 1 });
        afterRejection = { stood: [stood?.e - e, stood?.f - f], moved: (await place(1))?.e - e, bytes: exported.result.bytes?.byteLength || 0 };
        await request({ type: 'closeSession', sessionId: rejected.sessionId, revision: 1 });
        return {
          standaloneDelete: deleted.result.effects[0],
          lateRestoreError,
          movedEffects: movedTransaction.result.effects,
          consumedHandleError,
          rejectedMoveError,
          afterRejection,
        };
      } finally {
        worker.terminate();
      }
    }, bytes);

    expect(result.standaloneDelete).toMatchObject({
      action: 'delete',
      exactRestorationAvailable: false,
    });
    expect(result.lateRestoreError).toContain('transaction-scoped');
    expect(result.movedEffects).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'delete', exactRestorationAvailable: true }),
      expect.objectContaining({ action: 'insert', exactRestoration: true }),
    ]));
    expect(result.consumedHandleError).toContain('transaction-scoped');
    expect(result.rejectedMoveError).toMatchObject({
      code: 'transaction-rejected',
      details: {
        takenBack: true,
        originalCode: 'pdfium-failure',
        originalMessage: 'PDFium annotation removal failed.',
      },
    });
    expect(result.afterRejection.stood).toEqual([0, 0]);
    expect(result.afterRejection.moved).toBeCloseTo(1, 3);
    expect(result.afterRejection.bytes).toBeGreaterThan(500);
  });

  test('replays 1,000 live PDFium edits through undo and redo with pixel-exact endpoints', async ({ page }) => {
    test.setTimeout(180_000);
    const bytes = [...readFileSync(fixturePath('true-edit-colored-background.pdf'))];
    await page.goto('/');
    const result = await page.evaluate(async (sourceBytes: number[]) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any) => new Promise<any>((resolve, reject) => {
        const requestId = `history-stress-${++sequence}`;
        const timeout = window.setTimeout(
          () => reject(new Error(`Timed out: ${message.type}`)),
          60_000,
        );
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        });
      });
      const pixelHash = async (sessionId: string, revision: number, jobId: string) => {
        const rendered = await request({
          type: 'render',
          sessionId,
          revision,
          payload: {
            jobId,
            pageIndex: 0,
            pageEpoch: 0,
            scale: 1,
          },
        });
        const digest = await crypto.subtle.digest('SHA-256', rendered.result.pixels);
        return Array.from(new Uint8Array(digest), byte =>
          byte.toString(16).padStart(2, '0')).join('');
      };
      try {
        const input = new Uint8Array(sourceBytes);
        const opened = await new Promise<any>((resolve, reject) => {
          const requestId = `history-stress-${++sequence}`;
          const timeout = window.setTimeout(() => reject(new Error('Open timed out')), 60_000);
          const onMessage = (event: MessageEvent) => {
            if (event.data?.requestId !== requestId) return;
            worker.removeEventListener('message', onMessage);
            window.clearTimeout(timeout);
            if (event.data.ok) resolve(event.data);
            else reject(new Error(event.data?.error?.message || 'Open failed'));
          };
          worker.addEventListener('message', onMessage);
          worker.postMessage({
            protocolVersion: 1,
            requestId,
            type: 'openSession',
            sessionId: null,
            revision: null,
            transactionId: null,
            payload: { bytes: input, pageIds: ['history-page'] },
          }, [input.buffer]);
        });
        const sessionId = opened.sessionId;
        const inspected = await request({
          type: 'inspectPage',
          sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const target = inspected.result.objects.find(
          (object: any) => object.typeName === 'text' || object.typeName === 'path',
        );
        if (!target?.stableId || !target.bounds) throw new Error('No stress-test object found.');
        const original = target.bounds;
        const shifted = {
          left: original.left + 12,
          right: original.right + 12,
          bottom: original.bottom + 7,
          top: original.top + 7,
        };
        const baselineHash = await pixelHash(sessionId, 0, 'history-baseline');
        let revision = 0;
        const applyChunks = async (
          phase: string,
          operations: Array<{ index: number; bounds: any }>,
        ) => {
          for (let offset = 0; offset < operations.length; offset += 250) {
            const chunk = operations.slice(offset, offset + 250);
            const committed = await request({
              type: 'applyTransaction',
              sessionId,
              revision,
              transactionId: `${phase}-tx-${offset / 250}`,
              payload: {
                commands: chunk.map(operation => ({
                  commandId: `${phase}-command-${operation.index}`,
                  type: 'object.transform',
                  targetId: target.stableId,
                  payload: { bounds: operation.bounds },
                })),
                resourceHashes: [],
              },
            });
            revision = committed.result.committedRevision;
          }
        };
        const forwards = Array.from({ length: 1_000 }, (_, index) => ({
          index,
          bounds: shifted,
        }));
        await applyChunks('forward', forwards);
        const forwardHash = await pixelHash(sessionId, revision, 'history-forward');
        const inverses = Array.from({ length: 1_000 }, (_, offset) => {
          const index = 999 - offset;
          return { index, bounds: index === 0 ? original : shifted };
        });
        await applyChunks('undo', inverses);
        const undoHash = await pixelHash(sessionId, revision, 'history-undo');
        await applyChunks('redo', forwards);
        const redoHash = await pixelHash(sessionId, revision, 'history-redo');
        await request({
          type: 'closeSession',
          sessionId,
          revision,
        });
        return {
          revision,
          baselineHash,
          forwardHash,
          undoHash,
          redoHash,
        };
      } finally {
        worker.terminate();
      }
    }, bytes);

    expect(result.revision).toBe(12);
    expect(result.forwardHash).not.toBe(result.baselineHash);
    expect(result.undoHash).toBe(result.baselineHash);
    expect(result.redoHash).toBe(result.forwardHash);
  });

  test('replaces an image from a verified content-addressed session resource', async ({ page }) => {
    const bytes = [...readFileSync(fixturePath('true-edit-colored-background.pdf'))];
    await page.goto('/');
    const result = await page.evaluate(async (sourceBytes: number[]) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `image-session-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      try {
        const input = new Uint8Array(sourceBytes);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['image-page'] },
        }, [input.buffer]);
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const hashBytes = async (value: Uint8Array) => {
          const digest = await crypto.subtle.digest('SHA-256', value.slice().buffer as ArrayBuffer);
          return Array.from(new Uint8Array(digest), byte =>
            byte.toString(16).padStart(2, '0')).join('');
        };
        const seedPixels = new Uint8Array([255, 0, 0, 255]);
        const seedHash = await hashBytes(seedPixels);
        let corruptedResourceError = '';
        const corrupted = seedPixels.slice();
        try {
          await request({
            type: 'putResource',
            sessionId: opened.sessionId,
            revision: 0,
            payload: {
              hash: '0'.repeat(64),
              kind: 'rgba8',
              width: 1,
              height: 1,
              bytes: corrupted,
            },
          }, [corrupted.buffer]);
        } catch (error) {
          corruptedResourceError = String(error);
        }
        const seedUpload = seedPixels.slice();
        await request({
          type: 'putResource',
          sessionId: opened.sessionId,
          revision: 0,
          payload: {
            hash: seedHash,
            kind: 'rgba8',
            width: 1,
            height: 1,
            bytes: seedUpload,
          },
        }, [seedUpload.buffer]);
        await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 0,
          transactionId: 'tx-image-insert',
          payload: {
            commands: [{
              commandId: 'cmd-image-insert',
              type: 'object.insert',
              targetId: 'inserted-image',
              payload: {
                pageIndex: 0,
                kind: 'image',
                bounds: { left: 40, bottom: 40, right: 140, top: 140 },
                resourceHash: seedHash,
              },
            }],
            resourceHashes: [seedHash],
          },
        });
        const afterInsert = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 1,
          payload: { pageIndex: 0 },
        });
        const image = afterInsert.result.objects.find((object: any) => object.typeName === 'image');
        if (!image) throw new Error('Session image insertion returned no image object.');
        let staleRevisionError = '';
        const pathForStaleRequest = afterInsert.result.objects.find(
          (object: any) => object.typeName === 'path',
        );
        try {
          await request({
            type: 'applyTransaction',
            sessionId: opened.sessionId,
            revision: 0,
            transactionId: 'tx-stale-chaos',
            payload: {
              commands: [{
                commandId: 'cmd-stale-chaos',
                type: 'object.transform',
                targetId: pathForStaleRequest.stableId,
                payload: { matrix: [1, 0, 0, 1, 0, 0] },
              }],
              resourceHashes: [],
            },
          });
        } catch (error) {
          staleRevisionError = String(error);
        }
        const pixels = new Uint8Array([
          255, 0, 128, 255, 0, 255, 128, 255,
          0, 64, 255, 255, 255, 255, 0, 255,
        ]);
        const hash = await hashBytes(pixels);
        const uploadBytes = pixels.slice();
        const uploaded = await request({
          type: 'putResource',
          sessionId: opened.sessionId,
          revision: 1,
          payload: {
            hash,
            kind: 'rgba8',
            width: 2,
            height: 2,
            bytes: uploadBytes,
          },
        }, [uploadBytes.buffer]);
        const committed = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 1,
          transactionId: 'tx-image-resource',
          payload: {
            commands: [{
              commandId: 'cmd-image-resource',
              type: 'image.replace',
              targetId: image.stableId,
              payload: { resourceHash: hash },
            }],
            resourceHashes: [hash],
          },
        });
        const pathMembers = afterInsert.result.objects
          .filter((object: any) => object.typeName === 'path')
          .slice(0, 2)
          .map((object: any) => object.stableId);
        if (pathMembers.length !== 2) throw new Error('Fixture has too few path objects for grouping.');
        const grouped = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 2,
          transactionId: 'tx-path-group',
          payload: {
            commands: [{
              commandId: 'cmd-path-group',
              type: 'group.set',
              targetId: 'stable-group-1',
              payload: {
                memberIds: pathMembers,
                materializeAsForm: true,
              },
            }],
            resourceHashes: [],
          },
        });
        const ungrouped = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 3,
          transactionId: 'tx-path-ungroup',
          payload: {
            commands: [{
              commandId: 'cmd-path-ungroup',
              type: 'group.set',
              targetId: 'stable-group-1',
              payload: { ungroup: true },
            }],
            resourceHashes: [],
          },
        });
        const insertedPath = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 4,
          transactionId: 'tx-path-insert',
          payload: {
            commands: [{
              commandId: 'cmd-path-insert',
              type: 'object.insert',
              targetId: 'inserted-bezier-path',
              payload: {
                pageIndex: 0,
                kind: 'path',
                segments: [
                  { op: 'move', x: 200, y: 80 },
                  { op: 'line', x: 260, y: 80 },
                  { op: 'bezier', x1: 290, y1: 80, x2: 290, y2: 140, x: 260, y: 140 },
                  { op: 'line', x: 200, y: 140 },
                  { op: 'close' },
                ],
                fillColor: '#22c55e',
                strokeColor: '#14532d',
                strokeWidth: 2,
              },
            }],
            resourceHashes: [],
          },
        });
        const annotation = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision: 5,
          transactionId: 'tx-annotation-insert',
          payload: {
            commands: [{
              commandId: 'cmd-annotation-insert',
              type: 'annotation.set',
              targetId: 'stable-annotation-1',
              payload: {
                pageIndex: 0,
                subtypeName: 'text',
                bounds: { left: 300, bottom: 60, right: 324, top: 84 },
                contents: 'Session annotation',
                title: 'Fernwork',
                color: '#facc15',
              },
            }],
            resourceHashes: [],
          },
        });
        const exported = await request({
          type: 'export',
          sessionId: opened.sessionId,
          revision: 6,
        });
        await request({
          type: 'closeSession',
          sessionId: opened.sessionId,
          revision: 6,
        });
        return {
          uploaded: uploaded.result,
          corruptedResourceError,
          staleRevisionError,
          committed: committed.result,
          grouped: grouped.result,
          ungrouped: ungrouped.result,
          insertedPath: insertedPath.result,
          annotation: annotation.result,
          exportedBytes: Array.from(exported.result.bytes as Uint8Array),
        };
      } finally {
        worker.terminate();
      }
    }, bytes);

    expect(result.uploaded.byteLength).toBe(16);
    expect(result.corruptedResourceError).toContain('transaction-rejected');
    expect(result.staleRevisionError).toContain('revision-conflict');
    expect(result.committed.committedRevision).toBe(2);
    expect(result.committed.effects[0]).toMatchObject({
      action: 'image.replace',
      typeName: 'image',
    });
    expect(result.grouped.effects[0]).toMatchObject({
      action: 'group.materialize-form',
      stableId: 'stable-group-1',
      semanticOnly: false,
      nativeForm: true,
      childCount: 2,
    });
    expect(result.grouped.effects).toHaveLength(1);
    expect(result.ungrouped.effects[0]).toMatchObject({
      action: 'group.ungroup-form',
      stableId: 'stable-group-1',
      nativeForm: true,
      restoredObjectCount: 2,
    });
    expect(result.insertedPath.effects[0]).toMatchObject({
      action: 'insert',
      typeName: 'path',
    });
    expect(result.annotation.effects[0]).toMatchObject({
      action: 'annotation.insert',
      subtype: 1,
    });
    const reinspection = await pdfiumWorkerRequest(page, {
      bytes: result.exportedBytes,
      message: { type: 'inspect', maxPages: 1, maxObjects: 20 },
    });
    const image = reinspection.pages[0].objects.find((object: any) => object.typeName === 'image');
    expect(image.image.pixelSize).toEqual({ width: 2, height: 2 });
    expect(reinspection.pages[0].objects.filter((object: any) => object.typeName === 'path').length)
      .toBeGreaterThanOrEqual(4);
    const annotations = await pdfiumWorkerRequest(page, {
      bytes: result.exportedBytes,
      message: { type: 'extractAnnotations', maxPages: 1 },
    });
    expect(annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        subtypeName: 'text',
        text: 'Session annotation',
        title: 'Fernwork',
      }),
    ]));
  });

  test('loads PDFium WASM and enumerates page objects from a fixture', async ({ page }) => {
    const bytes = [...readFileSync(fixturePath('true-edit-colored-background.pdf'))];

    await page.goto('/');
    const result = await pdfiumWorkerRequest(page, {
      bytes,
      message: { type: 'inspect', maxPages: 1, maxObjects: 20 },
    });

    expect(result.engine).toBe('pdfium-wasm');
    expect(result.adapter).toBe('PdfiumWorkerEngine');
    expect(result.pageCount).toBe(1);
    expect(result.capabilities.generateContent).toBe(true);
    expect(result.capabilities.saveAsCopy).toBe(true);
    expect(result.pages?.[0]?.objectCount).toBeGreaterThan(0);
    expect(result.pages?.[0]?.objects?.some((object: any) => object.typeName === 'text')).toBe(true);
  });

  test('transforms and deletes native non-text page objects', async ({ page }) => {
    const bytes = [...readFileSync(fixturePath('true-edit-vector-logo.pdf'))];

    await page.goto('/');
    const inspect = await pdfiumWorkerRequest(page, {
      bytes,
      message: { type: 'inspect', maxPages: 1, maxObjects: 200 },
    });
    const pdfPage = inspect.pages?.[0];
    const object = pdfPage?.objects?.find((candidate: any) => (
      ['path', 'image', 'form', 'shading'].includes(candidate.typeName) &&
      !candidate.nested &&
      candidate.bounds &&
      candidate.bounds.right - candidate.bounds.left > 8 &&
      candidate.bounds.top - candidate.bounds.bottom > 8
    ));

    expect(object).toBeTruthy();
    const source = displayRectFromBounds(object.bounds, pdfPage.height);
    const moved = { ...source, x: source.x + 18, y: source.y + 10 };

    const moveResult = await pdfiumWorkerRequest(page, {
      bytes,
      message: {
        type: 'applyObjectEdits',
        edits: [{
          sourceId: object.objectId,
          pageIndex: 0,
          objectIndex: object.objectIndex,
          typeName: object.typeName,
          bounds: object.bounds,
          sourceX: source.x,
          sourceY: source.y,
          sourceW: source.w,
          sourceH: source.h,
          x: moved.x,
          y: moved.y,
          w: moved.w,
          h: moved.h,
          targetSourceX: moved.x,
          targetSourceY: moved.y,
          targetSourceW: moved.w,
          targetSourceH: moved.h,
        }],
      },
    });

    expect(moveResult.diagnostics?.engine).toBe('pdfium-wasm');
    expect(moveResult.operations).toHaveLength(1);
    expect(moveResult.operations[0].ok).toBe(true);
    expect(moveResult.operations[0].action).toBe('transform');
    expect(moveResult.operations[0].mutationMode).toBe('pdfium-transform-page-object');
    expect(moveResult.operations[0].replacementBounds.left).toBeCloseTo(moved.x, 0);
    expect(moveResult.operations[0].replacementBounds.top).toBeCloseTo(pdfPage.height - moved.y, 0);

    const movedBytes = [...Buffer.from(moveResult.bytes)];
    const movedInspect = await pdfiumWorkerRequest(page, {
      bytes: movedBytes,
      message: { type: 'inspect', maxPages: 1, maxObjects: 200 },
    });
    const movedObject = movedInspect.pages?.[0]?.objects?.find((candidate: any) => (
      candidate.objectIndex === object.objectIndex && candidate.typeName === object.typeName
    ));
    expect(movedObject?.bounds?.left).toBeCloseTo(moved.x, 0);
    expect(movedObject?.bounds?.top).toBeCloseTo(pdfPage.height - moved.y, 0);

    const deleteResult = await pdfiumWorkerRequest(page, {
      bytes: movedBytes,
      message: {
        type: 'applyObjectEdits',
        edits: [{
          sourceId: object.objectId,
          pageIndex: 0,
          objectIndex: object.objectIndex,
          typeName: object.typeName,
          bounds: movedObject.bounds,
          sourceX: moved.x,
          sourceY: moved.y,
          sourceW: moved.w,
          sourceH: moved.h,
          deleted: true,
          action: 'delete',
        }],
      },
    });

    expect(deleteResult.operations).toHaveLength(1);
    expect(deleteResult.operations[0].ok).toBe(true);
    expect(deleteResult.operations[0].action).toBe('delete');
    expect(deleteResult.operations[0].mutationMode).toBe('pdfium-remove-page-object');
    expect(deleteResult.operations[0].removedObjectCount).toBe(1);
    const deletedInspect = await pdfiumWorkerRequest(page, {
      bytes: [...Buffer.from(deleteResult.bytes)],
      message: { type: 'inspect', maxPages: 1, maxObjects: 200 },
    });
    expect(deletedInspect.pages?.[0]?.objectCount).toBe(movedInspect.pages?.[0]?.objectCount - 1);
  });

  test('legacy object edits regenerate nested Form children for transform and delete', async ({ page }) => {
    const nestedFormPath = privatePdf('nested-form');
    let bytes;
    if (existsSync(nestedFormPath)) {
      bytes = [...readFileSync(nestedFormPath)];
    } else {
      const source = await PDFDocument.create();
      const sourcePage = source.addPage([240, 120]);
      sourcePage.drawRectangle({
        x: 20,
        y: 20,
        width: 180,
        height: 70,
        color: rgb(0.15, 0.55, 0.85),
      });
      sourcePage.drawText('Nested XForm', { x: 42, y: 48, size: 20 });
      const sourceBytes = await source.save();
      const target = await PDFDocument.create();
      const embedded = (await target.embedPdf(sourceBytes, [0]))[0];
      const targetPage = target.addPage([480, 320]);
      targetPage.drawPage(embedded, { x: 80, y: 70, width: 320, height: 160 });
      bytes = [...await target.save({ useObjectStreams: false })];
    }

    await page.goto('/');
    const inspect = await pdfiumWorkerRequest(page, {
      bytes,
      message: { type: 'inspect', maxPages: 1, maxObjects: 800 },
    });
    const pdfPage = inspect.pages?.[0];
    const nested = pdfPage?.objects?.find((candidate: any) => (
      candidate.nested &&
      candidate.bounds &&
      candidate.bounds.right - candidate.bounds.left > 30 &&
      candidate.bounds.top - candidate.bounds.bottom > 6 &&
      Number.isInteger(candidate.parentObjectIndex) &&
      Array.isArray(candidate.formPath) &&
      candidate.formPath.length
    ));
    expect(nested).toBeTruthy();

    const source = displayRectFromBounds(nested.bounds, pdfPage.height);
    const moved = { ...source, x: source.x + 10, y: source.y + 4 };
    const editBase = {
      sourceId: nested.objectId,
      pageIndex: 0,
      objectId: nested.objectId,
      objectIndex: nested.objectIndex,
      parentObjectId: nested.parentObjectId,
      parentObjectIndex: nested.parentObjectIndex,
      nested: true,
      formPath: nested.formPath,
      typeName: nested.typeName,
      bounds: nested.bounds,
      sourceX: source.x,
      sourceY: source.y,
      sourceW: source.w,
      sourceH: source.h,
    };

    const movedResult = await pdfiumWorkerRequest(page, {
      bytes,
      message: {
        type: 'applyObjectEdits',
        edits: [{
          ...editBase,
          x: moved.x,
          y: moved.y,
          w: moved.w,
          h: moved.h,
          targetSourceX: moved.x,
          targetSourceY: moved.y,
          targetSourceW: moved.w,
          targetSourceH: moved.h,
        }],
      },
    });
    expect(movedResult.operations).toHaveLength(1);
    expect(movedResult.operations[0].ok).toBe(true);
    expect(movedResult.operations[0].mutationMode).toBe('pdfium-transform-form-object');
    const movedInspect = await pdfiumWorkerRequest(page, {
      bytes: [...Buffer.from(movedResult.bytes)],
      message: { type: 'inspect', maxPages: 1, maxObjects: 800 },
    });
    const movedNested = movedInspect.pages?.[0]?.objects?.find((object: any) =>
      object.nested && object.typeName === nested.typeName &&
      Math.abs(object.bounds.left - (nested.bounds.left + 10)) < 0.5);
    expect(movedNested).toBeTruthy();

    const beforeParent = inspect.pages?.[0]?.objects?.find((object: any) => object.objectId === nested.parentObjectId);
    const deleteResult = await pdfiumWorkerRequest(page, {
      bytes,
      message: {
        type: 'applyObjectEdits',
        edits: [{
          ...editBase,
          bounds: nested.bounds,
          sourceX: moved.x,
          sourceY: moved.y,
          deleted: true,
          action: 'delete',
        }],
      },
    });
    expect(deleteResult.operations).toHaveLength(1);
    expect(deleteResult.operations[0].ok).toBe(true);
    expect(deleteResult.operations[0].mutationMode).toBe('pdfium-remove-form-object');
    const afterInspect = await pdfiumWorkerRequest(page, {
      bytes: [...Buffer.from(deleteResult.bytes)],
      message: { type: 'inspect', maxPages: 1, maxObjects: 800 },
    });
    const afterParent = afterInspect.pages?.[0]?.objects?.find((object: any) => object.objectId === nested.parentObjectId);
    const nestedAfter = afterInspect.pages?.[0]?.objects?.find((object: any) =>
      object.nested && object.typeName === nested.typeName && object.bounds &&
      ['left', 'bottom', 'right', 'top'].every(key =>
        Math.abs(Number(object.bounds[key]) - Number(nested.bounds[key])) < 0.5));
    expect(afterParent?.form?.childCount).toBe(beforeParent?.form?.childCount - 1);
    expect(nestedAfter).toBeUndefined();
  });

  test('retires the untyped form.deep-edit command without mutating shared instances', async ({ page }) => {
    const source = await PDFDocument.create();
    const sourcePage = source.addPage([180, 80]);
    sourcePage.drawRectangle({
      x: 10,
      y: 10,
      width: 160,
      height: 60,
      color: rgb(0.1, 0.45, 0.8),
    });
    sourcePage.drawText('Shared XForm', { x: 34, y: 32, size: 16 });
    const sourceBytes = await source.save();
    const target = await PDFDocument.create();
    const embedded = (await target.embedPdf(sourceBytes, [0]))[0];
    const targetPage = target.addPage([520, 240]);
    targetPage.drawPage(embedded, { x: 20, y: 60, width: 220, height: 100 });
    targetPage.drawPage(embedded, { x: 280, y: 60, width: 220, height: 100 });
    const bytes = [...await target.save({ useObjectStreams: false })];

    await page.goto('/');
    const result = await page.evaluate(async (sourceBytes: number[]) => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `xform-session-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
        const onMessage = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          worker.removeEventListener('message', onMessage);
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data);
          else reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      try {
        const input = new Uint8Array(sourceBytes);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['shared-xform-page'] },
        }, [input.buffer]);
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const nested = inspected.result.objects.filter((object: any) =>
          object.nested &&
          object.stableId &&
          object.typeName === 'path' &&
          Array.isArray(object.formPath) &&
          object.formPath.length);
        const parentIndexes = [...new Set(nested.map((object: any) => object.parentObjectIndex))];
        if (parentIndexes.length < 2) throw new Error('Fixture did not expose two shared Form instances.');
        const selected = nested.find((object: any) => object.parentObjectIndex === parentIndexes[0]);
        const untouched = nested.find((object: any) => object.parentObjectIndex === parentIndexes[1]);
        if (!selected || !untouched) throw new Error('Shared nested objects were not inspectable.');
        const movedBounds = {
          left: selected.bounds.left + 8,
          bottom: selected.bounds.bottom + 3,
          right: selected.bounds.right + 8,
          top: selected.bounds.top + 3,
        };
        let rejection = '';
        try {
          await request({
            type: 'applyTransaction',
            sessionId: opened.sessionId,
            revision: 0,
            transactionId: 'tx-shared-xform-clone-selected',
            payload: {
              commands: [{
                commandId: 'cmd-shared-xform-clone-selected',
                type: 'form.deep-edit',
                targetId: selected.stableId,
                payload: {
                  bounds: movedBounds,
                  sharedFormPolicy: 'clone-selected',
                },
              }],
              resourceHashes: [],
            },
          });
        } catch (error) {
          rejection = String(error instanceof Error ? error.message : error);
        }
        const after = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const selectedAfter = after.result.objects.find((object: any) =>
          object.stableId === selected.stableId);
        const untouchedAfter = after.result.objects
          .filter((object: any) =>
            object.parentObjectIndex === untouched.parentObjectIndex &&
            object.typeName === untouched.typeName &&
            object.bounds)
          .sort((left: any, right: any) =>
            Math.abs(left.bounds.left - untouched.bounds.left) -
            Math.abs(right.bounds.left - untouched.bounds.left))[0];
        const exported = await request({
          type: 'export',
          sessionId: opened.sessionId,
          revision: 0,
        });
        await request({
          type: 'closeSession',
          sessionId: opened.sessionId,
          revision: 0,
        });
        return {
          rejection,
          selectedBefore: selected.bounds,
          selectedAfter: selectedAfter?.bounds,
          topLevelBefore: inspected.result.objectCount,
          topLevelAfter: after.result.objectCount,
          untouchedBefore: untouched.bounds,
          untouchedAfter: untouchedAfter?.bounds,
          exportedByteLength: exported.result.bytes.byteLength,
        };
      } finally {
        worker.terminate();
      }
    }, bytes);

    expect(result.rejection).toContain('unsupported-operation');
    expect(result.rejection).toContain('Use a typed text, transform, property, or delete command');
    expect(result.selectedAfter).toEqual(result.selectedBefore);
    expect(result.topLevelAfter).toBe(result.topLevelBefore);
    expect(result.untouchedAfter).toEqual(result.untouchedBefore);
    expect(result.exportedByteLength).toBeGreaterThan(500);
  });

  test('replaces a text page object and saves a searchable PDF', async ({ page }) => {
    const bytes = [...readFileSync(fixturePath('true-edit-colored-background.pdf'))];

    await page.goto('/');
    const result = await pdfiumWorkerRequest(page, {
      bytes,
      message: {
        type: 'replaceText',
        edits: [{
          sourceId: 'fixture-title',
          pageIndex: 0,
          sourceText: 'ORIGINAL',
          text: 'AFTER-42',
          sourceX: 72,
          sourceY: 104,
          sourceW: 170,
          sourceH: 40,
          x: 152,
          y: 184,
          w: 170,
          h: 40,
        }],
      },
    });

    expect(result.engine ?? result.diagnostics?.engine).toBe('pdfium-wasm');
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0].ok).toBe(true);
    expect(result.operations[0].targetBounds.left).toBeGreaterThan(150);
    expect(result.operations[0].targetBounds.left).toBeLessThan(156);
    expect(Number.isFinite(result.operations[0].targetBounds.top)).toBe(true);
    expect(result.operations[0].replacementBounds.left).toBeGreaterThan(145);
    expect(result.operations[0].replacementBounds.left).toBeLessThan(160);

    const outputBytes = Buffer.from(result.bytes);
    const text = await extractPdfText(outputBytes);
    expect(text).toContain('AFTER-42');
    expect(text).not.toContain('ORIGINAL');
  });
  test('renders an isolated native image preview in local coordinates without mutating its session', async ({ page }) => {
    const fixture = await PDFDocument.create();
    const fixturePage = fixture.addPage([340, 260]);
    fixturePage.setCropBox(20, 15, 290, 220);
    fixturePage.setRotation(degrees(90));
    fixturePage.drawRectangle({ x: 25, y: 20, width: 280, height: 210, color: rgb(0.2, 0.2, 0.2) });
    const quadrantPng = await fixture.embedPng(Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAN0lEQVR42u3RwQkAMBACwTWdp3JTxD2OwPpXBkyhDJJyJ/3DcgQIECBAQKAdTsQLBAgQIOBrwAMarwWu32+ivQAAAABJRU5ErkJggg==',
      'base64',
    ));
    fixturePage.drawImage(quadrantPng, {
      x: 105,
      y: 78,
      width: 112,
      height: 71,
      rotate: degrees(31),
      xSkew: degrees(12),
      ySkew: degrees(-7),
    });
    const source = await fixture.save({ useObjectStreams: false });

    await page.goto('/');
    const result = await page.evaluate(async sourceNumbers => {
      const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
      let sequence = 0;
      const pending = new Map<string, any>();
      worker.onmessage = event => {
        const waiter = pending.get(event.data?.requestId);
        if (!waiter) return;
        pending.delete(event.data.requestId);
        window.clearTimeout(waiter.timeout);
        event.data.ok ? waiter.resolve(event.data) : waiter.reject(event.data.error);
      };
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `native-image-preview-${++sequence}`;
        const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
        pending.set(requestId, { resolve, reject, timeout });
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          sessionId: null,
          revision: null,
          transactionId: null,
          payload: {},
          ...message,
        }, transfer);
      });
      const digest = async (bytes: Uint8Array) => {
        const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      };
      try {
        const input = new Uint8Array(sourceNumbers);
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds: ['preview-page'] },
        }, [input.buffer]);
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const target = inspected.result.objects.find((object: any) => object.typeName === 'image');
        if (!target?.stableId) throw new Error('Fixture returned no native image binding.');
        const before = await request({
          type: 'checkpoint',
          sessionId: opened.sessionId,
          revision: 0,
        });
        let limitError: any = null;
        try {
          await request({
            type: 'renderImagePreview',
            sessionId: opened.sessionId,
            revision: 0,
            payload: { stableId: target.stableId, maxEdge: 4097 },
          });
        } catch (error) {
          limitError = error;
        }
        const preview = await request({
          type: 'renderImagePreview',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { stableId: target.stableId, maxEdge: 512 },
        });
        const afterInspection = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision: 0,
          payload: { pageIndex: 0 },
        });
        const after = await request({
          type: 'checkpoint',
          sessionId: opened.sessionId,
          revision: 0,
        });
        const pixels = new Uint8Array(preview.result.pixels);
        const at = (x: number, y: number) => {
          const offset = (y * preview.result.width + x) * 4;
          return Array.from(pixels.slice(offset, offset + 4));
        };
        return {
          preview: { ...preview.result, pixels: undefined, byteLength: pixels.byteLength },
          corners: [at(7, 5), at(24, 5), at(7, 18), at(24, 18)],
          limitError,
          beforeHash: await digest(new Uint8Array(before.result.bytes)),
          afterHash: await digest(new Uint8Array(after.result.bytes)),
          beforeTarget: target,
          afterTarget: afterInspection.result.objects.find(
            (object: any) => object.stableId === target.stableId,
          ),
        };
      } finally {
        worker.terminate();
      }
    }, [...source]);

    expect(result.limitError?.code).toBe('resource-limit');
    expect(result.preview).toMatchObject({
      revision: 0,
      pageEpoch: 0,
      width: 32,
      height: 24,
      stride: 128,
      format: 'RGBA',
      coordinateSpace: 'image-local-unit-square',
      byteLength: 32 * 24 * 4,
    });
    expect(result.preview.byteLength).toBeLessThanOrEqual(1024 * 1024);
    expect(result.corners[0][0]).toBeGreaterThan(220);
    expect(result.corners[1][1]).toBeGreaterThan(110);
    expect(result.corners[1][3]).toBeGreaterThan(90);
    expect(result.corners[1][3]).toBeLessThan(180);
    expect(result.corners[2][2]).toBeGreaterThan(220);
    expect(result.corners[3][3]).toBeLessThan(20);
    expect(result.afterHash).toBe(result.beforeHash);
    expect(result.afterTarget.matrix).toEqual(result.beforeTarget.matrix);
    expect(result.afterTarget.bounds).toEqual(result.beforeTarget.bounds);
  });

});
