// Zoom-to-sharp measurement shared by pdf-render-edit-split (K8) and pdf-zoom-sharp-speed (XC-5): a slow-to-draw page,
// a hook that holds the PDFium workers' commits, and the time from the last zoom input until every page on screen is
// covered by ready tiles at the zoom's render scale.
import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';

/**
 * One page that is slow to draw but cheap to edit: a single path of `segments` strokes over the whole page (every tile
 * pays for all of them; one object keeps the page's object overlay light) and a red block on top to select. The
 * overlay of a page with thousands of objects costs the main thread seconds by itself (see the dense plan A cases).
 */
export async function denseBlockFixture(path: string, segments = 30_000) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.32, 841.92]);
  const ops: string[] = ['0.3 w 0 0.4 0.6 RG'];
  let seed = 11;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let index = 0; index < segments; index += 1) {
    const x = 10 + random() * 575, y = 10 + random() * 820;
    ops.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 4 + random() * 30).toFixed(2)} ${(y + random() * 30).toFixed(2)} l`);
  }
  ops.push('S');
  ops.push('1 0 0 rg 230 360 140 120 re f');
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(ops.join('\n'))));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

export const pdfiumWorkers = (page: Page) => page.workers().filter(worker => /pdfium-worker/u.test(worker.url()));

/** Holds every PDFium worker's next transactions for `ms`, as a long native commit would (test hook in the worker). */
export async function holdCommits(page: Page, ms: number) {
  for (const worker of pdfiumWorkers(page)) {
    await worker.evaluate(value => { (globalThis as any).__fernworkPdfTestTransactionDelayMs = value; }, ms).catch(() => {});
  }
}

export async function sessionRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
}

/** 'sharp' when every page on screen is covered by ready visible tiles at the zoom's render scale. */
export async function sharpness(page: Page) {
  return page.evaluate(() => (window as any).__zoomSharpState());
}

/**
 * Installs the in-page sharpness probe and an input clock (time stamp of the last wheel, click or key event), so that
 * the measurement runs in the page at frame resolution instead of 20 ms polls over the protocol.
 */
export async function installSharpProbe(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__zoomLastInput = 0;
    for (const type of ['wheel', 'click', 'keydown']) {
      window.addEventListener(type, event => { w.__zoomLastInput = event.timeStamp; }, { capture: true, passive: true });
    }
    w.__zoomSharpState = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const state = w.__fernworkDebugLog?.snapshot?.()?.pdf;
      const viewportNode = document.querySelector('.oo-pdf-viewport');
      if (!viewportNode || !state) return { state: 'no viewport', revisions: [] as number[], zoom: 0 };
      const viewport = viewportNode.getBoundingClientRect();
      const onScreen = (element: Element) => {
        const r = element.getBoundingClientRect();
        return r.bottom > viewport.top && r.top < viewport.bottom && r.right > viewport.left && r.left < viewport.right;
      };
      const sheets = [...document.querySelectorAll('.oo-pdf-sheet')].filter(onScreen);
      if (!sheets.length) return { state: 'no page on screen', revisions: [], zoom: state.zoom };
      const revisions = new Set<number>();
      for (const sheet of sheets) {
        const canvas = sheet.querySelector('.oo-pdf-page-canvas') as HTMLElement | null;
        if (!canvas) return { state: 'no page canvas', revisions: [], zoom: state.zoom };
        if (canvas.dataset.tileCovered !== 'true') {
          return { state: `not covered (${canvas.dataset.tileCovered})`, revisions: [], zoom: state.zoom };
        }
        const tiles = [...sheet.querySelectorAll<HTMLElement>('.oo-pdf-page-tile.is-ready[data-render-priority="visible"]')]
          .filter(onScreen);
        if (!tiles.length) return { state: 'no ready tiles', revisions: [], zoom: state.zoom };
        const low = tiles.find(tile => Number(tile.dataset.renderScale) < state.zoom * ratio * 0.9);
        if (low) return { state: `tile scale ${low.dataset.renderScale} for zoom ${state.zoom}`, revisions: [], zoom: state.zoom };
        for (const tile of tiles) revisions.add(Number(tile.dataset.renderRevision ?? -1));
      }
      return { state: 'sharp', revisions: [...revisions], zoom: state.zoom };
    };
    /** Resolves with ms from the last input until the first frame in which the view is sharp at `minZoom` or more. */
    w.__zoomUntilSharp = (minZoom: number, limit: number) => new Promise(resolve => {
      const started = performance.now();
      let last = { state: 'never polled', revisions: [] as number[], zoom: 0 };
      const poll = () => {
        last = w.__zoomSharpState();
        const now = performance.now();
        if (last.state === 'sharp' && last.zoom >= minZoom) {
          resolve({ ms: Math.round(now - w.__zoomLastInput), ...last });
          return;
        }
        if (now - started > limit) {
          resolve({ ms: Infinity, ...last });
          return;
        }
        requestAnimationFrame(poll);
      };
      poll();
    });
  });
}

/**
 * Ctrl+wheel by `notches` (each ×1.2) at the viewport centre, as fast as a user spins the wheel; 8 notches take a page
 * at about 100 % to about 400 %. Returns when the wheel stops.
 */
export async function wheelZoom(page: Page, direction: 'in' | 'out', notches = 8) {
  const box = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  for (let step = 0; step < notches; step += 1) await page.mouse.wheel(0, direction === 'in' ? -50 : 50);
  await page.keyboard.up('Control');
  return Date.now();
}

/** The zoom popover's 400 % preset (one click, as a user picks it from the zoom menu). */
export async function openZoomPresets(page: Page) {
  const level = page.locator('.oo-pdf-zoom-level').first();
  if (await level.getAttribute('aria-expanded') !== 'true') await level.click();
  await page.getByRole('button', { name: 'Set zoom to 400%', exact: true }).waitFor();
}

/** Milliseconds from the last input until sharp at `minZoom` (frame resolution, measured in the page). */
export async function untilSharpAfterInput(page: Page, minZoom: number, limit = 30_000) {
  return page.evaluate(([zoom, ms]) => (window as any).__zoomUntilSharp(zoom, ms), [minZoom, limit] as const) as
    Promise<{ ms: number, state: string, revisions: number[], zoom: number }>;
}

/** Milliseconds from `since` until sharp, polling every 20 ms. */
export async function untilSharp(page: Page, since: number, limit = 30_000) {
  let last = { state: 'never polled', revisions: [] as number[] };
  while (Date.now() - since < limit) {
    last = await sharpness(page);
    if (last.state === 'sharp') return { ms: Date.now() - since, ...last };
    await page.waitForTimeout(20);
  }
  return { ms: Infinity, ...last };
}
