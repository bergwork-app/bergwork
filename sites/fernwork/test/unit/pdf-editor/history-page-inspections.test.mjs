import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  historyEffectsPatchLocally,
  inspectHistoryDirtyPages,
  mergeProjectedHistoryPages,
  projectHistoryPageInspections,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/history-page-inspections.js';

test('projected history pages merge into latest state without resurrecting removed pages', () => {
  const latest = {
    id:'doc', metadata:{ concurrent:true }, pages:[{ id:'kept' }],
    scene:{ pdfiumObjectIndex:{ pages:{ kept:{ old:true }, untouched:{ retained:true } } } },
  };
  const projected = {
    id:'stale', pages:[{ id:'kept' }, { id:'removed' }],
    scene:{ pdfiumObjectIndex:{ status:'available', engine:'pdfium', pages:{
      kept:{ fresh:true }, removed:{ mustNotReturn:true },
    } } },
  };
  const merged = mergeProjectedHistoryPages(latest, projected, ['kept', 'removed']);
  assert.deepEqual(merged.metadata, { concurrent:true });
  assert.deepEqual(merged.pages, [{ id:'kept' }]);
  assert.deepEqual(merged.scene.pdfiumObjectIndex.pages, {
    kept:{ fresh:true }, untouched:{ retained:true },
  });
});

test('history hydration inspects and runtime-publishes every dirty page but projects the scene once', async () => {
  const pages = Array.from({ length: 286 }, (_, index) => ({ id:`page-${index}`, sourceIndex:index, rotation:0 }));
  const calls = [], runtimePublishes = [];
  const inspections = await inspectHistoryDirtyPages({
    pages,
    dirtyPageIds:pages.map(page => page.id),
    inspectPage:async page => { calls.push(page.id); return { pageId:page.id, rotation:1, objectCount:page.sourceIndex }; },
    publishRuntimeInspection:(page, inspection) => runtimePublishes.push([page.id, inspection]),
    reportFailure:() => assert.fail('successful inspection reported a failure'),
  });
  assert.equal(calls.length, 286);
  assert.equal(runtimePublishes.length, 286);
  const latest = { id:'doc', pages:pages.map(page => ({ ...page, rotation:90 })), scene:{ pdfiumObjectIndex:{ pages:{} } }, retained:'latest-history-state' };
  const projected = projectHistoryPageInspections(latest, inspections,
    (page, inspection) => ({ pageId:page.id, uiRotation:page.rotation, nativeRotation:inspection.rotation }));
  assert.equal(projected.retained, 'latest-history-state');
  assert.equal(Object.keys(projected.scene.pdfiumObjectIndex.pages).length, 286);
  assert.deepEqual(projected.scene.pdfiumObjectIndex.pages['page-285'], {
    pageId:'page-285', uiRotation:90, nativeRotation:1,
  });
});

test('history hydration inspects only a nonempty dirty subset', async () => {
  const pages = [0, 1, 2, 3].map(index => ({ id:`page-${index}`, sourceIndex:index }));
  const inspected = [], published = [];
  const result = await inspectHistoryDirtyPages({
    pages,
    dirtyPageIds:['page-1', 'page-3'],
    inspectPage:async page => { inspected.push(page.id); return { pageId:page.id }; },
    publishRuntimeInspection:(page) => published.push(page.id),
    reportFailure:() => assert.fail(),
  });
  assert.deepEqual(inspected, ['page-1', 'page-3']);
  assert.deepEqual(published, inspected);
  assert.deepEqual([...result.keys()], inspected);
});

test('partial inspection failure retains successful pages and exposes the exact page for retry', async () => {
  const pages = [0, 1, 2].map(index => ({ id:`page-${index}`, sourceIndex:index }));
  const failures = [], published = [];
  const inspections = await inspectHistoryDirtyPages({
    pages,
    dirtyPageIds:new Set(pages.map(page => page.id)),
    inspectPage:async page => {
      if (page.id === 'page-1') throw new Error('transient inspection failure');
      return { pageId:page.id, objectCount:1 };
    },
    publishRuntimeInspection:(page, inspection) => published.push([page.id, inspection.pageId]),
    reportFailure:(page, error) => failures.push([page.id, error.message]),
  });
  assert.deepEqual([...inspections.keys()], ['page-0', 'page-2']);
  assert.deepEqual(published, [['page-0', 'page-0'], ['page-2', 'page-2']]);
  assert.deepEqual(failures, [['page-1', 'transient inspection failure']]);
  const latest = { id:'doc', pages:pages.map(page => ({ ...page, rotation:180 })), scene:{ pdfiumObjectIndex:{ pages:{ 'page-1':{ retainedUntilRetry:true } } } } };
  const projected = projectHistoryPageInspections(latest, inspections,
    (page, inspection) => ({ pageId:inspection.pageId, rotation:page.rotation }));
  assert.deepEqual(projected.scene.pdfiumObjectIndex.pages['page-0'], { pageId:'page-0', rotation:180 });
  assert.deepEqual(projected.scene.pdfiumObjectIndex.pages['page-1'], { retainedUntilRetry:true });
  assert.deepEqual(projected.scene.pdfiumObjectIndex.pages['page-2'], { pageId:'page-2', rotation:180 });
});

test('latest document projection never resurrects a page removed after history began', () => {
  const latest = {
    id:'doc', pages:[{ id:'kept', rotation:270 }],
    scene:{ pdfiumObjectIndex:{ pages:{ kept:{ old:true } } } },
  };
  const inspections = new Map([
    ['kept', { pageId:'kept' }],
    ['removed', { pageId:'removed' }],
  ]);
  const projected = projectHistoryPageInspections(latest, inspections,
    (page, inspection) => ({ pageId:inspection.pageId, rotation:page.rotation }));
  assert.deepEqual(Object.keys(projected.scene.pdfiumObjectIndex.pages), ['kept']);
  assert.deepEqual(projected.scene.pdfiumObjectIndex.pages.kept, { pageId:'kept', rotation:270 });
});

test('no dirty-page failure and no inspections leave the latest document identity unchanged', async () => {
  const document = { id:'doc', pages:[], scene:{} };
  const inspections = await inspectHistoryDirtyPages({
    pages:[], dirtyPageIds:[], inspectPage:() => assert.fail(), publishRuntimeInspection:() => assert.fail(), reportFailure:() => assert.fail(),
  });
  assert.equal(projectHistoryPageInspections(document, inspections, () => assert.fail()), document);
});

test('runDocHistoryAction batches immediate scene publication after native inspections', async () => {
  const source = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('const runDocHistoryAction = useCallback');
  const end = source.indexOf('const undoDoc = useCallback', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  assert.doesNotMatch(body, /for\s*\([^)]*dirtyPageIds[^)]*\)[\s\S]{0,300}refreshLivePageSceneAfterCommit/u);
  const inspectAt = body.indexOf('const inspections = await inspectHistoryDirtyPages');
  const immediateAt = body.indexOf('if (inspections.size)', inspectAt);
  assert.ok(inspectAt >= 0 && immediateAt > inspectAt, 'inspection batch must finish before immediate scene publication');
  const immediateEnd = body.indexOf('// Publish the updated history stack', immediateAt);
  const immediate = body.slice(immediateAt, immediateEnd);
  assert.equal((immediate.match(/setDocs\(/gu) || []).length, 1, 'successful inspection map must cause one immediate setDocs');
  assert.equal((immediate.match(/projectHistoryPageInspections\(/gu) || []).length, 1);
  const inspectCall = body.slice(inspectAt, immediateAt);
  assert.match(inspectCall,
    /inspectPage:\s*page\s*=>\s*runtime\.ensurePageInspection\([\s\S]*?\{\s*force:\s*true\s*\}/u,
    'Undo/Redo must retain explicitly loaded progressive inspection coverage');
  assert.doesNotMatch(inspectCall, /inspectPage:\s*page\s*=>\s*runtime\.engine\.inspectPage/u,
    'history refresh must not bypass the coverage-aware inspection path');
  assert.match(inspectCall, /publishRuntimeInspection:[\s\S]*runtime\.publishPageInspection/u);
});

test('an Undo of a move patches the page instead of inspecting it again (PDF-P6)', () => {
  const inspection = { pageId: 'p1', pageEpoch: 2, objects: [{ stableId: 's1' }, { stableId: 's2' }],
    inspectionBatch: { complete: true } };
  const transform = { action: 'object.transform', stableId: 's1',
    afterBinding: { pageId: 'p1', page: { pageId: 'p1' }, descriptor: { stableId: 's1' } } };
  const quiet = () => false;
  assert.equal(historyEffectsPatchLocally({ effects: [transform], pageId: 'p1', inspection, epochNeedsInspection: quiet }), true);
  // Anything else is inspected as before.
  assert.equal(historyEffectsPatchLocally({ effects: [], pageId: 'p1', inspection, epochNeedsInspection: quiet }), false);
  assert.equal(historyEffectsPatchLocally({ effects: [{ ...transform, action: 'object.delete' }], pageId: 'p1', inspection,
    epochNeedsInspection: quiet }), false);
  assert.equal(historyEffectsPatchLocally({ effects: [{ ...transform, afterBinding: undefined }], pageId: 'p1', inspection,
    epochNeedsInspection: quiet }), false);
  assert.equal(historyEffectsPatchLocally({ effects: [{ ...transform, afterBinding: { ...transform.afterBinding,
    descriptor: { stableId: 's1', nested: true } } }], pageId: 'p1', inspection, epochNeedsInspection: quiet }), false);
  assert.equal(historyEffectsPatchLocally({ effects: [{ ...transform, stableId: 'unknown' }], pageId: 'p1', inspection,
    epochNeedsInspection: quiet }), false, 'an object the page does not have');
  assert.equal(historyEffectsPatchLocally({ effects: [transform, { ...transform, afterBinding: { ...transform.afterBinding,
    pageId: 'p2' } }], pageId: 'p1', inspection, epochNeedsInspection: quiet }), false, 'effects on another page');
  assert.equal(historyEffectsPatchLocally({ effects: [transform], pageId: 'p1',
    inspection: { ...inspection, inspectionBatch: { complete: false } }, epochNeedsInspection: quiet }), false);
  assert.equal(historyEffectsPatchLocally({ effects: [transform], pageId: 'p1', inspection,
    epochNeedsInspection: () => true }), false, 'a page epoch change without proof');
});
