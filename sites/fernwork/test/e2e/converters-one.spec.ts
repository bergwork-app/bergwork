import { test, expect, type Page } from '@playwright/test';
import { clickAndDownload, fixturePath, resetAppState } from './util';

// Fernwork One convert area: chrome around the real converter engines (More options, progress, intake,
// preset pages) plus the small weak-spot fixes (data file drop/name, table sheet notice, document file open,
// aspect unlock, timecode rounding, en-US byte counts).

function svgImage(width: number, height: number) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#155eef"/><circle cx="50%" cy="50%" r="30%" fill="#f7b731"/></svg>`);
}

async function noHorizontalScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('More options is a toggle disclosure that summarises changed settings', async ({ page }) => {
  await page.goto('/tools/converters#image');
  const more = page.locator('#img-more');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#img-options')).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#img-options')).toBeVisible();
  await page.selectOption('#img-size-mode', 'long-edge');
  await page.locator('#img-quality-all').fill('70');
  await page.locator('#img-max-kb').fill('200');
  await more.click();
  await expect(page.locator('#img-options')).toBeHidden();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toContainText('longest side 1920 px · quality 70 · ≤ 200 KB');
});

test('image conversion shows determinate progress and per-file state', async ({ page }) => {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'a.png', mimeType: 'image/svg+xml', buffer: svgImage(3000, 2000) },
    { name: 'b.png', mimeType: 'image/svg+xml', buffer: svgImage(2000, 3000) },
  ]);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(2);
  // The intake turns into the slim "Add more images" strip once files are in.
  await expect(page.locator('#img-dropzone-area .fw-intake__title')).toHaveText('Add more images');
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as typeof window & { __progress?: string[] }).__progress = seen;
    const progress = document.querySelector('#img-progress')!;
    const record = () => {
      if (!progress.classList.contains('hidden')) {
        seen.push(`${document.querySelector('#img-progress-text')!.textContent}|${(document.querySelector('#img-progress-fill') as HTMLElement).style.width}`);
      }
      if (document.querySelector('#img-file-list .is-working .cv-working')) seen.push('row-working');
    };
    new MutationObserver(record).observe(document.querySelector('#tab-image')!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('#img-progress')).toBeHidden();
  const seen = await page.evaluate(() => (window as typeof window & { __progress?: string[] }).__progress!);
  expect(seen).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Converting 1 of 2 · a\.png\|0%$/),
    expect.stringMatching(/^Converting 2 of 2 · b\.png\|50%$/),
    'row-working',
  ]));
  await expect(page.locator('#img-summary-sub')).toContainText('2 converted');
});

test('a failed image is marked on its own card', async ({ page }) => {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'ok.png', mimeType: 'image/svg+xml', buffer: svgImage(40, 40) },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
  ]);
  await page.getByRole('button', { name: 'Convert all' }).click();
  const broken = page.locator('#img-file-list .file-item').filter({ hasText: 'broken.png' });
  await expect(broken).toHaveClass(/is-error/);
  await expect(broken).toContainText('Could not convert this image: This file is not an image the browser can open.');
  await expect(page.locator('#img-file-list .file-item').filter({ hasText: 'ok.png' })).not.toHaveClass(/is-error/);
});

test('per-image size can drop the aspect lock', async ({ page }) => {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({ name: 'wide.png', mimeType: 'image/svg+xml', buffer: svgImage(400, 200) });
  const row = page.locator('#img-file-list .file-item').first();
  await row.locator('.cv-edit').click();
  await expect(row.locator('.cv-edit')).toHaveAttribute('aria-expanded', 'true');
  await row.locator('.resize-w').fill('100');
  await expect(row.locator('.resize-h')).toHaveValue('50');
  await row.locator('.lock-aspect').uncheck();
  await row.locator('.resize-h').fill('80');
  await expect(row.locator('.resize-w')).toHaveValue('100');
  await expect(row.locator('.image-size-summary')).toHaveText('400×200 → 100×80');
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(row.locator('.badge-success')).toBeVisible();
  const download = await clickAndDownload(page, () => row.locator('.dl-single').click(), 'convert-one-unlocked');
  expect(download.name).toBe('wide-100x80.jpg');
});

test('the HEIC decoder download shows a busy state in the intake', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/tools/vendor/libheif-js-*/libheif-bundle.js', async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto('/tools/heic-to-jpg');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles(fixturePath('heic/plain.heic'));
  const busy = page.locator('#img-dropzone-area [data-dropzone-busy]');
  await expect(busy).toBeVisible();
  await expect(busy).toContainText('Loading HEIC decoder');
  release();
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1);
  await expect(busy).toBeHidden();
});

test('the intake is keyboard reachable and opens the file chooser', async ({ page }) => {
  await page.goto('/tools/converters#image');
  // Listen before anything else: Playwright switches file chooser interception on asynchronously, and on a busy
  // machine an Enter pressed right after waitForEvent could reach the page before it is on.
  const chooser = page.waitForEvent('filechooser');
  const intake = page.locator('#img-dropzone-area .fw-intake');
  await expect(intake).toHaveAttribute('role', 'button');
  await intake.focus();
  await page.keyboard.press('Enter');
  expect((await chooser).isMultiple()).toBe(true);
});

test.describe('decimal point regardless of browser locale', () => {
  test.use({ locale: 'de-DE' });
  test('data and table byte counts use comma grouping', async ({ page }) => {
    await page.goto('/tools/converters#data');
    await page.fill('#dc-in', JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ id: i, name: `Row ${i}` }))));
    await page.selectOption('#dc-to', 'json');
    await expect(page.locator('#dc-info')).toHaveText(/json → json · \d+ lines · \d,\d{3} bytes/);
    await page.goto('/tools/converters#table-convert');
    await page.locator('#tc-drop input[type="file"]').setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n' + '1,2\n'.repeat(400)) });
    await expect(page.locator('#tc-info')).toHaveText('1,604 bytes');
  });
});

test('data files dropped on the input pane are read and keep their name for the download', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.selectOption('#dc-to', 'json');
  const dataTransfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['name: Dropped\ncount: 4\n'], 'settings.yml', { type: 'application/x-yaml' }));
    return dt;
  });
  await page.dispatchEvent('#dc-in-pane', 'dragover', { dataTransfer });
  await page.dispatchEvent('#dc-in-pane', 'drop', { dataTransfer });
  await expect(page.locator('#dc-in')).toHaveValue(/name: Dropped/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Dropped"/);
  await expect(page.locator('#dc-in-label')).toHaveText('Input (yaml)');
  const download = await clickAndDownload(page, () => page.locator('#dc-download').click(), 'convert-one-data');
  expect(download.name).toBe('settings.json');
});

test('tables say when a single-sheet target skipped sheets', async ({ page }) => {
  await page.goto('/tools/converters#table-convert');
  const xlsx = await page.evaluate(async () => {
    const vendorUrl = '/tools/js/converters/vendor/table-formats.js';
    const { XLSX } = await import(vendorUrl);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a'], [1]]), 'First');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['b'], [2]]), 'Second');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['c'], [3]]), 'Third');
    return Array.from(new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' })));
  });
  await page.locator('#tc-drop input[type="file"]').setInputFiles({ name: 'book.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(xlsx) });
  await expect(page.locator('#tc-file-name')).toHaveText('book.xlsx');
  const csv = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert & download' }).click(), 'convert-one-sheets');
  expect(csv.bytes.toString('utf8')).toBe('a\n1\n');
  await expect(page.locator('#tc-note')).toHaveText('CSV holds one sheet, so only the first sheet “First” was converted (2 more sheets were skipped).');
  await page.selectOption('#tc-to', 'xlsx');
  await expect(page.locator('#tc-note')).toBeHidden();
});

test('Markdown and HTML sources can be opened from a file', async ({ page }) => {
  await page.goto('/tools/markdown-to-pdf');
  await expect(page.locator('#doc-open-text')).toHaveAttribute('accept', /\.md/);
  await page.locator('#doc-open-text').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# From a file\n\nHello') });
  await expect(page.locator('#doc-in')).toHaveValue(/# From a file/);
  await page.selectOption('#doc-to', 'html');
  const html = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert & download' }).click(), 'convert-one-md');
  expect(html.name).toBe('notes.html');
  expect(html.bytes.toString('utf8')).toContain('From a file');
});

test('media timecodes round to tenths', async ({ page }) => {
  // Through the real timeline: a 6 s clip whose start handle is pushed to the end (5.99 s).
  await page.goto('/tools/converters#audio');
  const wav = await page.evaluate(() => {
    const rate = 8000, seconds = 6, samples = rate * seconds;
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    const write = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    write(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples * 2, true);
    return Array.from(new Uint8Array(buffer));
  });
  await page.locator('#audio-dropzone-area input[type="file"]').setInputFiles({ name: 'six.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav) });
  await expect(page.locator('#audio-handle-start')).toBeEnabled();
  await page.locator('#audio-handle-start').focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('#audio-timecode')).not.toContainText('.10');
  await expect(page.locator('#audio-timecode')).toContainText('0:06.0 - 0:06.0');
  await expect(page.locator('#audio-run-sum')).toContainText('of 0:06.0 selected → MP3');
});

for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
  test(`preset pages land on the tool at ${viewport.width} px without landing-page clutter`, async ({ page }) => {
    await page.setViewportSize(viewport);
    for (const slug of ['heic-to-jpg', 'mp4-to-mp3', 'csv-to-json', 'xlsx-to-csv', 'docx-to-pdf', 'image-converter', 'video-converter', 'audio-converter']) {
      await page.goto(`/tools/${slug}`);
      const h1 = page.locator('main h1');
      await expect(h1, slug).toHaveCount(1);
      await expect(page.locator('main .cv-tool'), slug).toBeVisible();
      const toolTop = await page.locator('main .cv-tool').evaluate((el) => el.getBoundingClientRect().top);
      expect(toolTop, slug).toBeLessThan(viewport.height * 0.4);
      const main = await page.locator('main').innerText();
      expect(main, slug).not.toMatch(/Open tool|All converters|These are separate URLs|Processed locally|No upload|Private browser tool/);
      await expect(page.locator('main .conversion-intent-facts'), slug).toHaveCount(0);
      expect(await noHorizontalScroll(page), slug).toBe(true);
    }
  });
}

test('overview pages embed the converter with its full accept list', async ({ page }) => {
  await page.goto('/tools/image-converter');
  await expect(page.locator('#img-dropzone-area input[type="file"]')).toHaveAttribute('accept', /\.heic.*\.jxl|\.jxl/);
  await expect(page.locator('#img-format-all')).toHaveValue('image/jpeg');
  await page.goto('/tools/video-converter');
  await expect(page.locator('#video-format')).toHaveValue('mp4');
  await page.goto('/tools/audio-converter');
  await expect(page.locator('#audio-format')).toHaveValue('mp3');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://fernwork.net/tools/audio-converter');
});

// Review fixes (reviews/convert.md).
test('a slow document text file never overwrites later edits and shows progress while it is read', async ({ page }) => {
  await page.addInitScript(() => {
    // Documents are read as bytes (the format is detected from them); delay both read paths.
    for (const method of ['readAsText', 'readAsArrayBuffer'] as const) {
      const original = FileReader.prototype[method] as (...args: unknown[]) => void;
      (FileReader.prototype as unknown as Record<string, unknown>)[method] = function (this: FileReader, ...args: unknown[]) {
        setTimeout(() => original.apply(this, args), 1200);
      };
    }
  });
  await page.goto('/tools/converters#documents');
  await page.selectOption('#doc-to', 'html');
  await page.locator('#doc-open-text').setInputFiles({ name: 'slow.md', mimeType: 'text/markdown', buffer: Buffer.from('# OLD FILE\n\nStale file content') });
  await expect(page.locator('#doc-progress')).toBeVisible();
  await expect(page.locator('#doc-progress-text')).toHaveText('Reading slow.md…');
  await expect(page.getByRole('button', { name: 'Convert & download' })).toBeDisabled();
  await page.fill('#doc-in', '# NEW USER TEXT\n\nKeep this edit');
  await expect(page.locator('#doc-progress')).toBeHidden();
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#doc-preview-box')).toContainText('Keep this edit');
  await page.waitForTimeout(1600);
  await expect(page.locator('#doc-in')).toHaveValue(/NEW USER TEXT/);
  await expect(page.locator('#doc-preview-box')).toContainText('Keep this edit');
  const html = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert & download' }).click(), 'convert-one-doc-race');
  expect(html.name).toBe('document.html');
  expect(html.bytes.toString('utf8')).toContain('Keep this edit');
  expect(html.bytes.toString('utf8')).not.toContain('Stale file content');
});

test('phones keep both the original and the converted thumbnail', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({ name: 'alpha.png', mimeType: 'image/svg+xml', buffer: svgImage(80, 60) });
  await page.getByRole('button', { name: 'Convert all' }).click();
  const row = page.locator('#img-file-list .file-item').first();
  await expect(row.locator('.badge-success')).toBeVisible();
  await expect(row.locator('img[alt="Before conversion"]')).toBeVisible();
  await expect(row.locator('img[alt="After conversion"]')).toBeVisible();
});

test('a long live data conversion shows its progress row', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await expect(page.locator('#dc-out')).not.toHaveValue('');
  await page.selectOption('#dc-from', 'json');
  await page.selectOption('#dc-to', 'yaml');
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as typeof window & { __dataProgress?: string[] }).__dataProgress = seen;
    const box = document.querySelector('#dc-progress')!;
    new MutationObserver(() => {
      if (!box.classList.contains('hidden')) seen.push(document.querySelector('#dc-progress-text')!.textContent || '');
    }).observe(box, { attributes: true, subtree: true, characterData: true, childList: true });
    requestAnimationFrame(function frame() {
      if (!box.classList.contains('hidden')) seen.push('painted');
      if (seen.length < 50) requestAnimationFrame(frame);
    });
    const input = document.querySelector('#dc-in') as HTMLTextAreaElement;
    input.value = JSON.stringify(Array.from({ length: 12000 }, (_, i) => ({ id: i, name: `Customer ${i}`, city: 'Berlin', active: i % 2 === 0, score: i / 7 })));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // 12,000 records are about 1 MB of YAML: the box shows its start, the note says so (start check w13).
  await expect(page.locator('#dc-info')).toContainText('first 256 KB shown', { timeout: 20_000 });
  await expect(page.locator('#dc-out')).toHaveValue(/Customer 0\b/);
  const seen = await page.evaluate(() => (window as typeof window & { __dataProgress?: string[] }).__dataProgress!);
  expect(seen).toEqual(expect.arrayContaining(['Converting JSON to YAML…', 'painted']));
});
