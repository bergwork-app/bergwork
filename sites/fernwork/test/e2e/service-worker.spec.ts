import { expect, test } from '@playwright/test';

test('development responses are not stored in the browser HTTP cache', async ({ request }) => {
  const response = await request.get('/tools/pdf-tools?debug=1');

  expect(response.headers()['cache-control']).toContain('no-store');
  expect(response.headers()['clear-site-data']).toBeUndefined();
});

test('service worker precaches the site shell and leaves localhost uncontrolled', async ({ page }) => {
  // The install fetches the whole shell (several hundred files, six at a time); on a shared, busy test machine that
  // alone can take longer than the default minute. The test still waits for the activated worker, not for a time.
  test.setTimeout(180_000);
  await page.goto('/');
  // On localhost the page removes every service worker as it loads (assets/seo.js, unregisterLocalServiceWorker) and
  // keeps that cleanup in window.__ooServiceWorkerReady. Registered before it ended, the cleanup took this worker as well:
  // it went redundant and the wait for "activated" never ended (Oracle, every run since 2026-12-18; the PC was fast
  // enough). So register after the cleanup, and end on a redundant worker instead of waiting for the timeout.
  await page.waitForFunction(() => (window as any).__ooServiceWorkerReady !== undefined);
  const cached = await page.evaluate(async () => {
    await (window as any).__ooServiceWorkerReady;
    // An older version of the shell, and the AI models people downloaded (Image Tools, Image Pro).
    await caches.open('oo-v1-20260101-shell');
    await (await caches.open('fernwork-models-v1')).put('/kept-model', new Response('model'));
    const registration = await navigator.serviceWorker.register('/sw.js');
    const worker = registration.installing || registration.waiting || registration.active;
    if (worker && worker.state !== 'activated') {
      await new Promise<void>((resolve, reject) => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') resolve();
          if (worker.state === 'redundant') reject(new Error('the service worker went redundant before it activated'));
        });
      });
    }
    await navigator.serviceWorker.ready;
    const assets = [
      '/tools/js/pdf-tools.js',
      '/tools/js/pdf-text-edit.js',
      '/tools/js/pdf-redact.js',
      '/assets/fonts/geist/geist-latin-400-normal.woff2',
      '/assets/fonts/geist/geist-latin-ext-700-normal.woff2',
      '/assets/fonts/inter/inter-latin-400-normal.woff2',
      '/assets/fonts/inter/inter-latin-ext-700-normal.woff2',
    ];
    return Promise.all(assets.map(async (asset) => [asset, Boolean(await caches.match(asset))]));
  });

  expect(Object.fromEntries(cached)).toEqual({
    '/tools/js/pdf-tools.js': true,
    '/tools/js/pdf-text-edit.js': true,
    '/tools/js/pdf-redact.js': true,
    '/assets/fonts/geist/geist-latin-400-normal.woff2': true,
    '/assets/fonts/geist/geist-latin-ext-700-normal.woff2': true,
    '/assets/fonts/inter/inter-latin-400-normal.woff2': true,
    '/assets/fonts/inter/inter-latin-ext-700-normal.woff2': true,
  });

  // Activation removes its own older versions only. Deleting every other cache cost people a 200 MB model per release.
  const kept = await page.evaluate(async () => ({
    names: await caches.keys(), model: await (await caches.match('/kept-model'))?.text(),
  }));
  expect(kept.model).toBe('model');
  expect(kept.names).not.toContain('oo-v1-20260101-shell');

  // assets/seo.js deliberately unregisters localhost workers after reload so
  // stale development caches cannot mask current module failures. Production
  // HTTPS keeps the registered worker and uses these precached entries.
  await page.reload();
  await expect.poll(
    async () => {
      try {
        return await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
      } catch {
        // Local cleanup deliberately performs one additional reload when the
        // previous page was controlled. Retry against the new execution context.
        return -1;
      }
    },
    { timeout: 15_000 },
  ).toBe(0);
  await page.waitForLoadState('domcontentloaded');
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
});
