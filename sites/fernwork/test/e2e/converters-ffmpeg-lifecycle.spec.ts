import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { clickAndDownload, resetAppState } from './util';

/** The converter settings sit behind "More options" (an inline disclosure); open it once. */
async function openMoreOptions(page: Page, id: string) {
  const button = page.locator(`#${id}-more`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}


const WRAPPER_URL = '**/tools/js/converters/vendor/ffmpeg-wrapper.js';

const FFMPEG_STUB = `
export class FFmpeg {
  constructor() {
    this.files = new Map();
    this.listeners = new Map();
    this.terminated = false;
    window.__ffmpegTest ||= { loads: 0, terminates: 0, args: [] };
  }
  async load() { window.__ffmpegTest.loads++; }
  on(name, callback) { this.listeners.set(name, callback); }
  off(name, callback) { if (this.listeners.get(name) === callback) this.listeners.delete(name); }
  async writeFile(name, bytes) { this.files.set(name, bytes); }
  async readFile(name) { return this.files.get(name); }
  async deleteFile(name) { this.files.delete(name); }
  async exec(args) {
    window.__ffmpegTest.args.push([...args]);
    this.listeners.get('progress')?.({ progress: 0.5 });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, window.__ffmpegDelay || 20);
      this.rejectExec = error => { clearTimeout(timer); reject(error); };
    });
    if (this.terminated) throw new DOMException('Conversion cancelled', 'AbortError');
    const input = args[args.indexOf('-i') + 1];
    this.files.set(args.at(-1), this.files.get(input) || new Uint8Array([1, 2, 3]));
    return 0;
  }
  terminate() {
    this.terminated = true;
    window.__ffmpegTest.terminates++;
    this.rejectExec?.(new DOMException('Conversion cancelled', 'AbortError'));
  }
}
export async function fetchFile(file) { return new Uint8Array(await file.arrayBuffer()); }`;

function wavFixture(seed = 0) {
  const bytes = Buffer.alloc(48);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(40, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(4, 40);
  bytes.writeInt16LE(seed, 44);
  bytes.writeInt16LE(-seed, 46);
  return bytes;
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.route(WRAPPER_URL, route => route.fulfill({ contentType: 'text/javascript', body: FFMPEG_STUB }));
  await page.route('**/vendor/ffmpeg-lgpl/ffmpeg-core.*', route => {
    route.fulfill({ contentType: 'application/octet-stream', headers: { 'content-length': '4' }, body: 'stub' });
  });
});

test('reuses the loaded engine for sequential audio conversions', async ({ page }) => {
  await page.goto('/tools/converters#audio');
  await page.locator('#audio-dropzone-area input[type="file"]').setInputFiles({
    name: 'tone.wav', mimeType: 'audio/wav', buffer: wavFixture(1),
  });
  await page.selectOption('#audio-format', 'wav');
  for (let index = 0; index < 2; index++) {
    await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert audio' }).click(), `ffmpeg-reuse-${index}`);
  }
  expect(await page.evaluate(() => window.__ffmpegTest)).toMatchObject({ loads: 1, terminates: 0 });
  expect(await page.evaluate(() => window.__ffmpegTest.args.length)).toBe(2);
});

test('removing a file cancels the active conversion and terminates its engine', async ({ page }) => {
  await page.addInitScript(() => { window.__ffmpegDelay = 10_000; });
  await page.goto('/tools/converters#audio');
  await page.locator('#audio-dropzone-area input[type="file"]').setInputFiles({
    name: 'long.wav', mimeType: 'audio/wav', buffer: wavFixture(2),
  });
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('button', { name: 'Convert audio' }).click();
  await expect(page.locator('#audio-progress-text')).toContainText('Converting audio');
  await page.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.locator('#audio-workbench')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__ffmpegTest.terminates)).toBe(1);
  expect(downloads).toBe(0);
  await expect(page.locator('.toast')).not.toContainText('conversion failed');
});

test('converts a batch into a collision-safe local ZIP', async ({ page }) => {
  await page.goto('/tools/converters#audio');
  await page.locator('#audio-dropzone-area input[type="file"]').setInputFiles([
    { name: 'tone.wav', mimeType: 'audio/wav', buffer: wavFixture(3) },
    { name: 'tone.aiff', mimeType: 'audio/aiff', buffer: wavFixture(4) },
  ]);
  await expect(page.locator('#audio-file-info')).toContainText('1 more queued');
  await page.selectOption('#audio-format', 'wav');
  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert audio' }).click(), 'ffmpeg-batch');
  expect(result.name).toBe('converted-audio.zip');
  const zip = await JSZip.loadAsync(result.bytes);
  expect(Object.keys(zip.files).sort()).toEqual(['tone (2).wav', 'tone.wav']);
  expect(await page.evaluate(() => window.__ffmpegTest.loads)).toBe(1);
  expect(await page.evaluate(() => window.__ffmpegTest.args.length)).toBe(2);
});

test('builds an explicit stream-copy command for fast video remuxing', async ({ page }) => {
  await page.goto('/tools/converters#video');
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles({
    name: 'clip.mov', mimeType: 'video/quicktime', buffer: Buffer.from('mock video'),
  });
  await page.selectOption('#video-format', 'mp4');
  await openMoreOptions(page, 'video');
  await page.check('#video-stream-copy');
  await expect(page.locator('#video-resolution')).toBeDisabled();
  await expect(page.locator('#video-quality')).toBeDisabled();
  await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'ffmpeg-remux');
  const args = await page.evaluate(() => window.__ffmpegTest.args[0]);
  expect(args).toContain('-c');
  expect(args[args.indexOf('-c') + 1]).toBe('copy');
  expect(args).not.toContain('-crf');
});

const LGPL_FALLBACK_ARGS: Record<string, string[]> = {
  mp4: ['-c:v', 'libopenh264', '-b:v', '-pix_fmt', 'yuv420p'],
  mov: ['-c:v', 'libopenh264', '-b:v'],
  mkv: ['-c:v', 'libopenh264', '-b:v'],
  m4v: ['-c:v', 'libopenh264', '-b:v'],
  webm: ['-c:v', 'libvpx-vp9', '-crf', '-b:v', '0'],
  ogv: ['-c:v', 'libtheora', '-q:v'],
  avi: ['-c:v', 'mpeg4', '-q:v'],
};

function expectLgplEncoderArgs(format: string, args: string[]) {
  expect(args).toEqual(expect.arrayContaining(LGPL_FALLBACK_ARGS[format]));
  expect(args.join(' ')).not.toMatch(/x264|x265/);
  if (args.includes('libopenh264')) {
    expect(args).not.toContain('-crf');
    expect(Number(args[args.indexOf('-b:v') + 1])).toBeGreaterThan(0);
  }
}

test('re-encodes with explicit LGPL FFmpeg encoders when WebCodecs is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { VideoEncoder?: unknown }).VideoEncoder;
  });
  const mediabunnyRequests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/vendor/mediabunny/')) mediabunnyRequests.push(request.url());
  });
  await page.goto('/tools/converters#video');
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles({
    name: 'clip.mov', mimeType: 'video/quicktime', buffer: Buffer.from('mock video'),
  });
  await openMoreOptions(page, 'video');
  await page.selectOption('#video-quality', 'medium');
  for (const format of Object.keys(LGPL_FALLBACK_ARGS)) {
    await page.selectOption('#video-format', format);
    await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), `ffmpeg-lgpl-${format}`);
    const args = await page.evaluate(() => window.__ffmpegTest.args.at(-1)!);
    expectLgplEncoderArgs(format, args);
  }
  await page.selectOption('#video-format', 'mp4');
  await page.selectOption('#video-resolution', '1280:720');
  await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'ffmpeg-lgpl-720p');
  const scaled = await page.evaluate(() => window.__ffmpegTest.args.at(-1)!);
  expect(scaled[scaled.indexOf('-vf') + 1]).toBe("scale='if(gte(iw,ih),-2,720)':'if(gte(iw,ih),720,-2)'");
  expect(mediabunnyRequests).toEqual([]);
});

test('falls back to FFmpeg when WebCodecs cannot read the input', async ({ page }) => {
  await page.goto('/tools/converters#video');
  test.skip(!(await page.evaluate(() => typeof VideoEncoder === 'function')), 'WebCodecs unavailable in this browser');
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles({
    name: 'clip.mov', mimeType: 'video/quicktime', buffer: Buffer.from('mock video'),
  });
  await page.selectOption('#video-format', 'mp4');
  await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert video' }).click(), 'ffmpeg-webcodecs-fallback');
  expectLgplEncoderArgs('mp4', await page.evaluate(() => window.__ffmpegTest.args.at(-1)!));
  expect(await page.evaluate(() => window.__ffmpegTest.loads)).toBe(1);
});

declare global {
  interface Window {
    __ffmpegDelay: number;
    __ffmpegTest: { loads: number; terminates: number; args: string[][] };
  }
}
