import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import * as PDFLib from 'pdf-lib';
import {
  PAGE_STAMP_KINDS,
  PAGE_STAMP_STREAM_KEY,
  PageStampError,
  pageStampFrame,
  pageStampMatrix,
  pageStampTextEncodable,
  stampPdfPages,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/page-stamps.js';

const { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } = PDFLib;

// Three pages whose Resources, CropBox and Rotate are inherited from the page
// tree, and whose Resources dictionary is one shared indirect object.
async function inheritedFixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    const page = pdf.addPage([400, 600]);
    page.drawText(`Body ${index + 1}`, { x: 50, y: 500, size: 14, font });
  }
  const pages = pdf.getPages();
  const shared = pdf.context.register(pages[0].node.Resources());
  for (const page of pages) {
    page.node.delete(PDFName.of('Resources'));
    page.node.delete(PDFName.of('MediaBox'));
  }
  const tree = pdf.catalog.Pages();
  tree.set(PDFName.of('Resources'), shared);
  tree.set(PDFName.of('MediaBox'), pdf.context.obj([0, 0, 400, 600]));
  tree.set(PDFName.of('CropBox'), pdf.context.obj([20, 30, 380, 580]));
  tree.set(PDFName.of('Rotate'), PDFNumber.of(90));
  return { bytes: await pdf.save({ useObjectStreams: false }), sharedRef: shared };
}

function streamText(pdf, ref) {
  const stream = pdf.context.lookup(ref);
  const filter = stream.dict.get(PDFName.of('Filter'));
  return Buffer.from(filter ? inflateSync(stream.contents) : stream.contents).toString('latin1');
}

function contentRefs(pdf, page) {
  const contents = pdf.context.lookup(page.node.get(PDFName.of('Contents')));
  return contents instanceof PDFArray ? contents.asArray() : [page.node.get(PDFName.of('Contents'))];
}

test('a watermark wraps inherited, shared page content without changing it', async () => {
  const { bytes, sharedRef } = await inheritedFixture();
  const before = await PDFDocument.load(bytes);
  const originalStreams = before.getPages().map(page => contentRefs(before, page).map(ref => streamText(before, ref)));

  const result = await stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'ENTWURF Übung', opacity: 0.25 });
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.pages.map(page => page.rotation), [90, 90, 90]);
  const after = await PDFDocument.load(result.bytes);
  for (const [index, page] of after.getPages().entries()) {
    const refs = contentRefs(after, page);
    assert.equal(refs.length, originalStreams[index].length + 2);
    assert.equal(streamText(after, refs[0]).trim(), 'q');
    assert.deepEqual(refs.slice(1, -1).map(ref => streamText(after, ref)), originalStreams[index]);
    const stamp = streamText(after, refs.at(-1));
    // The CropBox is 360 x 550 and turned a quarter: user space x grows
    // upwards on screen, so the stamp maps display coordinates with this CTM.
    assert.match(stamp, /^\s*Q\s+q\s+\/Artifact <<\/Type \/Pagination \/Subtype \/Watermark>> BDC/u);
    assert.match(stamp, /0 1 -1 0 380 30 cm/u);
    assert.match(stamp, /\/FwWatermarkGS1 gs/u);
    assert.match(stamp, /\/FwWatermarkF1 [\d.]+ Tf/u);
    for (const ref of [refs[0], refs.at(-1)]) {
      assert.equal(after.context.lookup(ref).dict.get(PDFName.of(PAGE_STAMP_STREAM_KEY)).decodeText(), 'Watermark');
    }
    const resources = page.node.Resources();
    assert.ok(after.context.lookup(resources.get(PDFName.of('Font'))).has(PDFName.of('FwWatermarkF1')));
    const gs = after.context.lookup(after.context.lookup(resources.get(PDFName.of('ExtGState'))).get(PDFName.of('FwWatermarkGS1')));
    assert.equal(gs.get(PDFName.of('ca')).asNumber(), 0.25);
  }
  // The shared inherited resource dictionary itself is left untouched.
  const shared = after.context.lookup(sharedRef);
  assert.ok(shared instanceof PDFDict);
  const sharedFonts = after.context.lookup(shared.get(PDFName.of('Font')));
  assert.equal(sharedFonts.has(PDFName.of('FwWatermarkF1')), false);
});

test('display frames follow CropBox and every quarter turn', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 600]);
  page.setCropBox(20, 30, 360, 550);
  for (const [rotation, matrix, size] of [
    [0, [1, 0, 0, 1, 20, 30], [360, 550]],
    [90, [0, 1, -1, 0, 380, 30], [550, 360]],
    [180, [-1, 0, 0, -1, 380, 580], [360, 550]],
    [270, [0, -1, 1, 0, 20, 580], [550, 360]],
  ]) {
    page.setRotation(PDFLib.degrees(rotation));
    const frame = pageStampFrame(PDFLib, page.node);
    assert.deepEqual([frame.width, frame.height], size);
    assert.deepEqual(pageStampMatrix(frame), matrix);
    // The display origin maps onto the visible corner that is bottom-left on screen.
    const [a, b, c, d, e, f] = matrix;
    const topRight = [a * size[0] + c * size[1] + e, b * size[0] + d * size[1] + f];
    assert.ok(topRight[0] >= 20 - 1e-9 && topRight[0] <= 380 + 1e-9);
    assert.ok(topRight[1] >= 30 - 1e-9 && topRight[1] <= 580 + 1e-9);
  }
});

test('a turned, sized watermark is centred and its turned outline fits the page (W1)', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const bytes = await pdf.save({ useObjectStreams: false });
  const font = await (await PDFDocument.create()).embedFont(PDFLib.StandardFonts.HelveticaBold);
  for (const [angle, scale] of [[45, 1], [45, 0.5], [-45, 0.8], [90, 1]]) {
    const result = await stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'VERTRAULICH', angle, scale });
    const out = await PDFDocument.load(result.bytes);
    const stamp = streamText(out, contentRefs(out, out.getPage(0)).at(-1));
    const turn = /q (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) cm BT \/FwWatermarkF1 (\S+) Tf [\d. ]+ rg (\S+) (\S+) Td/u.exec(stamp);
    assert.ok(turn, `angle ${angle}: ${stamp}`);
    const [cos, sin, minusSin, cos2, cx, cy, size, x, y] = turn.slice(1).map(Number);
    const radians = angle * Math.PI / 180;
    assert.ok(Math.abs(cos - Math.cos(radians)) < 1e-3 && Math.abs(sin - Math.sin(radians)) < 1e-3);
    assert.ok(Math.abs(minusSin + sin) < 1e-9 && cos2 === cos);
    assert.deepEqual([cx, cy], [200, 300]);
    const width = font.widthOfTextAtSize('VERTRAULICH', size);
    const height = font.heightAtSize(size, { descender: false });
    // Centred on the turn's origin.
    assert.ok(Math.abs(x + width / 2) < 0.01 && Math.abs(y + height / 2) < 0.01);
    const outline = [Math.abs(width * cos) + Math.abs(height * sin), Math.abs(width * sin) + Math.abs(height * cos)];
    assert.ok(outline[0] <= 320 + 0.01 && outline[1] <= 480 + 0.01, `angle ${angle}: ${outline}`);
    // Scale 1 fills one side of the 80 % box; smaller scales shrink it in proportion.
    const fill = Math.max(outline[0] / 320, outline[1] / 480);
    assert.ok(Math.abs(fill - scale) < 0.01, `angle ${angle} scale ${scale}: ${fill}`);
  }
  // Without angle and scale the stamp keeps the upright, auto-sized form.
  const upright = await stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'VERTRAULICH' });
  const out = await PDFDocument.load(upright.bytes);
  assert.match(streamText(out, contentRefs(out, out.getPage(0)).at(-1)), /1 0 0 1 0 0 cm\nBT \/FwWatermarkF1 [\d.]+ Tf/u);
});

test('reapplied page numbers replace the earlier numbers and their resources', async () => {
  const { bytes } = await inheritedFixture();
  const first = await stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.pageNumber, replace: true, pageText: index => `${index + 1}` });
  const watermarked = await stampPdfPages(PDFLib, first.bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'DRAFT' });
  const second = await stampPdfPages(PDFLib, watermarked.bytes, { kind: PAGE_STAMP_KINDS.pageNumber, replace: true, pageText: (index, count) => `${index + 1} / ${count}` });
  const pdf = await PDFDocument.load(second.bytes);
  for (const [index, page] of pdf.getPages().entries()) {
    const kinds = contentRefs(pdf, page).map(ref => pdf.context.lookup(ref).dict.get(PDFName.of(PAGE_STAMP_STREAM_KEY))?.decodeText() || 'original');
    // Page numbers were removed from inside the watermark wrapper and
    // re-added outside it: q/Q stay balanced.
    assert.deepEqual(kinds, ['PageNumber', 'Watermark', 'original', 'Watermark', 'PageNumber']);
    const numbers = contentRefs(pdf, page).map(ref => streamText(pdf, ref)).filter(text => /Footer/u.test(text));
    assert.equal(numbers.length, 1);
    const encoded = Buffer.from(`${index + 1} / 3`, 'latin1').toString('hex').toUpperCase();
    assert.match(numbers[0], new RegExp(`<${encoded}> Tj`, 'u'));
    const fonts = pdf.context.lookup(page.node.Resources().get(PDFName.of('Font')));
    assert.deepEqual(fonts.keys().map(key => key.decodeText()).filter(name => name.startsWith('FwPageNumber')), ['FwPageNumberF1']);
  }
});

test('a stamp that cannot be drawn on every page changes nothing and names the pages', async () => {
  const { bytes } = await inheritedFixture();
  await assert.rejects(
    stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'Черновик' }),
    error => error instanceof PageStampError && error.pageIndexes.join(',') === '0,1,2' && /Nothing was changed/u.test(error.message),
  );
  assert.equal(await pageStampTextEncodable(PDFLib, 'Entwurf – nur für den Dienstgebrauch'), true);
  assert.equal(await pageStampTextEncodable(PDFLib, 'Черновик'), false);
});

// pdfjs/filled-background.pdf: pages 1 and 3 point /Parent at the catalog.
// PDFium and PDF.js still find the pages through the tree's /Kids; pdf-lib's
// getInheritableAttribute threw "e.ascend is not a function".
test('a page whose /Parent is the catalog still takes a watermark and page numbers', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    pdf.addPage([600, 800]).drawText(`Body ${index + 1}`, { x: 50, y: 500, size: 14, font });
  }
  const catalogRef = pdf.context.trailerInfo.Root;
  const pages = pdf.getPages();
  pages[0].node.set(PDFName.of('Parent'), catalogRef);
  pages[2].node.set(PDFName.of('Parent'), catalogRef);
  const bytes = await pdf.save({ useObjectStreams: false });

  const result = await stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'DRAFT' });
  assert.equal(result.pageCount, 3);
  const numbered = await stampPdfPages(PDFLib, result.bytes, {
    kind: PAGE_STAMP_KINDS.pageNumber, replace: true, pageText: index => `${index + 1}`,
  });
  assert.equal(numbered.pageCount, 3);
  const after = await PDFDocument.load(numbered.bytes);
  for (const page of after.getPages()) {
    const fonts = after.context.lookup(page.node.get(PDFName.of('Resources'))).lookup(PDFName.of('Font'), PDFDict);
    assert.ok(fonts.keys().some(name => name.decodeText().startsWith('FwPageNumber')));
    assert.ok(fonts.keys().some(name => name.decodeText().startsWith('FwWatermark')));
  }
});

// pdfjs/issue15590.pdf: the catalog's /Pages is a JavaScript action, and a
// circular tree (pdfium/bug_544880.pdf) made pdf-lib recurse until the stack
// overflowed. Both are a typed, calm refusal.
test('a damaged page tree is refused with a typed reason', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  const action = pdf.context.register(pdf.context.obj({ S: 'JavaScript', JS: PDFLib.PDFString.of('1') }));
  pdf.catalog.set(PDFName.of('Pages'), action);
  const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false });
  await assert.rejects(
    stampPdfPages(PDFLib, bytes, { kind: PAGE_STAMP_KINDS.watermark, text: 'DRAFT' }),
    error => error instanceof PageStampError && error.code === 'page-stamp-unreadable' && /page tree/u.test(error.message),
  );

  const loop = await PDFDocument.create();
  loop.addPage([200, 200]);
  const tree = loop.catalog.get(PDFName.of('Pages'));
  loop.catalog.Pages().set(PDFName.of('Kids'), loop.context.obj([tree]));
  const loopBytes = await loop.save({ useObjectStreams: false, addDefaultPage: false });
  await assert.rejects(
    stampPdfPages(PDFLib, loopBytes, { kind: PAGE_STAMP_KINDS.pageNumber }),
    error => error instanceof PageStampError && error.code === 'page-stamp-unreadable',
  );
});
