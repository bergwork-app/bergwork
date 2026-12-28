import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { openPdfTools, uploadPdf } from './util';

async function openPendingWheelZoom(page: import('@playwright/test').Page) {
  await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window);
    const state = { settle: null as (() => void) | null, captures: 0 };
    (window as any).__zoomScrollRace = state;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: any[]) => {
      if (delay === 100 && typeof handler === 'function' &&
          document.querySelector('.oo-pdf-page-stack[data-zoom-interaction="active"]')) {
        state.settle = () => handler(...args);
        state.captures += 1;
        return original(() => {}, 60_000);
      }
      return original(handler, delay, ...args);
    }) as typeof window.setTimeout;
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const rect = viewport.getBoundingClientRect();
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
      ctrlKey: true, deltaY: -80, clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height * 0.45 }));
  });
  expect(await page.evaluate(() => (window as any).__zoomScrollRace.captures)).toBe(1);
  await expect(page.locator('.oo-pdf-page-stack')).toHaveAttribute('data-zoom-interaction', 'active');
}

async function snapshotSettledPage(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo,
  label: string, before: unknown, focusFraction = 0.45) {
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const after = await page.evaluate((fraction) => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
    const viewportRect = viewport.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    (window as any).__zoomScrollRace.unsuppress?.();
    return { scrollTop: viewport.scrollTop,
      page2Center: (sheetRect.top + sheetRect.bottom) / 2,
      viewportCenter: viewportRect.top + viewportRect.height * fraction,
      zoomActive: document.querySelector('.oo-pdf-page-stack')?.hasAttribute('data-zoom-interaction'),
      pagePill: document.querySelector<HTMLInputElement>('.oo-pdf-page-pill input')?.value || '',
      eventOrder: (window as any).__zoomScrollRace.eventOrder || null };
  }, focusFraction);
  writeFileSync(testInfo.outputPath(`${label}.json`), `${JSON.stringify({ before, after }, null, 2)}\n`);
  expect(after.zoomActive).toBe(false);
  expect(Math.abs(after.page2Center - after.viewportCenter), `${label} preserves page 2 at the viewport focus`).toBeLessThanOrEqual(1);
  await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '2 / 2' })).toBeVisible();
  return after;
}

test('page navigation during a pending wheel-zoom survives its settle', async ({ page }, testInfo) => {
  await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);

  // Hold only the zoom interaction's 100 ms settle timer. A Playwright clock
  // advance is a separate browser task, which can deliver the scroll event
  // before the timer and miss the ordering that caused the real regression.
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window);
    const state = { settle: null as (() => void) | null, captures: 0, snapshots: [] as unknown[] };
    (window as any).__zoomScrollRace = state;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: any[]) => {
      if (delay === 100 && typeof handler === 'function' &&
          document.querySelector('.oo-pdf-page-stack[data-zoom-interaction="active"]')) {
        state.settle = () => handler(...args);
        state.captures += 1;
        return original(() => {}, 60_000);
      }
      return original(handler, delay, ...args);
    }) as typeof window.setTimeout;
  });

  const initial = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const rect = viewport.getBoundingClientRect();
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
      ctrlKey: true, deltaY: -80, clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height * 0.45 }));
    const stack = document.querySelector<HTMLElement>('.oo-pdf-page-stack')!;
    return { captured: (window as any).__zoomScrollRace.captures,
      active: stack.hasAttribute('data-zoom-interaction') };
  });
  expect(initial, 'wheel zoom leaves a captured active settle').toEqual({ captured: 1, active: true });

  const beforeSettle = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
    const viewportRect = viewport.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    // The assignment and settle callback run in this one JS task. A native
    // scroll event cannot run between them; capture blocks its later delivery
    // until the zoom layout commit has completed.
    const suppress = (event: Event) => {
      if (event.target === viewport) event.stopImmediatePropagation();
    };
    document.addEventListener('scroll', suppress, true);
    (window as any).__zoomScrollRace.unsuppress = () =>
      document.removeEventListener('scroll', suppress, true);
    viewport.scrollTop += sheetRect.top + sheetRect.height / 2 -
      (viewportRect.top + viewportRect.height * 0.45);
    const state = (window as any).__zoomScrollRace;
    const targetScrollTop = viewport.scrollTop;
    const page2Center = (sheet.getBoundingClientRect().top + sheet.getBoundingClientRect().bottom) / 2;
    state.settle?.();
    return { targetScrollTop, page2Center, viewportCenter: viewportRect.top + viewportRect.height * 0.45 };
  });
  expect(Math.abs(beforeSettle.page2Center - beforeSettle.viewportCenter)).toBeLessThan(4);

  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const afterSettle = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
    const viewportRect = viewport.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const state = (window as any).__zoomScrollRace;
    state.unsuppress?.();
    return { scrollTop: viewport.scrollTop,
      page2Center: (sheetRect.top + sheetRect.bottom) / 2,
      viewportCenter: viewportRect.top + viewportRect.height * 0.45,
      zoomActive: document.querySelector('.oo-pdf-page-stack')?.hasAttribute('data-zoom-interaction'),
      pagePill: document.querySelector<HTMLInputElement>('.oo-pdf-page-pill input')?.value || '' };
  });
  writeFileSync(testInfo.outputPath('zoom-scroll-race.json'),
    `${JSON.stringify({ initial, beforeSettle, afterSettle }, null, 2)}\n`);
  expect(afterSettle.zoomActive).toBe(false);
  // Layout dimensions change at zoom commit, so scrollTop itself can change
  // while the intended PDF page point remains fixed in the viewport.
  expect(Math.abs(afterSettle.page2Center - afterSettle.viewportCenter)).toBeLessThanOrEqual(1);
  await expect(page.locator('.oo-pdf-page-pill').filter({ hasText: '2 / 2' })).toBeVisible();
});

for (const mode of ['pressed-move', 'double-click-queued', 'scroll-after-queue'] as const) {
  test(`${mode} settles a wheel zoom without undoing page navigation`, async ({ page }, testInfo) => {
    await openPendingWheelZoom(page);
    const before = await page.evaluate((settleMode) => {
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
      const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
      const suppress = (event: Event) => {
        if (event.target === viewport) event.stopImmediatePropagation();
      };
      document.addEventListener('scroll', suppress, true);
      (window as any).__zoomScrollRace.unsuppress = () => document.removeEventListener('scroll', suppress, true);
      const scrollToPage2 = () => {
        const viewportRect = viewport.getBoundingClientRect();
        const sheetRect = sheet.getBoundingClientRect();
        viewport.scrollTop += sheetRect.top + sheetRect.height / 2 -
          (viewportRect.top + viewportRect.height * 0.45);
      };
      if (settleMode === 'scroll-after-queue') {
        const state = (window as any).__zoomScrollRace;
        const snap = (phase: string) => {
          const rect = sheet.getBoundingClientRect();
          state.eventOrder.push({ phase, at: performance.now(), scrollTop: viewport.scrollTop,
            sheetTop: rect.top, sheetHeight: rect.height,
            active: document.querySelector('.oo-pdf-page-stack')?.hasAttribute('data-zoom-interaction') });
        };
        state.eventOrder = [];
        document.addEventListener('dblclick', () => snap('document-capture-before-react'), { capture: true, once: true });
        viewport.addEventListener('dblclick', () => snap('viewport-capture-after-react'), { capture: true, once: true });
        // React's capture handler queues the zoom. The native bubble handler
        // scrolls in the same event before React commits the pending update.
        viewport.addEventListener('dblclick', () => {
          snap('bubble-before-scroll');
          scrollToPage2();
          snap('bubble-after-scroll');
        }, { once: true });
        state.recordAfterDispatch = () => {
          snap('after-dispatch');
          queueMicrotask(() => snap('microtask'));
          requestAnimationFrame(() => snap('first-rAF'));
        };
      } else {
        scrollToPage2();
      }
      const rect = viewport.getBoundingClientRect();
      if (settleMode === 'pressed-move') {
        viewport.dispatchEvent(new PointerEvent('pointermove', { bubbles: true,
          pointerType: 'mouse', buttons: 1, clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height * 0.45 }));
      } else {
        viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true,
          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height * 0.45 }));
      }
      (window as any).__zoomScrollRace.recordAfterDispatch?.();
      const viewportRect = viewport.getBoundingClientRect();
      const sheetRect = sheet.getBoundingClientRect();
      return { scrollTop: viewport.scrollTop,
        page2Center: (sheetRect.top + sheetRect.bottom) / 2,
        viewportCenter: viewportRect.top + viewportRect.height * 0.45,
        settleMode };
    }, mode);
    expect(Math.abs(before.page2Center - before.viewportCenter)).toBeLessThan(4);
    await snapshotSettledPage(page, testInfo, mode, before);
  });
}

test('go-to-page scroll during a pending zoom keeps its page-centre anchor', async ({ page }, testInfo) => {
  await openPendingWheelZoom(page);
  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const suppress = (event: Event) => {
      if (event.target === viewport) event.stopImmediatePropagation();
    };
    document.addEventListener('scroll', suppress, true);
    const state = (window as any).__zoomScrollRace;
    state.unsuppress = () => document.removeEventListener('scroll', suppress, true);
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args: Parameters<typeof original>) {
      original.apply(this, args);
      if (this.matches('.oo-pdf-sheet[data-page-index="1"]')) {
        state.navigationScrolls = (state.navigationScrolls || 0) + 1;
        // goToPage scrolls in rAF. Settle before its async scroll event.
        state.settle?.();
      }
    };
  });
  const input = page.locator('.oo-pdf-page-pill input');
  await input.fill('2');
  // Blur commits exactly once; Enter also blurs and can invoke commit twice.
  await input.blur();
  await expect.poll(() => page.evaluate(() => (window as any).__zoomScrollRace.navigationScrolls || 0)).toBe(1);
  const before = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    return { navigationScrolls: (window as any).__zoomScrollRace.navigationScrolls,
      scrollTop: viewport.scrollTop };
  });
  await snapshotSettledPage(page, testInfo, 'go-to-page', before, 0.5);
});

test('a second wheel tick after an undelivered scroll keeps the new page anchor', async ({ page }, testInfo) => {
  await openPendingWheelZoom(page);
  const before = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
    const viewportRect = viewport.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const suppress = (event: Event) => {
      if (event.target === viewport) event.stopImmediatePropagation();
    };
    document.addEventListener('scroll', suppress, true);
    (window as any).__zoomScrollRace.unsuppress = () => document.removeEventListener('scroll', suppress, true);
    viewport.scrollTop += sheetRect.top + sheetRect.height / 2 -
      (viewportRect.top + viewportRect.height * 0.45);
    const afterScroll = sheet.getBoundingClientRect();
    const focus = { x: viewportRect.left + viewportRect.width / 2,
      y: viewportRect.top + viewportRect.height * 0.45 };
    const focusErrorBeforeSecondWheel = Math.abs((afterScroll.top + afterScroll.bottom) / 2 - focus.y);
    // This wheel dispatch and the scroll above share one browser task. The
    // scroll event cannot refresh the first interaction anchor beforehand.
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
      ctrlKey: true, deltaY: -20, clientX: focus.x, clientY: focus.y }));
    (window as any).__zoomScrollRace.settle?.();
    return { scrollTop: viewport.scrollTop, focus, focusErrorBeforeSecondWheel,
      captures: (window as any).__zoomScrollRace.captures };
  });
  expect(before.captures).toBe(2);
  expect(before.focusErrorBeforeSecondWheel).toBeLessThan(4);
  await snapshotSettledPage(page, testInfo, 'second-wheel-after-scroll', before);
});

test('a trusted double-click identifies whether zoom commits before a native bubble scroll', async ({ page }, testInfo) => {
  await openPendingWheelZoom(page);
  const click = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const stack = document.querySelector<HTMLElement>('.oo-pdf-page-stack')!;
    const state = (window as any).__zoomScrollRace;
    state.eventOrder = [];
    const record = (phase: string, trusted: boolean | null = null) => {
      const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
      const rect = sheet.getBoundingClientRect();
      state.eventOrder.push({ phase, at: performance.now(), trusted,
        zoomActive: stack.hasAttribute('data-zoom-interaction'),
        scrollTop: viewport.scrollTop, page2Top: rect.top, page2Height: rect.height });
    };
    const observer = new MutationObserver(() => record('transform-attribute-mutation'));
    observer.observe(stack, { attributes: true, attributeFilter: ['data-zoom-interaction', 'style'] });
    // Trusted input gets a browser microtask checkpoint between listeners.
    // Let its real scroll event update the page indicator after the bubble.
    state.unsuppress = () => observer.disconnect();
    document.addEventListener('dblclick', event => {
      record('document-capture', event.isTrusted);
      Object.assign(state.eventOrder.at(-1), {
        targetClass: (event.target as HTMLElement)?.className || '',
        pathHasViewport: event.composedPath().includes(viewport),
      });
    }, { capture: true, once: true });
    viewport.addEventListener('dblclick', event => {
      record('native-viewport-bubble-before-scroll', event.isTrusted);
      const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"]')!;
      const viewportRect = viewport.getBoundingClientRect();
      const sheetRect = sheet.getBoundingClientRect();
      viewport.scrollTop += sheetRect.top + sheetRect.height / 2 -
        (viewportRect.top + viewportRect.height * 0.45);
      record('native-viewport-bubble-after-scroll', event.isTrusted);
    }, { once: true });
    const rect = viewport.getBoundingClientRect();
    const x = rect.left + Math.min(35, rect.width * 0.05);
    const y = rect.top + rect.height * 0.55;
    state.clickTarget = { className: (document.elementFromPoint(x, y) as HTMLElement)?.className || '',
      insideViewport: viewport.contains(document.elementFromPoint(x, y)) };
    return { x, y };
  });
  expect(await page.evaluate(() => (window as any).__zoomScrollRace.clickTarget.insideViewport)).toBe(true);
  await page.mouse.dblclick(click.x, click.y);
  const before = await page.evaluate(() => ({
    eventOrder: (window as any).__zoomScrollRace.eventOrder,
    clickTarget: (window as any).__zoomScrollRace.clickTarget,
  }));
  writeFileSync(testInfo.outputPath('trusted-double-click-order.json'),
    `${JSON.stringify(before, null, 2)}\n`);
  const nativeBubble = before.eventOrder.find((entry: any) => entry.phase === 'native-viewport-bubble-before-scroll');
  expect(nativeBubble?.trusted).toBe(true);
  await snapshotSettledPage(page, testInfo, 'trusted-double-click', before);
});

test('wheel zoom without navigation preserves its focused page point', async ({ page }, testInfo) => {
  await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  const before = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="0"]')!;
    const viewportRect = viewport.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const focus = { x: viewportRect.left + viewportRect.width / 2,
      y: viewportRect.top + viewportRect.height * 0.45 };
    const point = { x: (focus.x - sheetRect.left) / sheetRect.width,
      y: (focus.y - sheetRect.top) / sheetRect.height };
    viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
      ctrlKey: true, deltaY: -80, clientX: focus.x, clientY: focus.y }));
    return { focus, point };
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const after = await page.evaluate(({ point }) => {
    const sheet = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="0"]')!;
    const rect = sheet.getBoundingClientRect();
    return { x: rect.left + rect.width * point.x, y: rect.top + rect.height * point.y,
      zoomActive: document.querySelector('.oo-pdf-page-stack')?.hasAttribute('data-zoom-interaction') };
  }, before);
  writeFileSync(testInfo.outputPath('no-scroll-focus.json'), `${JSON.stringify({ before, after }, null, 2)}\n`);
  expect(after.zoomActive).toBe(false);
  expect(Math.hypot(after.x - before.focus.x, after.y - before.focus.y)).toBeLessThanOrEqual(1);
});

for (const pageIndex of [1, 2] as const) {
  test(`zooming out by twofold preserves the page ${pageIndex + 1} focus point`, async ({ page }, testInfo) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'bookmarked.pdf');
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
    const initialWidth = await page.locator('.oo-pdf-sheet[data-page-index="0"]').evaluate(
      element => element.getBoundingClientRect().width);
    await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
      const rect = viewport.getBoundingClientRect();
      // One wheel step zooms by about 1.2×, four make two.
      for (let step = 0; step < 4; step += 1) {
        viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
          ctrlKey: true, deltaY: -50, clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2 }));
      }
    });
    await expect(page.locator('.oo-pdf-page-stack')).not.toHaveAttribute('data-zoom-interaction', 'active');
    const doubledWidth = await page.locator('.oo-pdf-sheet[data-page-index="0"]').evaluate(
      element => element.getBoundingClientRect().width);
    expect(doubledWidth / initialWidth).toBeGreaterThan(1.95);
    await page.locator(`.oo-pdf-sheet[data-page-index="${pageIndex}"]`).evaluate(
      element => element.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const before = await page.evaluate((index) => {
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
      const sheet = document.querySelector<HTMLElement>(`.oo-pdf-sheet[data-page-index="${index}"]`)!;
      const viewportRect = viewport.getBoundingClientRect();
      const sheetRect = sheet.getBoundingClientRect();
      const focus = { x: viewportRect.left + viewportRect.width / 2,
        y: viewportRect.top + viewportRect.height / 2 };
      const point = { x: (focus.x - sheetRect.left) / sheetRect.width,
        y: (focus.y - sheetRect.top) / sheetRect.height };
      for (let step = 0; step < 4; step += 1) {
        viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true,
          ctrlKey: true, deltaY: 50, clientX: focus.x, clientY: focus.y }));
      }
      return { focus, point, scrollTopBefore: viewport.scrollTop,
        maxScrollBefore: viewport.scrollHeight - viewport.clientHeight };
    }, pageIndex);
    expect(before.point.y).toBeGreaterThan(0);
    expect(before.point.y).toBeLessThan(1);
    await expect(page.locator('.oo-pdf-page-stack')).not.toHaveAttribute('data-zoom-interaction', 'active');
    const after = await page.evaluate(({ index, point }) => {
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
      const sheet = document.querySelector<HTMLElement>(`.oo-pdf-sheet[data-page-index="${index}"]`)!;
      const rect = sheet.getBoundingClientRect();
      return { x: rect.left + rect.width * point.x,
        y: rect.top + rect.height * point.y, scrollTop: viewport.scrollTop,
        maxScroll: viewport.scrollHeight - viewport.clientHeight };
    }, { index: pageIndex, point: before.point });
    writeFileSync(testInfo.outputPath(`zoom-out-page-${pageIndex + 1}.json`),
      `${JSON.stringify({ initialWidth, doubledWidth, before, after }, null, 2)}\n`);
    expect(Math.hypot(after.x - before.focus.x, after.y - before.focus.y)).toBeLessThanOrEqual(1);
  });
}
