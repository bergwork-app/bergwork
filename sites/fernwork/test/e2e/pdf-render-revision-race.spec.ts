import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { clickZoom, openPdfTools, uploadPdf, selectAllObjects } from './util';

// A page render dispatched just before a transaction commits reaches the
// worker after it and is refused ("Render revision N does not match N+1").
// That is an expected race: the page must re-render at the new revision
// without logging a render failure.

async function fixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText('RACE A', { x: 72, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  sheet.drawText('RACE B', { x: 280, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

// Holds every render request until the next transaction has been sent, so
// the render reaches the worker after the commit it was not issued for.
async function installRenderDelay(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = { holdRenders: false, held: [] as Array<() => void>, conflicts: 0 };
    (window as any).__pdfRenderRace = controls;
    class DelayingWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', event => {
          if (event.data?.type === 'render' && event.data?.error?.code === 'revision-conflict') controls.conflicts += 1;
        });
      }
      postMessage(message: any, transfer?: any) {
        if (controls.holdRenders && message?.type === 'render') {
          controls.held.push(() => super.postMessage(message, transfer || []));
          return;
        }
        super.postMessage(message, transfer || []);
        if (message?.type === 'applyTransaction' && controls.held.length) {
          controls.holdRenders = false;
          for (const release of controls.held.splice(0)) release();
        }
      }
    }
    Object.defineProperty(window, 'Worker', { configurable: true, writable: true, value: DelayingWorker });
  });
}

test('a render that loses the race against a commit re-renders silently at the new revision', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const warnings: string[] = [];
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type()) && /render failed/u.test(message.text())) warnings.push(message.text());
  });
  const path = testInfo.outputPath('render-race.pdf');
  await fixture(path);
  await installRenderDelay(page);
  // This is the edit worker's own revision check. With render workers (K8, default) a held render goes to a render
  // worker that still holds the old revision, and the orchestrator drops its late result instead (unit test:
  // render-workers.test.mjs, "a tile that lands after its revision was replaced is refused").
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('oo-pdf-render-workers', 'off');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const canvas = page.locator('canvas[data-render-engine="pdfium-session"]').first();
  await expect(canvas).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });

  const box = page.locator('.oo-pdf-textbox[data-source-text="RACE A"]').first();
  // Zooming renders the page again at the current revision. Hold that render
  // back until the next edit's transaction has been sent, so it reaches the
  // worker after the commit it was not issued for.
  await page.evaluate(() => { (window as any).__pdfRenderRace.holdRenders = true; });
  const held = () => page.evaluate(() => (window as any).__pdfRenderRace.held.length as number);
  // Small zoom steps reuse the current raster scale; zoom until a render is issued.
  for (let step = 0; step < 6 && await held() === 0; step += 1) {
    await clickZoom(page, 'in');
    await page.waitForTimeout(800);
  }
  expect(await held()).toBeGreaterThan(0);
  const zoomLevel = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ });
  if (await zoomLevel.getAttribute('aria-expanded') === 'true') await zoomLevel.click();
  await box.dblclick();
  await box.locator('textarea').fill('RACE WON');
  await box.locator('textarea').press('Control+Enter');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
    .toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__pdfRenderRace.conflicts), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect(canvas).toHaveAttribute('data-render-revision', '1', { timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(warnings).toEqual([]);
});
