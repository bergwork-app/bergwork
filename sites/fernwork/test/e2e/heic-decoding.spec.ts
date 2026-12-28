import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { clickAndDownload, fixturePath, resetAppState } from './util';

// HEIC/HEIF input with real decoding. iphone-gainmap.heic has the structure of a current iPhone photo (see
// test/fixtures/generate-heic.py): the previous decoder refused it with "ERR_LIBHEIF format not supported".
// Set FERNWORK_HEIC_SAMPLE to a real photo to run the same path against it; such files stay out of the repo.

const SAMPLE = process.env.FERNWORK_HEIC_SAMPLE;
const heicInput = (page: Page) => page.locator('#img-dropzone-area input[type="file"]');

type Rgba = [number, number, number, number];

async function inspect(page: Page, bytes: Buffer, points: [number, number][]) {
  return page.evaluate(async ({ base64, points }) => {
    const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data]));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return {
      width: bitmap.width,
      height: bitmap.height,
      pixels: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]),
    };
  }, { base64: bytes.toString('base64'), points }) as Promise<{ width: number; height: number; pixels: Rgba[] }>;
}

async function convert(page: Page, target: string) {
  await page.selectOption('#img-format-all', target);
  await page.getByRole('button', { name: 'Convert all' }).click();
  const row = page.locator('#img-file-list .file-item').first();
  await expect(row.locator('.badge-success')).toBeVisible({ timeout: 30_000 });
  return clickAndDownload(page, () => row.locator('.dl-single').click(), `heic-${target.replace('image/', '')}`);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

for (const name of ['iphone-gainmap.heic', 'plain.heic', '10bit.heic', 'chroma444.heif', 'alpha.heic']) {
  test(`${name} becomes a correctly oriented JPG`, async ({ page }) => {
    await page.goto('/tools/heic-to-jpg');
    await heicInput(page).setInputFiles(fixturePath(`heic/${name}`));
    const download = await convert(page, 'image/jpeg');
    expect(download.name).toMatch(/\.jpg$/);
    expect(download.bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    const { width, height, pixels } = await inspect(page, download.bytes, [[600, 150], [150, 1100], [650, 700]]);
    expect([width, height]).toEqual([800, 1200]);
    // Top right is green and the grey ramp runs along the bottom half, so a wrong rotation cannot pass.
    expect(pixels[0][1]).toBeGreaterThan(pixels[0][0] + 50);
    expect(Math.abs(pixels[1][0] - pixels[1][2])).toBeLessThan(12);
    expect(Math.abs(pixels[2][0] - pixels[2][1])).toBeLessThan(12);
  });
}

test('an iPhone photo converts to every output format from the image converter', async ({ page }) => {
  const signatures: Record<string, (bytes: Buffer) => boolean> = {
    'image/png': (bytes) => bytes.subarray(1, 4).toString() === 'PNG',
    'image/webp': (bytes) => bytes.subarray(8, 12).toString() === 'WEBP',
    'image/avif': (bytes) => bytes.subarray(4, 12).toString() === 'ftypavif',
  };
  for (const [target, matches] of Object.entries(signatures)) {
    await page.goto('/tools/converters#image');
    await heicInput(page).setInputFiles(fixturePath('heic/iphone-gainmap.heic'));
    const download = await convert(page, target);
    expect(matches(download.bytes), target).toBe(true);
  }
});

test('Display P3 colours are converted to sRGB instead of being read as sRGB', async ({ page, browserName }) => {
  await page.goto('/tools/heic-to-jpg');
  await heicInput(page).setInputFiles(fixturePath('heic/iphone-gainmap.heic'));
  const download = await convert(page, 'image/png');
  const { pixels: [red] } = await inspect(page, download.bytes, [[150, 150]]);
  // The fixture stores P3 (200, 60, 60), which is about sRGB (218, 42, 52). Untouched values would stay at 200/60.
  expect(red[0], browserName).toBeGreaterThan(210);
  expect(red[1], browserName).toBeLessThan(52);
});

test('transparency survives HEIC decoding', async ({ page }) => {
  await page.goto('/tools/heic-to-jpg');
  await heicInput(page).setInputFiles(fixturePath('heic/alpha.heic'));
  const download = await convert(page, 'image/png');
  const { pixels } = await inspect(page, download.bytes, [[100, 100], [600, 150]]);
  expect(pixels[0][3]).toBe(0);
  expect(pixels[1][3]).toBe(255);
});

test('a HEIC photo with a .jpg name is recognised by its content', async ({ page }) => {
  await page.goto('/tools/converters#image');
  await heicInput(page).setInputFiles({
    name: 'renamed.jpg',
    mimeType: 'image/jpeg',
    buffer: readFileSync(fixturePath('heic/iphone-gainmap.heic')),
  });
  const download = await convert(page, 'image/jpeg');
  expect((await inspect(page, download.bytes, [])).width).toBe(800);
});

test('a damaged HEIC file names the problem and leaves the page usable', async ({ page }) => {
  await page.goto('/tools/heic-to-jpg');
  const whole = readFileSync(fixturePath('heic/plain.heic'));
  await heicInput(page).setInputFiles({ name: 'broken.heic', mimeType: 'image/heic', buffer: whole.subarray(0, 300) });
  await expect(page.getByText(/Failed to decode broken\.heic: \S+/).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(0);
  await heicInput(page).setInputFiles(fixturePath('heic/plain.heic'));
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1, { timeout: 20_000 });
});

test('a decoder download that fails is tried again', async ({ page }) => {
  let requests = 0;
  await page.route('**/tools/vendor/libheif-js-*/libheif-bundle.js', async (route) => {
    requests += 1;
    if (requests === 1) await route.abort('failed');
    else await route.continue();
  });
  await page.goto('/tools/heic-to-jpg');
  await heicInput(page).setInputFiles(fixturePath('heic/plain.heic'));
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1, { timeout: 20_000 });
  expect(requests).toBe(2);
});

test('Image Tools opens an iPhone photo', async ({ page }) => {
  await page.goto('/tools/image-tools');
  const input = page.locator('input[type="file"][accept*=".heic"]').first();
  await input.waitFor({ state: 'attached' });
  await input.setInputFiles(fixturePath('heic/iphone-gainmap.heic'));
  await expect(page.getByText(/Opened 1 image/).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Could not open/)).toHaveCount(0);
});

test('the real sample photo converts, when one is provided', async ({ page }) => {
  test.skip(!SAMPLE, 'Set FERNWORK_HEIC_SAMPLE to a local HEIC photo');
  test.setTimeout(120_000);
  await page.goto('/tools/heic-to-jpg');
  await heicInput(page).setInputFiles(SAMPLE!);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1, { timeout: 60_000 });
  const download = await convert(page, 'image/jpeg');
  expect(download.bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
});
