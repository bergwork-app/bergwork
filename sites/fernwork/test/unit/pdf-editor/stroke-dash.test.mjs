// The line style of a drawn shape in the file: standard /BS /D (every program draws it), our name beside it, gone again
// when the line is solid, kept through a new width and a turn.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { cornerRadiusEntry } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-geometry.js';
import { strokeDashArray, strokeDashEntries, strokeDashFromPattern } from '../../../../../packages/pdf-editor/src/pdf-editor/model/stroke-dash.js';

async function read(bytes, index = 0) {
  const saved = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const dict = saved.getPage(0).node.Annots().lookup(index, PDFLib.PDFDict);
  const name = key => PDFLib.PDFName.of(key);
  const decode = stream => new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(stream).decode());
  // A turned shape's appearance is imported: its drawing lies in the wrapped forms.
  const programs = form => decode(form) + (form.dict.lookup(name('Resources'))?.lookup(name('XObject'))?.entries() || [])
    .map(([key]) => programs(form.dict.lookup(name('Resources')).lookup(name('XObject')).lookup(key))).join('\n');
  return { border: dict.lookup(name('BS'))?.lookup(name('D'))?.asArray().map(value => value.asNumber()) || null,
    named: dict.lookup(name('FWStrokeDash'))?.decodeText?.() || '', program: programs(dict.lookup(name('AP')).lookup(name('N'))) };
}

test('dashed, wider, turned, solid again: the entries and the drawing follow', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([612, 792]);
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'dash');
  const base = { pageIndex: 0, subtypeName: 'square', bounds: { left: 100, bottom: 400, right: 260, top: 490 }, strokeColor: '#1e3a8a', strokeEnabled: true, opacity: 1 };
  const inserted = await worker.apply(session, [{ targetId: 'shape', payload: { ...base, borderWidth: 2, entries: strokeDashEntries('dash', 2) } }]);
  const locator = { annotationObjectNumber: inserted.effects.find(effect => effect.stableId === 'shape').objectNumber };
  let state = await read(await worker.save(session));
  assert.deepEqual(state.border, [8, 6]);
  assert.equal(state.named, 'dash');
  assert.match(state.program, /\[8 6 ?\] 0 d/u);
  await worker.apply(session, [{ targetId: 'shape', payload: { ...base, ...locator, borderWidth: 4, entries: strokeDashEntries('dash', 4, 'dash') } }]);
  state = await read(await worker.save(session));
  assert.deepEqual(state.border, [16, 12]);
  assert.match(state.program, /4 w \[16 12 ?\] 0 d/u);
  await worker.apply(session, [{ targetId: 'shape', payload: { ...base, ...locator, strokeColor: undefined, strokeEnabled: undefined, opacity: undefined, rotation: 30 } }]);
  state = await read(await worker.save(session));
  assert.match(state.program, /4 w \[16 12\] 0 d/u, 'a turned shape keeps its dashes');
  await worker.apply(session, [{ targetId: 'shape', payload: { ...base, ...locator, borderWidth: 4, rotation: 0, entries: strokeDashEntries('solid', 4, 'dash') } }]);
  state = await read(await worker.save(session));
  assert.deepEqual([state.border, state.named], [null, '']);
  assert.doesNotMatch(state.program, /\] 0 d/u);
});

test('patterns of other programs, and no entries for a line that was always solid', () => {
  assert.equal(strokeDashEntries('solid', 2), null);
  assert.deepEqual(strokeDashArray('dot', 2), [2, 3]);
  assert.equal(strokeDashArray('unknown', 2), null);
  assert.deepEqual([[3], [6, 3], [1, 2], [8, 2, 2, 2], []].map(pattern => strokeDashFromPattern(pattern, 1)), ['dash', 'dash', 'dot', 'dashDot', 'solid']);
});

test('rounded corners: drawn as the browser draws them, kept through a move, a turn and grouping, gone at radius 0', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([612, 792]);
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'corners');
  const bounds = { left: 100, bottom: 400, right: 260, top: 490 };
  const style = { strokeColor: '#1e3a8a', fillColor: '#ffcc00', strokeEnabled: true, fillEnabled: true, borderWidth: 2, opacity: 1 };
  const result = await worker.apply(session, [{ targetId: 'shape', payload: { pageIndex: 0, subtypeName: 'square', bounds, ...style, entries: cornerRadiusEntry({ type: 'rect', cornerRadius: 12 }) } }]);
  const locator = { pageIndex: 0, subtypeName: 'square', annotationObjectNumber: result.effects.find(effect => effect.stableId === 'shape').objectNumber };
  const curves = async () => ((await read(await worker.save(session))).program.match(/\bc\b/gu) || []).length;
  const program = async () => (await read(await worker.save(session))).program;
  assert.equal(await curves(), 4);
  // Radius 12 on the stroke's middle line: the first corner starts 1 + 12 from the left.
  assert.match(await program(), /13 1 m 147 1 l/u);
  const drawn = await program();
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, entries: { FWGroup: '(g1)' } } }]);
  assert.equal(await program(), drawn, 'grouping leaves the drawing alone');
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, bounds: { left: 130, bottom: 300, right: 330, top: 390 } } }]);
  assert.equal(await curves(), 4);
  assert.match(await program(), /13 1 m 187 1 l/u, 'wider, with the same radius');
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, bounds: { left: 130, bottom: 300, right: 330, top: 390 }, rotation: 20 } }]);
  assert.equal(await curves(), 4);
  await worker.apply(session, [{ targetId: 'shape', payload: { ...locator, bounds, ...style, rotation: 0, entries: cornerRadiusEntry({ type: 'rect' }, { type: 'rect', cornerRadius: 12 }) } }]);
  assert.equal(await curves(), 0);
});
