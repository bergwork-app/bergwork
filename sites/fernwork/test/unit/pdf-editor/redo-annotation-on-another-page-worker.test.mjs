// Everything undone and redone with an annotation that was drawn and then taken to another page. A step undone before it
// was drawn had used up object numbers, so the Redo draws it with another number than the move names: the move looked for
// the old one in the middle of the change and the document was locked (random runs of 2026-12-25, "Redo did not work").
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const freeText = contents => ({ subtypeName: 'freetext', bounds: { left: 100, bottom: 150, right: 200, top: 180 }, contents, opacity: 1,
  fontColor: '#111111', fontSize: 11, fontFamily: 4 });
const kinds = {
  comment: { subtypeName: 'text', bounds: { left: 40, bottom: 100, right: 64, top: 124 }, contents: 'Hello', title: 'T', color: '#facc15', opacity: 1 },
  rectangle: { subtypeName: 'square', bounds: { left: 40, bottom: 40, right: 140, top: 90 }, strokeColor: '#ff0000', opacity: 1, contents: 'Hello' },
};

for (const [name, drawn] of Object.entries(kinds)) {
  test(`${name}: drawn, taken to page 2, everything undone and redone`, async t => {
    const worker = await nativeAnnotationWorker(t);
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 200]);
    pdf.addPage([300, 200]);
    const session = worker.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
    let sequence = 0;
    const run = (commands, resourceHashes = []) => {
      sequence += 1;
      return worker.runtime.applySessionTransaction(worker.pdfium, session, { transactionId: `x${sequence}`, revision: session.revision,
        payload: { resourceHashes, commands: commands.map((command, index) => ({ commandId: `c${sequence}-${index}`, type: 'annotation.set', ...command })) } });
    };
    const keep = async () => {
      const bytes = worker.save(session), hash = createHash('sha256').update(bytes).digest('hex');
      await worker.runtime.putSessionResource(worker.pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: [...session.pageIds], bindings: [] });
      return hash;
    };
    const restore = hash => run([{ type: 'document.restore-snapshot', targetId: 'document',
      payload: { resourceHash: hash, pageIds: [...session.pageIds] } }], [hash]);
    const pages = async () => (await worker.read(session, { pageIndexes: [0, 1] })).pages
      .map(page => page.annotations.map(item => String(item.contents ?? item.entries?.Contents ?? '').replace(/[()]/g, '')).sort());
    const numberOf = result => result.effects[0].objectNumber;

    const first = [{ targetId: 'first', payload: { pageIndex: 0, ...freeText('First') } }];
    const draw = [{ targetId: 'moved', payload: { pageIndex: 0, ...drawn } }];
    const start = await keep();
    await run(first);
    const dropped = numberOf(await run([{ targetId: 'dropped', payload: { pageIndex: 0, ...freeText('Dropped') } }]));
    await run([{ targetId: 'dropped', payload: { pageIndex: 0, deleted: true, annotationObjectNumber: dropped } }]);
    const number = numberOf(await run(draw));
    const beforeMove = await keep();
    const move = [
      { targetId: 'moved', payload: { pageIndex: 0, transfer: true, annotationObjectNumber: number, translate: { dx: 10, dy: 5 } } },
      { targetId: 'moved', payload: { pageIndex: 0, transfer: true, annotationObjectNumber: number, deleted: true, removeObjectNumbers: [number] } },
      { targetId: 'moved', payload: { pageIndex: 1, transfer: true, annotationObjectNumber: number, reattach: [{ objectNumber: number, annotationIndex: 0 }] } },
    ];
    await run(move);
    const done = await pages();
    assert.deepEqual(done, [['First'], ['Hello']]);

    await restore(beforeMove);
    await run([{ targetId: 'moved', payload: { pageIndex: 0, deleted: true, annotationObjectNumber: number } }]);
    await restore(start);
    assert.deepEqual(await pages(), [[], []]);

    await run(first);
    assert.notEqual(numberOf(await run(draw)), number, 'drawn anew it has another number');
    const again = await run(move);
    assert.deepEqual(await pages(), done);
    assert.equal(Boolean(session.tainted), false);
    assert.equal(again.effects.find(effect => effect.action === 'annotation.insert').stableId, 'moved');
    assert.ok(worker.save(session).byteLength > 0);
  });
}

// No other page needed: the number the change names is the next shape's by then. That one was overwritten, without a word.
for (const withIndex of [true, false]) {
  test(`two shapes drawn anew by Redo: a new colour reaches the one it was given to${withIndex ? ' (with its place in the list)' : ''}`, async t => {
    const worker = await nativeAnnotationWorker(t);
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 200]);
    const session = worker.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
    let sequence = 0;
    const run = (targetId, payload, extra = {}) => {
      sequence += 1;
      return worker.runtime.applySessionTransaction(worker.pdfium, session, { transactionId: `y${sequence}`, revision: session.revision,
        payload: { resourceHashes: [], commands: [{ commandId: `y${sequence}`, type: 'annotation.set', targetId, payload }], ...extra } });
    };
    const square = (left, strokeColor, contents) => ({ pageIndex: 0, subtypeName: 'square', bounds: { left, bottom: 40, right: left + 60, top: 90 }, strokeColor, opacity: 1, contents });
    const shapes = async () => (await worker.read(session, { pageIndexes: [0] })).pages[0].annotations
      .map(item => `${item.entries.Contents} ${item.entries.C.replace(/[[\]]/g, '').trim()}`);
    const bytes = worker.save(session), hash = createHash('sha256').update(bytes).digest('hex');
    await worker.runtime.putSessionResource(worker.pdfium, session, { hash, kind: 'pdf-snapshot', bytes, pageIds: [...session.pageIds], bindings: [] });
    const dropped = (await run('dropped', square(200, '#000000', 'dropped'))).effects[0].objectNumber;
    await run('dropped', { pageIndex: 0, deleted: true, annotationObjectNumber: dropped });
    const number = (await run('a', square(20, '#ff0000', 'A'))).effects[0].objectNumber;
    await run('b', square(100, '#ff0000', 'B'));
    const recolour = { ...square(20, '#0000ff', 'A'), annotationObjectNumber: number, ...(withIndex ? { annotationIndex: 0 } : {}) };
    await run('a', recolour);
    assert.deepEqual(await shapes(), ['(A) 0 0 1', '(B) 1 0 0']);

    await run('document', {}, { resourceHashes: [hash], commands: [{ commandId: 'back', type: 'document.restore-snapshot', targetId: 'document',
      payload: { resourceHash: hash, pageIds: [...session.pageIds] } }] });
    await run('a', square(20, '#ff0000', 'A'));
    assert.equal((await run('b', square(100, '#ff0000', 'B'))).effects[0].objectNumber, number, 'the second one has the old number of the first');
    await run('a', recolour);
    assert.deepEqual(await shapes(), ['(A) 0 0 1', '(B) 1 0 0']);
  });
}
