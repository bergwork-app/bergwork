// The line width of a shape from another program: most write it to /BS, PDFium's border functions know /Border only.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const SIZE = 400;
const SHAPES = { line: { Subtype: 'Line', L: [160, 200, 240, 200] }, square: { Subtype: 'Square' }, ink: { Subtype: 'Ink', InkList: [[160, 200, 200, 200, 240, 200]] } };
const WIDTHS = {
  '/BS': [{ BS: { W: 5 } }, 5], '/BS with dashes': [{ BS: { W: 5, S: 'D', D: [20, 10] } }, 5], '/Border': [{ Border: [0, 0, 5] }, 5],
  'both, /BS wins': [{ Border: [0, 0, 2], BS: { W: 5 } }, 5], 'none, so 1 pt': [{}, 1],
};

async function open(worker, entries) {
  const document = await PDFLib.PDFDocument.create(), page = document.addPage([SIZE, SIZE]), { context } = document;
  const look = context.register(context.flateStream('1 0 0 RG 5 w 3 3 94 94 re S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Resources: {} }));
  const ref = context.register(context.obj({ Type: 'Annot', F: 4, C: [1, 0, 0], Rect: [150, 150, 250, 250], AP: { N: look }, ...entries }));
  page.node.set(PDFLib.PDFName.of('Annots'), context.obj([ref]));
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const session = worker.open(bytes, `width-${ref.objectNumber}-${Math.random()}`);
  return {
    apply: payload => worker.apply(session, [{ targetId: 'a', payload: { pageIndex: 0, annotationObjectNumber: ref.objectNumber, subtypeName: entries.Subtype.toLowerCase(), ...payload } }]),
    width: async () => [await worker.runtime.extractCommentAnnotations(worker.pdfium, bytes)].flat()[0].strokeWidth,
    entries: async () => (await worker.read(session, { pageIndexes: [0] })).pages[0].annotations[0].entries,
    /** Coloured pixels at 2 px a point along one row or column of the page. */
    async along({ x, y }) {
      const { pieces: [piece] } = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0, scale: 2, displayRects: true, rects: [{ x: 0, y: 0, w: SIZE, h: SIZE }] });
      let count = 0;
      for (let step = 0; step < SIZE * 2; step += 1) {
        const at = ((y ?? step / 2) * 2 - piece.y) * piece.stride + ((x ?? step / 2) * 2 - piece.x) * 4;
        if (piece.pixels[at] > 128 && piece.pixels[at + 1] < 128) count += 1;
      }
      return count;
    },
    close: () => worker.runtime.closeEngineSession(worker.pdfium, session),
  };
}

test('the width of another program\'s shape is read where its viewer reads it', async t => {
  const worker = await nativeAnnotationWorker(t);
  for (const [shape, entries] of Object.entries(SHAPES)) for (const [name, [border, width]] of Object.entries(WIDTHS)) {
    const file = await open(worker, { ...entries, ...border });
    assert.equal(await file.width(), width, `${shape}, ${name}`);
    file.close();
  }
});

test('a new width of another program\'s shape is the width it is drawn with', async t => {
  const worker = await nativeAnnotationWorker(t);
  for (const [shape, entries] of Object.entries(SHAPES)) for (const [name, [border]] of Object.entries(WIDTHS)) {
    const file = await open(worker, { ...entries, ...border });
    await file.apply({ borderWidth: 9 });
    const after = await file.entries();
    if (border.BS) assert.match(after.BS, /\/W 9\b/u, `${shape}, ${name}`);
    if (border.BS?.D) assert.match(after.BS, /\/D\s*\[\s*20 10\s*\]/u, `${shape}, ${name}: the dashes stay`);
    // The line runs through y 200; the square's two sides cross that row (y 200) at the left and right.
    const drawn = shape === 'square' ? await file.along({ y: 201 }) / 2 : await file.along({ x: 165 });
    if (!border.BS?.D) assert.ok(Math.abs(drawn - 18) <= 2, `${shape}, ${name}: ${drawn / 2} pt instead of 9`);
    file.close();
  }
});

test('another program\'s rectangle keeps its outline when it is turned', async t => {
  const worker = await nativeAnnotationWorker(t);
  for (const [name, [border, width]] of Object.entries(WIDTHS)) {
    const file = await open(worker, { ...SHAPES.square, ...border });
    await file.apply({ rotation: 90, bounds: { left: 150, bottom: 150, right: 250, top: 250 } });
    const row = await file.along({ y: 201 }), side = await file.along({ x: 152 });
    if (border.BS?.D) assert.ok(side > 90 && side < 170, `${name}: dashes along the side, ${side} of 200 pixels`);
    else assert.ok(Math.abs(row - width * 4) <= 2, `${name}: ${row / 4} pt instead of ${width}`);
    file.close();
  }
});
