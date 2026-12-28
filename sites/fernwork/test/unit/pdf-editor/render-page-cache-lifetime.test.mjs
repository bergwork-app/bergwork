import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
function implementation(name, next, deps = {}) {
  const a = source.indexOf(`function ${name}(`), b = source.indexOf(`function ${next}(`, a + 1);
  assert.ok(a >= 0 && b > a);
  return new Function(...Object.keys(deps), `${source.slice(a, b).replace(/async\s*$/, "")}; return ${name};`)(...Object.values(deps));
}
const dependencies = {
  mallocBytes: (_pdfium, bytes) => ({ ptr: 20, byteLength: bytes.length }),
  pdfEngineError: (_code, message) => new Error(message), EngineErrorCode: {},
  disposeDetachedDeletedObjects() {}, restoreBindingSeeds() {},
  validateTrustedSnapshotFreeTextOwners: () => [],
  CONTENT_REGENERATION_PROBE_LIMITS: { maxDocumentBytes: 1024 },
  sessionPageId: (session, index) => session.pageIds[index],
};
const reload = implementation('reloadSessionDocument', 'validateTrustedSnapshotFreeTextOwners', dependencies);
const restore = implementation('restoreSessionDocumentSnapshot', 'exportDocumentWithAppliedRedactions', dependencies);
const drop = implementation('dropRenderPageCache', 'dropDescriptorCache');
const close = implementation('closeEngineSession', 'enqueueSessionOperation', {
  cancelFidelityBaselineWarmup() {}, engineSessions: new Map(), releaseInspectionPage() {},
  disposeDetachedDeletedObjects() {}, dropRenderPageCache: drop,
});
function state() {
  const session = { id: 'lifetime', documentHandle: 1, inputPtr: 10, pageCount: 1, pageIds: ['page'],
    renderPageCache: new Map([[0, { handle: 100 }], [1, { handle: 101 }]]) };
  session.renderPageCache.documentHandle = 1;
  for (const name of ['bindings', 'semanticBindings', 'complexTexts', 'annotationBindings', 'imageOpacityBases',
    'sourceTransparentTargets', 'sourceTransparentPages', 'contentGenerationSafety', 'pageEpochs', 'transactions',
    'groups', 'trustedCheckpointFreeTextOwners', 'resources', 'cancelledRenders']) session[name] = new Map();
  return session;
}
function native(failedLoad = false) {
  const events = [], livePages = new Set([100, 101]);
  return { events, livePages, api: {
    FPDF_LoadMemDocument: () => failedLoad ? 0 : 2, FPDF_GetPageCount: () => 1,
    FPDF_ClosePage: page => { assert.ok(livePages.delete(page), 'each cached handle closes exactly once'); events.push(['page', page]); },
    FPDF_CloseDocument: document => { if (document === 1) assert.equal(livePages.size, 0, 'pages must close before their owner document'); events.push(['document', document]); },
    pdfium: { wasmExports: { free: pointer => events.push(['free', pointer]) } },
  } };
}
const snapshot = { kind: 'pdf-snapshot', bytes: Uint8Array.of(37, 80, 68, 70), bindings: [] };
for (const [name, run] of [
  ['reload', (api, session) => reload(api, session, snapshot.bytes)],
  ['snapshot restore', (api, session) => restore(api, session, snapshot)],
  ['session close', close],
]) {
  test(`${name} closes cached render pages before the owning document`, () => {
    const session = state(), n = native();
    run(n.api, session);
    assert.deepEqual(n.events.slice(0, 3), [['page', 100], ['page', 101], ['document', 1]]);
    assert.equal(n.livePages.size, 0);
  });
}
for (const [name, run] of [['reload', reload], ['snapshot restore', restore]]) {
  test(`failed ${name} preserves the live document and cached pages`, () => {
    const session = state(), cache = session.renderPageCache, n = native(true);
    assert.throws(() => run(n.api, session, name === 'reload' ? snapshot.bytes : snapshot));
    assert.equal(session.documentHandle, 1); assert.equal(session.renderPageCache, cache);
    assert.deepEqual([...n.livePages], [100, 101]);
    assert.deepEqual(n.events, [['free', 20]]);
  });
}
test('a text edit preview session view never shares or copies the live render page cache (A20 double close)', () => {
  const view = implementation('textEditPreviewSessionView', 'textFramePreviewCommand');
  const session = state(), cache = session.renderPageCache, n = native();
  const v = view(session, 7);
  assert.equal(v.documentHandle, 7);
  assert.equal(v.renderPageCache, null, 'the view starts without cached pages of the live document');
  drop(n.api, v);
  assert.deepEqual(n.events, [], 'dropping the view cache closes nothing of the live document');
  assert.equal(session.renderPageCache, cache);
  assert.equal(cache.size, 2);
  drop(n.api, session);
  assert.equal(n.livePages.size, 0, 'the live cache still closes each of its pages once');
});
