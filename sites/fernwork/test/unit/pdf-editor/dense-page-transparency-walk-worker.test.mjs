// erstedit (2026-12-12): whether a page has anything transparent decides whether its edits need the content regeneration
// check (a raster probe of the page before and after a private rewrite). The walk over the page's objects gave up at the
// inspection ceiling (maxObjectsPerPage, 50 000) and then counted the page as transparent; but a page over that ceiling is
// edited too (inspected in batches). dense plan B's map (71 886 objects, none of them transparent) so waited minutes for
// the probe at its first edit. The walk now covers such a page: an opaque page over the ceiling is opaque and its edits
// need no probe; one transparent object after the ceiling still makes the page transparent and the edit is probed.
// The page here is small; the session's limits are lowered so that it is a page over the ceiling (inspected in batches).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

let shared = null;
async function worker(t) {
  shared ||= await inspectionWorker();
  t.after(() => shared.closeSessions());
  return shared;
}
test.after(() => shared?.close());

const STROKES = 120;
const BATCH = 50;

/** STROKES opaque short lines; optionally one translucent rectangle as the page's last object (after the ceiling). */
async function fixture({ translucentLast = false } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  if (translucentLast) page.drawRectangle({ x: 300, y: 650, width: 120, height: 80, color: rgb(0.1, 0.4, 0.8), opacity: 0.5 });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

for (const [name, translucentLast] of [['an opaque page', false], ['a page with one translucent object after the ceiling', true]]) {
  test(`erstedit: ${name} over the inspection ceiling is classified by all its objects; the first move is probed only if transparent`, async t => {
    const w = await worker(t);
    const session = w.open(await fixture({ translucentLast }));
    session.limits = { ...session.limits, maxObjectsPerPage: 60, maxObjectsPerInspectionBatch: BATCH };
    const first = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: 0, objectBatchSize: BATCH });
    assert.ok(first.inspectionBatch.nextCursor != null, 'the page comes in batches');
    assert.equal(session.sourceTransparentPages.has(0), translucentLast,
      translucentLast ? 'the translucent object after the ceiling makes the page transparent' : 'all objects opaque: not transparent');
    const path = first.objects.find(object => object.typeName === 'path' && !object.nested);
    assert.ok(path?.matrix, 'a path of the first batch');
    const m = path.matrix;
    const result = await w.api.applySessionTransaction(w.pdfium, session, { transactionId: 'move', revision: session.revision,
      payload: { commands: [{ commandId: 'move', type: 'object.transform', targetId: path.stableId,
        payload: { matrix: [m.a, m.b, m.c, m.d, m.e + 5, m.f + 3] } }] } });
    assert.equal(result.committedRevision, 1, 'the move is committed');
    const probes = result.diagnostics?.timing?.fidelityProbes || [];
    t.diagnostic(`fidelity probes: ${JSON.stringify(probes).slice(0, 300)}`);
    assert.equal(probes.length, translucentLast ? 1 : 0,
      translucentLast ? 'the transparent page is probed' : 'an opaque page needs no content regeneration probe');
  });
}
