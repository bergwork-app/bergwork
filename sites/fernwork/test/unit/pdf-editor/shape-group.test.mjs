// Drawn shapes grouped as in PowerPoint (model/shape-group.js): written as a private entry, without touching the look.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { copiedShapeGroups, shapeGroupEntry, shapeGroupMembers, wholeShapeGroup } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-group.js';

const ann = (id, shapeGroup, extra = {}) => ({ id, type: 'rect', pageId: 'p1', shapeGroup, ...extra });

test('members, whole groups and what is none', () => {
  const list = [ann('a', 'g1'), ann('b', 'g1'), ann('c', 'g2'), ann('d', undefined), ann('e', 'g1', { pageId: 'p2' }), ann('f', 'g1', { type: 'comment' })];
  assert.deepEqual(shapeGroupMembers(list, list[0]).map(item => item.id), ['a', 'b']);
  assert.deepEqual(shapeGroupMembers(list, list[2]), [], 'one shape left alone is no group');
  assert.deepEqual(shapeGroupMembers(list, list[3]), []);
  assert.equal(wholeShapeGroup(list, [list[1], list[0]]), true);
  assert.equal(wholeShapeGroup(list, [list[0]]), false);
  assert.equal(wholeShapeGroup(list, [list[0], list[1], list[3]]), false);
});

test('copies made together form their own group; ids that could break the file are refused', () => {
  let next = 0;
  const copied = copiedShapeGroups(() => `n${next += 1}`);
  assert.deepEqual(['g1', 'g1', 'g2', undefined].map(copied), ['n1', 'n1', 'n2', undefined]);
  assert.deepEqual(shapeGroupEntry('abc-1'), { FWGroup: '(abc-1)' });
  assert.deepEqual(shapeGroupEntry('a) /X (b'), { FWGroup: null });
});

test('grouping writes only the entry; the shape\'s look, box and colours stay byte for byte', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([612, 792]);
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'group');
  const result = await worker.apply(session, [{ targetId: 'shape', payload: { pageIndex: 0, subtypeName: 'square',
    bounds: { left: 100, bottom: 400, right: 260, top: 490 }, strokeColor: '#1e3a8a', strokeEnabled: true, borderWidth: 2, opacity: 0.6 } }]);
  const locator = { pageIndex: 0, subtypeName: 'square', annotationObjectNumber: result.effects.find(effect => effect.stableId === 'shape').objectNumber };
  const read = async () => {
    const saved = await PDFLib.PDFDocument.load(await worker.save(session), { updateMetadata: false });
    const dict = saved.getPage(0).node.Annots().lookup(0, PDFLib.PDFDict);
    const form = dict.lookup(PDFLib.PDFName.of('AP')).lookup(PDFLib.PDFName.of('N'));
    const entries = Object.fromEntries(['Rect', 'C', 'CA', 'Border'].map(key => [key, String(dict.get(PDFLib.PDFName.of(key)))]));
    return { group: dict.lookup(PDFLib.PDFName.of('FWGroup'))?.decodeText?.() ?? null, entries, look: new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(form).decode()) };
  };
  const before = await read();
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, entries: shapeGroupEntry('g1') } }]);
  assert.deepEqual(await read(), { ...before, group: 'g1' });
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, entries: shapeGroupEntry(undefined) } }]);
  assert.deepEqual(await read(), before);
});
