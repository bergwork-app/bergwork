// A pure move of another program's Square/Circle keeps its /AP (pdf note undo-foreign-square-circle-appearance).
// commitLiveAnnotation sends such a move as `translate` (shapeMoveOffset); `bounds` made the worker draw PDFium's
// plain box. The worker part: translate keeps the foreign operators, its inverse brings the original /Rect back.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { shapeMoveOffset } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import {
  createForeignShapeFixture, FOREIGN_CIRCLE_MARK, FOREIGN_CIRCLE_RECT, FOREIGN_SQUARE_MARK, FOREIGN_SQUARE_RECT,
} from '../../helpers/create-foreign-shape-fixture.mjs';

const box = ([left, bottom, right, top]) => ({ left, bottom, right, top });

test('shapeMoveOffset: only a same-size, unchanged square/circle move is a translation', () => {
  const before = box(FOREIGN_SQUARE_RECT);
  const after = box([128, 78, 232, 142]);
  assert.deepEqual(shapeMoveOffset({ subtype: 'square', previousBounds: before, bounds: after }), { dx: 30, dy: -20 });
  assert.deepEqual(shapeMoveOffset({ subtype: 'Circle', previousBounds: before, bounds: before }), { dx: 0, dy: 0 });
  assert.equal(shapeMoveOffset({ subtype: 'square', previousBounds: before, bounds: { ...after, right: 240 } }), null, 'resize');
  assert.equal(shapeMoveOffset({ subtype: 'square', previousBounds: before, bounds: after, changed: true }), null, 'style');
  assert.equal(shapeMoveOffset({ subtype: 'freetext', previousBounds: before, bounds: after }), null, 'other subtype');
  assert.equal(shapeMoveOffset({ subtype: 'circle', previousBounds: before, bounds: { ...after, top: NaN } }), null, 'no bounds');
});

async function shapesOf(bytes) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const annots = document.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray);
  const found = {};
  for (let index = 0; index < annots.size(); index += 1) {
    const annotation = annots.lookup(index, PDFLib.PDFDict);
    const subtype = String(annotation.get(PDFLib.PDFName.of('Subtype'))).slice(1).toLowerCase();
    const rect = annotation.lookup(PDFLib.PDFName.of('Rect'), PDFLib.PDFArray).asArray().map(value => value.asNumber());
    const normal = document.context.lookup(annotation.lookup(PDFLib.PDFName.of('AP'), PDFLib.PDFDict).get(PDFLib.PDFName.of('N')));
    found[subtype] = { rect, appearance: Buffer.from(PDFLib.decodePDFRawStream(normal).decode()).toString('latin1') };
  }
  return found;
}

const near = (actual, expected, label) => actual.forEach((value, index) =>
  assert.ok(Math.abs(value - expected[index]) < 0.01, `${label}: ${actual} vs ${expected}`));

test('a translate of a foreign square/circle keeps its /AP; bounds (the old move) replaced it', async t => {
  const worker = await nativeAnnotationWorker(t);
  const bytes = await createForeignShapeFixture();
  const objectNumbers = {};
  {
    const document = await PDFLib.PDFDocument.load(bytes);
    const annots = document.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray);
    for (let index = 0; index < annots.size(); index += 1) {
      const subtype = String(annots.lookup(index, PDFLib.PDFDict).get(PDFLib.PDFName.of('Subtype'))).slice(1).toLowerCase();
      objectNumbers[subtype] = annots.get(index).objectNumber;
    }
  }
  const target = subtype => ({ pageIndex: 0, annotationObjectNumber: objectNumbers[subtype], subtypeName: subtype });

  // The old move: bounds + opacity, as commitLiveAnnotation sent them for every square/circle update.
  const old = worker.open(bytes, 'bounds');
  await worker.apply(old, [{ targetId: 'sq', payload: { ...target('square'), bounds: box([128, 78, 232, 142]), opacity: 1 } }]);
  assert.ok(!(await shapesOf(worker.save(old))).square.appearance.includes(FOREIGN_SQUARE_MARK), 'bounds regenerate the /AP');

  const session = worker.open(bytes, 'translate');
  await worker.apply(session, [
    { targetId: 'sq', payload: { ...target('square'), translate: { dx: 30, dy: -20 } } },
    { targetId: 'ci', payload: { ...target('circle'), translate: { dx: -40, dy: 15 } } },
  ]);
  const moved = await shapesOf(worker.save(session));
  near(moved.square.rect, [128, 78, 232, 142], 'moved square');
  near(moved.circle.rect, [308, 213, 442, 317], 'moved circle');
  assert.ok(moved.square.appearance.includes(FOREIGN_SQUARE_MARK), moved.square.appearance.slice(0, 200));
  assert.ok(moved.circle.appearance.includes(FOREIGN_CIRCLE_MARK), moved.circle.appearance.slice(0, 200));

  // Undo: the inverse translations.
  await worker.apply(session, [
    { targetId: 'ci', payload: { ...target('circle'), translate: { dx: 40, dy: -15 } } },
    { targetId: 'sq', payload: { ...target('square'), translate: { dx: -30, dy: 20 } } },
  ]);
  const undone = await shapesOf(worker.save(session));
  near(undone.square.rect, FOREIGN_SQUARE_RECT, 'undone square');
  near(undone.circle.rect, FOREIGN_CIRCLE_RECT, 'undone circle');
  assert.ok(undone.square.appearance.includes(FOREIGN_SQUARE_MARK));
  assert.ok(undone.circle.appearance.includes(FOREIGN_CIRCLE_MARK));
});
