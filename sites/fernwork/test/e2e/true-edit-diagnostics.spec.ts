import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { addPdfTab, clickAndDownload, clickInDocumentMenu, clickZoom, extractPdfText, fixturePath, openPdfTools, selectPdfTool, uploadPdf, openLayers, selectAllObjects, saveWorkspaceFromSettings, MISSING_PRIVATE_PDF, privatePdf } from './util';

async function pdfImageCount(path: string) {
  const document = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  let count = 0;
  for (const page of document.getPages()) {
    const resources = page.node.Resources();
    const xObjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xObjects) continue;
    for (const key of xObjects.keys()) {
      const object = xObjects.lookup(key) as any;
      if (object?.dict?.get(PDFName.of('Subtype'))?.asString?.() === '/Image') count += 1;
    }
  }
  return count;
}

async function pdfTextTransform(bytes: Buffer | Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const content = await pdfPage.getTextContent();
    return content.items.find((item: any) => String(item.str || '').includes(needle))?.transform || null;
  } finally {
    await document.destroy();
  }
}

async function addSmallRectAnnotation(page: any) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectPdfTool(page, 'Rect');
  const surface = page.locator('.oo-pdf-page-surface').first();
  await surface.scrollIntoViewIfNeeded();
  const rect = await surface.boundingBox();
  expect(rect).toBeTruthy();
  await page.mouse.move(rect!.x + 42, rect!.y + 142);
  await page.mouse.down();
  await page.mouse.move(rect!.x + 112, rect!.y + 174, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-object').first()).toBeVisible({ timeout: 5_000 });
}

async function drawRectAnnotation(page: any, startX: number, startY: number, endX: number, endY: number) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectPdfTool(page, 'Rect');
  const surface = page.locator('.oo-pdf-page-surface').first();
  await surface.scrollIntoViewIfNeeded();
  const rect = await surface.boundingBox();
  expect(rect).toBeTruthy();
  await page.mouse.move(rect!.x + startX, rect!.y + startY);
  await page.mouse.down();
  await page.mouse.move(rect!.x + endX, rect!.y + endY, { steps: 4 });
  await page.mouse.up();
}

async function enableTouchInput(page: any) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  return session;
}

async function dispatchTouchDrag(session: any, start: { x: number; y: number }, end: { x: number; y: number }, steps = 6) {
  const point = (x: number, y: number) => ({
    x: Math.round(x),
    y: Math.round(y),
    radiusX: 2,
    radiusY: 2,
    force: 1,
  });
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [point(start.x, start.y)],
  });
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(
        start.x + (end.x - start.x) * t,
        start.y + (end.y - start.y) * t,
      )],
    });
  }
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function addCommentAnnotation(page: any, text = 'Overlay comment') {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  const baseRevision = await page.evaluate(
    () => (window as any).__fernworkPdfSession?.revision || 0,
  );
  await selectPdfTool(page, 'Comment');
  const surface = page.locator('.oo-pdf-page-surface').first();
  await surface.scrollIntoViewIfNeeded();
  const rect = await surface.boundingBox();
  expect(rect).toBeTruthy();
  await page.mouse.click(rect!.x + rect!.width * 0.78, rect!.y + rect!.height * 0.36);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill(text);
  await textarea.blur();
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(baseRevision + 2);
}

async function workspaceHasTextEdit(page: any, text: string) {
  return page.evaluate(async (needle: string) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('oo-pdf-workbench', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const record = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction('workspaces', 'readonly');
        const req = tx.objectStore('workspaces').get('default');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return (record?.docs || []).some((doc: any) =>
        Object.values(doc.textEdits || {}).some((edit: any) => edit?.text === needle),
      );
    } finally {
      db.close();
    }
  }, text);
}

async function workspaceAnnotationTexts(page: any) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('oo-pdf-workbench', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const record = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction('workspaces', 'readonly');
        const req = tx.objectStore('workspaces').get('default');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return (record?.docs || []).flatMap((doc: any) => (doc.annotations || []).map((ann: any) => ann.text || ''));
    } finally {
      db.close();
    }
  });
}

async function visibleEditHandleCount(page: any) {
  return page.evaluate(() => (
    Array.from(document.querySelectorAll('.oo-pdf-textbox, .oo-pdf-imagebox, .oo-pdf-object'))
      .filter((node) => {
        const el = node as HTMLElement;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0;
      }).length
  ));
}

async function prepareAutoApply(page: any, delayMs = 20, applyDelayMs = 0) {
  await page.evaluate(({ delayMs: delay, applyDelayMs: applyDelay }) => {
    (window as any).__fernworkLastPdfApplyReport = null;
    (window as any).__fernworkPdfAutoApplyDelayMs = delay;
    (window as any).__fernworkPdfApplyDelayMs = applyDelay;
  }, { delayMs, applyDelayMs });
}

async function waitForAutoApply(page: any, expectedEdits = 1) {
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkLastPdfApplyReport?.summary?.trueObjectEdits || 0),
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(expectedEdits);
  const report = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
  expect(report?.activeEngine).toBe('pdfium-wasm');
  expect(report?.summary?.appearanceFallbacks || 0).toBe(0);
  expect(report?.summary?.replacementOverlays || 0).toBe(0);
  expect(report?.summary?.regionRasterFallbacks || 0).toBe(0);
  expect(report?.summary?.unsupported || 0).toBe(0);
  expect(report?.operations?.every((op: any) => op.fidelity === 'true-object-edit')).toBe(true);
  return report;
}

async function sourceTextVisible(page: any, text: string) {
  return page.locator('.oo-pdf-textbox').evaluateAll((nodes, needle) => (
    nodes.some(node => (node as HTMLElement).dataset.sourceText?.includes(String(needle)))
  ), text);
}

async function editedTextVisible(page: any, text: string) {
  return page.locator('.oo-pdf-textbox.is-edited').evaluateAll((nodes, needle) => (
    nodes.some(node => (node as HTMLElement).dataset.currentText === String(needle))
  ), text);
}

test.describe('True edit diagnostics', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
  });

  test('project export records the mutable implementation plan with Plan B and Plan C', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    const { bytes } = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'true-edit-plan-project',
    );

    const project = JSON.parse(bytes.toString('utf8'));
    const doc = project.docs?.[0];

    expect(doc?.trueEditImplementationPlan?.mutablePlan).toBe(true);
    expect(doc?.trueEditImplementationPlan?.primaryPlan?.id).toBe('pdfium-wasm');
    expect(doc?.trueEditImplementationPlan?.planB?.id).toMatch(/pdfium/i);
    expect(doc?.trueEditImplementationPlan?.planC?.id).toMatch(/own-pdf-edit/i);
    expect(doc?.trueEditImplementationPlan?.canBuildInHouseIfLibrariesFail).toBe(true);
    expect(doc?.trueEditImplementationPlan?.engineInterface?.activeEngineId).toBe('pdfium-wasm');
    expect(doc?.trueEditImplementationPlan?.engineInterface?.primaryEngineId).toBe('pdfium-wasm');
    expect(doc?.trueEditImplementationPlan?.primaryPlan?.status).toBe('active-for-native-page-object-export');
    expect(doc?.trueEditImplementationPlan?.engineInterface?.requiredMethods).toEqual(expect.arrayContaining([
      'load',
      'listPageObjects',
      'hitTest',
      'replaceText',
      'replaceImage',
      'deleteObject',
      'save',
      'diagnostics',
    ]));
    expect(doc?.scene?.objectModelAuthority).toBe('progressive-pdfjs-visual-hints-with-pdfium-object-index');
    expect(doc?.scene?.targetObjectModelAuthority).toBe('pdfium-wasm');
    // Import indexes visible pages progressively; a project must describe the
    // pages it actually indexed, including an unopened second page honestly.
    const indexedPages = doc?.scene?.pdfiumObjectIndex?.pages || {};
    const indexedPageCount = doc.pages.filter((entry: any) => indexedPages[entry.id]).length;
    expect(doc?.scene?.pdfiumObjectIndex?.status).toBe(
      indexedPageCount === doc.pages.length ? 'available' : 'progressive',
    );
    expect(doc?.scene?.pdfiumObjectIndex?.pages?.[doc.pages?.[0]?.id]?.objects?.some((object: any) => object.typeName === 'text')).toBe(true);
    expect(doc?.scene?.engineInterface?.engines?.some((engine: any) => engine.adapter === 'PdfiumWorkerEngine')).toBe(true);
    expect(doc?.scene?.engineInterface?.engines?.find((engine: any) => engine.adapter === 'PdfiumWorkerEngine')?.status).toBe('active-for-native-page-object-export');
    expect(doc?.exportPlan?.implementationPlan?.activeEngine?.id).toBe('pdfium-wasm');
  });

  test('PDF import preserves concrete standard font traits from pdf.js font objects', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('true-edit-colored-background.pdf'));
    await selectAllObjects(page);
    await expect.poll(
      () => sourceTextVisible(page, 'ORIGINAL'),
      { timeout: 30_000 },
    ).toBe(true);

    const { bytes } = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'true-edit-font-project',
    );

    const project = JSON.parse(bytes.toString('utf8'));
    const doc = project.docs?.[0];
    const firstPageId = doc?.pages?.[0]?.id;
    const titleRun = doc?.scene?.pages?.[firstPageId]?.textRuns?.find((run: any) => run.text === 'ORIGINAL');

    expect(titleRun).toBeTruthy();
    expect(titleRun?.sourceFontName).toBe('Helvetica-Bold');
    expect(titleRun?.embeddedFontFamily).toBe('Helvetica-Bold');
    expect(titleRun?.fontKey).toBe('helveticaBold');
    expect(titleRun?.fontWeight).toBe('700');
    expect(titleRun?.fontFamily).toBeUndefined();
  });

  test('PDF export exposes a machine-readable true-object edit report for the last export', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Diagnostic true edit');
    await editor.press('Control+Enter');

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-diagnostics',
    );
    const text = await extractPdfText(bytes);
    expect(text).toContain('Diagnostic true edit');
    expect(text).not.toContain('Hello World');

    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(report?.mutablePlan).toBe(true);
    expect(report?.activeEngine).toBe('pdfium-wasm');
    expect(report?.primaryEnginePlan).toBe('pdfium-wasm');
    expect(report?.engineInterface?.requiredMethods).toContain('replaceText');
    expect(report?.engineInterface?.engines?.some((engine: any) => engine.adapter === 'LegacyPdfPatchEngine')).toBe(true);
    expect(report?.implementationPlan?.planB?.id).toMatch(/pdfium/i);
    expect(report?.implementationPlan?.planC?.canBuildInHouseIfLibrariesFail ?? report?.canBuildInHouseIfLibrariesFail).toBeTruthy();
    expect(report?.summary?.textEdits).toBe(1);
    expect(report?.summary?.trueObjectEdits, JSON.stringify(report?.transactions)).toBe(1);
    expect(report?.summary?.legacyStreamRemovals).toBe(0);
    expect(report?.summary?.appearanceFallbacks).toBe(0);
    expect(report?.operations?.some((op: any) => (
      op.type === 'text' &&
      op.engine === 'pdfium-wasm' &&
      op.fidelity === 'true-object-edit' &&
      op.sourceRemoved === false &&
      op.replacementDrawn === false &&
      op.mutationMode === 'pdfium-session-page-object'
    ))).toBe(true);
  });

  test('text typing stays local until Enter commits the native object atomically', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('true-edit-colored-background.pdf'));

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    const baseRevision = await page.evaluate(
      () => Number((window as any).__fernworkPdfSession?.revision || 0),
    );
    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('LIVE-42');
    await expect(editor).toBeFocused();

    // Typing updates the local editor draft. The committed document projection
    // and durable workspace storage change only after Enter.
    await expect(editor).toHaveValue('LIVE-42');
    expect(await workspaceHasTextEdit(page, 'LIVE-42')).toBe(false);
    await expect(editor).toBeFocused();

    // While the editor is live, PDFium draws the draft into overlays over the
    // tiles (PDF-F1): no DOM cover masks the native source glyphs. The
    // overlays go after the true PDFium commit has painted.
    await expect(page.locator('canvas[data-text-edit-overlay]').first()).toBeAttached();
    await expect(page.locator('.oo-pdf-text-cover')).toHaveCount(0);
    await editor.press('Control+Enter');
    await expect.poll(
      () => workspaceHasTextEdit(page, 'LIVE-42'),
      { timeout: 30_000 },
    ).toBe(true);
    await expect(page.locator('.oo-pdf-text-cover')).toHaveCount(0);

    await expect(editor).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);
    await expect.poll(
      () => workspaceHasTextEdit(page, 'LIVE-42'),
      { timeout: 30_000 },
    ).toBe(true);

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-live-model',
    );
    const text = await extractPdfText(bytes);
    expect(text).toContain('LIVE-42');
    expect(text).not.toContain('ORIGINAL');
  });

  test('pan mode preserves the live PDFium revision without invoking legacy auto-apply', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await prepareAutoApply(page, 20, 250);

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await expect.poll(() => visibleEditHandleCount(page), { timeout: 5_000 }).toBeGreaterThan(0);
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Pan preview true edit');
    await editor.press('Control+Enter');

    await expect.poll(
      () => workspaceHasTextEdit(page, 'Pan preview true edit'),
      { timeout: 5_000 },
    ).toBe(true);
    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    await expect(page.locator('.oo-pdf-apply-status')).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);

    await page.getByRole('button', { name: /^Pan$/ }).click();
    await expect(page.getByRole('button', { name: /^Pan$/ })).toHaveClass(/is-active/);
    await expect.poll(() => visibleEditHandleCount(page), { timeout: 5_000 }).toBe(0);

    const applyReport = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
    expect(applyReport?.activeEngine).toBe('pdfium-wasm');
    expect(applyReport?.summary?.trueObjectEdits).toBe(1);
    expect(applyReport?.summary?.appearanceFallbacks).toBe(0);
    const sessionState = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(sessionState?.renderer).toBe('pdfium-session');
    expect(sessionState?.revision).toBe(baseRevision + 1);

    await selectAllObjects(page);
    await expect.poll(() => editedTextVisible(page, 'Pan preview true edit'), { timeout: 30_000 }).toBe(true);

    await page.keyboard.press('Control+Z');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 2);
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'pan-session-undo',
    );
    expect(await extractPdfText(bytes)).toContain('Hello World');
    expect(await extractPdfText(bytes)).not.toContain('Pan preview true edit');
  });

  test('comment overlays float outside the page and do not require apply', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await addCommentAnnotation(page, 'No apply overlay comment');

    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    const popover = await page.locator('.oo-pdf-comment-popover').first().evaluate((node: Element) => {
      const el = node as HTMLElement;
      const rect = el.getBoundingClientRect();
      return {
        position: getComputedStyle(el).position,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    expect(popover.position).toBe('fixed');
    expect(popover.left).toBeGreaterThanOrEqual(0);
    expect(popover.right).toBeLessThanOrEqual(popover.viewportWidth);
    expect(popover.top).toBeGreaterThanOrEqual(0);
    expect(popover.bottom).toBeLessThanOrEqual(popover.viewportHeight);

    const commentHitbox = await page.locator('.oo-pdf-object.type-comment').first().boundingBox();
    expect(commentHitbox).toBeTruthy();
    expect(commentHitbox!.width).toBeLessThanOrEqual(32);
    expect(commentHitbox!.height).toBeLessThanOrEqual(32);
    // Semantic mode removes the native icon from the PDFium base raster; one
    // DOM marker is authoritative so the complete object moves during drag.
    await expect(page.locator('.oo-pdf-comment-marker')).toHaveCount(1);

    await page.getByRole('button', { name: /^Pan$/ }).click();
    await expect(page.locator('.oo-pdf-object.type-comment')).toBeVisible();
    await expect.poll(() => workspaceAnnotationTexts(page), { timeout: 5_000 }).toContain('No apply overlay comment');
  });

  test('comment minimize preserves the active tool context', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await addCommentAnnotation(page, 'Tool context comment');
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-comment-popover')).toBeVisible();
    await page.locator('.oo-pdf-comment-popover button[aria-label="Minimize comment"]').click();
    const canvasTools = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    const addTool = canvasTools.locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button');
    await expect(canvasTools.getByRole('button', { name: 'Edit PDF', exact: true })).toHaveClass(/is-active/);
    await expect(addTool).not.toHaveClass(/is-active/);

    await selectPdfTool(page, 'Comment');
    await page.locator('.oo-pdf-object.type-comment').click();
    await expect(page.locator('.oo-pdf-comment-popover')).toBeVisible();
    await page.locator('.oo-pdf-comment-popover button[aria-label="Minimize comment"]').click();
    await expect(addTool).toHaveClass(/is-active/);
    await expect(addTool).toContainText('Comment');
  });

  test('overlay add tools keep existing overlays visible without blocking placement', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await drawRectAnnotation(page, 96, 96, 156, 136);
    const rectObject = page.locator('.oo-pdf-object.type-rect').first();
    await expect(rectObject).toBeVisible();

    await selectPdfTool(page, 'Comment');
    await expect(rectObject).toBeVisible();
    await expect(rectObject).toHaveCSS('pointer-events', 'none');

    const box = await rectObject.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
  });

  test('mobile touch drag draws shape annotations while select mode keeps native scroll gestures', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const touch = await enableTouchInput(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    const touchActions = await page.evaluate(() => {
      const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
      const surface = document.querySelector('.oo-pdf-page-surface') as HTMLElement;
      return {
        viewport: getComputedStyle(viewport).touchAction,
        surface: getComputedStyle(surface).touchAction,
      };
    });
    expect(touchActions.viewport).not.toBe('none');
    expect(touchActions.surface).not.toBe('none');

    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.scrollIntoViewIfNeeded();
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    await dispatchTouchDrag(touch, {
      x: surfaceBox!.x + 36,
      y: surfaceBox!.y + 36,
    }, {
      x: surfaceBox!.x + 36,
      y: surfaceBox!.y + 128,
    });
    await expect(page.locator('.oo-pdf-selection-marquee')).toHaveCount(0);

    await selectPdfTool(page, 'Rect');
    const drawSurfaceBox = await surface.boundingBox();
    expect(drawSurfaceBox).toBeTruthy();
    await dispatchTouchDrag(touch, {
      x: drawSurfaceBox!.x + 58,
      y: drawSurfaceBox!.y + 58,
    }, {
      x: drawSurfaceBox!.x + 142,
      y: drawSurfaceBox!.y + 114,
    });
    const rectObject = page.locator('.oo-pdf-object.type-rect').first();
    await expect(rectObject).toBeVisible({ timeout: 5_000 });
    const drawn = await rectObject.boundingBox();
    expect(drawn?.width || 0).toBeGreaterThan(20);
    expect(drawn?.height || 0).toBeGreaterThan(12);
  });

  test('delete key removes selected overlays and source edit objects in select mode', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await addSmallRectAnnotation(page);
    await selectAllObjects(page);
    await page.locator('.oo-pdf-object.type-rect').first().click();
    await page.keyboard.press('Delete');
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(0);

    const sourceId = await page.locator('.oo-pdf-textbox').first().evaluate(node => (node as HTMLElement).dataset.sourceId || '');
    await page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).click();
    await page.keyboard.press('Delete');
    await expect(page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`)).toHaveCount(0);
    await expect(page.locator(`.oo-pdf-text-cover[data-source-id="${sourceId}"]`)).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(async (id: string) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('oo-pdf-workbench', 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        try {
          const record = await new Promise<any>((resolve, reject) => {
            const tx = db.transaction('workspaces', 'readonly');
            const req = tx.objectStore('workspaces').get('default');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          return Boolean(record?.docs?.some((doc: any) => doc.textEdits?.[id]?.deleted === true));
        } finally {
          db.close();
        }
      }, sourceId),
      { timeout: 10_000 },
    ).toBe(true);
  });

  test('layers inspector closes locally and reopens from the toolbar', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await page.getByRole('button', { name: /^Properties$/ }).click();
    await expect(page.locator('.oo-pdf-inspector')).toBeVisible();
    await page.getByRole('button', { name: 'Close layers', exact: true }).click();
    await expect(page.locator('.oo-pdf-inspector')).toHaveCount(0);
    await openLayers(page);
    await expect(page.locator('.oo-pdf-inspector')).toBeVisible();
  });

  test('layer row toggles details without opening comment popovers', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await addCommentAnnotation(page, 'Layer-only toggle');

    await page.locator('.oo-pdf-comment-popover button[aria-label="Minimize comment"]').click();
    await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);

    const panel = await openLayers(page, 'Layers');
    const layerItem = panel.locator('.oo-pdf-layer-item').filter({ hasText: 'Comment' }).first();
    const layerRow = layerItem.locator('.oo-pdf-layer-row').first();
    await expect(layerRow).toBeVisible();
    // A Layers row selects the object and shows its details on Properties.
    await layerRow.click();
    await expect(panel.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(layerRow).toHaveAttribute('aria-pressed', 'true');
    await expect(layerRow).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
    // A single selection keeps its details open on Properties; clicking its row
    // again must still not open the comment popover.
    await layerRow.click();
    await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
    await expect(layerRow).toHaveAttribute('aria-expanded', 'true');
    await panel.getByRole('tab', { name: 'Layers', exact: true }).click();
    await layerRow.click();
    await expect(layerRow).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
  });

  test('a PDF the system hands over again shows its open copy instead of a duplicate', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'form-simple.pdf');
    await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('form-simple.pdf');
    // What the file manager / installed app / native host route dispatches.
    const handOver = (name: string, base64: string) => page.evaluate(({ name, base64 }) => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const file = new File([bytes], name, { type: 'application/pdf' });
      document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file } }));
    }, { name, base64 });
    await handOver('text-basic.pdf', readFileSync(fixturePath('text-basic.pdf')).toString('base64'));
    await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('text-basic.pdf');
    await expect(page.locator('.toast').filter({ hasText: 'text-basic.pdf is already open.' })).toBeVisible();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    // Same name, different content: a separate document.
    await handOver('text-basic.pdf', readFileSync(fixturePath('form-simple.pdf')).toString('base64'));
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(3);
  });

  test('same PDF can be reopened after its document tab is closed', async ({ page }) => {
    await openPdfTools(page, 'document');
    const pdf = fixturePath('text-basic.pdf');
    await uploadPdf(page, pdf);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);

    await clickInDocumentMenu(page.locator('.oo-pdf-doc-close').first());
    await expect(page.locator('.oo-pdf-empty')).toBeVisible({ timeout: 5_000 });

    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(pdf);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-doc-tab').first()).toContainText('text-basic.pdf');
  });

  test('applying source edits preserves live overlay annotations', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await addCommentAnnotation(page, 'Keep this comment live');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThanOrEqual(1);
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
    await editor.fill('Source edit with live overlay');
    await editor.press('Control+Enter');

    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);

    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
    await expect.poll(() => workspaceAnnotationTexts(page), { timeout: 5_000 }).toContain('Keep this comment live');
    await page.locator('.oo-pdf-object.type-comment').click();
    await expect(page.locator('.oo-pdf-comment-popover textarea')).toHaveValue('Keep this comment live');
  });

  test('multi-select drag moves all selected overlay objects away from their original positions', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await drawRectAnnotation(page, 96, 96, 154, 138);
    await drawRectAnnotation(page, 188, 108, 250, 152);
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);

    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    await page.mouse.move(surfaceBox!.x + 72, surfaceBox!.y + 72);
    await page.mouse.down();
    await page.mouse.move(surfaceBox!.x + 282, surfaceBox!.y + 180, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible({ timeout: 5_000 });

    const before = await page.locator('.oo-pdf-object.type-rect').evaluateAll(nodes => (
      nodes.map(node => {
        const rect = (node as HTMLElement).getBoundingClientRect();
        return { left: rect.left, top: rect.top };
      })
    ));
    const multi = await page.locator('.oo-pdf-multi-selection').boundingBox();
    expect(multi).toBeTruthy();
    await page.mouse.move(multi!.x + multi!.width / 2, multi!.y + multi!.height / 2);
    await page.mouse.down();
    await page.mouse.move(multi!.x + multi!.width / 2 + 86, multi!.y + multi!.height / 2 + 42, { steps: 8 });
    await page.mouse.up();

    const after = await page.locator('.oo-pdf-object.type-rect').evaluateAll(nodes => (
      nodes.map(node => {
        const rect = (node as HTMLElement).getBoundingClientRect();
        return { left: rect.left, top: rect.top };
      })
    ));
    expect(after).toHaveLength(2);
    for (let index = 0; index < after.length; index += 1) {
      expect(after[index].left - before[index].left).toBeGreaterThan(60);
      expect(after[index].top - before[index].top).toBeGreaterThan(25);
    }
  });

  test('high zoom uses visible high-resolution page tiles over the capped base canvas', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    for (let i = 0; i < 24; i += 1) await clickZoom(page, 'in');

    // While the zoom settles, mounted tiles are only rescaled by CSS and tiles
    // of the previous zoom stay underneath (is-retained); sample the current
    // tiles once they are the settled high-resolution raster.
    const tileRatios = () => page.evaluate(() => {
      const base = document.querySelector('.oo-pdf-page-canvas') as HTMLCanvasElement | null;
      const tile = document.querySelector('.oo-pdf-page-tile.is-ready:not(.is-retained)') as HTMLCanvasElement | null;
      if (!tile) return null;
      const baseCssWidth = parseFloat(base?.style.width || '0') || base?.clientWidth || 1;
      const tileCssWidth = parseFloat(tile.style.width || '0') || tile.clientWidth || 1;
      return {
        baseRatio: (base?.width || 1) / Math.max(1, baseCssWidth),
        tileRatio: tile.width / Math.max(1, tileCssWidth),
      };
    });
    await expect.poll(async () => {
      const ratios = await tileRatios();
      return ratios ? ratios.tileRatio / ratios.baseRatio : 0;
    }, { timeout: 30_000 }).toBeGreaterThan(1.4);
    const ratios = (await tileRatios())!;
    expect(ratios.tileRatio).toBeGreaterThan(ratios.baseRatio * 1.4);
  });

  test('vector edges remain device-sharp at 1200% zoom on a 2x display', async ({ page }, testInfo) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'true-edit-vector-logo.pdf');

    // 1200 % was the highest zoom, thirty Zoom in clicks reached it; since PDF-F54 they go on to 6400 %.
    const zoomLevel = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
    if (await zoomLevel.getAttribute('aria-expanded') !== 'true') await zoomLevel.click();
    const zoomField = page.getByLabel('Zoom percent', { exact: true }).filter({ visible: true }).first();
    await zoomField.fill('1200');
    await zoomField.press('Enter');
    if (await zoomLevel.getAttribute('aria-expanded') === 'true') await zoomLevel.click();
    await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: '1200%', exact: true })).toBeVisible();

    // The label updates inside the compositor transaction; sheet geometry is
    // committed once after its 100 ms settle window. Scroll using that
    // committed geometry, not the deliberately stale in-gesture dimensions.
    await expect.poll(() => page.locator('.oo-pdf-sheet[data-page-index="0"]').evaluate(
      (sheet: HTMLElement) => (parseFloat(sheet.style.width) || sheet.clientWidth) / 420,
    )).toBeCloseTo(12, 2);

    await page.evaluate(() => {
      const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
      const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]') as HTMLElement | null;
      if (!viewport || !sheet) throw new Error('PDF viewport is unavailable.');
      const zoom = (parseFloat(sheet.style.width) || sheet.clientWidth) / 420;
      const viewportRect = viewport.getBoundingClientRect();
      const sheetRect = sheet.getBoundingClientRect();
      viewport.scrollLeft += sheetRect.left + (70 * zoom) - viewportRect.left - (viewport.clientWidth / 2);
      viewport.scrollTop += sheetRect.top + (120 * zoom) - viewportRect.top - (viewport.clientHeight / 2);
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    await expect.poll(
      () => page.evaluate(() => (
        [...document.querySelectorAll('canvas.oo-pdf-page-tile.is-ready:not(.is-retained)')]
          .some((node) => {
            const tile = node as HTMLCanvasElement;
            const x = Number(tile.dataset.tileX);
            const y = Number(tile.dataset.tileY);
            const w = Number(tile.dataset.tileW);
            const h = Number(tile.dataset.tileH);
            return x <= 70 && x + w >= 70 && y <= 120 && y + h >= 120;
          })
      )),
      { timeout: 30_000 },
    ).toBe(true);

    const sharpness = await page.evaluate(() => {
      const edgeX = 70;
      const edgeY = 120;
      const tile = [...document.querySelectorAll('canvas.oo-pdf-page-tile.is-ready:not(.is-retained)')]
        .map(node => node as HTMLCanvasElement)
        .find((node) => {
          const x = Number(node.dataset.tileX);
          const y = Number(node.dataset.tileY);
          const w = Number(node.dataset.tileW);
          const h = Number(node.dataset.tileH);
          return x <= edgeX && x + w >= edgeX && y <= edgeY && y + h >= edgeY;
        });
      if (!tile) throw new Error('High-resolution tile covering the vector edge is unavailable.');
      const context = tile.getContext('2d');
      if (!context) throw new Error('Tile canvas context is unavailable.');
      const tileX = Number(tile.dataset.tileX);
      const tileY = Number(tile.dataset.tileY);
      const tileW = Number(tile.dataset.tileW);
      const tileH = Number(tile.dataset.tileH);
      const scaleX = tile.width / tileW;
      const scaleY = tile.height / tileH;
      const boundaryX = Math.round((edgeX - tileX) * scaleX);
      const sampleY = Math.max(0, Math.min(tile.height - 1, Math.round((edgeY - tileY) * scaleY)));
      const startX = Math.max(0, boundaryX - 12);
      const sampleWidth = Math.min(tile.width - startX, 25);
      const pixels = context.getImageData(startX, sampleY, sampleWidth, 1).data;
      const colors = Array.from({ length: sampleWidth }, (_, index) => [
        pixels[index * 4],
        pixels[index * 4 + 1],
        pixels[index * 4 + 2],
      ]);
      const average = (from: number, to: number) => [0, 1, 2].map(channel => {
        const values = colors.slice(from, to).map(color => color[channel]);
        return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
      });
      const left = average(0, 7);
      const right = average(sampleWidth - 7, sampleWidth);
      const distance = (a: number[], b: number[]) =>
        Math.max(...a.map((value, channel) => Math.abs(value - b[channel])));
      let transitionWidth = 0;
      let currentTransition = 0;
      for (const color of colors) {
        const intermediate = distance(color, left) > 8 && distance(color, right) > 8;
        currentTransition = intermediate ? currentTransition + 1 : 0;
        transitionWidth = Math.max(transitionWidth, currentTransition);
      }
      const cssWidth = parseFloat(tile.style.width) || tile.clientWidth;
      return {
        devicePixelRatio: window.devicePixelRatio,
        renderScale: Number(tile.dataset.renderScale),
        sourcePixelsPerCssPixel: tile.width / cssWidth,
        contrast: distance(left, right),
        transitionWidth,
        renderEngine: tile.dataset.renderEngine,
      };
    });

    expect(sharpness.devicePixelRatio).toBe(2);
    expect(sharpness.renderEngine).toBe('pdfium-session');
    expect(sharpness.renderScale).toBe(24);
    expect(sharpness.sourcePixelsPerCssPixel).toBeGreaterThanOrEqual(1.99);
    expect(sharpness.contrast).toBeGreaterThan(30);
    expect(sharpness.transitionWidth).toBeLessThanOrEqual(2);
    testInfo.annotations.push({
      type: 'vector-fidelity',
      description: `1200% at ${sharpness.devicePixelRatio}x DPR: ${sharpness.renderScale}x PDFium tile, ${sharpness.transitionWidth}px edge transition`,
    });
  });

  test('committed moved text uses the high-resolution PDFium raster instead of a DOM snapshot', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    const sourceId = await page.locator('.oo-pdf-textbox').first().evaluate(node => (node as HTMLElement).dataset.sourceId || '');
    const box = page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`);
    const before = await box.boundingBox();
    expect(before).toBeTruthy();
    await prepareAutoApply(page, 20, 5000);
    await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
    await page.mouse.down();
    await page.mouse.move(before!.x + before!.width / 2 + 42, before!.y + before!.height / 2 + 18, { steps: 5 });
    await page.mouse.up();

    await waitForAutoApply(page, 1);
    const imageSelector = `.oo-pdf-textbox[data-source-id="${sourceId}"] img.oo-pdf-text-snapshot`;
    await expect(page.locator(imageSelector)).toHaveCount(0);

    for (let i = 0; i < 18; i += 1) await clickZoom(page, 'in');
    await page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).scrollIntoViewIfNeeded();
    // Tiles of the previous zoom stay underneath (is-retained) until the new
    // ones cover the view; fidelity is a property of the current tiles.
    // While the zoom settles, the mounted tiles are only rescaled by CSS (the
    // tile resolution follows the settled zoom), so wait for the settled,
    // re-rendered tiles instead of sampling one mid-transition.
    const currentTileFidelity = () => page.locator('.oo-pdf-page-tile.is-ready:not(.is-retained)').evaluateAll(nodes => {
      const tile = nodes[0] as HTMLCanvasElement | undefined;
      if (!tile) return null;
      const cssWidth = parseFloat(tile.style.width) || tile.clientWidth;
      return {
        renderEngine: tile.dataset.renderEngine,
        renderScale: Number(tile.dataset.renderScale),
        sourcePixelsPerCssPixel: tile.width / Math.max(1, cssWidth),
      };
    });
    await expect.poll(
      async () => (await currentTileFidelity())?.sourcePixelsPerCssPixel ?? 0,
      { timeout: 30_000 },
    ).toBeGreaterThan(1);
    const tileFidelity = (await currentTileFidelity())!;
    expect(tileFidelity.renderEngine).toBe('pdfium-session');
    expect(tileFidelity.renderScale).toBeGreaterThan(1);
    expect(tileFidelity.sourcePixelsPerCssPixel).toBeGreaterThan(1);
  });

  test('live session commit preserves zoom level and viewport position', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    const baseRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await editor.fill('Viewport apply edit');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 30_000 },
    ).toBe(baseRevision + 1);

    for (let i = 0; i < 12; i += 1) await clickZoom(page, 'in');
    // A zoom shows a scaled preview first. Its end turns the preview into scrolling: the number changes (by 124 here), the picture does
    // not. Scrolled within the preview, the numbers alone said the view had moved (third landing, 2026-12-26).
    await expect.poll(() => page.locator('.oo-pdf-page-stack').evaluate(node => (node as HTMLElement).style.transform)).toBe('');
    const shown = () => page.evaluate(() => {
      const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect(), sheet = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
      return { x: sheet.left - view.left, y: sheet.top - view.top };
    });
    const before = await page.evaluate(() => {
      const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
      viewport.scrollLeft = Math.min(260, viewport.scrollWidth - viewport.clientWidth);
      viewport.scrollTop = Math.min(220, viewport.scrollHeight - viewport.clientHeight);
      return {
        zoom: document.querySelector('.oo-pdf-zoom-level')?.textContent || '',
        left: viewport.scrollLeft,
        top: viewport.scrollTop,
      };
    });

    const placed = await shown();

    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision),
      { timeout: 10_000 },
    ).toBe(baseRevision + 1);
    // Longer than a zoom takes to settle.
    await page.waitForTimeout(500);

    const after = await page.evaluate(() => {
      const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
      return {
        zoom: document.querySelector('.oo-pdf-zoom-level')?.textContent || '',
        left: viewport.scrollLeft,
        top: viewport.scrollTop,
      };
    });
    expect(after.zoom).toBe(before.zoom);
    expect(Math.abs(after.left - before.left)).toBeLessThanOrEqual(6);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(6);
    const still = await shown();
    expect(Math.abs(still.x - placed.x), 'the page stays where it is seen').toBeLessThanOrEqual(6);
    expect(Math.abs(still.y - placed.y), 'the page stays where it is seen').toBeLessThanOrEqual(6);
  });

  test('PDFium export keeps the current dragged text position', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Moved true edit');
    await editor.press('Control+Enter');

    const edited = page.locator('.oo-pdf-textbox.is-edited').first();
    const box = await edited.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 80, box!.y + box!.height / 2 + 34, { steps: 6 });
    await page.mouse.up();

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-dragged-position',
    );
    const text = await extractPdfText(bytes);
    expect(text).toContain('Moved true edit');
    expect(text).not.toContain('Hello World');

    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    const op = report?.operations?.find((operation: any) => operation.sourceId && operation.replacementText === 'Moved true edit');
    expect(op?.targetBounds?.left).toBeGreaterThan((op?.bounds?.left || 0) + 15);
    expect(op?.targetBounds?.top).toBeLessThan((op?.bounds?.top || 0) - 5);
    expect(op?.replacementBounds?.left).toBeGreaterThan((op?.bounds?.left || 0) + 15);
  });

  test('PDFium text replacement preserves the original vertical baseline', async ({ page }) => {
    const originalTransform = await pdfTextTransform(
      readFileSync(fixturePath('text-basic.pdf')),
      'Hello World',
    );
    expect(originalTransform).toBeTruthy();
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Baseline stays put');
    await editor.press('Control+Enter');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-baseline-stability',
    );

    const replacementTransform = await pdfTextTransform(exported.bytes, 'Baseline stays put');
    expect(replacementTransform).toBeTruthy();
    // Glyph ink bounds legitimately differ when letters with descenders are
    // introduced. The text matrix origin is the actual PDF baseline.
    expect(Math.abs(replacementTransform[4] - originalTransform[4])).toBeLessThan(0.25);
    expect(Math.abs(replacementTransform[5] - originalTransform[5])).toBeLessThan(0.25);
    expect(Math.hypot(replacementTransform[0], replacementTransform[1]))
      .toBeCloseTo(Math.hypot(originalTransform[0], originalTransform[1]), 2);

    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    const op = report?.operations?.find((operation: any) => operation.sourceId && operation.replacementText === 'Baseline stays put');
    expect(report?.activeEngine).toBe('pdfium-wasm');
    expect(op?.targetBounds).toBeTruthy();
  });

  test('rotated page text edit keeps canonical source geometry through export', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    const beforeRotationSessionId = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.sessionId,
    );

    await page.getByRole('button', { name: /^Rotate page right$/ }).click();
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkLastPdfRotationNormalize),
      { timeout: 30_000 },
    ).toBeTruthy();
    const normalizedRotation = await page.evaluate(() => (window as any).__fernworkLastPdfRotationNormalize);
    expect(normalizedRotation?.normalEditPath).toBe('semantic-kernel-session');
    expect(normalizedRotation?.pages?.[0]?.rotation).toBe(90);
    expect(normalizedRotation?.pages?.[0]?.sourceIndex).toBe(0);
    expect(normalizedRotation?.pages?.[0]?.width).toBeGreaterThan(normalizedRotation?.pages?.[0]?.height);
    expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.sessionId))
      .toBe(beforeRotationSessionId);

    const firstBox = page.locator('.oo-pdf-textbox').first();
    const sourceId = await firstBox.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    const box = page.locator(`.oo-pdf-textbox[data-source-id=${JSON.stringify(sourceId)}]`).first();
    const originalText = await box.evaluate(node => (node as HTMLElement).dataset.sourceText || '');
    expect(originalText).not.toBe('');
    await box.scrollIntoViewIfNeeded();
    await box.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Rotated canonical edit');
    await prepareAutoApply(page, 2000);
    await editor.press('Control+Enter');

    const edited = page.locator('.oo-pdf-textbox.is-edited').first();
    const rect = await edited.boundingBox();
    expect(rect).toBeTruthy();
    await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect!.x + rect!.width / 2 - 64, rect!.y + rect!.height / 2 + 36, { steps: 6 });
    await page.mouse.up();
    const applyReport = await waitForAutoApply(page, 1);

    const { path, bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-rotated-canonical-geometry',
    );
    const text = await extractPdfText(bytes);
    expect(text).toContain('Rotated canonical edit');
    expect(text).not.toContain(originalText);

    expect(applyReport?.summary?.trueObjectEdits).toBeGreaterThanOrEqual(1);
    expect(applyReport?.summary?.appearanceFallbacks).toBe(0);
    expect(applyReport?.summary?.replacementOverlays).toBe(0);
    expect(applyReport?.summary?.regionRasterFallbacks).toBe(0);
    expect(await pdfImageCount(path)).toBe(0);
  });

  test('rotated custom-font inline edit applies as a true object edit without duplicate source text', async ({ page }) => {
    await openPdfTools(page, 'document');
    const pdfPath = privatePdf('coloured-form');
    test.skip(!existsSync(pdfPath), MISSING_PRIVATE_PDF);
    await uploadPdf(page, pdfPath);

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(20);

    // Keep the old portrait overview raster around long enough to prove that
    // committed native page geometry does not wait for its debounced repaint.
    await page.evaluate(() => { (window as any).__fernworkPdfPageRenderDelayMs = 10_000; });
    await page.getByRole('button', { name: /^Rotate page right$/ }).click();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkLastPdfRotationNormalize),
      { timeout: 30_000 },
    ).toBeTruthy();

    // The diagnostic records the committed native rotation before React has
    // remounted its editable handles. Wait for that UI boundary as well.
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-page-structure-busy', 'false');
    await expect.poll(
      () => page.evaluate(async () => {
        const readGeometry = () => {
          const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]');
          const surface = sheet?.querySelector('.oo-pdf-page-surface');
          if (!sheet || !surface) return null;
          const sheetRect = sheet.getBoundingClientRect();
          const surfaceRect = surface.getBoundingClientRect();
          return {
            sheet: { x: sheetRect.x, y: sheetRect.y, width: sheetRect.width, height: sheetRect.height },
            surface: { x: surfaceRect.x, y: surfaceRect.y, width: surfaceRect.width, height: surfaceRect.height },
          };
        };
        const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const first = readGeometry();
        await frame();
        const second = readGeometry();
        await frame();
        const third = readGeometry();
        if (!first || !second || !third) return false;
        const stable = (
          a: { x: number; y: number; width: number; height: number },
          b: { x: number; y: number; width: number; height: number },
        ) =>
          Math.abs(a.x - b.x) < 0.25 && Math.abs(a.y - b.y) < 0.25 &&
          Math.abs(a.width - b.width) < 0.25 && Math.abs(a.height - b.height) < 0.25;
        return first.sheet.width > first.sheet.height && first.surface.width > first.surface.height &&
          second.sheet.width > second.sheet.height && second.surface.width > second.surface.height &&
          third.sheet.width > third.sheet.height && third.surface.width > third.surface.height &&
          stable(first.sheet, second.sheet) && stable(second.sheet, third.sheet) &&
          stable(first.surface, second.surface) && stable(second.surface, third.surface);
      }),
      { timeout: 2_000 },
    ).toBe(true);

    expect(await page.locator(
      '.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-canvas',
    ).evaluate((canvas: HTMLCanvasElement) => canvas.width < canvas.height)).toBe(true);

    const targetBox = page.locator(
      '.oo-pdf-sheet[data-page-index="0"] .oo-pdf-textbox[data-source-text="Allgemeine Angaben"]',
    ).first();
    await expect(targetBox).toBeVisible({ timeout: 30_000 });
    const targetId = await targetBox.getAttribute('data-source-id');
    expect(targetId).toBeTruthy();
    await expect(targetBox).toHaveAttribute('data-source-id', targetId!);
    await expect(targetBox).toHaveAttribute('data-source-text', 'Allgemeine Angaben');
    await targetBox.scrollIntoViewIfNeeded();
    expect(await targetBox.evaluate(node => {
      const box = node.getBoundingClientRect();
      const surface = node.closest('.oo-pdf-page-surface')?.getBoundingClientRect();
      return Boolean(surface && box.left >= surface.left - 0.5 && box.top >= surface.top - 0.5 &&
        box.right <= surface.right + 0.5 && box.bottom <= surface.bottom + 0.5);
    })).toBe(true);
    await targetBox.dblclick();
    const editor = targetBox.locator('textarea');
    await expect(editor).toBeVisible({ timeout: 5_000 });
    await expect(editor).toHaveValue('Allgemeine Angaben');
    expect(await editor.evaluate(node => node.closest('.oo-pdf-textbox')?.getAttribute('data-source-id')))
      .toBe(targetId);
    await page.evaluate(() => { delete (window as any).__fernworkPdfPageRenderDelayMs; });
    await editor.fill('test');
    await prepareAutoApply(page, 2000);
    await editor.press('Control+Enter');

    const editedBox = await page.locator('.oo-pdf-textbox.is-edited').first().boundingBox();
    expect(editedBox).toBeTruthy();
    expect(editedBox!.height).toBeLessThan(60);

    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    await waitForAutoApply(page, 1);

    await expect.poll(
      () => page.evaluate(() => {
        const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]');
        const texts = [...(sheet?.querySelectorAll('.oo-pdf-textbox') || [])]
          .map(node => {
            const element = node as HTMLElement;
            return element.dataset.currentText || element.dataset.sourceText || '';
          });
        return {
          oldCount: texts.filter(text => text.includes('Allgemeine Angaben')).length,
          testCount: texts.filter(text => text.includes('test')).length,
        };
      }),
      { timeout: 30_000 },
    ).toEqual({ oldCount: 0, testCount: 1 });

    const report = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
    expect(report?.summary?.appearanceFallbacks).toBe(0);
    expect(report?.summary?.replacementOverlays).toBe(0);
  });

  test('moved text stays PDF text instead of rasterizing the preview snapshot', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    const box = page.locator('.oo-pdf-textbox').first();
    const before = await box.boundingBox();
    expect(before).toBeTruthy();
    await prepareAutoApply(page);
    await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
    await page.mouse.down();
    await page.mouse.move(before!.x + before!.width / 2 + 72, before!.y + before!.height / 2 + 28, { steps: 6 });
    await page.mouse.up();
    const applyReport = await waitForAutoApply(page, 1);

    await addSmallRectAnnotation(page);

    const { path, bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-legacy-vector-text',
    );
    const text = await extractPdfText(bytes);
    expect(text).toContain('Hello World');

    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(applyReport?.summary?.trueObjectEdits || 0).toBeGreaterThanOrEqual(1);
    expect(report?.summary?.appearanceFallbacks || 0).toBe(0);
    expect(report?.summary?.regionRasterFallbacks).toBe(0);
    expect(await pdfImageCount(path)).toBe(0);
  });
});
