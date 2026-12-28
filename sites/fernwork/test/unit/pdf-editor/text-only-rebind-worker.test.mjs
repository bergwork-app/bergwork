// U1c part 2, review finding F1: the text-only inspection of a page inspected in batches (payload.textOnly, a page over
// 50 000 objects) binds the page's text objects. After a commit moved object indexes on such a page (a delete, an
// insert, a change of paint order), it must find the text objects' existing bindings again and give a text object no
// second Stable ID: the line's key, the journal and the edit name one object by one identity.
// The page here is small; the session's limits are lowered so that it is a page over the limit (inspected in batches
// of 50, also by the worker's own inspections after a commit), the same code the worker takes for a 50 000-object page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts, beginMarkedContent, concatTransformationMatrix, drawObject, endMarkedContent,
  popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

let shared = null;
async function worker(t) {
  shared ||= await inspectionWorker({ extraExports: ['refreshSessionBindings'] });
  t.after(() => shared.closeSessions());
  return shared;
}
test.after(() => shared?.close());

const TEXTS = ['Erste Zeile', 'Zweite Zeile', 'Dritte Zeile', 'Vierte Zeile', 'Fuenfte Zeile'];
const STROKES = 120;
const BATCH = 50;

/** STROKES short lines (one path object each), then the texts at the end of the page's object list. */
async function fixture({ form = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  let embedded = null;
  if (form) {
    // A Form XObject with two shapes, as the page's first object (a drawing placed from another file).
    const source = pdf.addPage([200, 200]);
    source.drawRectangle({ x: 10, y: 10, width: 60, height: 40, color: rgb(0.8, 0.2, 0.2) });
    source.drawRectangle({ x: 100, y: 100, width: 50, height: 50, color: rgb(0.2, 0.2, 0.8) });
    embedded = await pdf.embedPage(source);
    pdf.removePage(0);
  }
  const page = pdf.addPage([595, 842]);
  if (embedded) page.drawPage(embedded, { x: 300, y: 500 });
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  TEXTS.forEach((text, index) => page.drawText(text, { x: 60 + index * 90, y: 700 - index * 20, size: 12, font }));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const localId = objectId => String(objectId ?? '').replace(/^p\d+:/u, '');

async function commit(w, session, id, command) {
  return w.api.applySessionTransaction(w.pdfium, session, { transactionId: id, revision: session.revision,
    payload: { commands: [{ commandId: id, ...command }] } });
}

/** The first batch and the text-only inspection, as the shell asks for a page over the limit. */
function openInBatches(w, session) {
  session.limits = { ...session.limits, maxObjectsPerPage: 60, maxObjectsPerInspectionBatch: BATCH };
  const first = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: 0, objectBatchSize: BATCH });
  assert.ok(first.inspectionBatch.nextCursor != null, 'the page comes in batches');
  const text = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true });
  return { first, text };
}

/** Each text object: one Stable ID (the one of `before`), and no other bound binding of the page names it. */
function assertOneIdPerText(session, objects, before, when) {
  const texts = objects.filter(object => object.typeName === 'text');
  assert.deepEqual(texts.map(object => object.text).sort(), [...TEXTS].sort(), `${when}: every text described`);
  for (const object of texts) {
    assert.equal(object.stableId, before.get(object.text), `${when}: "${object.text}" keeps its Stable ID`);
    const naming = [...session.bindings.values()].filter(binding => binding.pageIndex === 0 &&
      binding.kind === 'text' && binding.status === 'bound' && !binding.locator?.nested &&
      localId(binding.locator?.objectId) === localId(object.objectId));
    assert.deepEqual(naming.map(binding => binding.stableId), [object.stableId],
      `${when}: "${object.text}" is named by exactly one binding`);
  }
  const textBindings = [...session.bindings.values()].filter(binding => binding.pageIndex === 0 && binding.kind === 'text');
  assert.equal(textBindings.length, TEXTS.length, `${when}: no second text binding (${textBindings.map(b => b.stableId).join(', ')})`);
}

for (const [name, change] of [
  ['the first path deleted', first => ({ type: 'object.delete', targetId: first.stableId, payload: {} })],
  ['the first path moved to the front', (first, objects) => {
    const top = objects.at(-1);
    return { type: 'object.reorder', targetId: first.stableId,
      payload: { pageIndex: 0, destinationIndex: top.objectIndex, destinationStableId: top.stableId } };
  }],
  ['the first path duplicated', first => ({ type: 'object.duplicate', targetId: first.stableId,
    payload: { pageIndex: 0, newStableId: 'f1-copy', dx: 5, dy: 5 } })],
  ['the first two paths deleted together', (first, objects) => objects.filter(o => o.typeName === 'path').slice(0, 2)
    .map(path => ({ type: 'object.delete', targetId: path.stableId, payload: {} }))],
  ['a shape inserted and the first path deleted together', first => [
    { type: 'object.insert', targetId: 'f1-inserted-rect',
      payload: { pageIndex: 0, kind: 'rect', bounds: { left: 220, bottom: 760, right: 300, top: 800 }, fillColor: { r: 0, g: 128, b: 0, a: 255 } } },
    { type: 'object.delete', targetId: first.stableId, payload: {} },
  ]],
  ['a shape in a Form moved and the first path deleted together', (first, objects, batch) => {
    const child = batch.find(o => o.nested && o.typeName === 'path');
    assert.ok(child, 'a shape inside the Form');
    return [
      { type: 'object.transform', targetId: child.stableId,
        payload: { matrix: [child.matrix.a, child.matrix.b, child.matrix.c, child.matrix.d, child.matrix.e + 5, child.matrix.f] } },
      { type: 'object.delete', targetId: first.stableId, payload: {} },
    ];
  }],
]) {
  test(`F1: a text-only inspection after a commit that moved indexes (${name}) keeps one Stable ID per text`, async t => {
    const w = await worker(t);
    const withForm = name.includes('Form');
    const bytes = await fixture({ form: withForm });
    const session = w.open(bytes);
    const { first, text } = openInBatches(w, session);
    assert.equal(text.objects.length, TEXTS.length);
    const before = new Map(text.objects.map(object => [object.text, object.stableId]));
    assert.ok([...before.values()].every(Boolean));
    // The whole page as the shell knows it then: the first batch and the texts.
    const known = [...first.objects, ...text.objects].filter(object => !object.nested)
      .sort((a, b) => a.objectIndex - b.objectIndex);
    const firstPath = known.find(object => object.typeName === 'path');
    assert.equal(firstPath.objectIndex, withForm ? 1 : 0);
    const commands = [change(firstPath, known, first.objects)].flat();
    await w.api.applySessionTransaction(w.pdfium, session, { transactionId: 'change', revision: session.revision,
      payload: { commands: commands.map((command, index) => ({ commandId: `change-${index}`, ...command })) } });
    // How the commit left the text bindings: at the page's new epoch (moved along with their objects) or not.
    const epoch = session.pageEpochs.get(0) || 0;
    const stale = [...session.bindings.values()].filter(binding => binding.pageIndex === 0 && binding.kind === 'text' &&
      binding.pageEpoch !== epoch);
    t.diagnostic(`text bindings not carried over by the commit: ${stale.length}/${TEXTS.length}; at ` +
      stale.map(binding => binding.locator?.objectIndex).join(','));
    // The shell asks for the text objects again before it publishes the page after the commit.
    const again = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true });
    assertOneIdPerText(session, again.objects, before, 'text-only after the commit');
    // Later every batch is loaded (Load more): the same ids.
    const whole = [];
    for (let cursor = 0; cursor != null;) {
      const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
      whole.push(...answer.objects);
      cursor = answer.inspectionBatch.nextCursor;
    }
    assertOneIdPerText(session, whole, before, 'every batch after the commit');
  });
}

// Two coinciding text objects (the same text at the same place, a doubled label): after a commit that moved them, each
// binding finds its own object again; neither gets a second Stable ID and no other text takes one of theirs. (PDFium's
// text extraction gives the second no characters, so their fingerprints differ and the rebind is not ambiguous; where a
// rebind is ambiguous, the text-only inspection gives the contested objects no new Stable ID: refreshSessionBindings.)
test('F1: coinciding texts keep one Stable ID each through a commit that moved them', async t => {
  const w = await worker(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  page.drawText('Einzeln', { x: 60, y: 700, size: 12, font });
  page.drawText('Doppelt', { x: 300, y: 700, size: 12, font });
  page.drawText('Doppelt', { x: 300, y: 700, size: 12, font });
  const session = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const { first, text } = openInBatches(w, session);
  const ids = text.objects.map(object => object.stableId);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every(Boolean));
  const top = text.objects.at(-1);
  await commit(w, session, 'reorder', { type: 'object.reorder', targetId: first.objects[0].stableId,
    payload: { pageIndex: 0, destinationIndex: top.objectIndex, destinationStableId: top.stableId } });
  const bindingsBefore = [...session.bindings.keys()];
  const again = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true });
  assert.deepEqual(again.objects.map(object => object.stableId), ids, 'each text keeps its own id, in page order');
  assert.deepEqual(again.objects.map(object => object.objectIndex), text.objects.map(object => object.objectIndex - 1));
  assert.deepEqual([...session.bindings.keys()].filter(id => !bindingsBefore.includes(id)), [], 'no binding added');
  const textBindings = [...session.bindings.values()].filter(binding => binding.kind === 'text');
  assert.deepEqual(textBindings.map(binding => binding.status), ['bound', 'bound', 'bound']);
});

// The rebind of one text binding (inspectSessionBinding, also with the PDF.js text source) uses the text-only
// inspection with bindNew: false: it finds the page's text bindings again and binds no other object.
test('F1: the text-only inspection with bindNew: false binds no new object', async t => {
  const w = await worker(t);
  const session = w.open(await fixture());
  session.limits = { ...session.limits, maxObjectsPerPage: 60, maxObjectsPerInspectionBatch: BATCH };
  w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: 0, objectBatchSize: BATCH });
  const bindings = [...session.bindings.keys()];
  const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true, bindNew: false });
  assert.equal(answer.objects.length, TEXTS.length);
  assert.ok(answer.objects.every(object => !object.stableId), 'no text object got an id');
  assert.deepEqual([...session.bindings.keys()], bindings, 'the bindings are as before');
});

// Review N1: a recognised Fernwork text frame (a Form, projected as logical `text`) is not among the text-only
// inspection's candidates (top-level text objects only). Its binding must stay as it is: still bound to the frame, and
// the frame can be edited after the text-only inspection (it was MISSING and every edit of it was refused).
async function frameFixture(w) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('RAHMEN TEXT', { x: 90, y: 760, size: 24, font });
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  TEXTS.forEach((text, index) => page.drawText(text, { x: 60 + index * 90, y: 700 - index * 20, size: 12, font }));
  const session = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const target = w.inspect(session).objects.find(object => object.text === 'RAHMEN TEXT');
  const { left, right, top, bottom } = target.bounds;
  const result = await w.api.applySessionTransaction(w.pdfium, session, {
    transactionId: 'frame', revision: session.revision,
    payload: { commands: [{ commandId: 'frame', type: 'text-block.replace', targetId: target.stableId, payload: {
      pageIndex: 0, text: 'RAHMEN TEXT', sourceText: 'RAHMEN TEXT', textBlock: true, textFrame: false,
      complexText: false, fontOverride: false, fontSizeOverride: false, fontSize: 24, allowNaturalWidth: false,
      sourceFontName: 'Helvetica', pdfFontName: 'Helvetica',
      sourceX: left, sourceY: 842 - top, sourceW: right - left, sourceH: top - bottom,
      targetSourceX: left, targetSourceY: 842 - top, targetSourceW: right - left + 40, targetSourceH: top - bottom + 4,
      block: { width: right - left + 40, height: top - bottom + 4, fontSize: 24, lineHeight: 1.2, minFontSize: 4,
        align: 'left', verticalAlign: 'top', overflow: 'visible' },
    } }] },
  });
  assert.equal(result.committedRevision, 1, 'the text frame fixture is written');
  return new Uint8Array(w.api.saveDocument(w.pdfium, session.documentHandle));
}

for (const bindNew of [true, false]) {
  test(`N1: a text frame's binding stays the frame's through a text-only inspection after a commit (bindNew: ${bindNew})`, async t => {
    const w = await worker(t);
    const session = w.open(await frameFixture(w));
    session.limits = { ...session.limits, maxObjectsPerPage: 60, maxObjectsPerInspectionBatch: BATCH };
    const loaded = [];
    for (let cursor = 0; cursor != null;) {
      const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
      loaded.push(...answer.objects);
      cursor = answer.inspectionBatch.nextCursor;
    }
    const frame = loaded.find(object => object.textFrame === true && !object.nested);
    assert.ok(frame?.stableId, 'the page has a recognised, bound text frame');
    assert.equal(session.bindings.get(frame.stableId).locator.typeName, 'form');
    const path = loaded.find(object => object.typeName === 'path' && !object.nested);
    const top = loaded.filter(object => !object.nested).at(-1);
    await commit(w, session, 'reorder', { type: 'object.reorder', targetId: path.stableId,
      payload: { pageIndex: 0, destinationIndex: top.objectIndex, destinationStableId: top.stableId } });
    w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true, bindNew });
    const binding = session.bindings.get(frame.stableId);
    assert.equal(binding.status, 'bound', 'the frame stays bound');
    assert.equal(binding.locator.typeName, 'form', 'to the frame, not to a text object');
    // The frame can be moved after it.
    const m = frame.matrix;
    const moved = await commit(w, session, 'move-frame', { type: 'object.transform', targetId: frame.stableId,
      payload: { matrix: [m.a, m.b, m.c, m.d, m.e + 10, m.f] } });
    assert.ok(moved.committedRevision > 0, 'the frame is edited');
    const after = [];
    for (let cursor = 0; cursor != null;) {
      const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
      after.push(...answer.objects);
      cursor = answer.inspectionBatch.nextCursor;
    }
    const frameAfter = after.find(object => object.stableId === frame.stableId);
    assert.equal(frameAfter?.textFrame, true, 'the frame keeps its id');
    assert.ok(Math.abs(frameAfter.bounds.left - frame.bounds.left - 10) < 0.5, 'and moved by 10 pt');
  });
}

// Review N3: two text objects that cannot be told apart even by their place (the same text, matrix and bounds). Real
// PDFium pages do not give such a pair (text extraction gives the second of two coinciding texts no characters, see the
// test above), so the pair is made from a real description and its copy at the next index: the old binding finds two
// equal candidates (ambiguous), and the text-only binding gives neither of them a Stable ID, a new or a foreign one.
test('N3: indistinguishable twin texts: neither gets a new or a foreign Stable ID', async t => {
  const w = await worker(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawLine({ start: { x: 20, y: 40 }, end: { x: 50, y: 46 }, thickness: 0.5, color: rgb(0, 0, 0) });
  page.drawText('Doppelt', { x: 300, y: 700, size: 12, font });
  const session = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const text = w.inspect(session).objects.find(object => object.typeName === 'text');
  const binding = session.bindings.get(text.stableId);
  assert.ok(binding);
  // A later epoch: the binding has to be found by its fingerprint (as after a commit that did not carry it along).
  session.pageEpochs.set(0, (session.pageEpochs.get(0) || 0) + 1);
  const strip = descriptor => { const copy = { ...descriptor }; delete copy.stableId; delete copy.bindingStatus; return copy; };
  const first = strip(text);
  const second = { ...strip(text), objectIndex: text.objectIndex + 1, objectId: `p0:o${text.objectIndex + 1}` };
  const bindingsBefore = [...session.bindings.keys()];
  w.api.refreshSessionBindings(session, 0, [first, second], {
    partialIndexes: new Set([first.objectIndex, second.objectIndex]), allTopLevelText: true });
  assert.equal(session.bindings.get(text.stableId).status, 'ambiguous', 'the old binding cannot choose');
  assert.deepEqual([first.stableId ?? null, second.stableId ?? null], [null, null], 'neither twin gets an id');
  assert.deepEqual([...session.bindings.keys()], bindingsBefore, 'no binding added');
});

// Before switching on the PDFium text source (Umbau ein2): on a page over the limit, a line the user underlined
// became a Fernwork text frame (a Form). The text-only inspection describes it as the line it is (kind 'frame', as in
// the whole page's inspection) with its binding's Stable ID, after the commit that made it and after a later one;
// without it the line had no hit area. The frame's binding stays the frame's, and no object gets a second id.
function frameLine(answer, text) {
  return (answer.textLines || []).filter(line => String(line.text).includes(text));
}

test('a text frame outside the loaded batches comes from the text-only inspection as its line, after commits too', async t => {
  const w = await worker(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  TEXTS.forEach((text, index) => page.drawText(text, { x: 60 + index * 90, y: 700 - index * 20, size: 12, font }));
  page.drawText('RAHMEN TEXT', { x: 90, y: 760, size: 24, font });
  const session = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const { first, text } = openInBatches(w, session);
  const target = text.objects.find(object => object.text === 'RAHMEN TEXT');
  assert.ok(target?.stableId, 'the line is known from the text-only inspection');
  assert.ok(target.objectIndex >= first.inspectionBatch.endIndex, 'and lies outside the first batch');
  const textIds = new Map(text.objects.filter(object => object.text !== 'RAHMEN TEXT').map(o => [o.text, o.stableId]));
  // The line becomes a frame (what Underline does through the text path).
  const { left, right, top, bottom } = target.bounds;
  const made = await commit(w, session, 'frame', { type: 'text-block.replace', targetId: target.stableId, payload: {
    pageIndex: 0, text: 'RAHMEN TEXT', sourceText: 'RAHMEN TEXT', textBlock: true, textFrame: false,
    complexText: false, fontOverride: false, fontSizeOverride: false, fontSize: 24, allowNaturalWidth: false,
    sourceFontName: 'Helvetica', pdfFontName: 'Helvetica',
    sourceX: left, sourceY: 842 - top, sourceW: right - left, sourceH: top - bottom,
    targetSourceX: left, targetSourceY: 842 - top, targetSourceW: right - left + 40, targetSourceH: top - bottom + 4,
    block: { width: right - left + 40, height: top - bottom + 4, fontSize: 24, lineHeight: 1.2, minFontSize: 4,
      align: 'left', verticalAlign: 'top', overflow: 'visible' },
  } });
  assert.ok(made.committedRevision > 0, 'the frame is written');
  const frameBindings = () => [...session.bindings.values()].filter(binding => binding.pageIndex === 0 &&
    binding.kind === 'text' && binding.locator?.typeName === 'form' && !binding.locator.nested);
  const check = (answer, when) => {
    const lines = frameLine(answer, 'RAHMEN TEXT');
    assert.equal(lines.length, 1, `${when}: one line for the frame (${JSON.stringify(lines.map(l => l.kind))})`);
    const [line] = lines;
    assert.equal(line.kind, 'frame', `${when}: the line is the frame`);
    const bound = frameBindings().filter(binding => binding.status === 'bound');
    assert.equal(bound.length, 1, `${when}: one frame binding, bound (${frameBindings().map(b => b.status)})`);
    assert.equal(line.stableId, bound[0].stableId, `${when}: the line carries the frame's Stable ID`);
    const object = answer.objects.find(o => o.stableId === line.stableId);
    assert.equal(object?.textFrame, true, `${when}: the frame's description is in the answer`);
    for (const other of answer.objects.filter(o => o.typeName === 'text' && !o.nested && !o.textFrame)) {
      assert.equal(other.stableId, textIds.get(other.text), `${when}: "${other.text}" keeps its id`);
    }
    const ids = answer.objects.map(o => o.stableId).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `${when}: no id twice`);
    return { line, object };
  };
  const afterFrame = check(w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true }), 'after the frame');
  // A later commit (the frame moved by 10 pt): the same frame, the same id, moved.
  const m = afterFrame.object.matrix;
  const moved = await commit(w, session, 'move-frame', { type: 'object.transform', targetId: afterFrame.line.stableId,
    payload: { matrix: [m.a, m.b, m.c, m.d, m.e + 10, m.f] } });
  assert.ok(moved.committedRevision > made.committedRevision, 'the frame is moved');
  const afterMove = check(w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true }), 'after the move');
  assert.equal(afterMove.line.stableId, afterFrame.line.stableId);
  assert.ok(Math.abs(afterMove.object.bounds.left - afterFrame.object.bounds.left - 10) < 0.5, 'moved by 10 pt');
  // With bindNew: false (the rebind of one binding) the frame is found again, too.
  check(w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true, bindNew: false }), 'bindNew: false');
  // Every batch loaded later: the frame keeps its id; no binding was added for it or its children.
  const bindingsBefore = [...session.bindings.keys()];
  const whole = [];
  for (let cursor = 0; cursor != null;) {
    const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
    whole.push(...answer.objects);
    cursor = answer.inspectionBatch.nextCursor;
  }
  assert.equal(whole.find(o => o.textFrame === true && !o.nested)?.stableId, afterFrame.line.stableId, 'the batches agree');
  assert.equal(frameBindings().length, 1, 'still one frame binding');
  assert.deepEqual([...session.bindings.keys()].filter(id => !bindingsBefore.includes(id) &&
    session.bindings.get(id).kind === 'text'), [], 'no text binding added by the batches');
});

// A reopened file with a frame beyond the first batch: the text-only inspection binds the frame (a new id), and the
// batch that brings it later finds that binding again instead of giving it a second id.
test('a reopened frame outside the first batch is bound once by the text-only inspection', async t => {
  const w = await worker(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  page.drawText('RAHMEN TEXT', { x: 90, y: 760, size: 24, font });
  const maker = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const target = w.inspect(maker).objects.find(object => object.text === 'RAHMEN TEXT');
  const { left, right, top, bottom } = target.bounds;
  await commit(w, maker, 'frame', { type: 'text-block.replace', targetId: target.stableId, payload: {
    pageIndex: 0, text: 'RAHMEN TEXT', sourceText: 'RAHMEN TEXT', textBlock: true, textFrame: false,
    complexText: false, fontOverride: false, fontSizeOverride: false, fontSize: 24, allowNaturalWidth: false,
    sourceFontName: 'Helvetica', pdfFontName: 'Helvetica',
    sourceX: left, sourceY: 842 - top, sourceW: right - left, sourceH: top - bottom,
    targetSourceX: left, targetSourceY: 842 - top, targetSourceW: right - left + 40, targetSourceH: top - bottom + 4,
    block: { width: right - left + 40, height: top - bottom + 4, fontSize: 24, lineHeight: 1.2, minFontSize: 4,
      align: 'left', verticalAlign: 'top', overflow: 'visible' },
  } });
  const session = w.open(new Uint8Array(w.api.saveDocument(w.pdfium, maker.documentHandle)));
  const { first, text } = openInBatches(w, session);
  const lines = frameLine(text, 'RAHMEN TEXT');
  assert.deepEqual(lines.map(line => line.kind), ['frame'], 'the frame is one line');
  assert.ok(lines[0].stableId, 'with an id');
  const frame = text.objects.find(o => o.stableId === lines[0].stableId);
  assert.ok(frame.objectIndex >= first.inspectionBatch.endIndex, 'outside the first batch');
  const whole = [];
  for (let cursor = 0; cursor != null;) {
    const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
    whole.push(...answer.objects);
    cursor = answer.inspectionBatch.nextCursor;
  }
  assert.equal(whole.find(o => o.textFrame === true && !o.nested)?.stableId, lines[0].stableId, 'the batch keeps the id');
  const frameBindings = [...session.bindings.values()].filter(binding => binding.kind === 'text' &&
    binding.locator?.typeName === 'form' && !binding.locator.nested);
  assert.deepEqual(frameBindings.map(binding => binding.stableId), [lines[0].stableId], 'one frame binding');
});

// Review ein-2 G2: a top-level Form with the text-frame mark that is no frame (here two shapes, no text). The text-only
// inspection describes it (its mark makes it a candidate); a new Stable ID for it on every text-only inspection (after
// every commit) made the session's bindings grow, and the batch that later brought it kept only the oldest.
test('G2: a marked Form that is no text frame gets no new Stable ID from text-only inspections', async t => {
  const w = await worker(t);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const source = pdf.addPage([200, 200]);
  source.drawRectangle({ x: 10, y: 10, width: 60, height: 40, color: rgb(0.8, 0.2, 0.2) });
  source.drawRectangle({ x: 100, y: 100, width: 50, height: 50, color: rgb(0.2, 0.2, 0.8) });
  const embedded = await pdf.embedPage(source);
  pdf.removePage(0);
  const page = pdf.addPage([595, 842]);
  for (let index = 0; index < STROKES; index += 1) {
    const x = 20 + (index % 12) * 45, y = 40 + Math.floor(index / 12) * 40;
    page.drawLine({ start: { x, y }, end: { x: x + 30, y: y + 6 }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  TEXTS.forEach((text, index) => page.drawText(text, { x: 60 + index * 90, y: 700 - index * 20, size: 12, font }));
  const name = page.node.newXObject('FWMarked', embedded.ref);
  page.pushOperators(beginMarkedContent(PDFName.of('FWTextFrame')), pushGraphicsState(),
    concatTransformationMatrix(1, 0, 0, 1, 300, 500), drawObject(name), popGraphicsState(), endMarkedContent());
  const session = w.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const { first, text } = openInBatches(w, session);
  const marked = text.objects.filter(object => !object.nested && (object.nativeTypeName || object.typeName) === 'form');
  assert.ok(marked.length <= 1, 'at most the marked Form');
  assert.ok(!marked.some(object => object.textFrame === true), 'the marked Form is no frame (the test proves nothing)');
  const formBindings = () => [...session.bindings.values()].filter(binding => binding.pageIndex === 0 &&
    binding.locator?.typeName === 'form' && !binding.locator.nested).map(binding => binding.stableId);
  const before = formBindings();
  const textIds = new Map(text.objects.filter(o => o.typeName === 'text').map(o => [o.text, o.stableId]));
  const answers = [];
  for (let round = 0; round < 3; round += 1) {
    const target = text.objects.find(o => o.text === TEXTS[0]);
    await commit(w, session, `move-${round}`, { type: 'object.transform', targetId: target.stableId,
      payload: { matrix: [target.matrix.a, target.matrix.b, target.matrix.c, target.matrix.d, target.matrix.e + round + 1, target.matrix.f] } });
    answers.push(w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true }));
  }
  assert.deepEqual(formBindings(), before, `no new binding for the marked Form (${before.length} -> ${formBindings().length})`);
  for (const answer of answers) {
    for (const o of answer.objects.filter(o => o.typeName === 'text')) assert.equal(o.stableId, textIds.get(o.text), `"${o.text}" keeps its id`);
    const ids = answer.objects.map(o => o.stableId).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, 'no id twice');
    assert.deepEqual(answer.objects.filter(o => !o.stableId).map(o => o.objectId), [], 'every object in the answer is bound');
  }
  // Every batch loaded later: the Form has one binding, bound, and its id is the batch's.
  const whole = [];
  for (let cursor = 0; cursor != null;) {
    const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: BATCH });
    whole.push(...answer.objects);
    cursor = answer.inspectionBatch.nextCursor;
  }
  const form = whole.find(o => !o.nested && (o.nativeTypeName || o.typeName) === 'form');
  assert.ok(form?.stableId, 'the batches describe the Form');
  assert.deepEqual(formBindings(), [form.stableId], 'one binding for the Form, the batch\'s');
  assert.ok(first, 'first batch');
});
