import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function temporarilyHideRequestedPageContent(');
const end = source.indexOf('\nfunction renderSessionPage(', start);
assert.ok(start >= 0 && end > start);
const load = new Function('pdfEngineError', 'EngineErrorCode', 'readPageObjectActive', 'locatePageObjectForEdit',
  `${source.slice(start, end)}; return temporarilyHideRequestedPageContent;`);
const hide = load((_code, message) => new Error(message), {
  INVALID_REQUEST: 'invalid', UNSUPPORTED_OPERATION: 'unsupported', PDFIUM_FAILURE: 'pdfium',
}, (pdfium, handle) => pdfium.active.get(handle), (_pdfium, _page, locator) => locator.match || null);

function fixture() {
  const active = new Map([[11, true], [12, false]]);
  const flags = new Map([[21, 4], [22, 0]]);
  const calls = [];
  return {
    active, flags, calls,
    FPDFPage_CountObjects: () => 2,
    FPDFPage_GetObject: (_page, index) => [11, 12][index],
    PDFiumExt_SetIsActivePreservingDirty(handle, value) { calls.push(['active', handle, value]); active.set(handle, !!value); return 1; },
    FPDFPage_GetAnnotCount: () => 2,
    FPDFPage_GetAnnot: (_page, index) => [21, 22][index],
    EPDFAnnot_GetObjectNumber: handle => ({ 21: 201, 22: 202 })[handle],
    FPDFAnnot_GetFlags: handle => flags.get(handle),
    FPDFAnnot_SetFlags(handle, value) { calls.push(['flags', handle, value]); flags.set(handle, value); return 1; },
    FPDFPage_CloseAnnot(handle) { calls.push(['close', handle]); },
  };
}

test('temporarily hides exact native and annotation identities and restores original states', () => {
  const pdfium = fixture();
  const session = { bindings: new Map([
    ['native-a', { pageIndex: 0, locator: { match: { objectHandle: 11, nested: false } } }],
    ['native-b', { pageIndex: 0, locator: { match: { objectHandle: 12, nested: true } } }],
  ]) };
  const scope = hide(pdfium, session, 1, 0, { hiddenNativeStableIds: ['native-a', 'native-b'], hiddenAnnotationObjectNumbers: [201] });
  assert.equal(pdfium.active.get(11), false);
  assert.equal(pdfium.active.get(12), false);
  assert.equal(pdfium.flags.get(21), 6);
  assert.equal(scope.restore(), true);
  assert.equal(pdfium.active.get(11), true);
  assert.equal(pdfium.active.get(12), false);
  assert.equal(pdfium.flags.get(21), 4);
  assert.equal(pdfium.calls.filter(call => call[0] === 'close' && call[1] === 21).length, 1);
});

test('one logical text identity hides and restores every native member without consuming extra identity slots', () => {
  const pdfium = fixture();
  const session = { bindings: new Map([['line', {
    pageIndex: 0,
    locator: { match: { objectHandle: 11, nested: false } },
    logicalTextGroup: { members: [
      { locator: { match: { objectHandle: 11, nested: false } } },
      { locator: { match: { objectHandle: 12, nested: false } } },
    ] },
  }]]) };
  const scope = hide(pdfium, session, 1, 0, { hiddenNativeStableIds: ['line'] });
  assert.equal(pdfium.active.get(11), false);
  assert.equal(pdfium.active.get(12), false);
  assert.equal(scope.restore(), true);
  assert.equal(pdfium.active.get(11), true);
  assert.equal(pdfium.active.get(12), false);
});

test('fails closed before mutation for missing or ambiguous identities', () => {
  for (const binding of [null, { pageIndex: 0, locator: { match: null } }]) {
    const pdfium = fixture();
    const session = { bindings: new Map(binding ? [['missing', binding]] : []) };
    assert.throws(() => hide(pdfium, session, 1, 0, { hiddenNativeStableIds: ['missing'] }), /missing or ambiguous/i);
    assert.deepEqual(pdfium.calls.filter(call => call[0] !== 'close'), []);
  }
});

test('fails closed before mutation when two stable IDs resolve to one native object', () => {
  const pdfium = fixture();
  const session = { bindings: new Map([
    ['native-a', { pageIndex: 0, locator: { match: { objectHandle: 11, nested: false } } }],
    ['native-alias', { pageIndex: 0, locator: { match: { objectHandle: 11, nested: false } } }],
  ]) };
  assert.throws(() => hide(pdfium, session, 1, 0, {
    hiddenNativeStableIds: ['native-a', 'native-alias'],
  }), /one-to-one/i);
  assert.deepEqual(pdfium.calls.filter(call => call[0] !== 'close'), []);
});

test('bounds and validates visibility identity arrays before inspecting the page', () => {
  const pdfium = fixture();
  const session = { bindings: new Map() };
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenNativeStableIds: 'native-a' }), /invalid or too large/i);
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenNativeStableIds: Array(513).fill('native-a') }), /invalid or too large/i);
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenAnnotationObjectNumbers: [0] }), /identities are invalid/i);
  assert.deepEqual(pdfium.calls, []);
});

test('rolls back already-hidden states when a later hide fails', () => {
  const pdfium = fixture();
  pdfium.FPDFAnnot_SetFlags = () => 0;
  const session = { bindings: new Map([['native-a', { pageIndex: 0, locator: { match: { objectHandle: 11, nested: false } } }]]) };
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenNativeStableIds: ['native-a'], hiddenAnnotationObjectNumbers: [201] }), /could not be hidden/i);
  assert.equal(pdfium.active.get(11), true);
  assert.ok(pdfium.calls.some(call => call[0] === 'close' && call[1] === 21));
});

test('taints the session when partial-hide rollback cannot restore native state', () => {
  const pdfium = fixture();
  pdfium.FPDFAnnot_SetFlags = () => 0;
  pdfium.PDFiumExt_SetIsActivePreservingDirty = (handle, value) => value ? 0 : (pdfium.active.set(handle, false), 1);
  const session = { tainted: false, bindings: new Map([['native-a', { pageIndex: 0, locator: { match: { objectHandle: 11, nested: false } } }]]) };
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenNativeStableIds: ['native-a'], hiddenAnnotationObjectNumbers: [201] }));
  assert.equal(session.tainted, true);
});

test('closes collected annotation handles when enumeration throws', () => {
  const pdfium = fixture();
  pdfium.FPDFPage_GetAnnot = (_page, index) => {
    if (index === 1) throw new Error('enumeration failed');
    return 21;
  };
  const session = { bindings: new Map() };
  assert.throws(() => hide(pdfium, session, 1, 0, { hiddenAnnotationObjectNumbers: [201] }), /enumeration failed/i);
  assert.ok(pdfium.calls.some(call => call[0] === 'close' && call[1] === 21));
});
