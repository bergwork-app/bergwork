import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { fixturePath, openPdfTools, resetAppState, selectDrawerTool } from './util';

// Images and HEIC photos as PDF input: appended to a document, placed on a page, opened as a new document, and
// appended while the document's editing session is still opening. The saved PDFs are checked with pdfimages, pdfinfo,
// qpdf and a render, so a wrong rotation or a lost page cannot pass. HEIC fixtures: test/fixtures/heic (800 x 1200 as
// displayed; see generate-heic.py). Other pictures are drawn in the browser, so their pixels are known.

const sheets = (page: Page) => page.locator('.oo-pdf-sheet');
const docTabs = (page: Page) => page.locator('.oo-pdf-doc-tab');
const session = (page: Page) => page.locator('.oo-pdf-viewport');
const openInput = (page: Page) => page.locator('.oo-pdf-shell input[type="file"][accept*=".bwpdf"]').first();
const appendInput = (page: Page) => page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]:not([accept*=".bwpdf"])').first();
const imageInputs = (page: Page) => page.locator('.oo-pdf-shell input[type="file"][accept^="image/"]');
const loadOverlay = (page: Page) => page.locator('.oo-pdf-load-overlay');
const openError = (page: Page) => page.locator('.oo-pdf-open-error');
const toast = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text });
const stillOpening = (page: Page) => page.getByText(/still opening/i);

type Upload = { name: string; mimeType: string; buffer: Buffer };

async function openPdf(page: Page, fixture = 'text-basic.pdf', { waitForSession = true } = {}) {
  await openInput(page).setInputFiles(fixturePath(fixture));
  await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(sheets(page).first()).toBeVisible({ timeout: 30_000 });
  if (waitForSession) await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  return sheets(page).count();
}

function renamedHeic() {
  const path = join(mkdtempSync(join(tmpdir(), 'pdf-image-input-')), 'renamed-photo.jpg');
  copyFileSync(fixturePath('heic/iphone-gainmap.heic'), path);
  return path;
}

// A picture with a red left half and a blue right half, in the browser's own encoder.
async function picture(page: Page, name: string, width: number, height: number, mimeType = 'image/png'): Promise<Upload> {
  const base64 = await page.evaluate(async ({ width, height, mimeType }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#e02020';
    context.fillRect(0, 0, width / 2, height);
    context.fillStyle = '#2020e0';
    context.fillRect(width / 2, 0, width / 2, height);
    return canvas.toDataURL(mimeType, 0.95).split(',')[1];
  }, { width, height, mimeType });
  return { name, mimeType, buffer: Buffer.from(base64, 'base64') };
}

// The JPEG with an EXIF APP1 segment that says how a camera held it.
function withExifOrientation(jpeg: Upload, orientation: number): Upload {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big endian, first IFD at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, orientation >> 8, orientation & 0xff, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), length, payload]);
  return { ...jpeg, buffer: Buffer.concat([jpeg.buffer.subarray(0, 2), app1, jpeg.buffer.subarray(2)]) };
}

async function savePdf(page: Page) {
  const pending = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const download = await pending;
  const path = join(mkdtempSync(join(tmpdir(), 'pdf-image-output-')), download.suggestedFilename());
  await download.saveAs(path);
  execFileSync('qpdf', ['--check', path], { encoding: 'utf8' });
  return path;
}

const pdfimages = (path: string) => execFileSync('pdfimages', ['-list', path], { encoding: 'utf8' })
  .split('\n').slice(2).filter(Boolean).map((line) => {
    const cols = line.trim().split(/\s+/);
    return { page: Number(cols[0]), type: cols[2], width: Number(cols[3]), height: Number(cols[4]), enc: cols[8] };
  });

function pageSizes(path: string) {
  const text = execFileSync('pdfinfo', ['-f', '1', '-l', '999', path], { encoding: 'utf8' });
  return [...text.matchAll(/Page\s+\d+ size:\s+([\d.]+) x ([\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
}

// Renders a page and reads colours at fractions of its size, so a sideways picture fails.
async function pixelsOfPage(page: Page, path: string, pageNumber: number, points: [number, number][]) {
  const prefix = join(mkdtempSync(join(tmpdir(), 'pdf-image-render-')), 'page');
  execFileSync('pdftoppm', ['-r', '30', '-png', '-singlefile', '-f', String(pageNumber), '-l', String(pageNumber), path, prefix]);
  const base64 = readFileSync(`${prefix}.png`).toString('base64');
  return page.evaluate(async ({ base64, points }) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return {
      width: bitmap.width,
      height: bitmap.height,
      pixels: points.map(([x, y]) => [...context.getImageData(Math.floor(x * bitmap.width), Math.floor(y * bitmap.height), 1, 1).data]),
    };
  }, { base64, points });
}

// Red top left, green top right, a grey ramp along the bottom half.
async function expectHeicPicture(page: Page, path: string, pageNumber: number, { transparentCorner = false } = {}) {
  const { width, height, pixels } = await pixelsOfPage(page, path, pageNumber, [[0.2, 0.2], [0.75, 0.2], [0.8, 0.7]]);
  expect(height / width).toBeCloseTo(1.5, 1);
  // alpha.heic is see-through top left, so the white page shows there.
  if (transparentCorner) expect(Math.min(...pixels[0].slice(0, 3)), 'top left shows the page').toBeGreaterThan(240);
  else expect(pixels[0][0], 'top left is red').toBeGreaterThan(pixels[0][1] + 40);
  expect(pixels[1][1], 'top right is green').toBeGreaterThan(pixels[1][0] + 40);
  expect(Math.abs(pixels[2][0] - pixels[2][2]), 'bottom is grey').toBeLessThan(25);
}

// Hands files to the page as a drop or a paste would.
async function fileTransfer(page: Page, uploads: Upload[]) {
  return page.evaluateHandle((files) => {
    const transfer = new DataTransfer();
    for (const file of files) {
      const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], file.name, { type: file.mimeType }));
    }
    return transfer;
  }, uploads.map(({ name, mimeType, buffer }) => ({ name, mimeType, base64: buffer.toString('base64') })));
}

async function dropOn(page: Page, selector: string, uploads: Upload[]) {
  const dataTransfer = await fileTransfer(page, uploads);
  await page.dispatchEvent(selector, 'dragover', { dataTransfer });
  await page.dispatchEvent(selector, 'drop', { dataTransfer });
}

async function paste(page: Page, uploads: Upload[]) {
  const dataTransfer = await fileTransfer(page, uploads);
  await page.evaluate((transfer) => {
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, dataTransfer);
}

async function upload(path: string, name: string, mimeType: string): Promise<Upload> {
  return { name, mimeType, buffer: readFileSync(path) };
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await openPdfTools(page, 'document');
});

test.describe('HEIC photos in a document', () => {
  for (const name of ['iphone-gainmap.heic', '10bit.heic', 'alpha.heic']) {
    test(`${name} is appended, keeps its rotation and saves`, async ({ page }) => {
      test.setTimeout(120_000);
      const before = await openPdf(page);
      await appendInput(page).setInputFiles(fixturePath(`heic/${name}`));
      await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
      const path = await savePdf(page);
      expect(pageSizes(path)).toHaveLength(before + 1);
      const [image] = pdfimages(path).filter((item) => item.page === before + 1);
      expect(image).toMatchObject({ width: 800, height: 1200 });
      await expectHeicPicture(page, path, before + 1, { transparentCorner: name === 'alpha.heic' });
    });
  }

  test('an iPhone photo stays a JPEG, a picture with transparency keeps its mask', async ({ page }) => {
    test.setTimeout(120_000);
    const before = await openPdf(page);
    await appendInput(page).setInputFiles(fixturePath('heic/iphone-gainmap.heic'));
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await appendInput(page).setInputFiles(fixturePath('heic/alpha.heic'));
    await expect(sheets(page)).toHaveCount(before + 2, { timeout: 30_000 });
    const images = pdfimages(await savePdf(page));
    expect(images.filter((item) => item.page === before + 1).map((item) => [item.type, item.enc])).toEqual([['image', 'jpeg']]);
    expect(images.filter((item) => item.page === before + 2).map((item) => item.type).sort()).toEqual(['image', 'smask']);
  });

  test('an iPhone photo renamed to .jpg is still decoded', async ({ page }) => {
    const before = await openPdf(page);
    await appendInput(page).setInputFiles(renamedHeic());
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await expectHeicPicture(page, await savePdf(page), before + 1);
  });

  test('a .heic file with an empty type is decoded', async ({ page }) => {
    const before = await openPdf(page);
    await appendInput(page).setInputFiles({ name: 'photo.heic', mimeType: '', buffer: readFileSync(fixturePath('heic/plain.heic')) });
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
  });

  test('a JPEG named .heic stays a JPEG', async ({ page }) => {
    const before = await openPdf(page);
    const jpeg = await picture(page, 'photo.heic', 300, 200, 'image/jpeg');
    await appendInput(page).setInputFiles({ ...jpeg, mimeType: '' });
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
  });

  test('the decoder loads only with the first HEIC', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => { if (/heic|libheif/.test(request.url())) requests.push(request.url()); });
    const before = await openPdf(page);
    await appendInput(page).setInputFiles(await picture(page, 'plain.png', 300, 200));
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    expect(requests).toEqual([]);
    await appendInput(page).setInputFiles(fixturePath('heic/plain.heic'));
    await expect(sheets(page)).toHaveCount(before + 2, { timeout: 30_000 });
    expect(requests.some((url) => url.includes('libheif-bundle.js'))).toBe(true);
  });

  test('a damaged HEIC reports an error and adds no page', async ({ page }) => {
    const before = await openPdf(page);
    const whole = readFileSync(fixturePath('heic/plain.heic'));
    await appendInput(page).setInputFiles({ name: 'broken.heic', mimeType: 'image/heic', buffer: whole.subarray(0, 300) });
    await expect(page.locator('.toast-error')).toBeVisible({ timeout: 30_000 });
    await expect(sheets(page)).toHaveCount(before);
  });

  test('Insert > Image places a HEIC photo', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdf(page);
    await imageInputs(page).nth(0).setInputFiles(fixturePath('heic/iphone-gainmap.heic'));
    await expect(toast(page, /Click a page to place/)).toBeVisible({ timeout: 30_000 });
    await sheets(page).first().click({ position: { x: 200, y: 200 } });
    await expect.poll(async () => pdfimages(await savePdf(page)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    const images = pdfimages(await savePdf(page));
    expect(images.some((item) => item.width === 800 && item.height === 1200)).toBe(true);
  });

  test('a signature can be a HEIC photo', async ({ page }) => {
    await openPdf(page);
    await imageInputs(page).nth(1).setInputFiles(fixturePath('heic/plain.heic'));
    await expect(toast(page, 'Signature ready.')).toBeVisible({ timeout: 30_000 });
  });

  test('a watermark can be a HEIC photo', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdf(page);
    await selectDrawerTool(page, 'Watermark');
    await page.getByRole('radio', { name: 'Image' }).check({ force: true });
    await page.locator('.oo-pdf-drawer input[type="file"][accept^="image/"], .oo-pdf-shell input[type="file"][accept^="image/"]').last()
      .setInputFiles(fixturePath('heic/plain.heic'));
    await expect(page.getByRole('button', { name: 'Choose image' })).toContainText('plain.heic', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Add watermark' }).click();
    await expect(toast(page, /[Ww]atermark/)).toBeVisible({ timeout: 30_000 });
    const images = pdfimages(await savePdf(page));
    expect(images.some((item) => item.width === 800 && item.height === 1200)).toBe(true);
  });
});

test.describe('Image to PDF', () => {
  test('a JPG through the open dialog becomes a document named after it', async ({ page }) => {
    await openInput(page).setInputFiles(await picture(page, 'photo.jpg', 600, 400, 'image/jpeg'));
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(docTabs(page)).toContainText('photo.pdf');
    await expect(sheets(page)).toHaveCount(1);
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const path = await savePdf(page);
    expect(path).toMatch(/photo[^/]*\.pdf$/);
    expect(pdfimages(path)).toMatchObject([{ width: 600, height: 400, enc: 'jpeg' }]);
  });

  test('several images become one document, a page each, in the chosen order', async ({ page }) => {
    test.setTimeout(120_000);
    const files = [
      await picture(page, 'third-letter.png', 300, 200),
      await picture(page, 'a-first-letter.jpg', 500, 200, 'image/jpeg'),
      await upload(fixturePath('heic/plain.heic'), 'mid.heic', 'image/heic'),
    ];
    await openInput(page).setInputFiles(files);
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(sheets(page)).toHaveCount(3, { timeout: 30_000 });
    await expect(docTabs(page)).toContainText('third-letter.pdf');
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const path = await savePdf(page);
    expect(pdfimages(path).map((image) => [image.page, image.width, image.height])).toEqual([[1, 300, 200], [2, 500, 200], [3, 800, 1200]]);
    await expectHeicPicture(page, path, 3);
  });

  test('images dropped on the empty state become one document', async ({ page }) => {
    await dropOn(page, '.oo-pdf-empty', [
      await picture(page, 'one.png', 300, 200), await picture(page, 'two.png', 200, 300),
    ]);
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(sheets(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(docTabs(page)).toContainText('one.pdf');
  });

  test('a pasted image in the empty state becomes a document', async ({ page }) => {
    await paste(page, [await picture(page, 'image.png', 300, 200)]);
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(sheets(page)).toHaveCount(1);
  });

  test('the host can open an image', async ({ page }) => {
    const { name, mimeType, buffer } = await picture(page, 'from-host.png', 300, 200);
    await page.evaluate(({ name, mimeType, base64 }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const file = new File([bytes], name, { type: mimeType });
      document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file } }));
    }, { name, mimeType, base64: buffer.toString('base64') });
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(docTabs(page)).toContainText('from-host.pdf');
  });

  test('a PDF and images in one selection open as two documents', async ({ page }) => {
    await openInput(page).setInputFiles([
      await upload(fixturePath('text-basic.pdf'), 'text-basic.pdf', 'application/pdf'),
      await picture(page, 'one.png', 300, 200),
      await picture(page, 'two.png', 200, 300),
    ]);
    await expect(docTabs(page)).toHaveCount(2, { timeout: 30_000 });
  });

  test('a turned camera JPEG goes into the page as displayed', async ({ page }) => {
    // Stored 400 x 200 with red on the left; orientation 6 shows it 200 x 400 with red on top.
    const stored = await picture(page, 'camera.jpg', 400, 200, 'image/jpeg');
    await openInput(page).setInputFiles(withExifOrientation(stored, 6));
    await expect(sheets(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const path = await savePdf(page);
    expect(pdfimages(path)).toMatchObject([{ width: 200, height: 400 }]);
    const { width, height, pixels } = await pixelsOfPage(page, path, 1, [[0.5, 0.2], [0.5, 0.8]]);
    expect(height / width).toBeCloseTo(2, 0);
    expect(pixels[0][0], 'top is red').toBeGreaterThan(pixels[0][2] + 80);
    expect(pixels[1][2], 'bottom is blue').toBeGreaterThan(pixels[1][0] + 80);
  });

  test('an unreadable image among several is named, the others open', async ({ page }) => {
    const whole = readFileSync(fixturePath('heic/plain.heic'));
    await openInput(page).setInputFiles([
      await picture(page, 'good.png', 300, 200),
      { name: 'broken.heic', mimeType: 'image/heic', buffer: whole.subarray(0, 300) },
    ]);
    await expect(sheets(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(toast(page, 'broken.heic')).toBeVisible({ timeout: 30_000 });
  });

  test('a file that is neither PDF, image nor project gets a message on every way in', async ({ page }) => {
    const notes: Upload = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') };
    await openInput(page).setInputFiles(notes);
    await expect(openError(page)).toContainText('notes.txt is not a PDF, image or project.');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await dropOn(page, '.oo-pdf-empty', [notes]);
    await expect(openError(page)).toContainText('notes.txt');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await paste(page, [notes]);
    await expect(openError(page)).toContainText('notes.txt');
    await expect(docTabs(page)).toHaveCount(0);
  });

  test('one bad file in a selection does not stop the others', async ({ page }) => {
    await openInput(page).setInputFiles([
      await picture(page, 'good.png', 300, 200),
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    ]);
    await expect(docTabs(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(toast(page, 'notes.txt')).toBeVisible();
  });

  test('a file that cannot be appended gets a message', async ({ page }) => {
    const before = await openPdf(page);
    await appendInput(page).setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(toast(page, 'notes.txt is not a PDF or image.')).toBeVisible({ timeout: 10_000 });
    await expect(sheets(page)).toHaveCount(before);
  });
});

test.describe('Appending while the document opens', () => {
  // The editor fetches the engine as soon as the page is idle, before any document is open. A route set after that
  // catches nothing, so every route here is set first and the page is loaded again.
  async function routeEngine(page: Page, handler: (route: Route) => unknown) {
    // The context sees the requests of the engine's worker; a page route does not.
    await page.context().route('**/tools/vendor/pdf-tools/pdfium.wasm', handler);
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell .oo-pdf-empty'));
  }

  // The session cannot open until the test calls the returned function.
  async function holdSession(page: Page) {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    await routeEngine(page, async (route) => { await released; await route.continue(); });
    return () => release();
  }

  test('an append in the moment the first page appears is not refused', async ({ page }) => {
    await openInput(page).setInputFiles(fixturePath('text-basic.pdf'));
    await expect(page.locator('.oo-pdf-sheet canvas').first()).toBeVisible({ timeout: 30_000 });
    const before = await sheets(page).count();
    await appendInput(page).setInputFiles(await picture(page, 'late.png', 300, 200));
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await expect(stillOpening(page)).toHaveCount(0);
  });

  test('an append waits for the session with progress on screen, and Undo removes it', async ({ page }) => {
    test.setTimeout(120_000);
    const letSessionOpen = await holdSession(page);
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'opening');
    await appendInput(page).setInputFiles(await picture(page, 'late.png', 300, 200));
    await expect(loadOverlay(page)).toBeVisible();
    await expect(loadOverlay(page).locator('progress')).toBeVisible();
    letSessionOpen();
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await expect(stillOpening(page)).toHaveCount(0);
    await expect(loadOverlay(page)).toBeHidden();
    await expect(toast(page, /Appended 1 page/)).toBeVisible();
    const undo = page.getByRole('button', { name: /^Undo/ }).first();
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect(sheets(page)).toHaveCount(before, { timeout: 30_000 });
    expect(pageSizes(await savePdf(page))).toHaveLength(before);
  });

  test('two appends keep their order and undo one by one', async ({ page }) => {
    test.setTimeout(120_000);
    const letSessionOpen = await holdSession(page);
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'opening');
    const first = await picture(page, 'first.png', 300, 200);
    const second = await picture(page, 'second.png', 500, 200);
    await page.evaluate(async ({ files }) => {
      const input = [...document.querySelectorAll<HTMLInputElement>('.oo-pdf-shell input[type="file"]')]
        .find((item) => item.accept.includes('.pdf') && !item.accept.includes('.bwpdf'))!;
      for (const file of files) {
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0))], file.name, { type: 'image/png' }));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, { files: [first, second].map((file) => ({ name: file.name, base64: file.buffer.toString('base64') })) });
    letSessionOpen();
    await expect(sheets(page)).toHaveCount(before + 2, { timeout: 45_000 });
    await expect(stillOpening(page)).toHaveCount(0);
    const path = await savePdf(page);
    const added = pdfimages(path).filter((image) => image.page > before).map((image) => image.width);
    expect(added).toEqual([300, 500]);
    const undo = page.getByRole('button', { name: /^Undo/ }).first();
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect(sheets(page)).toHaveCount(before, { timeout: 30_000 });
  });

  test('several files at once wait too, and one Undo takes them all back', async ({ page }) => {
    test.setTimeout(120_000);
    const letSessionOpen = await holdSession(page);
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'opening');
    await appendInput(page).setInputFiles([await picture(page, 'a.png', 300, 200), await picture(page, 'b.png', 500, 200)]);
    letSessionOpen();
    await expect(sheets(page)).toHaveCount(before + 2, { timeout: 45_000 });
    await expect(stillOpening(page)).toHaveCount(0);
    const undo = page.getByRole('button', { name: /^Undo/ }).first();
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect(sheets(page)).toHaveCount(before, { timeout: 30_000 });
  });

  test('Add pages works while the session opens: file and blank page', async ({ page }) => {
    test.setTimeout(120_000);
    const letSessionOpen = await holdSession(page);
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await selectDrawerTool(page, 'Pages');
    await expect(session(page)).toHaveAttribute('data-pdf-session-status', 'opening');
    const append = page.getByRole('button', { name: 'Append PDF or image' });
    await expect(append).toBeEnabled({ timeout: 1500 });
    await append.click();
    const dialog = page.getByRole('dialog', { name: 'Add pages' });
    await dialog.getByRole('button', { name: /Add blank page|Blank page|Insert blank/i }).first().click();
    letSessionOpen();
    await expect(sheets(page)).toHaveCount(before + 1, { timeout: 30_000 });
    await expect(stillOpening(page)).toHaveCount(0);
  });

  test('a session that never finishes ends in a message, not a hang', async ({ page }) => {
    test.setTimeout(120_000);
    await page.clock.install();
    await routeEngine(page, () => {});
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await appendInput(page).setInputFiles(await picture(page, 'late.png', 300, 200));
    await expect(loadOverlay(page)).toBeVisible();
    // Past the wait's own limit; the engine's request timeout (45 s) fires in the same jump, so either message may win.
    await page.clock.fastForward('03:10');
    await expect(toast(page, /took too long|could not be opened/)).toBeVisible({ timeout: 15_000 });
    await expect(loadOverlay(page)).toBeHidden();
    await expect(sheets(page)).toHaveCount(before);
  });

  test('a session that fails ends the wait', async ({ page }) => {
    test.setTimeout(120_000);
    await routeEngine(page, (route) => route.abort());
    const before = await openPdf(page, 'text-basic.pdf', { waitForSession: false });
    await appendInput(page).setInputFiles(await picture(page, 'late.png', 300, 200));
    await expect(toast(page, 'The PDF editing session could not be opened. Nothing was changed.')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/before exporting/)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(before);
  });
});
