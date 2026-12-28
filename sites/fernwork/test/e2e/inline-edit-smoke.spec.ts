import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { openPdfTools, uploadPdf, clickAndDownload, extractPdfText, parsePdf, clickZoom, selectAllObjects, selectPdfTool, rotatePage } from './util';

const repeatArtifactPrefix = (name: string) => {
  const info = test.info();
  return `${name}-${info.project.name}-r${info.repeatEachIndex}`;
};

async function sourceTextBox(page: any, text: string) {
  await expect.poll(() => page.locator('.oo-pdf-textbox').evaluateAll((nodes, needle) => (
    nodes.some(node => (node as HTMLElement).dataset.sourceText?.includes(String(needle)))
  ), text), { timeout: 30_000 }).toBe(true);
  const sourceId = await page.locator('.oo-pdf-textbox').evaluateAll((nodes, needle) => (
    (nodes.find(node => (node as HTMLElement).dataset.sourceText?.includes(String(needle))) as HTMLElement | undefined)
      ?.dataset.sourceId || ''
  ), text);
  expect(sourceId).not.toBe('');
  return page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).first();
}

test.describe('Session inline editing smoke', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('editor exposes PDFium raster, native text handles, and history controls', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
      'data-render-engine',
      'pdfium-session',
    );
    await selectAllObjects(page);
    await expect.poll(() => page.locator('.oo-pdf-textbox').count()).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Redo' })).toBeVisible();
    expect(errors.filter(error => !/same canvas during multiple render/i.test(error))).toEqual([]);
  });

  test('text handles reflow at zoom and the second page remains navigable', async ({ page }, testInfo) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    // Storage is cleared before every load, so the storage notice is up; it
    // covers the zoom popover above the canvas toolbar until acknowledged.
    const consent = page.locator('#oo-consent-notice');
    if (await consent.isVisible()) await consent.getByRole('button', { name: 'OK', exact: true }).click();
    await selectAllObjects(page);
    const first = page.locator('.oo-pdf-textbox').first();
    await expect(first).toBeVisible();
    const before = await first.evaluate(node => node.getBoundingClientRect().width);
    await clickZoom(page, 'in');
    await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: '112%', exact: true })).toBeVisible();
    await expect.poll(
      () => first.evaluate(node => node.getBoundingClientRect().width),
    ).toBeGreaterThan(before * 1.05);
    const scrollDiagnostic = process.env.FERNWORK_INLINE_SCROLL_DIAG === '1';
    if (scrollDiagnostic) await page.evaluate(() => {
      const state = { active: true, frames: [] as Array<Record<string, unknown>> };
      (window as any).__inlinePageScrollDiagnostic = state;
      const snapshot = (phase: string) => {
        const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
        const stack = document.querySelector<HTMLElement>('.oo-pdf-page-stack');
        const sheets = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet')];
        const input = document.querySelector<HTMLInputElement>('.oo-pdf-page-pill input');
        const surface = document.querySelector('.oo-pdf-page-surface') as any;
        state.frames.push({ at: performance.now(), phase, scrollTop: viewport?.scrollTop ?? null,
          scrollLeft: viewport?.scrollLeft ?? null, clientHeight: viewport?.clientHeight ?? null,
          stackTransform: stack?.style.transform || '',
          zoomInteraction: stack?.getAttribute('data-zoom-interaction') || '',
          zoom: Number(surface?.pdfPageZoom), pill: input?.value || '',
          sheets: phase === 'frame' ? [] : sheets.map(sheet => ({ index: sheet.dataset.pageIndex,
            top: sheet.getBoundingClientRect().top, bottom: sheet.getBoundingClientRect().bottom })) });
      };
      (state as any).snapshot = snapshot;
      snapshot('before-scroll');
      document.querySelector('.oo-pdf-viewport')?.addEventListener('scroll', () => snapshot('scroll'));
      const tick = () => {
        if (!state.active || state.frames.length > 180) return;
        snapshot('frame');
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    try {
      await page.locator('.oo-pdf-sheet[data-page-index="1"]').scrollIntoViewIfNeeded();
      if (scrollDiagnostic) await page.evaluate(() =>
        (window as any).__inlinePageScrollDiagnostic.snapshot('after-scroll-into-view'));
      await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '2 / 2' })).toBeVisible();
    } finally {
      if (scrollDiagnostic) {
        const diagnostic = await page.evaluate(() => {
          const state = (window as any).__inlinePageScrollDiagnostic;
          state.snapshot('final');
          state.active = false;
          return state.frames;
        });
        writeFileSync(testInfo.outputPath('page2-scroll-diagnostic.json'),
          `${JSON.stringify(diagnostic, null, 2)}\n`);
      }
    }
  });

  test('page rotation waits for a pending text edit and preserves both undo steps', async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(message: any, transfer: any = []) {
        if (message?.type === 'applyTransaction' && (window as any).__delayTextCommit) {
          (window as any).__delayTextCommit = false;
          (window as any).__heldTextCommit = true;
          const captured = structuredClone(message);
          setTimeout(() => post.call(this, captured, transfer), 450);
          return;
        }
        post.call(this, message, transfer);
      };
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    const target = await sourceTextBox(page, 'Hello World');
    await target.dblclick();
    const editor = target.locator('textarea');
    await editor.fill('QUEUED TEXT ROTATION');
    const initialRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.evaluate(() => { (window as any).__delayTextCommit = true; });
    await editor.press('Control+Enter');
    // The text commit is in flight (its transaction is held for 450 ms). The
    // rotate button stays usable and the rotation queues behind the edit
    // (checked without auto-retry): a button that turned disabled once the
    // queued commit started could flip between the click's pointerdown and
    // pointerup and silently drop the rotation.
    await expect.poll(() => page.evaluate(() => (window as any).__heldTextCommit === true)).toBe(true);
    const rotateRight = page.getByRole('button', { name: 'Rotate page right', exact: true });
    expect(await rotateRight.isEnabled()).toBe(true);
    await rotateRight.click();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
      .toBe(initialRevision + 2);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing|is-applying-edits/);
    const verify = async (rotation: number, text: string) => {
      const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), repeatArtifactPrefix('queued-text-rotation'));
      expect((await parsePdf(exported.bytes)).getPage(0).getRotation().angle).toBe(rotation);
      expect(await extractPdfText(exported.bytes)).toContain(text);
    };
    await verify(90, 'QUEUED TEXT ROTATION');
    for (const [index, text] of ['QUEUED TEXT ROTATION', 'Hello World'].entries()) {
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
        .toBe(initialRevision + 3 + index);
      await verify(0, text);
    }
    expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
  });

  test('inline text edit remains native after rotating the page', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    const beforeRotation = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await rotatePage(page, 'right');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRotation);
    await expect(page.getByRole('status').filter({ hasText: 'Rotating page' })).toHaveCount(0, {
      timeout: 30_000,
    });
    await selectAllObjects(page);
    await expect.poll(() => page.locator('.oo-pdf-textbox').count()).toBeGreaterThan(0);
    const target = await sourceTextBox(page, 'FINDME');
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('ROTATED');
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(1);
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      repeatArtifactPrefix('inline-rotated'),
    );
    expect(await extractPdfText(bytes)).toContain('ROTATED');
  });

  test('inline text replacement persists through export', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    const target = await sourceTextBox(page, 'Hello World');
    await expect(target).toBeVisible();
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('REPLACED');
    await editor.press('Control+Enter');
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      repeatArtifactPrefix('inline-replaced'),
    );
    expect(await extractPdfText(bytes)).toContain('REPLACED');
  });

  test('selected inline text keeps a dark foreground on a strong visible highlight', async ({ page }) => {
    // PDFium draws the edited line by default (PDF-F1, see the next test); the DOM editor's own ::selection here.
    await page.addInitScript(() => { try { localStorage.setItem('oo-pdf-text-edit-renderer', 'dom'); } catch {} });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    const target = await sourceTextBox(page, 'Hello World');
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toBeVisible();
    const selection = await editor.evaluate((node: HTMLTextAreaElement) => {
      node.focus();
      node.setSelectionRange(0, 5);
      const style = getComputedStyle(node, '::selection');
      const channels = (value: string) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      const luminance = (value: string) => {
        const rgb = channels(value).map(channel => {
          const normalized = channel / 255;
          return normalized <= 0.03928
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      };
      const backgroundLuminance = luminance(style.backgroundColor);
      const foregroundLuminance = luminance(style.color);
      return {
        background: style.backgroundColor,
        foreground: style.color,
        contrast: (Math.max(backgroundLuminance, foregroundLuminance) + 0.05) /
          (Math.min(backgroundLuminance, foregroundLuminance) + 0.05),
        // The page is white: the mark itself must stand out from it, not only the text on it (wave 20).
        againstPaper: 1.05 / (backgroundLuminance + 0.05),
      };
    });
    expect(selection.background).toBe('rgb(91, 141, 239)');
    expect(selection.foreground).toBe('rgb(9, 9, 11)');
    expect(selection.contrast).toBeGreaterThan(5.5);
    expect(selection.againstPaper).toBeGreaterThanOrEqual(3);
  });

  test('PDFium-drawn editor: the selection is the strong highlight over PDFium\'s glyphs (PDF-F1)', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    const target = await sourceTextBox(page, 'Hello World');
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea[data-text-edit-renderer="pdfium"]').first();
    await expect(editor).toBeFocused();
    await expect.poll(() => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || [])
      .some((entry: any) => entry.supported && entry.paintedAt)), { timeout: 20_000 }).toBe(true);
    await editor.evaluate((node: HTMLTextAreaElement) => {
      node.setSelectionRange(0, 5);
      node.dispatchEvent(new Event('selectionchange'));
    });
    const highlight = page.locator('[data-text-edit-renderer="pdfium-caret"] polygon.oo-pdf-positioned-selection');
    await expect(highlight).toHaveCount(1);
    const style = await highlight.evaluate(node => ({ fill: getComputedStyle(node).fill, opacity: Number(getComputedStyle(node).opacity),
      blend: getComputedStyle(node.closest('svg')!).mixBlendMode }));
    // The glyphs stay PDFium's (dark) under the opaque selection blue, multiplied over them (wave 20; the pixels are
    // measured in pdf-text-selection-visible.spec.ts).
    expect(style.fill).toBe('rgb(91, 141, 239)');
    expect(style.opacity).toBe(1);
    expect(style.blend).toBe('multiply');
  });

  test('redaction tool creates an exportable native page annotation', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectPdfTool(page, 'Redact');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + 60, box!.y + 80);
    await page.mouse.down();
    await page.mouse.move(box!.x + 220, box!.y + 130, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1);
    // The file has a title, so Save asks what goes along (pdf-redact-attachments.spec.ts).
    await page.getByRole('button', { name: /^Save PDF$/ }).click();
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save without / }).click(),
      repeatArtifactPrefix('redaction'),
    );
    expect((await parsePdf(bytes)).getPageCount()).toBe(2);
  });

  test('PDF tools metadata describes inline editing and redaction', async ({ page }) => {
    const response = await page.goto('/tools/pdf-tools');
    const description = await page.locator('meta[name="description"]').getAttribute('content');
    expect(description).toMatch(/edit existing PDF text|click-to-edit/i);
    const html = (await response?.text()) || '';
    expect(html).toMatch(/Edit existing PDF text/i);
    expect(html).toMatch(/Redact content/i);
  });
});
