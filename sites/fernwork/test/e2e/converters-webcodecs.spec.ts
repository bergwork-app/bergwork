import { test, expect, type Page } from '@playwright/test';
import { clickAndDownload, fixturePath, resetAppState } from './util';

/** The converter settings sit behind "More options" (an inline disclosure); open it once. */
async function openMoreOptions(page: Page, id: string) {
  const button = page.locator(`#${id}-more`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}


// Real encodes through the browser's WebCodecs encoders (Mediabunny). The
// Playwright Chromium build ships the OpenH264-based H.264 encoder plus VP8/
// VP9/Opus, but no AAC encoder (like Chrome on Linux), so MP4 audio from a
// non-AAC source is written as Opus. FFmpeg must never be loaded here.

const WEBM_FIXTURE = fixturePath('media/sample-vp8-vorbis.webm'); // 64x64, 1 s, VP8 + Vorbis
const MP4_FIXTURE = fixturePath('media/sample-h264-aac.mp4'); // 64x64, 1 s, H.264 + AAC

type TrackInfo = { type: string; codec: string | null; width?: number; height?: number };
type MediaInfo = { format: string; duration: number; tracks: TrackInfo[] };

async function inspectMedia(page: Page, bytes: Buffer): Promise<MediaInfo> {
  return page.evaluate(async (base64) => {
    const url = '/tools/vendor/mediabunny/mediabunny.js';
    const mb = await import(url);
    const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const input = new mb.Input({ source: new mb.BlobSource(new Blob([data])), formats: mb.ALL_FORMATS });
    const tracks: TrackInfo[] = [];
    for (const track of await input.getTracks()) {
      const info: TrackInfo = { type: track.type, codec: await track.getCodec() };
      if (track.type === 'video') {
        info.width = await track.getDisplayWidth();
        info.height = await track.getDisplayHeight();
      }
      tracks.push(info);
    }
    const result = { format: (await input.getFormat()).name, duration: await input.computeDuration(), tracks };
    input.dispose();
    return result;
  }, bytes.toString('base64'));
}

async function loadVideo(page: Page, path: string) {
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles(path);
  await expect(page.locator('#video-handle-start')).toBeEnabled();
}

const ffmpegRequests: string[] = [];

test.beforeEach(async ({ page }) => {
  ffmpegRequests.length = 0;
  await resetAppState(page);
  await page.route('https://cdn.jsdelivr.net/npm/@ffmpeg/**', (route) => {
    ffmpegRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto('/tools/converters#video');
  const supported = await page.evaluate(async () => typeof VideoEncoder === 'function'
    && (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 640, height: 360, bitrate: 1_000_000 })).supported === true);
  test.skip(!supported, 'This browser has no WebCodecs H.264 encoder');
});

test('encodes a trimmed, resized H.264 MP4 in the browser without FFmpeg', async ({ page }) => {
  await loadVideo(page, WEBM_FIXTURE);
  await page.selectOption('#video-format', 'mp4');
  await openMoreOptions(page, 'video');
  await page.selectOption('#video-resolution', '640:360');
  await page.locator('#video-handle-start').focus();
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('#video-timecode')).toContainText('0:00.3');

  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'webcodecs-mp4');
  expect(result.name).toBe('sample-vp8-vorbis.mp4');
  expect(result.bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
  const info = await inspectMedia(page, result.bytes);
  expect(info.format).toBe('MP4');
  expect(info.tracks.find((track) => track.type === 'video')).toMatchObject({ codec: 'avc', width: 360, height: 360 });
  const audio = info.tracks.find((track) => track.type === 'audio');
  expect(['aac', 'opus']).toContain(audio?.codec);
  expect(info.duration).toBeGreaterThan(0.55);
  expect(info.duration).toBeLessThan(0.85);
  await expect(page.locator('.toast').filter({ hasText: 'browser encoder' })).toBeVisible();
  if (audio?.codec === 'opus') {
    await expect(page.locator('.toast').filter({ hasText: 'cannot encode AAC' })).toBeVisible();
  }
  expect(ffmpegRequests).toEqual([]);
});

test('copies AAC audio into MKV and writes VP9/VP8 WebM without audio', async ({ page }) => {
  await loadVideo(page, MP4_FIXTURE);
  await page.selectOption('#video-format', 'mkv');
  const mkv = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'webcodecs-mkv');
  expect([...mkv.bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  const mkvInfo = await inspectMedia(page, mkv.bytes);
  expect(mkvInfo.tracks.map((track) => [track.type, track.codec])).toEqual([['video', 'avc'], ['audio', 'aac']]);

  await page.selectOption('#video-format', 'webm');
  await openMoreOptions(page, 'video');
  await page.check('#video-strip-audio');
  const webm = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'webcodecs-webm');
  const webmInfo = await inspectMedia(page, webm.bytes);
  expect(webmInfo.format).toBe('WebM');
  expect(webmInfo.tracks).toHaveLength(1);
  expect(['vp9', 'vp8']).toContain(webmInfo.tracks[0].codec);
  expect(ffmpegRequests).toEqual([]);
});

test('the quality setting controls the encoded size', async ({ page }) => {
  await loadVideo(page, WEBM_FIXTURE);
  await page.selectOption('#video-format', 'mp4');
  await openMoreOptions(page, 'video');
  await page.check('#video-strip-audio');
  await page.selectOption('#video-resolution', '1280:720');
  const sizes: Record<string, number> = {};
  for (const quality of ['very-low', 'very-high']) {
    await page.selectOption('#video-quality', quality);
    const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), `webcodecs-${quality}`);
    sizes[quality] = result.bytes.length;
  }
  expect(sizes['very-high']).toBeGreaterThan(sizes['very-low'] * 1.5);
  expect(ffmpegRequests).toEqual([]);
});
