import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { annotationRemovalClosure, calloutWrite, measurementWrite, replyWrite, shapeWrite, stampWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { readMeasureData } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { scaleFromRatio } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';
import { shapeGroupEntry } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-group.js';
import { needsDetachedAnnotations, savedReplyTarget } from '../../../../../packages/pdf-editor/src/pdf-editor/model/annotation-recovery.js';

let worker, sequence = 0;
test.before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] }); });
test.after(() => worker?.close());

async function sheet() {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([612, 792]);
  return pdf.save({ useObjectStreams: false });
}

async function open(bytes, store, checkpoint) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; },
    close() {},
  } });
  await engine.open(checkpoint?.bytes || bytes, { pageIds: ['a'], warmFidelityBaseline: false,
    ...(checkpoint ? { restoredCheckpoint: true, bindingSeeds: checkpoint.bindings, initialRevision: checkpoint.revision } : {}) });
  const kernel = new PdfSemanticKernel({ engine, store, documentKey: 'doc', checkpointEvery: 0 });
  return { engine, kernel };
}

async function replay(store, bytes, oldEngine, checkpoint) {
  await oldEngine.close();
  const recovered = await open(bytes, store, checkpoint);
  try {
    await recovered.kernel.recover({ record: await store.load('doc'), fromCheckpointRevision: checkpoint?.revision || 0 });
    return recovered;
  } catch (error) {
    await recovered.engine.close();
    throw error;
  }
}

const set = (targetId, payload) => createPdfCommand({ commandId: 'command-' + (++sequence), type: CommandType.ANNOTATION_SET,
  targetId, payload: { pageIndex: 0, ...payload } });
const create = (id, payload) => ({ forward: set(id, payload), back: set(id, { deleted: true }) });
const screen = engine => engine.render({ pageId: 'a', pageIndex: 0, jobId: 'view-' + (++sequence), scale: 0.5 });
const page = async engine => (await engine.readAnnotations({ pageIndexes: [0] })).pages[0];

async function remove(engine, id, annotationObjectNumber) {
  const reattach = annotationRemovalClosure(await page(engine), annotationObjectNumber);
  assert.ok(reattach.length);
  return {
    forward: set(id, { annotationObjectNumber, deleted: true, removeObjectNumbers: reattach.map(item => item.objectNumber) }),
    back: set(id, { annotationObjectNumber, reattach }),
  };
}

async function apply(kernel, label, ...changes) {
  const result = await kernel.execute({ label, commands: changes.map(change => change.forward),
    inverseCommands: changes.reverse().map(change => change.back) });
  return result.effects.at(-1).objectNumber;
}

const points = [{ x: 71, y: 213 }, { x: 354, y: 213 }];
const chain = [points[0], { x: 241, y: 213 }, points[1]];
const scale = scaleFromRatio(100);
const line = (kind, offset, existing) => measurementWrite({ kind, points: kind === 'chain' ? chain : points,
  scale, style: { offset }, locale: 'en', existing });

async function check(engine, kind) {
  const { bytes } = await engine.export();
  const { items } = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0];
  assert.deepEqual(items.map(item => item.kind), [kind]);
  assert.deepEqual(items[0].points, kind === 'chain' ? chain : points);
  assert.equal(items[0].dimension.offset, 34);
}

// A distance becomes a PolyLine when a middle point is added. Delete makes it a Line again.
// Drawing the intermediate steps consumes object numbers. A fresh worker replays without those draws.
test('a dimension chain keeps the point brought back by Undo, including after a second restart', async () => {
  const bytes = await sheet();
  const store = new MemoryCommandJournalStore();
  let { engine, kernel } = await open(bytes, store);
  try {
    const first = line('distance', 0);
    const number = await apply(kernel, 'Measure distance', create('first', first.payload));
    await screen(engine);
    const edit = offset => set('first', { annotationObjectNumber: number, ...line('distance', offset, first.item).payload });
    await apply(kernel, 'Offset', { forward: edit(34), back: edit(0) });
    await screen(engine);
    const original = await apply(kernel, 'Add point', await remove(engine, 'first', number), create('second', line('chain', 34).payload));
    await apply(kernel, 'Remove point', await remove(engine, 'second', original), create('last', line('distance', 34).payload));
    await kernel.undo();
    await check(engine, 'chain');
    ({ engine, kernel } = await replay(store, bytes, engine));
    const [restored] = (await page(engine)).annotations;
    assert.notEqual(restored.objectNumber, original, 'replay allocated a different object');
    assert.equal(restored.stableId, 'second');
    await check(engine, 'chain');
    await kernel.redo();
    await check(engine, 'distance');
    ({ engine, kernel } = await replay(store, bytes, engine));
    await kernel.undo();
    await check(engine, 'chain');
  } finally { await engine.close(); }
});

const bounds = (left, bottom, right, top) => ({ left, bottom, right, top });
const quad = (left, bottom, right, top) => [left, top, right, top, left, bottom, right, bottom];
const shape = { fillColor: '#2563eb', strokeColor: '#1e3a8a', fillEnabled: true, strokeEnabled: true, borderWidth: 2, opacity: 1 };

// The payloads commitLiveAnnotation sends for the draw, markup, text and comment tools (no /F of their own).
const CREATED = {
  rect: { subtypeName: 'square', bounds: bounds(60, 400, 200, 480), ...shape },
  ellipse: { subtypeName: 'circle', bounds: bounds(240, 400, 380, 480), ...shape },
  arrow: { subtypeName: 'line', bounds: bounds(60, 280, 200, 340), color: '#dc2626', borderWidth: 2, opacity: 1, line: [62, 282, 198, 338] },
  ink: { subtypeName: 'ink', bounds: bounds(240, 280, 380, 340), color: '#16a34a', borderWidth: 2, opacity: 1,
    inkPoints: [[242, 282], [300, 330], [378, 290]] },
  highlight: { subtypeName: 'highlight', bounds: bounds(72, 696, 180, 714), color: '#facc15', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  underline: { subtypeName: 'underline', bounds: bounds(72, 696, 180, 714), color: '#2563eb', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  strikeout: { subtypeName: 'strikeout', bounds: bounds(72, 696, 180, 714), color: '#dc2626', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  freetext: { subtypeName: 'freetext', bounds: bounds(60, 160, 240, 196), contents: 'Printed text box', opacity: 1,
    fontColor: '#111111', fontSize: 11, fontFamily: 4, backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0 },
  note: { subtypeName: 'text', bounds: bounds(500, 600, 524, 624), contents: 'Printed note', title: 'Test', color: '#facc15', opacity: 1 },
};
const triangle = [{ x: 110, y: 190 }, { x: 178, y: 290 }, { x: 309, y: 124 }];
const cases = {
  ...CREATED,
  ...Object.fromEntries(['polygon', 'polyline', 'cloud'].map(kind => [kind, shapeWrite({ kind, points: triangle }).payload])),
  ...Object.fromEntries(['distance', 'chain', 'perimeter', 'area'].map(kind => [kind, measurementWrite({ kind, scale,
    points: kind === 'distance' ? points : kind === 'chain' ? chain : triangle }).payload])),
  stamp: stampWrite({ center: { x: 134, y: 160 } }).payload,
  callout: calloutWrite({ tip: triangle[0], anchor: triangle[1], value: 'See plan' }).payload,
  group: CREATED.rect,
  discussion: CREATED.note,
};

function group(id, annotationObjectNumber, subtypeName) {
  const change = value => set(id, { annotationObjectNumber, subtypeName, entries: shapeGroupEntry(value) });
  return { forward: change('pair'), back: change(null) };
}

// Compare the live IDs in paint order, the reply links and the actual dictionaries in the exported PDF.
async function state(engine) {
  const { annotations } = await page(engine);
  const pdf = await PDFLib.PDFDocument.load((await engine.export()).bytes, { updateMetadata: false });
  const list = pdf.getPage(0).node.Annots();
  assert.equal(list?.size() || 0, annotations.length);
  return annotations.map((item, index) => {
    const dict = list.lookup(index, PDFLib.PDFDict);
    return {
      stableId: item.stableId, subtype: item.subtypeName, rect: item.rect, text: item.entries.Contents,
      parent: annotations.findIndex(other => other.objectNumber === item.inReplyToObjectNumber),
      entries: ['Subtype', 'Rect', 'L', 'InkList', 'QuadPoints', 'Vertices', 'Contents', 'FWGroup', 'State']
        .map(key => String(dict.get(PDFLib.PDFName.of(key)))),
    };
  });
}

for (const [kind, payload] of Object.entries(cases)) {
  test(kind + ' survives deletion, Undo, reload, Redo, reload and Undo', async () => {
    const bytes = await sheet();
    const store = new MemoryCommandJournalStore();
    let { engine, kernel } = await open(bytes, store);
    try {
      await apply(kernel, 'Measure', create('marker', line('distance', 0).payload));
      await screen(engine);
      const number = await apply(kernel, 'Add ' + kind, create('target', payload));
      if (kind === 'group') {
        const second = await apply(kernel, 'Add second', create('other', CREATED.ellipse));
        await apply(kernel, 'Group', group('target', number, 'square'), group('other', second, 'circle'));
      }
      if (kind === 'discussion') {
        await apply(kernel, 'Reply', create('reply', replyWrite({ parentObjectNumber: number, parentStableId: 'target', value: 'Reply' }).payload));
        await apply(kernel, 'Status', create('status', replyWrite({ parentObjectNumber: number, parentStableId: 'target', state: 'Accepted' }).payload));
        await apply(kernel, 'Neighbour', create('neighbour', CREATED.ellipse));
      }
      const move = dx => set('target', { annotationObjectNumber: number, translate: { dx, dy: 0 } });
      await apply(kernel, 'Move', { forward: move(7), back: move(-7) });
      const before = await state(engine);
      await apply(kernel, 'Remove', await remove(engine, 'target', number));
      const deleted = await state(engine);
      await kernel.undo();
      assert.deepEqual(await state(engine), before);
      ({ engine, kernel } = await replay(store, bytes, engine));
      assert.deepEqual(await state(engine), before);
      await kernel.redo();
      assert.deepEqual(await state(engine), deleted);
      ({ engine, kernel } = await replay(store, bytes, engine));
      assert.deepEqual(await state(engine), deleted);
      await kernel.undo();
      assert.deepEqual(await state(engine), before);
    } finally { await engine.close(); }
  });
}

test('after closing a tab at the deletion, start from the journal that still has the detached chain for Undo', async () => {
  const bytes = await sheet();
  const store = new MemoryCommandJournalStore();
  let { engine, kernel } = await open(bytes, store);
  try {
    const number = await apply(kernel, 'Add chain', create('second', line('chain', 34).payload));
    await apply(kernel, 'Remove point', await remove(engine, 'second', number), create('last', line('distance', 34).payload));
    const checkpoint = await kernel.checkpoint();
    const record = await store.load('doc');
    assert.ok(needsDetachedAnnotations(record));
    ({ engine, kernel } = await replay(store, bytes, engine, needsDetachedAnnotations(record) ? null : checkpoint));
    await kernel.undo();
    await check(engine, 'chain');
    await kernel.checkpoint();
    assert.equal(needsDetachedAnnotations(await store.load('doc')), false);
  } finally { await engine.close(); }
});

test('older replies know the annotation or dimension they answer from the original page', () => {
  const command = set('reply', replyWrite({ parentObjectNumber: 23, value: 'Reply' }).payload);
  const pages = [{ id: 'a', sourceIndex: 0 }];
  const item = { objectNumber: 23, stableId: 'measure', pageId: 'a' };
  const annotation = { annotationObjectNumber: 23, liveStableId: 'box', pageId: 'a' };
  const parent = before => savedReplyTarget(command, { pages, ...before }).payload.inReplyTo.stableId;
  assert.equal(parent({ pageMarkup: { items: [item] } }), 'measure');
  assert.equal(parent({ annotations: [annotation] }), 'box');
  assert.equal(parent({ annotations: [{ ...annotation, pageId: 'b' }] }), undefined);
  assert.equal(parent({ annotations: [{ ...annotation, imported: true }] }), undefined);
});

test('a comment keeps its number while its newly drawn replies change theirs', async () => {
  const bytes = await sheet();
  const store = new MemoryCommandJournalStore();
  let { engine, kernel } = await open(bytes, store);
  try {
    const number = await apply(kernel, 'Add comment', create('note', CREATED.note));
    await apply(kernel, 'Measure', create('marker', line('distance', 0).payload));
    await screen(engine);
    const original = await apply(kernel, 'Reply', create('reply', replyWrite({ parentObjectNumber: number, value: 'Answer' }).payload));
    await apply(kernel, 'Neighbour', create('other', CREATED.rect));
    // PDFium sizes a note icon to 20 pt on its first paint. Compare both exports at the same stage.
    await screen(engine);
    const before = await state(engine);
    await apply(kernel, 'Delete comment', await remove(engine, 'note', number));
    const deleted = await state(engine);
    await kernel.undo();
    ({ engine, kernel } = await replay(store, bytes, engine));
    const records = (await page(engine)).annotations;
    assert.equal(records.find(record => record.stableId === 'note').objectNumber, number);
    assert.notEqual(records.find(record => record.stableId === 'reply').objectNumber, original);
    await screen(engine);
    assert.deepEqual(await state(engine), before);
    await kernel.redo();
    assert.deepEqual(await state(engine), deleted);
  } finally { await engine.close(); }
});

// Many a change goes back to a copy of the whole document (deleting a line of text, a page). What had been deleted before it is
// in that copy, taken off its page, and the steps under it name it: comments with their answers, dimensions, shapes, groups.
// Its answers lost their Stable IDs there, and the third Undo was refused (deleted-comments-survive-a-copy).
for (const kind of Object.keys(cases)) {
  test(kind + ' deleted before two changes that go back to a copy: every Undo and Redo, reload, tab change', async () => {
    const bytes = await sheet();
    const store = new MemoryCommandJournalStore();
    let { engine, kernel } = await open(bytes, store);
    const look = async () => { await screen(engine); return { objects: (await engine.inspectPage({ pageId: 'a', pageIndex: 0 })).objects.length, annotations: await state(engine) }; };
    try {
      const states = [await look()];
      const step = async (label, ...changes) => { const number = await apply(kernel, label, ...changes); states.push(await look()); return number; };
      await step('Measure', create('marker', line('distance', 0).payload));
      const number = await step('Add ' + kind, create('target', cases[kind]));
      if (kind === 'group') {
        const second = await step('Add second', create('other', CREATED.ellipse));
        await step('Group', group('target', number, 'square'), group('other', second, 'circle'));
      }
      if (kind === 'discussion') {
        await step('Reply', create('reply', replyWrite({ parentObjectNumber: number, parentStableId: 'target', value: 'Reply' }).payload));
        await step('Status', create('status', replyWrite({ parentObjectNumber: number, parentStableId: 'target', state: 'Accepted' }).payload));
      }
      const move = dx => set('target', { annotationObjectNumber: number, translate: { dx, dy: 0 } });
      await step('Move', { forward: move(7), back: move(-7) });
      await step('Remove', await remove(engine, 'target', number));
      for (const [at, id] of ['first', 'second'].entries()) {
        await withACopy(engine, kernel, id, bounds(400, 60 + 40 * at, 460, 90 + 40 * at));
        states.push(await look());
        if (!at) await step('Neighbour', create('neighbour', CREATED.ellipse));
      }
      const end = states.length - 1;
      let at = end;
      const go = async to => {
        while (at !== to) {
          const name = at < to ? 'redo' : 'undo';
          await kernel[name]();
          at += name === 'redo' ? 1 : -1;
          assert.deepEqual(await look(), states[at], `${name} to step ${at} of ${end}`);
        }
      };
      await go(0);
      await go(end);
      await kernel.idle();
      ({ engine, kernel } = await replay(store, bytes, engine));
      assert.deepEqual(await look(), states[end], 'reloaded');
      await go(0);
      await go(end - 1);
      // Another tab and back: the editor opens the checkpoint, unless the history needs what was taken off (needsDetachedAnnotations).
      const checkpoint = await kernel.checkpoint();
      ({ engine, kernel } = await replay(store, bytes, engine, needsDetachedAnnotations(await store.load('doc')) ? null : checkpoint));
      assert.deepEqual(await look(), states[at], 'the tab again');
      await go(0);
      await go(end);
    } finally { await engine.close(); }
  });
}

/** Adds a rectangle to the page; its Undo goes back to a copy of the document. */
async function withACopy(engine, kernel, id, at) {
  const copy = await engine.checkpoint({ retainAsResource: true });
  await kernel.registerResource({ hash: copy.hash, kind: 'pdf-snapshot', pageIds: [...copy.pageIds], bytes: copy.bytes,
    bindingsSidecar: copy.bindingsSidecar, bindingsCount: copy.bindingsCount, engineResidentSessionId: copy.sessionId });
  await kernel.execute({ label: 'Rectangle', commands: [createPdfCommand({ commandId: 'command-' + (++sequence), type: CommandType.OBJECT_INSERT,
    targetId: id, payload: { pageIndex: 0, kind: 'rect', bounds: at, fillColor: { r: 37, g: 99, b: 235, a: 255 } } })],
  inverseCommands: [createPdfCommand({ commandId: 'command-' + (++sequence), type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
    targetId: 'doc', payload: { resourceHash: copy.hash } })] });
}

// An Undo that is refused goes back with the steps before it, to a copy of the document or to the opened file
// (refused-undo-goes-on). The objects the steps name by number are others there, and what was deleted is no longer at hand.
const walks = {
  'a chain with a point more and a point less': async step => {
    const first = line('chain', 0);
    const number = await step('Dimension chain', create('chain', first.payload));
    const edit = offset => set('chain', { annotationObjectNumber: number, ...line('chain', offset, first.item).payload });
    await step('Offset', { forward: edit(34), back: edit(0) });
    await step.copy();
    await step('Remove point', engine => remove(engine, 'chain', number), create('last', line('distance', 34).payload));
  },
  'a comment with its answers, moved and deleted': async step => {
    const number = await step('Comment', create('note', CREATED.note));
    await step('Reply', create('reply', replyWrite({ parentObjectNumber: number, parentStableId: 'note', value: 'Answer' }).payload));
    await step.copy();
    const move = dx => set('note', { annotationObjectNumber: number, translate: { dx, dy: 0 } });
    await step('Move', { forward: move(7), back: move(-7) });
    await step('Delete', engine => remove(engine, 'note', number));
  },
  'a comment deleted before the copy': async step => {
    const number = await step('Comment', create('note', CREATED.note));
    await step('Reply', create('reply', replyWrite({ parentObjectNumber: number, parentStableId: 'note', value: 'Answer' }).payload));
    await step('Delete', engine => remove(engine, 'note', number));
    await step.copy();
  },
};
for (const [what, walk] of Object.entries(walks)) for (const withCopy of [true, false]) {
  test(`a refused Undo after ${what}: back to ${withCopy ? 'the copy' : 'the opened file'}, Redo, reload`, async () => {
    const bytes = await sheet(), store = new MemoryCommandJournalStore();
    let { engine, kernel } = await open(bytes, store);
    const look = async () => {
      await screen(engine);
      return { objects: (await engine.inspectPage({ pageId: 'a', pageIndex: 0 })).objects.length, annotations: await state(engine) };
    };
    try {
      const states = [await look()];
      const step = async (label, ...changes) => {
        const made = [];
        for (const change of changes) made.push(typeof change === 'function' ? await change(engine) : change);
        const number = await apply(kernel, label, ...made);
        states.push(await look());
        return number;
      };
      let copyAt = -1;
      step.copy = async () => {
        if (!withCopy) return;
        copyAt = states.length - 1;
        await withACopy(engine, kernel, 'lettering', bounds(400, 60, 460, 90));
        states.push(await look());
      };
      await walk(step);
      await step('Neighbour', create('neighbour', CREATED.ellipse));
      const end = states.length - 1;

      const applyTransaction = engine.applyTransaction;
      engine.applyTransaction = async () => { throw new Error('refused'); };
      await assert.rejects(kernel.undo(), /refused/);
      engine.applyTransaction = applyTransaction;
      const way = kernel.wayPastBlockedStep;
      assert.deepEqual(way, { together: withCopy ? end - copyAt : end, fromStart: !withCopy });
      await kernel.undo({ together: way.together, start: withCopy ? null
        : { targetId: 'doc', resource: { hash: createHash('sha256').update(bytes).digest('hex'), kind: 'pdf-snapshot', pageIds: ['a'], bindings: [], bytes } } });
      let at = end - way.together;
      const go = async to => {
        while (at !== to) {
          const name = at < to ? 'redo' : 'undo';
          await kernel[name]();
          at += name === 'redo' ? 1 : -1;
          assert.deepEqual(await look(), states[at], `${name} to step ${at} of ${end}`);
        }
      };
      assert.deepEqual(await look(), states[at], 'gone back');
      for (const target of [end, 0, end - 1]) {
        await go(target);
        await kernel.idle();
        ({ engine, kernel } = await replay(store, bytes, engine));
        assert.deepEqual(await look(), states[at], `reloaded at step ${at}`);
        await go(end);
      }
    } finally { await engine.close(); }
  });
}

// The text of a shape and of a text box with its own font is a small picture the command carries. The step has to name
// it: the first engine still holds it, the one after a restart gets only what the journal lists.
async function picture(kernel, width) {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([width, 20]).drawRectangle({ x: 0, y: 0, width, height: 20, color: PDFLib.rgb(1, 0, 0) });
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  await kernel.registerResource({ hash, kind: 'pdf-snapshot', mimeType: 'application/pdf', bytes });
  return hash;
}
const written = (hash, contents) => ({ ...CREATED.rect, contents, shapeText: { resourceHash: hash, x: 10, y: 10 },
  entries: { FWShapeText: '(' + contents + ')' } });
const textOf = async (engine, id = 'shape') => (await page(engine)).annotations.find(item => item.stableId === id)?.entries.Contents;

for (const old of [false, true]) {
  test('text written in a shape comes back after a restart, twice, with Undo and Redo' + (old ? ', from an older draft' : ''), async () => {
    const bytes = await sheet(), store = new MemoryCommandJournalStore();
    let { engine, kernel } = await open(bytes, store);
    const restart = async () => {
      if (old) {
        // Drafts written before the step named its picture.
        const load = store.load.bind(store);
        store.load = async key => {
          const record = await load(key);
          return { ...record, entries: record.entries.map(entry => ({ ...entry, resourceHashes: [] })) };
        };
      }
      ({ engine, kernel } = await replay(store, bytes, engine));
    };
    try {
      const number = await apply(kernel, 'Draw', create('shape', CREATED.rect));
      const edit = payload => set('shape', { annotationObjectNumber: number, ...payload });
      const first = written(await picture(kernel, 40), 'Links');
      await apply(kernel, 'Text', { forward: edit(first), back: edit({ ...CREATED.rect, contents: '', entries: { FWShapeText: null } }) });
      await apply(kernel, 'Text again', { forward: edit(written(await picture(kernel, 60), 'Rechts')), back: edit(first) });
      await restart();
      assert.equal(await textOf(engine), '(Rechts)');
      await kernel.undo();
      assert.equal(await textOf(engine), '(Links)');
      await restart();
      assert.equal(await textOf(engine), '(Links)');
      await kernel.redo();
      assert.equal(await textOf(engine), '(Rechts)');
      await kernel.undo();
      await kernel.undo();
      assert.ok(['()', undefined].includes(await textOf(engine)));
    } finally { await engine.close(); }
  });
}

test('the text of a text box with its own font comes back after a restart', async () => {
  const bytes = await sheet(), store = new MemoryCommandJournalStore();
  let { engine, kernel } = await open(bytes, store);
  try {
    const box = CREATED.freetext.bounds;
    await apply(kernel, 'Text box', create('box', { ...CREATED.freetext,
      textOverlay: { resourceHash: await picture(kernel, 80), apBounds: box, inkBounds: box } }));
    ({ engine, kernel } = await replay(store, bytes, engine));
    assert.equal(await textOf(engine, 'box'), '(Printed text box)');
  } finally { await engine.close(); }
});

// Found live 2026-12-26: a text box set to a font of the library, then Ctrl+Z: "This imported FreeText has a custom appearance". Every
// further Ctrl+Z met the same step.
for (const restart of [false, true]) {
  test('Undo takes the font of a text box back, Redo brings it again' + (restart ? ', after a restart' : ''), async () => {
    const bytes = await sheet(), store = new MemoryCommandJournalStore();
    let { engine, kernel } = await open(bytes, store);
    try {
      const box = CREATED.freetext.bounds, record = family => '(' + JSON.stringify({ v: 1, kind: 'textbox', family }).replaceAll('(', '\\(') + ')';
      const plain = { ...CREATED.freetext, entries: { NM: '(fwtb-probe)', FWTextBox: record('Helvetica'), RC: null, DS: null } };
      const number = await apply(kernel, 'Text box', create('box', plain));
      const edit = payload => set('box', { annotationObjectNumber: number, ...payload });
      const own = { ...plain, textOverlay: { resourceHash: await picture(kernel, 80), apBounds: box, inkBounds: box },
        entries: { ...plain.entries, FWTextBox: record('Montserrat'), DS: '(font: 11pt Montserrat)' } };
      await apply(kernel, 'Font', { forward: edit(own), back: edit(plain) });
      // The saved file: its text, whether the font is named, and whether the picture of the text is drawn (it is a form of its own).
      const file = async () => {
        const pdf = await PDFLib.PDFDocument.load(new Uint8Array((await engine.export()).bytes), { updateMetadata: false });
        const dict = pdf.getPage(0).node.Annots().lookup(0, PDFLib.PDFDict), get = key => dict.lookup(PDFLib.PDFName.of(key));
        const forms = get('AP').lookup(PDFLib.PDFName.of('N')).dict.lookup(PDFLib.PDFName.of('Resources'))?.lookup(PDFLib.PDFName.of('XObject'));
        return { text: get('Contents').decodeText(), font: Boolean(get('DS')), picture: Boolean(forms?.keys().length) };
      };
      const ours = { text: 'Printed text box', font: true, picture: true }, standard = { ...ours, font: false, picture: false };
      assert.deepEqual(await file(), ours);
      if (restart) ({ engine, kernel } = await replay(store, bytes, engine));
      await kernel.undo();
      assert.deepEqual(await file(), standard);
      await kernel.redo();
      assert.deepEqual(await file(), ours);
      await kernel.undo();
      await kernel.undo();
      assert.equal((await page(engine)).annotations.some(item => item.stableId === 'box'), false);
    } finally { await engine.close(); }
  });
}
