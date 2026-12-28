import type { Page } from '@playwright/test';

// Frame sampler for tile flicker. Every animation frame it snapshots, per
// visible page, which rasters paint it (overview canvas, tile canvases with
// their page-space rectangles and their computed opacity) and classifies a
// grid of viewport points:
//   2 = painted by an opaque tile (current or previous resolution) or by an
//       overview canvas whose resolution already matches the zoom,
//   1 = only a low-resolution overview, or a tile still fading in,
//   0 = nothing painted (blank paper / placeholder).
// A frame is a "blank frame" when any visible page point is 0, and a "flash
// frame" when a page location that was at 2 in the previous frame (and
// visible there) drops below 2 — the tile disappeared, faded or was replaced
// by a blurrier raster before its successor was drawn. Page locations are
// tracked in normalized page coordinates, so scrolling and zooming do not
// count as a change by themselves. It asserts visual continuity only, never
// speed, so it is robust against a loaded machine.

export type FlickerStats = {
  frames: number;
  blankFrames: number;
  flashFrames: number;
  lowResFrames: number;
  fadeFrames: number;
  maxFrameGapMs: number;
  // Largest total backing store of all page and tile canvases in one frame.
  peakCanvasBytes: number;
  firstFlash: Record<string, unknown> | null;
  events: Array<Record<string, unknown>>;
};

export async function startFlickerSampling(page: Page, options: { grid?: [number, number] } = {}) {
  await page.evaluate(({ grid }) => {
    const w = window as any;
    if (w.__tileFlicker?.running) w.__tileFlicker.running = false;
    const [cols, rows] = grid;
    const state: any = {
      running: true,
      frames: 0,
      blankFrames: 0,
      flashFrames: 0,
      lowResFrames: 0,
      fadeFrames: 0,
      maxFrameGapMs: 0,
      peakCanvasBytes: 0,
      lastAt: 0,
      events: [] as any[],
      previous: null as any,
    };
    w.__tileFlicker = state;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const snapshot = () => {
      const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
      if (!viewport) return null;
      const view = viewport.getBoundingClientRect();
      const pages: any[] = [];
      let canvasBytes = 0;
      for (const canvas of viewport.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-canvas, canvas.oo-pdf-page-tile')) {
        canvasBytes += canvas.width * canvas.height * 4;
      }
      state.peakCanvasBytes = Math.max(state.peakCanvasBytes, canvasBytes);
      for (const sheet of viewport.querySelectorAll<HTMLElement>('.oo-pdf-sheet')) {
        const sheetRect = sheet.getBoundingClientRect();
        if (sheetRect.bottom <= view.top || sheetRect.top >= view.bottom ||
          sheetRect.right <= view.left || sheetRect.left >= view.right) continue;
        const surface = sheet.querySelector<HTMLElement>('.oo-pdf-page-surface');
        const overview = surface?.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas') || null;
        const rect = (overview || surface || sheet).getBoundingClientRect();
        const cssWidth = Math.max(1, rect.width);
        const cssHeight = Math.max(1, rect.height);
        let overviewQuality = 0;
        if (overview && overview.dataset.renderScale && overview.width > 0 &&
          getComputedStyle(overview).visibility !== 'hidden') {
          overviewQuality = overview.width >= cssWidth * dpr * 0.9 ? 2 : 1;
        }
        const tiles: any[] = [];
        for (const canvas of (surface?.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile') || [])) {
          const style = getComputedStyle(canvas);
          const opacity = Number(style.opacity);
          if (style.visibility === 'hidden' || style.display === 'none' || !(opacity > 0.01)) continue;
          if (!canvas.dataset.renderRevision && !canvas.classList.contains('is-ready') &&
            !canvas.classList.contains('is-painted')) continue;
          const box = canvas.getBoundingClientRect();
          tiles.push({
            u0: (box.left - rect.left) / cssWidth,
            v0: (box.top - rect.top) / cssHeight,
            u1: (box.right - rect.left) / cssWidth,
            v1: (box.bottom - rect.top) / cssHeight,
            opaque: opacity >= 0.99,
            scale: canvas.dataset.renderScale || '',
            state: canvas.className.replace('oo-pdf-page-tile', '').trim(),
          });
        }
        pages.push({
          id: sheet.dataset.pageId || sheet.dataset.pageIndex || '',
          left: rect.left, top: rect.top, width: cssWidth, height: cssHeight,
          overviewQuality, tiles,
        });
      }
      return { view, pages };
    };
    const quality = (pageState: any, u: number, v: number) => {
      let q = pageState.overviewQuality;
      let fading = false;
      for (const tile of pageState.tiles) {
        if (u < tile.u0 || u >= tile.u1 || v < tile.v0 || v >= tile.v1) continue;
        if (tile.opaque) return { q: 2, fading: false };
        fading = true;
      }
      if (fading && q < 1) q = 1;
      return { q, fading };
    };
    const tick = (now: number) => {
      if (!state.running) return;
      if (state.lastAt) state.maxFrameGapMs = Math.max(state.maxFrameGapMs, now - state.lastAt);
      state.lastAt = now;
      const current = snapshot();
      if (current) {
        state.frames += 1;
        let blankPoints = 0;
        let flashPoints = 0;
        let lowRes = false;
        let fade = false;
        let flashSample: any = null;
        let blankSample: any = null;
        const previousById = new Map((state.previous?.pages || []).map((item: any) => [item.id, item]));
        const { view } = current;
        for (let row = 0; row < rows; row += 1) {
          for (let col = 0; col < cols; col += 1) {
            const x = view.left + (col + 0.5) * view.width / cols;
            const y = view.top + (row + 0.5) * view.height / rows;
            const pageState = current.pages.find((item: any) => x >= item.left && x < item.left + item.width &&
              y >= item.top && y < item.top + item.height);
            if (!pageState) continue;
            const u = (x - pageState.left) / pageState.width;
            const v = (y - pageState.top) / pageState.height;
            const now_ = quality(pageState, u, v);
            if (now_.q === 0) {
              blankPoints += 1;
              blankSample ||= { page: pageState.id, u: +u.toFixed(3), v: +v.toFixed(3),
                tiles: pageState.tiles.length, overview: pageState.overviewQuality };
            }
            if (now_.q === 1) lowRes = true;
            if (now_.fading) fade = true;
            const before: any = previousById.get(pageState.id);
            if (!before || now_.q >= 2) continue;
            const px = before.left + u * before.width;
            const py = before.top + v * before.height;
            const pv = state.previous.view;
            if (px < pv.left || px >= pv.right || py < pv.top || py >= pv.bottom) continue;
            if (quality(before, u, v).q >= 2) {
              flashPoints += 1;
              flashSample ||= { page: pageState.id, u: +u.toFixed(3), v: +v.toFixed(3), to: now_.q,
                fading: now_.fading, tilesBefore: before.tiles.length, tilesNow: pageState.tiles.length,
                overviewBefore: before.overviewQuality, overviewNow: pageState.overviewQuality };
              // Full layer state of the first flash, for diagnosis.
              state.firstFlash ||= { u, v, before: before.tiles, now: pageState.tiles };
            }
          }
        }
        if (blankPoints) {
          state.blankFrames += 1;
          if (state.events.length < 60) state.events.push({ at: Math.round(now), kind: 'blank', points: blankPoints, ...blankSample });
        }
        if (flashPoints) {
          state.flashFrames += 1;
          if (state.events.length < 60) state.events.push({ at: Math.round(now), kind: 'flash', points: flashPoints, ...flashSample });
        }
        if (lowRes) state.lowResFrames += 1;
        if (fade) state.fadeFrames += 1;
        state.previous = current;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { grid: options.grid || [24, 16] });
}

export async function stopFlickerSampling(page: Page): Promise<FlickerStats> {
  return page.evaluate(() => {
    const state = (window as any).__tileFlicker;
    if (!state) throw new Error('Flicker sampler was not started');
    state.running = false;
    return {
      frames: state.frames,
      blankFrames: state.blankFrames,
      flashFrames: state.flashFrames,
      lowResFrames: state.lowResFrames,
      fadeFrames: state.fadeFrames,
      maxFrameGapMs: Math.round(state.maxFrameGapMs),
      peakCanvasBytes: state.peakCanvasBytes,
      firstFlash: state.firstFlash || null,
      events: state.events,
    };
  });
}
