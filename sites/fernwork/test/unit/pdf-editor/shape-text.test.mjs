// Text inside a drawn shape (model/shape-text.js): part of the shape's own appearance, read back from the file.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { pdfTextSyntax } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/pdf-syntax.js';
import {
  hasShapeText, normalizedShapeText, parseShapeTextRecord, shapeTextDefaults, shapeTextFrame, shapeTextRecord, wrapShapeText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-text.js';

const measure = text => text.length * 10;

test('the text wraps at spaces, a word that is too long breaks, empty lines stay', () => {
  assert.deepEqual(wrapShapeText('one two three', 80, measure), ['one two', 'three']);
  assert.deepEqual(wrapShapeText('a verylongword b', 50, measure), ['a', 'veryl', 'ongwo', 'rd b']);
  assert.deepEqual(wrapShapeText('a\n\nb', 50, measure), ['a', '', 'b']);
});

test('the place inside a rectangle and an ellipse, small shapes too; the first colour reads on the fill', () => {
  assert.deepEqual(shapeTextFrame({ type: 'rect', w: 100, h: 50, strokeWidth: 2 }), { x: 9.2, y: 5.6, w: 81.6, h: 38.8 });
  const inside = shapeTextFrame({ type: 'ellipse', w: 200, h: 100, strokeEnabled: false });
  assert.ok(Math.abs(inside.w - (200 * Math.SQRT1_2 - 14.4)) < 0.01);
  assert.ok(shapeTextFrame({ type: 'rect', w: 8, h: 8, strokeWidth: 1 }).w >= 1);
  assert.equal(shapeTextDefaults({ fillEnabled: true, fill: '#1e3a8a' }).color, '#ffffff');
  assert.equal(shapeTextDefaults({ fillEnabled: false, fill: '#000000' }).color, '#111111');
});

test('the record comes back as written; foreign or damaged ones are none', () => {
  const text = normalizedShapeText({ text: 'Größe 4,5 m²\r\nzwei', fontSize: 18, fontWeight: 700, align: 'left' });
  assert.equal(text.text, 'Größe 4,5 m²\nzwei');
  assert.deepEqual(parseShapeTextRecord(shapeTextRecord(text)), text);
  for (const bad of ['', '{', '{"v":2,"text":"x"}', '{"v":1,"text":"  "}', null]) assert.equal(parseShapeTextRecord(bad), null);
  assert.equal(hasShapeText({ type: 'arrow', shapeText: text }), false);
});

test('a shape with text: drawn over the fill, turned with it, read back, gone with the text', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([600, 400]);
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'shape-text');
  const fragment = await PDFLib.PDFDocument.create();
  fragment.addPage([120, 30]).drawRectangle({ x: 0, y: 0, width: 120, height: 30, color: PDFLib.rgb(1, 0, 0) });
  const resourceHash = await worker.putFragment(session, new Uint8Array(await fragment.save({ useObjectStreams: false })));
  const text = normalizedShapeText({ text: 'Übung' });
  const bounds = { left: 200, bottom: 150, right: 400, top: 250 };
  const shape = { pageIndex: 0, subtypeName: 'square', bounds, fillColor: '#ffff00', strokeColor: '#0000ff', fillEnabled: true, strokeEnabled: true, borderWidth: 4, opacity: 1 };
  const withText = { ...shape, contents: text.text, shapeText: { resourceHash, x: 40, y: 35 }, entries: { FWShapeText: pdfTextSyntax(shapeTextRecord(text)) } };
  // Colour of a page point (points from the top left).
  const colour = async (x, y) => {
    const picture = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0, scale: 1, displayRects: true, rects: [{ x: 0, y: 0, w: 600, h: 400 }] });
    const [piece] = picture.pieces, at = (y - piece.y) * piece.stride + (x - piece.x) * 4;
    return [...piece.pixels.slice(at, at + 3)];
  };
  const inserted = await worker.apply(session, [{ targetId: 'shape', payload: withText }]);
  const locator = { annotationObjectNumber: inserted.effects.find(effect => effect.stableId === 'shape').objectNumber };
  assert.deepEqual(await colour(300, 200), [255, 0, 0], 'the text in the middle');
  assert.deepEqual(await colour(300, 160), [255, 255, 0], 'the fill beside it');
  assert.deepEqual(await colour(300, 152), [0, 0, 255], 'the edge');
  // Turned by 90°: the text's long side stands upright.
  await worker.apply(session, [{ targetId: 'shape', payload: { ...withText, ...locator, rotation: 90 } }]);
  assert.deepEqual(await colour(300, 145), [255, 0, 0]);
  assert.deepEqual(await colour(330, 200), [255, 255, 0]);
  const saved = await PDFLib.PDFDocument.load(await worker.save(session), { updateMetadata: false });
  const dict = saved.getPage(0).node.Annots().lookup(0, PDFLib.PDFDict);
  assert.equal(dict.lookup(PDFLib.PDFName.of('Contents')).decodeText(), 'Übung');
  assert.deepEqual(parseShapeTextRecord(dict.lookup(PDFLib.PDFName.of('FWShapeText')).decodeText()), text);
  // Without the text the shape is a plain one again.
  await worker.apply(session, [{ targetId: 'shape', payload: { ...shape, ...locator, contents: '', rotation: 0, entries: { FWShapeText: null } } }]);
  assert.deepEqual(await colour(300, 200), [255, 255, 0]);
  await assert.rejects(worker.apply(session, [{ targetId: 'shape', payload: { ...withText, ...locator, shapeText: { resourceHash: 'unknown' } } }]), /not in this session/u);
});
