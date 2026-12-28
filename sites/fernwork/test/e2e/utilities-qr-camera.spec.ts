import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { clickAndDownload, resetAppState } from './util';

// Chromium's simulated camera: no real hardware, no permission prompt.
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

test.beforeEach(async ({ page, context }) => {
  await resetAppState(page);
  await context.grantPermissions(['camera']);
  await page.addInitScript(() => {
    const streams: MediaStream[] = [];
    (window as unknown as { __fwStreams: MediaStream[] }).__fwStreams = streams;
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await original(constraints);
      streams.push(stream);
      return stream;
    };
  });
});

const liveTracks = (page: import('@playwright/test').Page) => page.evaluate(() =>
  (window as unknown as { __fwStreams: MediaStream[] }).__fwStreams
    .flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === 'live').length);

test('the QR camera stops when the user switches to another sub-tool (privacy)', async ({ page }) => {
  await page.goto('/tools/utilities#qr-scan');
  await page.locator('#qr-scan-camera').click();
  await expect(page.locator('#qr-scan-stop')).toBeEnabled();
  await expect.poll(() => liveTracks(page)).toBeGreaterThan(0);

  await page.locator('.fw-rail__leaf[data-leaf="color-picker"]').click();
  await expect(page).toHaveURL(/#color$/);
  await expect.poll(() => liveTracks(page)).toBe(0);
  await expect(page.locator('#qr-scan-area video')).toHaveCount(0);

  // Coming back starts nothing by itself; Stop camera still works after a fresh start.
  await page.evaluate(() => { window.location.hash = 'qr-scan'; });
  expect(await liveTracks(page)).toBe(0);
  await page.locator('#qr-scan-camera').click();
  await expect.poll(() => liveTracks(page)).toBeGreaterThan(0);
  await page.locator('#qr-scan-stop').click();
  await expect.poll(() => liveTracks(page)).toBe(0);
});

test('reading an image shows a labelled working state while the scanner loads (G3)', async ({ page }) => {
  await page.goto('/tools/utilities#qr-generate');
  await page.locator('#qr-input').fill('https://example.com/slow');
  await expect(page.locator('#qr-png')).toBeEnabled();
  const download = await clickAndDownload(page, () => page.locator('#qr-png').click(), 'utilities-qr-camera');

  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/tools/vendor/jsqr/**', async (route) => { await gate; await route.continue(); });
  await page.evaluate(() => { window.location.hash = 'qr-scan'; });
  await page.locator('#qr-scan-input').setInputFiles({ name: 'code.png', mimeType: 'image/png', buffer: fs.readFileSync(download.path) });
  await expect(page.locator('#qr-scan-area [role="status"]')).toContainText('Reading QR code');
  release();
  await expect(page.locator('#qr-scan-output')).toHaveValue('https://example.com/slow');
  await expect(page.locator('#qr-scan-area [role="status"]')).toHaveCount(0);
});
