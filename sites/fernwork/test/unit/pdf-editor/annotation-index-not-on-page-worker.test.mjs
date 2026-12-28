// A change that names an annotation by an index its page does not have (it came from another page's list) is refused
// before anything is written: the document stays open and can be edited and saved. It was locked until 2026-12-24.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { annotationSet, effectOf, nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const square = { subtypeName: 'square', bounds: { left: 40, bottom: 40, right: 140, top: 90 }, strokeColor: '#ff0000', opacity: 1 };

test('an annotation index the page does not have is refused, the session stays usable', async t => {
  const worker = await nativeAnnotationWorker(t);
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 200]);
  pdf.addPage([300, 200]);
  const session = worker.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const drawn = effectOf(await worker.apply(session, [annotationSet('one', square, 0)]), 'one');
  const revision = session.revision;
  // With entries of its own (a shape with text brings its appearance too) the change skips the page's preflight.
  await assert.rejects(worker.apply(session, [annotationSet('one', { ...square, entries: { NM: '(one)' }, annotationIndex: drawn.annotationIndex,
    annotationObjectNumber: drawn.objectNumber }, 1)]), error => error.code === 'transaction-rejected' && /not on this page/u.test(error.message));
  assert.equal(Boolean(session.tainted), false);
  assert.equal(session.revision, revision);
  await worker.apply(session, [annotationSet('two', square, 1)]);
  const pages = (await worker.read(session, { pageIndexes: [0, 1] })).pages.map(page => page.annotations.length);
  assert.deepEqual(pages, [1, 1]);
  assert.ok(worker.save(session).byteLength > 0);
});
