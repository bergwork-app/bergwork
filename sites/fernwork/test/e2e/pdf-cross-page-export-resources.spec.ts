import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream,
  rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';

// A native object moved to another page keeps the ExtGState it was drawn with.
// The exported destination page must declare every graphics state its content
// invokes, and a translucent object must stay translucent in an independent
// renderer. An image that merely looks right in Poppler is not enough: an
// undeclared state followed by an opaque reset renders identically.

const pageSize = { width: 460, height: 330 };
const mover = { x: 72, y: 116, width: 94, height: 61 };
const destinationX = 185;

async function opaqueFixture(dir: string) {
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs', dir,
    'cross-page-image']);
  const metadata = JSON.parse(readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  return metadata.cases['cross-page-image'].references.p0 as string;
}

async function translucentFixture(file: string) {
  const pdf = await PDFDocument.create();
  const source = pdf.addPage([pageSize.width, pageSize.height]);
  const destination = pdf.addPage([pageSize.width, pageSize.height]);
  const png = await pdf.embedPng(readFileSync('test/fixtures/images/img-blue.png'));
  for (const page of [source, destination])
    page.drawRectangle({ x: 0, y: 0, ...pageSize, color: rgb(0.96, 0.95, 0.92) });
  source.drawImage(png, { ...mover, opacity: 0.47 });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

async function graphicsStates(pdfBytes: Buffer, pageIndex: number) {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = pdf.getPage(pageIndex);
  const declared = page.node.Resources()?.lookup(PDFName.of('ExtGState'), PDFDict)?.keys()
    .map(name => name.toString()) || [];
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map(ref =>
    pdf.context.lookup(ref)) : [contents];
  const text = streams.filter((stream): stream is PDFRawStream =>
    stream instanceof PDFRawStream).map(stream =>
    Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n');
  const used = [...text.matchAll(/(\/[A-Za-z0-9]+)\s+gs\b/g)].map(match => match[1]);
  return { used, declared, missing: [...new Set(used.filter(name => !declared.includes(name)))] };
}

// 72 dpi: one PDF point per pixel, so the mover's integer box maps to pixels.
function popplerRaster(file: string, pageNumber: number) {
  const run = spawnSync('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber),
    '-singlefile', '-r', '72', file], { maxBuffer: 16 * 1024 * 1024 });
  expect(run.status, `pdftoppm ${file} page ${pageNumber}`).toBe(0);
  const bytes = run.stdout as Buffer;
  const header = bytes.toString('latin1', 0, 64).match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  expect(header, 'binary PPM header').not.toBeNull();
  return { width: Number(header![1]), height: Number(header![2]),
    pixels: bytes.subarray(header![0].length), stderr: String(run.stderr || '') };
}

// Inset by 2px so sub-point placement rounding at the image edge is ignored.
function moverInterior(raster: ReturnType<typeof popplerRaster>, x: number) {
  const top = pageSize.height - mover.y - mover.height;
  const rows: number[][] = [];
  for (let y = top + 2; y < top + mover.height - 2; y += 1) {
    const row: number[] = [];
    for (let px = x + 2; px < x + mover.width - 2; px += 1) {
      const offset = (y * raster.width + px) * 3;
      row.push(raster.pixels[offset], raster.pixels[offset + 1], raster.pixels[offset + 2]);
    }
    rows.push(row);
  }
  return rows.flat();
}

async function moveAcrossPages(page: Page, fixture: string, chain: boolean) {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport'))
    .toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surfaces = page.locator('.oo-pdf-page-surface');
  await expect(surfaces).toHaveCount(2);
  // The opaque fixture also has a background image. Select the mover by its
  // measured native geometry; never click a guessed first image.
  const images = surfaces.first().locator('.oo-pdf-imagebox');
  const candidates = await images.evaluateAll(nodes => nodes.map((node, index) => {
    const style = getComputedStyle(node);
    return { index, x: parseFloat(style.left), y: parseFloat(style.top),
      w: parseFloat(style.width), h: parseFloat(style.height) };
  }));
  const moverIndex = candidates.find(row => Math.abs(row.x - mover.x) < 2 &&
    Math.abs(row.w - mover.width) < 2 && Math.abs(row.h - mover.height) < 2)?.index;
  expect(moverIndex, `select the 94×61 moving image: ${JSON.stringify(candidates)}`)
    .not.toBeUndefined();
  const moving = images.nth(moverIndex!);
  await moving.click();
  await expect(moving).toHaveAttribute('aria-pressed', 'true');
  const sourceId = await moving.getAttribute('data-source-id');
  const dragTo = async (stage: string, pageIndex: number, x: number, revision: number) => {
    const [sourceBox, destinationBox] = await Promise.all([
      moving.boundingBox(), surfaces.nth(pageIndex).boundingBox(),
    ]);
    expect(sourceBox && destinationBox).toBeTruthy();
    const start = { x: sourceBox!.x + sourceBox!.width / 2,
      y: sourceBox!.y + sourceBox!.height / 2 };
    const end = { x: destinationBox!.x + x + mover.width / 2,
      y: destinationBox!.y + pageSize.height - mover.y - mover.height / 2 };
    const hit = await page.evaluate(point => (document.elementFromPoint(point.x, point.y)
      ?.closest('.oo-pdf-imagebox') as HTMLElement | null)?.dataset.sourceId || '', start);
    expect(hit, `${stage}: pointer must hit the moving image`).toBe(sourceId);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 16 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
      .toBe(revision);
    if (pageIndex === 0) await expect.poll(() => moving.evaluate(node =>
      parseFloat(getComputedStyle(node).left))).toBeCloseTo(x, 1);
  };
  // Same-page regeneration first gives the mover a retained state name that
  // the destination page does not declare.
  if (chain) {
    await dragTo('same page to 92', 0, 92, 1);
    await dragTo('same page to 240', 0, 240, 2);
  }
  await dragTo('cross page', 1, destinationX, chain ? 3 : 1);
  expect(errors).toEqual([]);
}

for (const kind of ['opaque', 'opaque-chain', 'translucent', 'translucent-chain'] as const) {
  test(`${kind} native image cross-page move exports declared graphics states`,
    async ({ page }, info) => {
      test.setTimeout(120_000);
      const dir = info.outputPath('fixture');
      mkdirSync(dir, { recursive: true });
      const translucent = kind.startsWith('translucent');
      const fixture = translucent
        ? await translucentFixture(path.join(dir, 'translucent-image.pdf'))
        : await opaqueFixture(dir);
      await moveAcrossPages(page, fixture, kind.endsWith('-chain'));
      const exported = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
        `cross-page-resources-${kind}`);
      const saved = info.outputPath(`${kind}-exported.pdf`);
      writeFileSync(saved, exported.bytes);

      for (const pageIndex of [0, 1]) {
        const states = await graphicsStates(exported.bytes, pageIndex);
        expect(states.missing, `page ${pageIndex + 1} ExtGState: ${JSON.stringify(states)}`)
          .toEqual([]);
      }
      const destination = popplerRaster(saved, 2);
      expect(destination.stderr).not.toMatch(/ExtGState|unknown/i);

      if (translucent) {
        // The source render of the untouched fixture is the reference: same
        // background, same image, same opacity, only a different x offset.
        const reference = moverInterior(popplerRaster(fixture, 1), mover.x);
        const actual = moverInterior(destination, destinationX);
        const maxDelta = actual.reduce((max, value, index) =>
          Math.max(max, Math.abs(value - reference[index])), 0);
        expect(maxDelta, 'moved translucent image matches its source render').toBeLessThanOrEqual(3);
        // Guard the reference itself: the blue image at 47% over the light
        // background keeps much of the background's red, whereas the opaque
        // image has almost none, so an opacity loss cannot match it.
        const referenceMeanRed = reference.filter((_, index) => index % 3 === 0)
          .reduce((sum, value) => sum + value, 0) / (reference.length / 3);
        expect(referenceMeanRed, 'reference is blended with the background').toBeGreaterThan(90);
      }
    });
}
