// U1b: the worker side of `textSource=pdfium` (pdfium-worker.js): a line of the page's line list is bound by its
// members' Stable IDs (bindSessionTextLineMembers, no text search), and a page inspected in batches gets its lines
// with the last batch (progressiveTextLineSources).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { wordLikeFixture } from '../../helpers/text-line-fixtures.mjs';

let shared = null;
async function worker(t) {
  shared ||= await inspectionWorker({ extraExports: ['bindSessionTextLineMembers', 'bindSessionSemanticTextWithCapabilities', 'enqueueSessionOperation'] });
  t.after(() => shared.closeSessions());
  return shared;
}
test.after(() => shared?.close());

const fixture = async name => new Uint8Array(Buffer.from(
  await readFile(new URL(`../../fixtures/${name}.pdf.base64`, import.meta.url), 'utf8'), 'base64'));

test('a page inspected in batches gets the whole page\'s lines with its last batch, none before', async t => {
  const w = await worker(t);
  const bytes = await fixture('office-report');
  const whole = w.inspect(w.open(bytes));
  const session = w.open(bytes);
  const answers = [];
  let cursor = 0;
  while (cursor != null) {
    const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: 7 });
    answers.push(answer);
    cursor = answer.inspectionBatch.nextCursor;
  }
  assert.ok(answers.length > 2, 'the fixture needs several batches');
  assert.ok(answers.slice(0, -1).every(answer => answer.textLines === undefined));
  const last = answers.at(-1);
  assert.deepEqual(last.textLines.map(line => [line.text, line.members.length]),
    whole.textLines.map(line => [line.text, line.members.length]));
  const ids = new Set(answers.flatMap(answer => answer.objects.map(object => object.stableId)).filter(Boolean));
  assert.ok(last.textLines.every(line => ids.has(line.stableId)), 'each line names an object of the batches');
  assert.equal(session.progressiveTextLines.size, 0, 'nothing is kept after the last batch');

  // A batch out of order (no batch from 0 before it) gives no lines.
  const other = w.open(bytes);
  const skipped = w.api.inspectSessionPage(w.pdfium, other, { pageIndex: 0, objectCursor: 7, objectBatchSize: 1000 });
  assert.equal(skipped.inspectionBatch.complete, true);
  assert.equal(skipped.textLines, undefined);
});

test('a line of several objects is bound by its member ids: the carrier gets the group, no text is searched', async t => {
  const w = await worker(t);
  const session = w.open(await wordLikeFixture());
  const inspection = w.inspect(session);
  const line = inspection.textLines.find(entry => entry.kind === 'text' && entry.members.length > 1 &&
    entry.members.every(member => member.stableId));
  assert.ok(line, 'the Word-like fixture has a line of several objects');
  const memberStableIds = line.members.map(member => member.stableId);
  const revision = session.revision;
  // A text that matches nothing on the page: the member path never compares text.
  const result = await w.api.bindSessionSemanticTextWithCapabilities(w.pdfium, session, {
    pageIndex: 0, carrierStableId: line.stableId, memberStableIds, semanticText: true, sourceText: 'ZZZ never on the page',
  });
  assert.equal(result.stableId, line.stableId);
  assert.equal(result.memberCount, memberStableIds.length);
  assert.equal(session.revision, revision, 'binding is read only');
  const group = session.bindings.get(line.stableId).logicalTextGroup;
  assert.equal(group.members.length, memberStableIds.length);
  assert.deepEqual(group.members.map(member => member.locator.objectId), line.members.map(member => member.locator.objectId));
  // The next inspection keeps the group and lists the line under the same carrier.
  const again = w.inspect(session);
  const same = again.textLines.find(entry => entry.stableId === line.stableId);
  assert.equal(same.members.length, memberStableIds.length);
  assert.equal(same.text, line.text);
  // The carrier now shows the whole line; its other members are not listed again as a second line.
  const memberIds = new Set(line.members.map(member => member.locator.objectId));
  assert.deepEqual(again.textLines.filter(entry => entry.members.some(member => memberIds.has(member.locator.objectId)))
    .map(entry => entry.stableId), [line.stableId]);
});

test('a member that is not bound rejects the line; no binding changes', async t => {
  const w = await worker(t);
  const session = w.open(await wordLikeFixture());
  const inspection = w.inspect(session);
  const line = inspection.textLines.find(entry => entry.kind === 'text' && entry.members.length > 1);
  const before = JSON.stringify([...session.bindings.values()]);
  assert.throws(() => w.api.bindSessionTextLineMembers(w.pdfium, session, {
    pageIndex: 0, carrierStableId: line.stableId, memberStableIds: [line.stableId, 'pdf-object-unknown'],
  }), /not bound to exactly one PDF object/u);
  assert.throws(() => w.api.bindSessionTextLineMembers(w.pdfium, session, {
    pageIndex: 0, carrierStableId: 'elsewhere', memberStableIds: line.members.map(member => member.stableId),
  }), /carrier/u);
  assert.equal(JSON.stringify([...session.bindings.values()]), before);
});

// U1c part 2: a page inspected in batches gets its lines from a text-only inspection (payload.textOnly), without its
// batches: the same lines under the same Stable IDs as the batches give, and the batches loaded later keep those IDs.
test('a text-only inspection gives the page\'s lines and binds only its text objects; later batches keep the ids', async t => {
  const w = await worker(t);
  const bytes = await fixture('office-report');
  const whole = w.inspect(w.open(bytes));
  const session = w.open(bytes);
  const first = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: 0, objectBatchSize: 7 });
  assert.equal(first.textLines, undefined);
  const text = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true });
  assert.equal(text.textOnlyInspection, true);
  assert.ok(text.objects.length > 0 && text.objects.every(object => object.typeName === 'text'), 'text objects only');
  assert.equal(text.inspectionBatch.complete, false, 'never the page\'s inspection');
  assert.deepEqual(text.textLines.map(line => [line.text, line.members.length]),
    whole.textLines.map(line => [line.text, line.members.length]));
  const ids = new Map(text.objects.map(object => [object.objectId, object.stableId]));
  let cursor = first.inspectionBatch.nextCursor;
  const later = [...first.objects];
  while (cursor != null) {
    const answer = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor, objectBatchSize: 7 });
    later.push(...answer.objects);
    cursor = answer.inspectionBatch.nextCursor;
  }
  const changed = later.filter(object => ids.has(object.objectId) && ids.get(object.objectId) !== object.stableId);
  assert.deepEqual(changed.map(object => object.objectId), [], 'the batches keep the text objects\' ids');
});

// A multi-object line beyond the first batch. Its carrier is first located
// without extracted text. Checking its fingerprint against the text page
// forces both the first-batch and text-only reinspection before the retry.
async function progressiveLine(w) {
  const session = w.open(await wordLikeFixture());
  session.limits = { ...session.limits, maxObjectsPerPage: 6, maxObjectsPerInspectionBatch: 3 };
  const first = w.inspect(session).inspectionBatch;
  assert.equal(first.nextCursor, 3);
  const text = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, textOnly: true });
  const line = text.textLines.find(entry => entry.text.includes('Sehr'));
  const ids = line.members.map(member => member.stableId);
  assert.ok(ids.length > 1 && ids.every(Boolean));
  const bind = () => w.api.bindSessionTextLineMembers(w.pdfium, session,
    { pageIndex: 0, carrierStableId: line.stableId, memberStableIds: ids });
  return { session, line, ids, bind, cursor: first.nextCursor };
}

// Count actual native calls. Check ownership before forwarding a close to
// PDFium, so a duplicate close fails here instead of corrupting the heap.
function traceBinding(t, pdfium, duringTextRead) {
  const pages = new Set(), texts = new Map(), events = [];
  let inject = duringTextRead;
  function observe(name, run) {
    const original = pdfium[name].bind(pdfium);
    t.mock.method(pdfium, name, (...args) => run(original, ...args));
  }
  observe('FPDF_LoadPage', (load, ...args) => {
    const page = load(...args);
    assert.ok(page && !pages.has(page));
    pages.add(page);
    events.push('open');
    return page;
  });
  observe('FPDFText_LoadPage', (load, page) => {
    assert.ok(pages.has(page));
    const text = load(page);
    assert.ok(text && !texts.has(text));
    texts.set(text, page);
    events.push('text');
    return text;
  });
  // The first batch can use cached descriptors without a native GetObject.
  // Both locator reads and the two inspections still check the object count.
  let checks = 0;
  observe('FPDFPage_CountObjects', (count, page) => {
    if ([...texts.values()].includes(page)) checks++;
    return count(page);
  });
  observe('FPDFPage_GetObject', (get, page, index) => {
    if (texts.size && pages.has(page)) {
      if (inject) {
        const callback = inject;
        inject = null;
        callback();
        assert.ok(pages.has(page) && [...texts.values()].includes(page), 'outer binding still owns both handles');
      }
    }
    return get(page, index);
  });
  observe('FPDFText_ClosePage', (close, text) => {
    assert.ok(texts.delete(text));
    events.push('close text');
    return close(text);
  });
  observe('FPDF_ClosePage', (close, page) => {
    assert.ok(![...texts.values()].includes(page));
    assert.ok(pages.delete(page));
    events.push('close');
    return close(page);
  });
  return { events, checks: () => checks };
}

test('one page load per line binding through fingerprint fallback and concurrent Load more', async t => {
  const w = await worker(t);
  const { session, line, ids, bind, cursor } = await progressiveLine(w);
  let more, bindingEvents, bindingChecks;
  const trace = traceBinding(t, w.pdfium, () => {
    more = w.api.enqueueSessionOperation(session, () => {
      bindingEvents = trace.events.slice();
      bindingChecks = trace.checks();
      return w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: cursor });
    });
  });
  const result = await w.api.enqueueSessionOperation(session, bind);
  const batch = await more;
  assert.equal(result.stableId, line.stableId);
  assert.equal(result.memberCount, ids.length);
  assert.equal(batch.inspectionBatch.nextCursor, cursor + 3);
  assert.deepEqual(batch.objects.map(object => object.stableId), ids.slice(0, 3));
  assert.equal(bindingEvents.filter(e => e === 'open').length, 1, 'FPDF_LoadPage per binding');
  assert.ok(bindingChecks >= 4, 'both locator reads and both progressive reinspection passes ran');
  assert.deepEqual(bindingEvents, ['open', 'text', 'close text', 'close']);
  assert.equal(session.revision, 0);
});

test('a nested line binding has its own page and cannot release the outer handles', async t => {
  const w = await worker(t);
  const outer = await progressiveLine(w);
  const inner = await progressiveLine(w);
  const trace = traceBinding(t, w.pdfium, () => assert.equal(inner.bind().stableId, inner.line.stableId));
  assert.equal(outer.bind().stableId, outer.line.stableId);
  assert.deepEqual(trace.events, ['open', 'text', 'open', 'text', 'close text', 'close', 'close text', 'close']);
});

test('a failed locator read releases text before its page and a retry starts clean', async t => {
  const w = await worker(t);
  const { bind, line } = await progressiveLine(w);
  const trace = traceBinding(t, w.pdfium, () => { throw new Error('locator interrupted'); });
  assert.throws(bind, /locator interrupted/);
  assert.deepEqual(trace.events, ['open', 'text', 'close text', 'close']);
  assert.equal(bind().stableId, line.stableId);
});
