import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { PDFDict, PDFDocument, PDFName, decodePDFRawStream, degrees } from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { pdfNumber, toPdfSyntax } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/pdf-syntax.js';

const exponent = /[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?\d+/;
// A reimported PDFium appearance delegates its drawing and resources to a Form.
function drawing(annotation) {
  const ap = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
  const child = ap.dict.lookup(PDFName.of('Resources'))?.lookup(PDFName.of('XObject'))?.lookup(PDFName.of('EPDFWRAP'));
  const form = child || ap;
  const program = Buffer.from(decodePDFRawStream(form).decode()).toString('ascii');
  assert.match(program, /\bcm\b/u);
  assert.doesNotMatch(program, exponent);
  return form;
}

test('PDF numbers in dictionaries and matrices have no exponent, even outside the range of toFixed', () => {
  for (const value of [0, -0, -4.37e-8, 1.25e-9, 1.25e21, -1.02e24]) {
    assert.doesNotMatch(toPdfSyntax({ Matrix: [1, value, -value, 1, 0, 0] }), exponent);
    assert.ok(Math.abs(Number(pdfNumber(value)) - value) < 1e-10);
  }
  assert.throws(() => pdfNumber(Infinity), TypeError);
});

test('a saved arrow prints with a tip in all eight directions, with the original opacity', async t => {
  const worker = await nativeAnnotationWorker(t);
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const poppler = spawnSync('pdftoppm', ['-v']).status === 0;
  if (!poppler) t.diagnostic('pdftoppm not installed, checking the saved streams only');
  for (const rotation of [0, 90, 180, 270]) {
    const sheet = await PDFDocument.create();
    for (const _ of directions) sheet.addPage([400, 400]).setRotation(degrees(rotation));
    const session = worker.open(await sheet.save());
    for (const [index, [dx, dy]] of directions.entries()) {
      await t.test(`page ${rotation}°, direction ${dx} ${dy}`, async () => {
        const x = 200 + dx * 130, y = 200 + dy * 130;
        await worker.apply(session, [{ targetId: `arrow-${index}`, payload: {
          pageIndex: index, subtypeName: 'line', line: [200, 200, x, y], lineEndings: [0, 5],
          bounds: { left: Math.min(x, 200) - 12, right: Math.max(x, 200) + 12,
            bottom: Math.min(y, 200) - 12, top: Math.max(y, 200) + 12 },
          borderWidth: 2, color: '#0000ff', opacity: rotation === 0 ? 1 : 0.5,
        } }]);
        const bytes = worker.save(session);
        const reopened = await PDFDocument.load(bytes);
        const annotation = reopened.getPage(index).node.Annots().lookup(0, PDFDict);
        drawing(annotation);
        if (!poppler) return;
        const { status, stderr, stdout } = spawnSync('pdftoppm', ['-f', String(index + 1), '-singlefile', '-r', '72', '-'], { input: bytes });
        assert.equal(status, 0);
        assert.equal(String(stderr), '');
        const pixels = stdout.subarray(-400 * 400 * 3);
        // The tip and the shaft turn clockwise about the centre, in bottom-left coordinates.
        const [u, v] = { 0: [dx, dy], 90: [dy, -dx], 180: [-dx, -dy], 270: [-dy, dx] }[rotation];
        let tip = 0, shaft = 255;
        for (let i = 0; i < pixels.length; i += 3) {
          const a = i / 3 % 400 - 200 - 130 * u, b = 399 - Math.floor(i / 1200) - 200 - 130 * v;
          const across = Math.abs(a * v - b * u) / Math.hypot(u, v);
          if (Math.hypot(a, b) < 24 && across > 4 && pixels[i] < 200) tip++;
          if (Math.hypot(a + u * 65, b + v * 65) < 5) shaft = Math.min(shaft, pixels[i]);
        }
        assert.ok(tip >= 8, `missing tip: ${tip}`);
        assert.ok(Math.abs(shaft - (rotation === 0 ? 0 : 128)) < 12, `shaft colour: ${shaft}`);
      });
    }
  }
});

test('normalizing the direction of an imported line keeps its graphics state', async t => {
  const worker = await nativeAnnotationWorker(t);
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([400, 400]), ctx = pdf.context;
  const form = ctx.register(ctx.flateStream('/GS gs 2 w 200 200 m 70 200 l S', {
    Type: 'XObject', Subtype: 'Form', BBox: [58, 188, 212, 212],
    Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply', CA: 0.5, ca: 0.5 } } },
  }));
  const ref = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Line', L: [200, 200, 70, 200],
    LE: ['None', 'ClosedArrow'], Rect: [58, 188, 212, 212], CA: 0.5, C: [1, 0, 0], AP: { N: form } }));
  sheet.node.set(PDFName.of('Annots'), ctx.obj([ref]));
  const session = worker.open(await pdf.save());
  await worker.apply(session, [{ targetId: 'line', payload: {
    pageIndex: 0, annotationObjectNumber: ref.objectNumber, subtypeName: 'line', color: '#0000ff',
  } }]);
  const reopened = await PDFDocument.load(worker.save(session));
  const ann = reopened.getPage(0).node.Annots().lookup(0, PDFDict);
  const ap = drawing(ann);
  const state = ap.dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('ExtGState')).lookup(PDFName.of('GS'));
  assert.equal(String(state.get(PDFName.of('BM'))), '/Multiply');
  assert.equal(Math.round(state.lookup(PDFName.of('CA')).asNumber() * 100), 50);
});
