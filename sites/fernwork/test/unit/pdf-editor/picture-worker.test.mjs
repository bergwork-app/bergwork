import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as PDFLib from 'pdf-lib';
import { picturesRemoved, removeTrimmedPictureRemains, removeUnusedPictures } from '../../../../../packages/pdf-editor/src/pdf-editor/model/trimmed-pictures.js';
import { removeRedactedRemainsFromPdf } from '../../../../../packages/pdf-editor/src/pdf-editor/model/redacted-remains.js';

import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

const { PDFDocument, PDFName } = PDFLib;

let worker, sequence = 0;
test.before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest', 'putSessionResource', 'renderSessionImagePreview', 'exportDocumentWithAppliedRedactions'] }); });
test.afterEach(() => worker?.closeSessions());
test.after(() => worker?.close());

// Distinct channels matter: a run of pure blue bytes (00 00 ff) also contains pure red (ff 00 00)
// when read two bytes past the start of the stream. The detector scans the entire decrypted file.
const sentinel = [251, 17, 9];
async function fixture({ matrix = '120 0 0 60 20 50', shared = false, clip = '', rotation = 0, form = false, masked = false, groupClip = '' } = {}) {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([340, 180]);
  const ctx = pdf.context;
  const pixels = Uint8Array.from({ length: 60 * 30 * 3 }, (_, i) =>
    Math.floor(i / 3) % 60 < 30 ? sentinel[i % 3] : i % 3 === 2 ? 255 : 0);
  const alpha = masked && ctx.register(ctx.flateStream(
    Uint8Array.from({ length: 60 * 30 }, (_, i) => i % 60 < 30 ? 73 : i % 60 < 45 ? 128 : 255),
    { Type: 'XObject', Subtype: 'Image', Width: 60, Height: 30, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  const image = ctx.register(ctx.flateStream(pixels, { Type: 'XObject', Subtype: 'Image', Width: 60,
    Height: 30, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, ...(alpha ? { SMask: alpha } : {}) }));
  const resources = ctx.obj({ XObject: { Picture: image }, ExtGState: { Fade: { ca: .75, CA: .5 } } });
  const draw = `q /Fade gs ${clip} ${matrix} cm /Picture Do Q`;
  const group = form && ctx.register(ctx.flateStream(draw, { Type: 'XObject', Subtype: 'Form',
    BBox: [0, 0, 160, 170], Resources: resources }));
  sheet.node.set(PDFName.of('Rotate'), ctx.obj(rotation));
  sheet.node.set(PDFName.of('Resources'), group ? ctx.obj({ XObject: { Group: group } }) : resources);
  const content = group ? `q ${groupClip} /Group Do Q` : draw;
  sheet.node.addContentStream(ctx.register(ctx.flateStream(shared ? `${content}\nq 1 0 0 1 170 0 cm ${content} Q` : content)));
  return pdf.save({ useObjectStreams: false });
}

const pictures = session => worker.inspect(session).objects.filter(object => object.typeName === 'image');
const save = session => worker.api.saveDocument(worker.pdfium, session.documentHandle);
async function edit(session, object, type, change) {
  const commandId = `picture-${++sequence}`;
  return worker.api.applySessionTransaction(worker.pdfium, session, { transactionId: commandId, revision: session.revision,
    payload: { commands: [{ commandId, type, targetId: object.stableId, payload: { pageIndex: 0, ...change } }] } });
}

test('replacing one use fits a transparent image, keeps rotation and opacity and leaves the sibling alone', async () => {
  const session = worker.open(await fixture({ matrix: '0 -120 -60 0 100 150', shared: true }));
  const [first, second] = pictures(session);
  const bytes = new Uint8Array([0, 255, 0, 128]);
  const hash = createHash('sha256').update(bytes).digest('hex');
  await worker.api.putSessionResource(worker.pdfium, session, { hash, bytes, kind: 'rgba8', width: 1, height: 1 });
  await edit(session, first, 'image.replace', { resourceHash: hash, placement: { x: .25, y: 0, w: .5, h: 1 } });
  const [changed, other] = pictures(worker.open(save(session)));
  assert.deepEqual(changed.matrix, { a: 0, b: -60, c: -60, d: 0, e: 100, f: 120 });
  assert.equal(changed.fillOpacity, first.fillOpacity);
  assert.equal(changed.strokeOpacity, first.strokeOpacity);
  assert.equal(changed.image.pixelSize.width, 1);
  assert.deepEqual(other.matrix, second.matrix);
  assert.deepEqual(other.image.pixelSize, second.image.pixelSize);
});

test('B13: replacing a quarter-turned scan keeps the page frame and writes upright pixels on reopen', async () => {
  const session = worker.open(await fixture({ matrix: '0 -60 120 0 20 110', shared: true }));
  const [first, second] = pictures(session);
  const bytes = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
  const hash = createHash('sha256').update(bytes).digest('hex');
  await worker.api.putSessionResource(worker.pdfium, session, { hash, bytes, kind: 'rgba8', width: 2, height: 1 });
  await edit(session, first, 'image.replace', { resourceHash: hash,
    placement: { x: 0, y: 0, w: 1, h: 1, swapAxes: true, flipY: true } });
  const [replacement, other] = pictures(worker.open(save(session)));
  assert.deepEqual(replacement.matrix, { a: 120, b: 0, c: 0, d: 60, e: 20, f: 50 });
  assert.deepEqual(replacement.pageBounds, first.pageBounds);
  assert.deepEqual(other.matrix, second.matrix);
});

test('crop persists as a PDF clip, leaves the pixels whole, can be panned and reset', async () => {
  let session = worker.open(await fixture());
  const crop = { x: .25, y: 0, w: .5, h: 1 };
  await edit(session, pictures(session)[0], 'image.crop', { crop });
  session = worker.open(save(session));
  const [cut] = pictures(session);
  assert.deepEqual(cut.pageBounds, { left: 50, bottom: 50, right: 110, top: 110 });
  assert.equal(cut.clipPathCount, 1);
  assert.equal(cut.image.pixelSize.width, 60);
  assert.equal(cut.fillOpacity, .75);
  await edit(session, cut, 'image.crop', { crop: { ...crop, x: 0 }, pan: { x: .25, y: 0 } });
  session = worker.open(save(session));
  const [shifted] = pictures(session);
  assert.deepEqual(shifted.pageBounds, cut.pageBounds);
  assert.equal(shifted.matrix.e, 50);
  await edit(session, shifted, 'image.crop', { crop: { x: 0, y: 0, w: 1, h: 1 } });
  const [reset] = pictures(worker.open(save(session)));
  assert.equal(reset.clipPathCount, 0);
  assert.deepEqual(reset.pageBounds, { left: 50, bottom: 50, right: 170, top: 110 });
});

test('the drag preview uses only the visible pixels and crop mode reveals the entire source again', async () => {
  const session = worker.open(await fixture({ clip: '80 50 60 60 re W n' }));
  const [cut] = pictures(session);
  const preview = fullPicture => worker.api.renderSessionImagePreview(worker.pdfium, session,
    { stableId: cut.stableId, maxEdge: 100, fullPicture });
  const sample = (image, col) => Array.from(image.pixels.slice((image.width * 14 + col) * 4, (image.width * 14 + col) * 4 + 4));
  const visible = preview(false), whole = preview(true);
  assert.deepEqual(sample(visible, 5), sample(whole, 50));
  assert.ok(sample(whole, 5)[0] > 170);
  assert.ok(sample(visible, 5)[2] > 170);
});

test('a rotated and reflected picture on a rotated page follows its visible frame through resize and rotate', async () => {
  let session = worker.open(await fixture({ matrix: '0 -120 -60 0 100 150', rotation: 90 }));
  await edit(session, pictures(session)[0], 'image.crop', { crop: { x: .25, y: 0, w: .5, h: 1 } });
  session = worker.open(save(session));
  const [cut] = pictures(session);
  assert.deepEqual(cut.pageBounds, { left: 40, bottom: 60, right: 100, top: 120 });
  await edit(session, cut, 'object.transform', { matrix: [-240, 0, 0, 120, 280, 20] });
  const [turned] = pictures(worker.open(save(session)));
  for (const [edge, expected] of Object.entries({ left: 100, bottom: 20, right: 220, top: 140 })) {
    assert.ok(Math.abs(turned.pageBounds[edge] - expected) < 1e-5, edge);
  }
});

test('one use of a Form can be cropped independently and still previews in local coordinates', async () => {
  const session = worker.open(await fixture({ form: true, shared: true }));
  const [first, second] = pictures(session);
  assert.ok(first.nested);
  await edit(session, first, 'image.crop', { crop: { x: .5, y: 0, w: .5, h: 1 } });
  const reopened = worker.open(save(session));
  const [cut, other] = pictures(reopened);
  assert.deepEqual(cut.pageBounds, { left: 80, bottom: 50, right: 140, top: 110 });
  assert.deepEqual(other.pageBounds, second.pageBounds);
  assert.equal(other.clipPathCount, 0);
  const preview = worker.api.renderSessionImagePreview(worker.pdfium, reopened, { stableId: cut.stableId, maxEdge: 100 });
  assert.ok(preview.pixels[2] > 170);
});

test('an arbitrary existing path is never silently replaced by its bounding box', async () => {
  const session = worker.open(await fixture({ clip: '20 50 m 140 50 l 80 110 l h W n' }));
  const [triangle] = pictures(session);
  assert.match(triangle.pictureCropBlocked, /clip/);
  await assert.rejects(edit(session, triangle, 'image.crop', { crop: { x: 0, y: 0, w: .5, h: 1 } }), /clip/);
  assert.deepEqual(pictures(session)[0].pageBounds, triangle.pageBounds);
});

// Keep unreachable objects too: red RGB samples hidden behind an opaque overlay or in a superseded
// image stream are still a disclosure. A plain crop is the positive control for this detector.
function containsRed(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'picture-worker-'));
  try {
    const file = join(dir, 'check.pdf');
    writeFileSync(file, bytes);
    const unpacked = execFileSync('qpdf', ['--decrypt', '--qdf', '--preserve-unreferenced', '--object-streams=disable',
      '--decode-level=all', '--stream-data=uncompress', file, '-']);
    return unpacked.includes(Buffer.from([...sentinel, ...sentinel, ...sentinel]));
  } finally { rmSync(dir, { recursive: true }); }
}
const blueOnly = { x: .5, y: 0, w: .5, h: 1 };
test('Delete cropped areas removes hidden pixels even from unreferenced streams', async () => {
  const session = worker.open(await fixture());
  await edit(session, pictures(session)[0], 'image.crop', { crop: blueOnly });
  assert.ok(containsRed(save(session)));
  await edit(session, pictures(session)[0], 'image.crop', { crop: blueOnly, discard: true });
  const pdf = await PDFDocument.load(save(session));
  await removeTrimmedPictureRemains(PDFLib, pdf, [0]);
  const output = await pdf.save({ useObjectStreams: false });
  const [trimmed] = pictures(worker.open(output));
  assert.deepEqual(trimmed.image.pixelSize, { width: 30, height: 30 });
  assert.deepEqual(trimmed.pageBounds, { left: 80, bottom: 50, right: 140, top: 110 });
  assert.equal(trimmed.fillOpacity, .75);
  assert.equal(trimmed.clipPathCount, 0);
  assert.equal(containsRed(output), false);
});

for (const cropFirst of [true, false]) test(cropFirst ? 'crop then redact' : 'redact then crop', async () => {
  let session = worker.open(await fixture());
  const crop = () => edit(session, pictures(session)[0], 'image.crop', { crop: { ...blueOnly, x: .25, w: .75 } });
  if (cropFirst) await crop();
  assert.ok(containsRed(save(session)));
  await edit(session, { stableId: 'redact-left' }, 'annotation.set', { subtypeName: 'redact',
    bounds: { left: 19, bottom: 49, right: 81, top: 111 }, fillColor: '#000000', strokeColor: '#000000',
    opacity: 1, fillEnabled: true, strokeEnabled: true, borderWidth: 0 });
  const exported = await worker.api.exportDocumentWithAppliedRedactions(worker.pdfium, session.documentHandle);
  assert.equal(exported.appliedRedactions, 1);
  const pdf = await PDFDocument.load(exported.bytes);
  await removeRedactedRemainsFromPdf(PDFLib, pdf, exported.redactionReport.pages);
  const bytes = await pdf.save({ useObjectStreams: false });
  assert.equal(containsRed(bytes), false);
  session = worker.open(bytes);
  if (!cropFirst) await crop();
  await edit(session, pictures(session)[0], 'image.crop', { crop: { x: 0, y: 0, w: 1, h: 1 } });
  assert.equal(containsRed(save(session)), false);
});

test('trim clears stale thumbnails and unused shared lists without damaging a second painted use', async () => {
  for (const painted of [false, true]) {
    const pdf = await PDFDocument.load(await fixture());
    const [page] = pdf.getPages();
    const resources = page.node.Resources();
    const original = resources.lookup(PDFName.of('XObject')).get(PDFName.of('Picture'));
    page.node.set(PDFName.of('Thumb'), original);
    const second = pdf.addPage([340, 180]);
    second.node.set(PDFName.of('Resources'), resources);
    const draw = painted ? 'q 120 0 0 60 20 50 cm /Picture Do Q' : 'q Q';
    second.node.addContentStream(pdf.context.register(pdf.context.flateStream(draw)));
    const session = worker.open(await pdf.save({ useObjectStreams: false }));
    await edit(session, pictures(session)[0], 'image.crop', { crop: blueOnly, discard: true });
    const output = await PDFDocument.load(save(session));
    await removeTrimmedPictureRemains(PDFLib, output, [0]);
    assert.equal(output.getPages()[0].node.has(PDFName.of('Thumb')), false);
    assert.equal(containsRed(await output.save({ useObjectStreams: false })), painted);
  }
});

test('discard retains the visible soft mask at 1:1, independent of placement and opacity', async () => {
  const session = worker.open(await fixture({ matrix: '0 -120 -60 0 100 150', masked: true }));
  await edit(session, pictures(session)[0], 'image.crop', { crop: blueOnly, discard: true });
  const pdf = await PDFDocument.load(save(session));
  await removeTrimmedPictureRemains(PDFLib, pdf, [0]);
  const streams = pdf.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFLib.PDFRawStream && String(object.dict.get(PDFName.of('Subtype'))) === '/Image');
  assert.equal(streams.length, 2);
  for (const stream of streams) {
    assert.equal(String(stream.dict.get(PDFName.of('Width'))), '30');
    assert.equal(String(stream.dict.get(PDFName.of('Height'))), '30');
    const data = PDFLib.decodePDFRawStream(stream).decode();
    if (String(stream.dict.get(PDFName.of('ColorSpace'))) === '/DeviceGray') {
      assert.ok(Math.abs(data[5] - 128) < 2);
      assert.equal(data[25], 255);
      assert.equal(data.includes(73), false);
    } else {
      assert.equal(data[0], 0);
      assert.ok(data[2] >= 253, 'a semi-transparent blue pixel keeps its full colour');
    }
  }
  const [trimmed] = pictures(worker.open(await pdf.save()));
  assert.equal(trimmed.fillOpacity, .75);
  assert.deepEqual(trimmed.pageBounds, { left: 40, bottom: 30, right: 100, top: 90 });
});

test('B11: deletion can leave a picture in the inherited list after the page acquired its own', async () => {
  const pdf = await PDFDocument.load(await fixture({ masked: true }));
  const [page] = pdf.getPages(), resources = PDFName.of('Resources');
  // The leaf has stopped drawing the image. Its new list shadows the old /Pages list.
  page.node.Parent().set(resources, page.node.Resources());
  page.node.set(resources, pdf.context.obj({}));
  page.node.delete(PDFName.of('Contents'));
  const bytes = await pdf.save({ useObjectStreams: false });
  assert.ok(containsRed(bytes));
  const output = await PDFDocument.load(bytes);
  assert.ok(await removeUnusedPictures(PDFLib, output));
  const saved = await output.save({ useObjectStreams: false });
  assert.equal(containsRed(saved), false);
  assert.equal(pictures(worker.open(saved)).length, 0);
});

test('B11: cleanup follows the current picture state, including Undo of a placed picture deletion', () => {
  const commands = [{ type: 'object.insert', payload: { kind: 'image', semanticSourceId: 'placed' } }];
  const placed = { id: 'placed', type: 'image', dataUrl: 'original' };
  assert.equal(picturesRemoved({ annotations: [] }, commands), true);
  assert.equal(picturesRemoved({ annotations: [placed] }, commands), false);
  assert.equal(picturesRemoved({ annotations: [{ ...placed, pictureReplaced: true }] }, commands), true);
  assert.equal(picturesRemoved({ imageEdits: { a: { pictureReplaced: true, dataUrl: '' } } }), true);
  assert.equal(picturesRemoved({ imageEdits: { a: { x: 30, pictureCrop: blueOnly } } }), false);
  assert.equal(picturesRemoved({ objectEdits: { b: { typeName: 'form', deleted: true } } }), true);
});

test('only explicit pixel removal refuses export when a resource user is unreadable', async () => {
  const pdf = await PDFDocument.load(await fixture());
  const second = pdf.addPage([340, 180]);
  second.node.set(PDFName.of('Resources'), pdf.getPages()[0].node.Resources());
  second.node.addContentStream(pdf.context.register(pdf.context.stream('q Q', { Filter: 'Unsupported' })));
  await removeUnusedPictures(PDFLib, pdf);
  assert.ok(containsRed(await pdf.save({ useObjectStreams: false })));
  assert.ok(second.node.Resources().lookup(PDFName.of('XObject')).has(PDFName.of('Picture')));
  await assert.rejects(removeTrimmedPictureRemains(PDFLib, pdf, [0]), /could not verify.*cropped/i);
});

test('Undo of pixel deletion restores the exact placed picture and its editable source', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([340, 180]).drawText('A placed picture', { x: 10, y: 145 });
  const session = worker.open(await doc.save());
  const placed = { stableId: 'pdf-annotation-placed' };
  const bytes = Uint8Array.from({ length: 60 * 30 * 4 }, (_, i) => i % 4 === 3 ? 255 : 61);
  const hash = createHash('sha256').update(bytes).digest('hex');
  await worker.api.putSessionResource(worker.pdfium, session, { hash, bytes, kind: 'rgba8', width: 60, height: 30 });
  await edit(session, placed, 'object.insert', { kind: 'image', resourceHash: hash,
    bounds: { left: 140, bottom: 80, right: 260, top: 140 }, semanticSourceId: 'placed' });
  const crop = { x: .25, y: 0, w: .5, h: 1 };
  await edit(session, placed, 'image.crop', { crop, semanticSourceId: 'placed' });
  const find = () => pictures(session).find(item => item.stableId === placed.stableId);
  assert.deepEqual(find().pictureCrop, crop);
  const checkpoint = await worker.api.executeEngineSessionRequest(worker.pdfium, {
    protocolVersion: 1, requestId: 'before-discard', type: 'checkpoint', sessionId: session.id,
    revision: session.revision, transactionId: null, payload: { keepDetached: true, retainAsResource: true },
  });
  assert.equal(checkpoint.response.ok, true);
  await edit(session, placed, 'image.crop', { crop, semanticSourceId: 'placed', discard: true });
  assert.equal(find().image.pixelSize.width, 30);
  await edit(session, placed, 'document.restore-snapshot',
    { resourceHash: checkpoint.response.result.hash, semanticSourceId: 'placed' });
  assert.deepEqual(find().pictureCrop, crop);
  const preview = worker.api.renderSessionImagePreview(worker.pdfium, session, { ...placed, maxEdge: 100, fullPicture: true });
  assert.equal(preview.width, 60);
  await edit(session, placed, 'image.crop', { crop, semanticSourceId: 'placed', discard: true });
  assert.equal(find().image.pixelSize.width, 30);
});

test('discard detaches one occurrence while a second use on the same page still has its full colour and mask', async () => {
  const session = worker.open(await fixture({ shared: true, masked: true }));
  const [first, second] = pictures(session);
  await edit(session, first, 'image.crop', { crop: blueOnly, discard: true });
  const doc = await PDFDocument.load(save(session));
  await removeTrimmedPictureRemains(PDFLib, doc, [0]);
  const output = await doc.save({ useObjectStreams: false });
  // This is the one case where the original bytes are deliberately still required.
  assert.ok(containsRed(output));
  const reopened = worker.open(output);
  const [cut, other] = pictures(reopened);
  assert.equal(cut.image.pixelSize.width, 30);
  assert.equal(other.image.pixelSize.width, 60);
  assert.deepEqual(other.matrix, second.matrix);
  const preview = worker.api.renderSessionImagePreview(worker.pdfium, reopened, { stableId: other.stableId, maxEdge: 100 });
  assert.ok(preview.pixels[0] > 170);
  assert.ok(preview.pixels[3] > 48 && preview.pixels[3] < 60);
});

test('group clipping and a skewed frame each explain why the picture cannot be fit or cropped', async () => {
  for (const [options, reason] of [[{ form: true, groupClip: '20 50 60 60 re W n' }, /group/],
    [{ matrix: '120 0 15 60 20 50' }, /skewed/]]) {
    const session = worker.open(await fixture(options));
    const [image] = pictures(session);
    assert.match(image.pictureCropBlocked, reason);
    assert.match(image.pictureFrameBlocked, reason);
    await assert.rejects(edit(session, image, 'image.crop', { crop: blueOnly }), reason);
    assert.equal(session.revision, 0);
  }
});

test('a reflected picture at a non-right angle keeps its four visible corners after reopen and pan', async () => {
  const session = worker.open(await fixture({ matrix: '96 72 36 -48 60 80', rotation: 270 }));
  const crop = { x: .25, y: .25, w: .5, h: .5 };
  await edit(session, pictures(session)[0], 'image.crop', { crop });
  const result = worker.open(save(session));
  const [cut] = pictures(result);
  const corners = [[93, 86], [141, 122], [159, 98], [111, 62]];
  const check = ({ pageQuad, pictureCropBlocked }) => {
    assert.equal(pictureCropBlocked, undefined);
    for (const [i, [x, y]] of corners.entries()) {
      assert.ok(Math.hypot(pageQuad[i].x - x, pageQuad[i].y - y) < 1e-4);
    }
  };
  check(cut);
  await edit(result, cut, 'image.crop', { crop: { ...crop, x: 0, y: .5 }, pan: { x: .25, y: -.25 } });
  check(pictures(worker.open(save(result)))[0]);
});
