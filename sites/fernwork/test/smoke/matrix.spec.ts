import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';

// Does each basic job work with a real file, the way a person would do it? Every case opens a real file, runs the
// tool and checks what comes out. `npm run test:smoke` runs it locally, `npm run test:smoke:live` against fernwork.net.

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const sample = (name: string) => resolve(repo, 'test', 'fixtures', name.includes('/') ? name : `smoke/${name}`);

// A case fails on an uncaught page error or a first-party file that did not load, even if the job itself finished.
const test = base.extend<{ problems: string[] }>({
  problems: [async ({ page, baseURL }, use) => {
    const problems: string[] = [];
    const origin = new URL(baseURL!).origin;
    page.on('pageerror', (error) => problems.push(`page error: ${error.message.slice(0, 200)}`));
    page.on('response', (response) => {
      const url = response.url();
      if (response.status() >= 400 && url.startsWith(origin) && !url.endsWith('/favicon.ico')) {
        problems.push(`${response.status()} ${url.slice(origin.length)}`);
      }
    });
    await use(problems);
    expect(problems).toEqual([]);
  }, { auto: true }],
});

const startsWith = (text: string, offset = 0) => (bytes: Buffer) =>
  bytes.subarray(offset, offset + text.length).toString('latin1') === text;
const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  jpg: (bytes) => bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
  png: startsWith('PNG', 1),
  webp: startsWith('WEBP', 8),
  avif: startsWith('ftypavif', 4),
  gif: startsWith('GIF8'),
  bmp: startsWith('BM'),
  tiff: (bytes) => ['49492a00', '4d4d002a'].includes(bytes.subarray(0, 4).toString('hex')),
  jxl: (bytes) => bytes.subarray(0, 2).toString('hex') === 'ff0a' || startsWith('JXL ', 4)(bytes),
  ico: (bytes) => bytes.subarray(0, 4).toString('hex') === '00000100',
  mp4: startsWith('ftyp', 4),
  mp3: (bytes) => startsWith('ID3')(bytes) || bytes[0] === 0xff,
  wav: startsWith('WAVE', 8),
  ogg: startsWith('OggS'),
  pdf: startsWith('%PDF'),
  docx: startsWith('PK'),
  xlsx: startsWith('PK'),
  ods: startsWith('PK'),
  csv: (bytes) => bytes.includes('Fernwork'),
  json: (bytes) => bytes.includes('Fernwork') && !!JSON.parse(bytes.toString('utf8')),
  txt: (bytes) => bytes.includes('Fernwork'),
};

async function downloadFrom(page: Page, click: () => Promise<void>, timeout = 90_000) {
  const pending = page.waitForEvent('download', { timeout });
  await click();
  const download = await pending;
  const path = await download.path();
  return { name: download.suggestedFilename(), bytes: readFileSync(path) };
}

function expectFormat(file: { name: string; bytes: Buffer }, extension: string) {
  expect(file.name.toLowerCase()).toMatch(new RegExp(`\\.${extension}$`));
  expect(file.bytes.length).toBeGreaterThan(0);
  expect(SIGNATURES[extension](file.bytes), `${file.name} is really ${extension}`).toBe(true);
}

async function pictureSize(page: Page, bytes: Buffer) {
  return page.evaluate(async (base64) => {
    const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data]));
    return [bitmap.width, bitmap.height];
  }, bytes.toString('base64'));
}

async function convertImage(page: Page, input: string, extension: string) {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles(sample(input));
  const row = page.locator('#img-file-list .file-item').first();
  await expect(row, `${input} was accepted`).toBeVisible({ timeout: 45_000 });
  await page.selectOption('#img-format-all', { label: { jpg: 'JPG', png: 'PNG', webp: 'WebP', avif: 'AVIF', gif: 'GIF', bmp: 'BMP', tiff: 'TIFF', jxl: 'JPEG XL', ico: 'ICO' }[extension]! });
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(row.locator('.badge-success')).toBeVisible({ timeout: 60_000 });
  const file = await downloadFrom(page, () => row.locator('.dl-single').click());
  expectFormat(file, extension);
  return file;
}

test.describe('images in', () => {
  const inputs: [string, [number, number] | null, string?][] = [
    ['photo.jpg', [640, 480], '@phone'],
    ['photo-progressive.jpg', [640, 480]],
    ['photo-exif-rotated.jpg', [480, 640]],
    ['photo-cmyk.jpg', [640, 480]],
    ['photo.png', [640, 480], '@phone'],
    ['photo-16bit.png', [640, 480]],
    ['transparent.png', [320, 240]],
    ['photo.webp', [640, 480], '@phone'],
    ['photo.avif', [640, 480], '@phone'],
    ['animated.gif', [160, 120]],
    ['photo.bmp', [640, 480]],
    ['photo.tiff', [640, 480], '@phone'],
    ['photo.jxl', [640, 480]],
    ['icon.ico', null],
    ['heic/iphone-gainmap.heic', [800, 1200], '@phone'],
    ['heic/plain.heic', [800, 1200]],
    ['heic/10bit.heic', [800, 1200]],
  ];
  for (const [input, size, tag] of inputs) {
    for (const extension of ['jpg', 'png']) {
      test(`${input} to ${extension} ${tag ?? ''}`.trim(), async ({ page }) => {
        const file = await convertImage(page, input, extension);
        if (size) expect(await pictureSize(page, file.bytes)).toEqual(size);
      });
    }
  }
});

test.describe('images out', () => {
  for (const extension of ['webp', 'avif', 'gif', 'bmp', 'tiff', 'jxl', 'ico']) {
    test(`photo.png to ${extension}`, async ({ page }) => {
      await convertImage(page, 'photo.png', extension);
    });
  }
});

const MEDIA: [string, string, string, string][] = [
  ['mp4-to-mp3', 'clip.mp4', 'video', 'mp3'],
  ['mov-to-mp4', 'clip.mov', 'video', 'mp4'],
  ['mov-to-mp4', 'clip-hevc.mov', 'video', 'mp4'],
  ['webm-to-mp4', 'clip.webm', 'video', 'mp4'],
  ['mkv-to-mp4', 'clip.mkv', 'video', 'mp4'],
  ['mp4-to-gif', 'clip.mp4', 'video', 'gif'],
  ['wav-to-mp3', 'tone.wav', 'audio', 'mp3'],
  ['mp3-to-wav', 'tone.mp3', 'audio', 'wav'],
  ['flac-to-mp3', 'tone.flac', 'audio', 'mp3'],
  ['m4a-to-mp3', 'tone.m4a', 'audio', 'mp3'],
  ['mp3-to-ogg', 'tone.mp3', 'audio', 'ogg'],
];

test.describe('video and audio', () => {
  for (const [slug, input, tab, extension] of MEDIA) {
    test(`${slug} with ${input}`, async ({ page }) => {
      await page.goto(`/tools/${slug}`);
      await page.locator(`#tab-${tab} input[type="file"]`).first().setInputFiles(sample(input));
      await expect(page.locator(`#${tab}-workbench`)).toBeVisible();
      const file = await downloadFrom(page, () => page.locator(`#${tab}-convert-btn`).click(), 100_000);
      expectFormat(file, extension);
    });
  }
});

test.describe('tables, data and documents', () => {
  for (const [slug, input, extension] of [
    ['xlsx-to-csv', 'table.xlsx', 'csv'], ['csv-to-xlsx', 'table.csv', 'xlsx'], ['csv-to-xlsx', 'table-excel-de.csv', 'xlsx'],
    ['ods-to-xlsx', 'table.ods', 'xlsx'], ['xlsx-to-ods', 'table.xlsx', 'ods'],
  ] as const) {
    test(`${slug} with ${input}`, async ({ page }) => {
      await page.goto(`/tools/${slug}`);
      await page.locator('#tab-table-convert input[type="file"]').first().setInputFiles(sample(input));
      expectFormat(await downloadFrom(page, () => page.locator('#tc-convert').click()), extension);
    });
  }

  for (const [slug, input, extension] of [['json-to-csv', 'data.json', 'csv'], ['csv-to-json', 'table.csv', 'json']] as const) {
    test(`${slug}`, async ({ page }) => {
      await page.goto(`/tools/${slug}`);
      await page.locator('#dc-open').setInputFiles(sample(input));
      await expect(page.locator('#dc-out')).toHaveValue(/Fernwork/);
      expectFormat(await downloadFrom(page, () => page.locator('#dc-download').click()), extension);
    });
  }

  for (const [slug, input, extension] of [
    ['docx-to-pdf', 'letter.docx', 'pdf'], ['odt-to-pdf', 'letter.odt', 'pdf'], ['rtf-to-pdf', 'letter.rtf', 'pdf'],
    ['docx-to-txt', 'letter.docx', 'txt'], ['odt-to-docx', 'letter.odt', 'docx'],
  ] as const) {
    test(`${slug}`, async ({ page }) => {
      await page.goto(`/tools/${slug}`);
      await page.locator('#tab-documents input[type="file"]').first().setInputFiles(sample(input));
      await expect(page.locator('#doc-file-info')).toBeVisible();
      expectFormat(await downloadFrom(page, () => page.locator('#doc-convert').click()), extension);
    });
  }

  for (const [slug, text] of [['markdown-to-pdf', '# Fernwork\n\nValue **42**'], ['html-to-pdf', '<h1>Fernwork</h1><p>42</p>']]) {
    test(`${slug}`, async ({ page }) => {
      await page.goto(`/tools/${slug}`);
      await page.locator('#doc-in').fill(text);
      expectFormat(await downloadFrom(page, () => page.locator('#doc-convert').click()), 'pdf');
    });
  }
});

test.describe('PDF', () => {
  const pdfInput = (page: Page) => page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  const appendInput = (page: Page) => page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]:not([accept*=".bwpdf"])').first();
  const openPdf = async (page: Page, name: string) => {
    // The native save picker cannot be answered in a test; without it Save PDF downloads, as in Firefox and Safari.
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
    await page.goto('/tools/pdf-tools');
    await pdfInput(page).setInputFiles(sample(name));
    await expect(page.locator('.oo-pdf-sheet canvas').first()).toBeVisible({ timeout: 45_000 });
  };

  test('open and save a PDF @phone', async ({ page }) => {
    await openPdf(page, 'letter.pdf');
    expectFormat(await downloadFrom(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click()), 'pdf');
  });

  for (const input of ['photo.jpg', 'photo.avif', 'heic/iphone-gainmap.heic']) {
    test(`${input} opens as a new PDF and saves @phone`, async ({ page }) => {
      await openPdf(page, input);
      expectFormat(await downloadFrom(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click()), 'pdf');
    });
  }

  test('a password-protected PDF asks for the password', async ({ page }) => {
    await page.goto('/tools/pdf-tools');
    await pdfInput(page).setInputFiles(sample('letter-encrypted.pdf'));
    await expect(page.getByText(/password/i).first()).toBeVisible();
  });

  for (const input of ['letter.pdf', 'photo.jpg', 'photo.png', 'photo.webp', 'photo-exif-rotated.jpg', 'heic/iphone-gainmap.heic']) {
    test(`${input} is appended as a page and saves`, async ({ page }) => {
      await openPdf(page, 'letter.pdf');
      await appendInput(page).setInputFiles(sample(input));
      await expect(page.getByLabel(/page/i).filter({ hasText: /\/\s*2/ }).or(page.getByText(/\/\s*2$/)).first()).toBeVisible();
      expectFormat(await downloadFrom(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click()), 'pdf');
    });
  }
});

test.describe('Image Tools', () => {
  for (const input of ['photo.jpg', 'photo.png', 'photo.webp', 'photo.avif', 'photo.tiff', 'heic/iphone-gainmap.heic']) {
    test(`opens ${input}`, async ({ page }) => {
      await page.goto('/tools/image-tools');
      const picker = page.locator('input[type="file"][accept*="image"]').first();
      await picker.waitFor({ state: 'attached' });
      await picker.setInputFiles(sample(input));
      await expect(page.getByText(/Opened 1 image/).first()).toBeVisible();
    });
  }
});

const VIEWERS: [string, string, string, string][] = [
    ['#table', '#sheet-file', 'table.csv', '#tab-table'],
    ['#table', '#sheet-file', 'table.xlsx', '#tab-table'],
    ['#table', '#sheet-file', 'table.ods', '#tab-table'],
    ['#markdown', '#mdv-drop input[type="file"]', 'notes.md', '#mdv-preview'],
    ['#svg', '#svgv-drop input[type="file"]', 'drawing.svg', '#svgv-canvas-wrap svg'],
    ['#database', '#dbv-drop input[type="file"]', 'shop.sqlite', '.dbv-table-row'],
    ['#database', '#dbv-drop input[type="file"]', 'data.parquet', '.dbv-table-row'],
    ['#database', '#dbv-drop input[type="file"]', 'data.arrow', '.dbv-table-row'],
    ['#database', '#dbv-drop input[type="file"]', 'table.csv', '.dbv-table-row'],
  ];
const TEXT_RESULT = /\.(xlsx|ods|md)$|^table\.csv$/;
const GEO = [['#dxf', 'geo/plan.dxf'], ['#stl', 'geo/part.stl'], ['#stl', 'geo/pyramid.obj'], ['#ifc', 'geo/walls.ifc'], ['#shape', 'geo/parcels.zip'], ['#pointcloud', 'cloud.e57']];

test.describe('viewers', () => {
  for (const [tab, picker, input, result] of VIEWERS) {
    test(`opens ${input} in ${tab}`, async ({ page }) => {
      await page.goto(`/tools/viewers${tab}`);
      await page.locator(picker).first().setInputFiles(sample(input));
      await expect(page.locator(result).first()).toBeVisible();
      if (TEXT_RESULT.test(input) && tab !== '#database') await expect(page.locator(result).first()).toContainText(/Fernwork/, { useInnerText: true });
    });
  }

  for (const [tab, input] of GEO) {
    test(`opens ${input}`, async ({ page }) => {
      await page.goto(`/tools/viewers${tab}`);
      await page.locator(`#tab-${tab.slice(1)} input[type="file"]`).first().setInputFiles(sample(input));
      await expect(page.locator(`#tab-${tab.slice(1)} canvas`).first()).toBeVisible();
      await expect(page.getByText(/could not|failed to/i).filter({ visible: true })).toHaveCount(0);
    });
  }
});

test.describe('without third-party CDNs', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/^https:\/\/(esm\.sh|cdn\.jsdelivr\.net|unpkg\.com)\//, (route) => route.abort());
  });

  for (const input of ['photo.tiff', 'photo.jxl', 'heic/iphone-gainmap.heic']) {
    test(`${input} still converts`, async ({ page }) => {
      await convertImage(page, input, 'png');
    });
  }

  test('TIFF still opens in Image Tools', async ({ page }) => {
    await page.goto('/tools/image-tools');
    await page.locator('input[type="file"][accept*="image"]').first().setInputFiles(sample('photo.tiff'));
    await expect(page.getByText(/Opened 1 image/).first()).toBeVisible();
  });

  for (const [tab, picker, input, result] of VIEWERS) {
    test(`${input} in ${tab} still opens`, async ({ page }) => {
      await page.goto(`/tools/viewers${tab}`);
      await page.locator(picker).first().setInputFiles(sample(input));
      await expect(page.locator(result).first()).toBeVisible();
      if (TEXT_RESULT.test(input) && tab !== '#database') await expect(page.locator(result).first()).toContainText(/Fernwork/, { useInnerText: true });
    });
  }

  for (const [tab, input] of GEO) {
    test(`${input} still opens`, async ({ page }) => {
      await page.goto(`/tools/viewers${tab}`);
      await page.locator(`#tab-${tab.slice(1)} input[type="file"]`).first().setInputFiles(sample(input));
      await expect(page.locator(`#tab-${tab.slice(1)} canvas`).first()).toBeVisible();
      await expect(page.getByText(/could not|failed to/i).filter({ visible: true })).toHaveCount(0);
    });
  }
});

test.describe('site', () => {
  const sitemap = readFileSync(join(repo, 'sitemap.xml'), 'utf8');
  const paths = [...sitemap.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((match) => match[1]);

  for (const path of paths) {
    test(`page ${path} loads`, async ({ page }) => {
      const response = await page.goto(path, { waitUntil: 'load' });
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('body')).not.toBeEmpty();
    });
  }

  test('every pinned CDN file is reachable from a page', async ({ page }) => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'vendor') walk(path);
        } else if (/\.m?js$/.test(name)) sources.push(readFileSync(path, 'utf8'));
      }
    };
    walk(join(repo, 'tools', 'js'));
    walk(join(repo, 'assets'));
    const urls = [...new Set(sources.join('\n').match(/https:\/\/(?:esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\/[^'"`\s$)]+/g))]
      .filter((url) => !/[/@]$|@master$/.test(url));
    expect(urls.length).toBeGreaterThan(0);
    await page.goto('/tools/converters');
    const failed = await page.evaluate(async (urls) => {
      const check = (url: string) => fetch(url).then((response) => (response.ok ? '' : `${response.status} ${url}`), () => url);
      return (await Promise.all(urls.map(check))).filter(Boolean);
    }, urls);
    expect(failed).toEqual([]);
  });
});
