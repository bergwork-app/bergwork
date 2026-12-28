import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, StandardFonts, degrees, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, switchTab, uploadPdf, closeToolsDrawer, externalPdf, missingExternalPdf } from './util';

// Watermarks and page numbers are appended as new content streams. They must
// work on transparent, rotated and cropped pages without regenerating (and
// thereby risking) the existing page content, and a refused operation must
// stay visible in its panel.

const ARXIV = externalPdf('FERNWORK_ARXIV_PDF', 'external-arxiv-1706.03762v7.pdf');

type PageGeometry = { rotation: number; crop?: [number, number, number, number] };
const PAGE_KINDS: PageGeometry[] = [
  { rotation: 0 },
  { rotation: 90, crop: [30, 40, 530, 740] },
  { rotation: 270 },
  { rotation: 180, crop: [20, 20, 575, 822] },
  { rotation: 0, crop: [100, 150, 495, 692] },
  { rotation: 0 },
];
// Enough pages that most are not yet inspected when the stamp runs: the old
// path then had no object to isolate the transparency probe with and refused
// the whole document, exactly as on the 15-page arXiv paper.
const GEOMETRY: PageGeometry[] = Array.from({ length: 24 }, (_, index) => PAGE_KINDS[index % PAGE_KINDS.length]);

async function writeTransparentFixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, geometry] of GEOMETRY.entries()) {
    const page = pdf.addPage([595, 842]);
    // Semi-transparent fills (ExtGState /ca) and a page transparency group make
    // every page "transparent" for the content-regeneration fidelity gate.
    page.drawRectangle({ x: 120, y: 420, width: 320, height: 160, color: rgb(0.1, 0.4, 0.8), opacity: 0.5 });
    page.drawRectangle({ x: 200, y: 360, width: 200, height: 260, color: rgb(0.9, 0.2, 0.1), opacity: 0.35 });
    page.drawText(`Transparent sample page ${index + 1}`, { x: 130, y: 640, size: 16, font });
    page.drawText('Body line that must stay untouched.', { x: 130, y: 300, size: 12, font });
    page.node.set(PDFName.of('Group'), pdf.context.obj({ Type: 'Group', S: 'Transparency', CS: 'DeviceRGB' }));
    if (geometry.crop) {
      const [left, bottom, right, top] = geometry.crop;
      page.setCropBox(left, bottom, right - left, top - bottom);
    }
    page.setRotation(degrees(geometry.rotation));
  }
  writeFileSync(path, await pdf.save());
}

function decodedStream(stream: PDFStream) {
  const raw = (stream as PDFRawStream).contents;
  const filter = stream.dict.get(PDFName.of('Filter'));
  return Buffer.from(filter && String(filter) === '/FlateDecode' ? inflateSync(raw) : raw);
}

async function pageContentStreams(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().map(page => {
    const contents = page.node.get(PDFName.of('Contents'));
    const resolved = pdf.context.lookup(contents);
    const refs = resolved instanceof PDFArray ? resolved.asArray() : [contents];
    return refs.map(ref => decodedStream(pdf.context.lookup(ref as PDFRef) as PDFStream));
  });
}

type Word = { text: string; xMin: number; yMin: number; xMax: number; yMax: number };
// Word boxes in displayed page space: the visible CropBox after /Rotate.
// Poppler reports the unrotated page size, so swap it for quarter turns.
function pageWords(path: string, pageNumber: number) {
  const html = execFileSync('pdftotext', ['-bbox', '-cropbox', '-f', String(pageNumber), '-l', String(pageNumber), path, '-'], { encoding: 'utf8' });
  const size = /<page width="([\d.]+)" height="([\d.]+)"/u.exec(html);
  const words: Word[] = [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/gu)]
    .map(match => ({ text: match[5], xMin: Number(match[1]), yMin: Number(match[2]), xMax: Number(match[3]), yMax: Number(match[4]) }));
  const quarterTurn = GEOMETRY[pageNumber - 1]?.rotation % 180 === 90;
  const [width, height] = [Number(size?.[1]), Number(size?.[2])];
  return { width: quarterTurn ? height : width, height: quarterTurn ? width : height, words };
}

function renderGray(path: string, pageNumber: number, dpi: number) {
  const out = `${path}.p${pageNumber}.pgm`;
  execFileSync('mutool', ['draw', '-q', '-r', String(dpi), '-c', 'gray', '-o', out, path, String(pageNumber)], { stdio: 'ignore' });
  const bytes = readFileSync(out);
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(bytes.subarray(0, 40).toString('latin1'));
  if (!header) throw new Error('Unexpected mutool raster header.');
  return { width: Number(header[1]), height: Number(header[2]), pixels: bytes.subarray(header[0].length) };
}

async function openFixture(page: Page, path: string, panel: string) {
  await openPdfTools(page, panel);
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await switchTab(page, panel);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function exportBytes(page: Page, name: string) {
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}

test.describe('Page stamps', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
  });

  test('watermark is appended on transparent, rotated and cropped pages without touching their content', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    const source = testInfo.outputPath('transparent-stamp-source.pdf');
    await writeTransparentFixture(source);
    const sourceBytes = readFileSync(source);
    await openFixture(page, source, 'watermark');
    const before = await revision(page);
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('ENTWURF');
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(before + 1);
    await expect(page.locator('.oo-pdf-operation-notice')).toContainText('Applied to 24 of 24 pages', { timeout: 30_000 });

    const output = await exportBytes(page, 'stamp-watermark');
    const originalStreams = await pageContentStreams(sourceBytes);
    const stampedStreams = await pageContentStreams(output.bytes);
    for (const [index, streams] of stampedStreams.entries()) {
      // [q, ...original streams byte-identical..., Q + stamp]
      expect(streams).toHaveLength(originalStreams[index].length + 2);
      expect(streams[0].toString('latin1').trim()).toBe('q');
      expect(streams.slice(1, -1).map(item => item.toString('hex'))).toEqual(originalStreams[index].map(item => item.toString('hex')));
      expect(streams.at(-1)!.toString('latin1')).toMatch(/^\s*Q\s/u);
    }

    for (let pageNumber = 1; pageNumber <= GEOMETRY.length; pageNumber += 1) {
      const { width, height, words } = pageWords(output.path, pageNumber);
      const stamp = words.filter(word => word.text === 'ENTWURF');
      expect(stamp, `page ${pageNumber}`).toHaveLength(1);
      const [word] = stamp;
      // Upright and centred on the page as displayed (after /Rotate and CropBox).
      expect(word.xMax - word.xMin).toBeGreaterThan(word.yMax - word.yMin);
      expect(Math.abs((word.xMin + word.xMax) / 2 - width / 2)).toBeLessThan(width * 0.03);
      expect(Math.abs((word.yMin + word.yMax) / 2 - height / 2)).toBeLessThan(height * 0.05);
      expect(words.map(item => item.text).join(' ')).toContain('Body line that must stay untouched.');

      // Pixels change only where the stamp is drawn.
      const dpi = 36;
      const scale = dpi / 72;
      const original = renderGray(source, pageNumber, dpi);
      const stamped = renderGray(output.path, pageNumber, dpi);
      expect([stamped.width, stamped.height]).toEqual([original.width, original.height]);
      let changedInside = 0;
      let changedOutside = 0;
      for (let y = 0; y < original.height; y += 1) {
        for (let x = 0; x < original.width; x += 1) {
          const offset = y * original.width + x;
          if (Math.abs(original.pixels[offset] - stamped.pixels[offset]) <= 2) continue;
          const inside = x >= word.xMin * scale - 3 && x <= word.xMax * scale + 3 &&
            y >= word.yMin * scale - 3 && y <= word.yMax * scale + 3;
          if (inside) changedInside += 1;
          else changedOutside += 1;
        }
      }
      expect(changedInside, `page ${pageNumber} stamp pixels`).toBeGreaterThan(20);
      expect(changedOutside, `page ${pageNumber} pixels outside the stamp`).toBe(0);
    }

    await closeToolsDrawer(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(page)).toBe(before + 2);
    const undone = await exportBytes(page, 'stamp-watermark-undone');
    expect(execFileSync('pdftotext', [undone.path, '-'], { encoding: 'utf8' })).not.toContain('ENTWURF');
    expect((await pageContentStreams(undone.bytes)).map(streams => streams.map(item => item.toString('hex'))))
      .toEqual(originalStreams.map(streams => streams.map(item => item.toString('hex'))));
  });

  test('page numbers follow the displayed page orientation and replace earlier numbers', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('transparent-numbers-source.pdf');
    await writeTransparentFixture(source);
    await openFixture(page, source, 'pageNumbers');
    const before = await revision(page);
    await page.getByRole('button', { name: 'Add page numbers', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(before + 1);
    await expect(page.locator('.oo-pdf-operation-notice')).toContainText('Applied to 24 of 24 pages', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Add page numbers', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(before + 2);
    await expect(page.locator('.oo-pdf-operation-notice')).toContainText('Applied to 24 of 24 pages');
    const output = await exportBytes(page, 'stamp-page-numbers');
    for (let pageNumber = 1; pageNumber <= GEOMETRY.length; pageNumber += 1) {
      const { width, height, words } = pageWords(output.path, pageNumber);
      // The fixture body names its page number too; the stamp is the footer.
      const numbers = words.filter(word => word.text === String(pageNumber) && word.yMin > height * 0.85);
      expect(numbers, `page ${pageNumber}`).toHaveLength(1);
      const [number] = numbers;
      expect(Math.abs((number.xMin + number.xMax) / 2 - width / 2)).toBeLessThan(6);
      expect(number.yMax).toBeGreaterThan(height - 30);
      expect(number.yMin).toBeLessThan(height);
    }
  });

  test('a rejected stamp stays visible in its panel with the reason', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      (window as any).__rejectStamp = false;
      Worker.prototype.postMessage = function(message: any, transfer: any = []) {
        const commands = message?.type === 'applyTransaction' ? message.payload?.commands : null;
        if ((window as any).__rejectStamp && Array.isArray(commands) && commands[0]?.type === 'document.restore-snapshot') {
          (window as any).__rejectStamp = false;
          const rejected = structuredClone(message);
          rejected.payload.commands[0].payload.resourceHash = '0'.repeat(64);
          post.call(this, rejected);
          return;
        }
        post.call(this, message, transfer);
      };
    });
    const source = testInfo.outputPath('transparent-reject-source.pdf');
    await writeTransparentFixture(source);
    await openFixture(page, source, 'watermark');
    const before = await revision(page);
    await page.evaluate(() => { (window as any).__rejectStamp = true; });
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('REJECTED');
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    const notice = page.locator('.oo-pdf-operation-notice[role="alert"]');
    await expect(notice).toContainText('Add watermark failed', { timeout: 90_000 });
    await expect(notice).toContainText('not changed');
    // Still there long after a transient toast would have gone.
    await page.waitForTimeout(6_000);
    await expect(notice).toBeVisible();
    expect(await revision(page)).toBe(before);
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);
    const output = await exportBytes(page, 'stamp-rejected');
    expect(execFileSync('pdftotext', [output.path, '-'], { encoding: 'utf8' })).not.toContain('REJECTED');
  });

  test('watermark covers every page of the arXiv paper', async ({ page }) => {
    test.skip(!existsSync(ARXIV), missingExternalPdf(ARXIV));
    test.setTimeout(240_000);
    await openFixture(page, ARXIV, 'watermark');
    const before = await revision(page);
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('ENTWURF');
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 180_000 }).toBe(before + 1);
    await expect(page.locator('.oo-pdf-operation-notice')).toContainText('Applied to 15 of 15 pages', { timeout: 30_000 });
    const output = await exportBytes(page, 'stamp-arxiv');
    const pages = Number(/Pages:\s+(\d+)/u.exec(execFileSync('pdfinfo', [output.path], { encoding: 'utf8' }))?.[1]);
    expect(pages).toBe(15);
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const text = execFileSync('pdftotext', ['-f', String(pageNumber), '-l', String(pageNumber), output.path, '-'], { encoding: 'utf8' });
      expect(text, `page ${pageNumber}`).toContain('ENTWURF');
    }
    const originalStreams = await pageContentStreams(readFileSync(ARXIV));
    const stampedStreams = await pageContentStreams(output.bytes);
    for (const [index, streams] of stampedStreams.entries()) {
      expect(streams.slice(1, -1).map(item => item.toString('hex'))).toEqual(originalStreams[index].map(item => item.toString('hex')));
    }
  });
});
