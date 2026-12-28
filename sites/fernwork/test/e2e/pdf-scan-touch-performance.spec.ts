import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, clickZoom } from './util';
import { tempo } from '../support/tempo';

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  trace: 'off',
  video: 'off',
  screenshot: 'off',
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  Buffer.from(data).copy(chunk, 8);
  chunk.writeUInt32BE(crc32(new Uint8Array(chunk.buffer, chunk.byteOffset + 4, 4 + data.length)), 8 + data.length);
  return chunk;
}

function denseScanPng(width = 1400, height = 1800) {
  const stride = width * 3 + 1;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    pixels[row] = 0;
    const line = y % 58 >= 9 && y % 58 <= 13;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      const glyph = line && x > 80 && x < width - 90 && ((x + Math.floor(y / 58) * 19) % 137) < 102;
      const grid = x % 311 < 2 || y % 419 < 2;
      const value = glyph ? 42 : grid ? 176 : 246 - ((x * 7 + y * 11) % 9);
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
    }
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels, { level: 6 })),
    pngChunk('IEND', new Uint8Array()),
  ]);
}

async function createDenseScannedPdf(path: string) {
  const document = await PDFDocument.create();
  const scan = await document.embedPng(denseScanPng());
  for (let index = 0; index < 3; index += 1) {
    const page = document.addPage([612, 792]);
    page.drawImage(scan, { x: 0, y: 0, width: 612, height: 792 });
  }
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}

async function visiblePagesCovered(page: Page) {
  return page.locator('.oo-pdf-viewport').evaluate((viewport: HTMLElement) => {
    const viewportRect = viewport.getBoundingClientRect();
    const visible = [...viewport.querySelectorAll<HTMLElement>('.oo-pdf-page-surface')].filter(surface => {
      const rect = surface.getBoundingClientRect();
      return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom;
    });
    return visible.length > 0 && visible.every(surface => (
      surface.querySelector('.oo-pdf-page-canvas')?.getAttribute('data-tile-covered') === 'true'
    ));
  });
}

test('selected dense scan uses native touch scrolling with bounded input-to-render latency', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const fixture = testInfo.outputPath('dense-three-page-scan.pdf');
  await createDenseScannedPdf(fixture);
  await resetAndOpen(page, fixture);

  const viewport = page.locator('.oo-pdf-viewport');
  const firstScan = page.locator('.oo-pdf-imagebox').first();
  await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(3, { timeout: 30_000 });
  await expect(firstScan).toBeVisible({ timeout: 30_000 });

  // Mobile fit starts near 46%. Reach >2.5x so the page crosses the app's
  // 3 MP overview threshold and the visible-tile coverage signal is active.
  for (let index = 0; index < 16; index += 1) await clickZoom(page, 'in');
  // Close the zoom popover again so it cannot cover the swipe.
  const zoomLevel = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ });
  await zoomLevel.click();
  await expect(zoomLevel).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => visiblePagesCovered(page), { timeout: 30_000 }).toBe(true);
  // Scroll 600 px into the first page (the page area has a margin around the pages).
  const scrolledIntoPage = () => firstScan.evaluate((node: HTMLElement) => {
    const viewportNode = node.closest('.oo-pdf-viewport') as HTMLElement;
    return viewportNode.getBoundingClientRect().top - node.getBoundingClientRect().top;
  });
  await firstScan.evaluate((node: HTMLElement) => {
    const viewportNode = node.closest('.oo-pdf-viewport') as HTMLElement;
    viewportNode.scrollTop += node.getBoundingClientRect().top - viewportNode.getBoundingClientRect().top + 600;
  });
  await expect.poll(scrolledIntoPage).toBeGreaterThan(300);
  await firstScan.focus();
  await expect(firstScan).toHaveClass(/is-selected/);
  await expect(firstScan).toHaveClass(/is-full-page-object/);
  await expect(firstScan).toHaveCSS('touch-action', 'pan-x pan-y');
  await expect.poll(() => visiblePagesCovered(page), { timeout: 30_000 }).toBe(true);

  const before = await firstScan.evaluate((node: HTMLElement) => ({
    left: node.style.left,
    top: node.style.top,
    width: node.style.width,
    height: node.style.height,
  }));
  const beforeRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const point = await firstScan.evaluate((node: HTMLElement) => {
    const viewport = node.closest('.oo-pdf-viewport') as HTMLElement;
    const objectRect = node.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    return {
      x: Math.round(Math.max(objectRect.left + 24, Math.min(objectRect.right - 24, viewportRect.left + viewportRect.width / 2))),
      y: Math.round(Math.max(objectRect.top + 24, Math.min(objectRect.bottom - 24, viewportRect.top + viewportRect.height / 2))),
    };
  });
  expect(await page.evaluate(({ x, y }) => {
    const scan = document.querySelector('.oo-pdf-imagebox.is-selected');
    const hit = document.elementFromPoint(x, y);
    return Boolean(scan && hit && (hit === scan || scan.contains(hit)));
  }, point), 'the synthesized swipe starts on the selected full-page scan').toBe(true);

  await page.evaluate(() => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const scan = document.querySelector('.oo-pdf-imagebox.is-selected') as HTMLElement;
    const metric: any = {
      start: 0,
      firstScroll: 0,
      lastScroll: 0,
      covered: 0,
      scrollEvents: 0,
      frames: [],
      longTasks: [],
      pointerEvents: [],
      beforeScrollTop: viewport.scrollTop,
    };
    let previousFrame = 0;
    let running = false;
    const sampleFrame = (now: number) => {
      if (!running) return;
      if (previousFrame) metric.frames.push(now - previousFrame);
      previousFrame = now;
      if (metric.firstScroll && !metric.covered) {
        const viewportRect = viewport.getBoundingClientRect();
        const visible = [...viewport.querySelectorAll<HTMLElement>('.oo-pdf-page-surface')].filter(surface => {
          const rect = surface.getBoundingClientRect();
          return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom;
        });
        if (visible.length && visible.every(surface => (
          surface.querySelector('.oo-pdf-page-canvas')?.getAttribute('data-tile-covered') === 'true'
        ))) metric.covered = now;
      }
      requestAnimationFrame(sampleFrame);
    };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      if (event.type === 'pointerdown' && !(event.target === scan || scan.contains(event.target as Node))) return;
      if (!metric.start && event.type === 'pointerdown') {
        metric.start = performance.now();
        running = true;
        requestAnimationFrame(sampleFrame);
      }
      if (metric.start) metric.pointerEvents.push(event.type);
    };
    const onScroll = () => {
      metric.scrollEvents += 1;
      if (!metric.firstScroll) metric.firstScroll = performance.now();
      metric.lastScroll = performance.now();
      // A later scroll invalidates an earlier intermediate coverage sample.
      metric.covered = 0;
    };
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) metric.longTasks.push(entry.duration);
    });
    try { observer.observe({ type: 'longtask', buffered: false }); } catch {}
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('pointermove', onPointer, true);
    document.addEventListener('pointerup', onPointer, true);
    document.addEventListener('pointercancel', onPointer, true);
    viewport.addEventListener('scroll', onScroll, { passive: true });
    (window as any).__scanTouchMetric = metric;
    (window as any).__finishScanTouchMetric = () => {
      running = false;
      observer.disconnect();
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('pointermove', onPointer, true);
      document.removeEventListener('pointerup', onPointer, true);
      document.removeEventListener('pointercancel', onPointer, true);
      viewport.removeEventListener('scroll', onScroll);
      metric.afterScrollTop = viewport.scrollTop;
    };
  });

  const messung = tempo.start();
  const session = await page.context().newCDPSession(page);
  try {
    const touch = (y: number) => ({ id: 991, x: point.x, y: Math.round(y), radiusX: 2, radiusY: 2, force: 1 });
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch(point.y)] });
    // Stay well below the 350 ms intentional full-page drag hold while still
    // sending hardware-like input at approximately one sample per frame.
    for (let step = 1; step <= 12; step += 1) {
      await page.waitForTimeout(16);
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [touch(point.y - 420 * step / 12)],
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await session.detach();
  }
  await expect.poll(() => page.evaluate(() => (window as any).__scanTouchMetric?.firstScroll || 0)).toBeGreaterThan(0);
  await expect.poll(() => visiblePagesCovered(page), { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.evaluate(() => (window as any).__finishScanTouchMetric?.());

  const metric = await page.evaluate(() => (window as any).__scanTouchMetric);
  const frames = (metric.frames as number[]).slice().sort((left, right) => left - right);
  const summary = {
    inputToFirstScrollMs: metric.firstScroll - metric.start,
    inputToCoveredRenderMs: metric.covered - metric.start,
    finalScrollToCoveredRenderMs: metric.covered - metric.lastScroll,
    scrollDistance: metric.afterScrollTop - metric.beforeScrollTop,
    scrollEvents: metric.scrollEvents,
    pointerEvents: metric.pointerEvents,
    frameP95Ms: frames[Math.min(frames.length - 1, Math.floor(frames.length * 0.95))] || 0,
    framesOver50Ms: frames.filter(duration => duration > 50).length,
    worstLongTaskMs: Math.max(0, ...(metric.longTasks as number[])),
    longTaskTotalMs: (metric.longTasks as number[]).reduce((sum, duration) => sum + duration, 0),
  };
  writeFileSync(testInfo.outputPath('scan-touch-performance.json'), JSON.stringify(summary, null, 2));
  await page.screenshot({ path: testInfo.outputPath('selected-scan-after-native-scroll.png'), fullPage: false });
  await testInfo.attach('scan-touch-performance', {
    body: Buffer.from(JSON.stringify(summary, null, 2)),
    contentType: 'application/json',
  });

  expect(summary.scrollDistance, JSON.stringify(summary)).toBeGreaterThan(100);
  expect(summary.scrollEvents).toBeGreaterThan(0);
  expect(summary.pointerEvents[0]).toBe('pointerdown');
  messung.unter('input to first scroll', summary.inputToFirstScrollMs, 250);
  expect(summary.inputToCoveredRenderMs, JSON.stringify(summary)).toBeGreaterThan(0);
  messung.unter('input to covered render', summary.inputToCoveredRenderMs, 5_000);
  expect(summary.finalScrollToCoveredRenderMs, JSON.stringify(summary)).toBeGreaterThanOrEqual(0);
  messung.unter('final scroll to covered render', summary.finalScrollToCoveredRenderMs, 5_000);
  messung.unter('frame p95', summary.frameP95Ms, 55);
  messung.unter('frames over 50 ms (a count, at most 5)', summary.framesOver50Ms, 6);
  messung.unter('worst long task', summary.worstLongTaskMs, 100);
  messung.unter('long tasks, total', summary.longTaskTotalMs, 250);
  expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(beforeRevision);
  expect(await firstScan.evaluate((node: HTMLElement) => ({
    left: node.style.left,
    top: node.style.top,
    width: node.style.width,
    height: node.style.height,
  }))).toEqual(before);
  await expect(page.locator('[data-interaction-draft="active"]')).toHaveCount(0);
});
