import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clickAndDownload, fixturePath, resetAppState } from './util';

// The video converter falls back to FFmpeg when the browser has no WebCodecs.
// This drives the real UI against the LGPL-only core in vendor/ffmpeg-lgpl
// (OpenH264 for H.264, libvpx for WebM) to prove H.264 output works without x264.

const CORE_WASM = fileURLToPath(new URL('../../vendor/ffmpeg-lgpl/ffmpeg-core.wasm', import.meta.url));
const WEBM_FIXTURE = fixturePath('media/sample-vp8-vorbis.webm');

test.skip(!existsSync(CORE_WASM), 'vendor/ffmpeg-lgpl/ffmpeg-core.wasm not built');
test.setTimeout(180_000);

async function convert(page: Page, format: string, name: string) {
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles(WEBM_FIXTURE);
  await expect(page.locator('#video-handle-start')).toBeEnabled();
  await page.selectOption('#video-format', format);
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), name);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.addInitScript(() => {
    delete (window as any).VideoEncoder;
    delete (window as any).VideoDecoder;
  });
  await page.goto('/tools/converters#video');
});

test('writes H.264 MP4 through the LGPL FFmpeg core', async ({ page }) => {
  const result = await convert(page, 'mp4', 'ffmpeg-fallback-mp4');
  expect(result.bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
  expect(result.bytes.includes(Buffer.from('avc1'))).toBe(true);
  expect(result.bytes.includes(Buffer.from('x264'))).toBe(false);
});

test('writes VP9 WebM through the LGPL FFmpeg core', async ({ page }) => {
  const result = await convert(page, 'webm', 'ffmpeg-fallback-webm');
  expect(result.bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  expect(result.bytes.includes(Buffer.from('V_VP9'))).toBe(true);
});
