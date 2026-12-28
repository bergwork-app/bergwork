import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// A logical text line can hold hundreds of native members. When their pinned
// locators miss, every member used to rescan (describe + fingerprint) every
// page object: a 57-member Google Docs line on a 1,066-object page took 3 s
// in preflight and 3 s again in apply. One scan now serves all members, with
// exactly the same rebind decision per member.
const worker = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const slice = (startMarker, endMarker) => {
  const start = worker.indexOf(startMarker);
  const end = worker.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${startMarker} must remain directly testable`);
  return worker.slice(start, end);
};
const locate = slice('function locatePageObjectForEdit(', '\nfunction transformPageObjectToBounds(');
const group = slice('function locateBoundLogicalTextGroupForEdit(', '\nfunction assertSafeNestedSemanticTextMutation(');

function harness(objectCount, { ambiguous = false } = {}) {
  const calls = { describe: 0 };
  const fingerprintOf = index => ({ kind: 'text', id: ambiguous ? 0 : index });
  const context = {
    COMPLEX_FRAME_APPROVAL_CONTEXT: Symbol('approval'),
    RebindStatus: { BOUND: 'bound', MISSING: 'missing', AMBIGUOUS: 'ambiguous' },
    locateNestedFormObjectForEdit: () => null,
    pageObjectTypeName: () => 'text',
    pageObjectDescriptor: (_pdfium, _handle, index) => { calls.describe += 1; return { objectId: `o${index}`, index }; },
    pageObjectDescriptorWithTextPage: () => { throw new Error('not used'); },
    // The pinned descriptor never matches (like text read without a text page).
    descriptorFingerprint: descriptor => ({ ...fingerprintOf(descriptor.index), pinned: true }),
    fingerprintDistance: () => Infinity,
    rebindSerializedObject(expected, candidates) {
      const hits = candidates.filter(candidate => candidate.fingerprint.id === expected.id);
      return hits.length === 1 ? { status: 'bound', locator: hits[0].locator } : { status: 'ambiguous', locator: null };
    },
    objectBoundsFromEdit: () => null,
    objectBounds: (_pdfium, handle) => ({ left: handle, bottom: 0, right: handle + 1, top: 1 }),
    rectUnion: rects => rects[0],
    rectOverlapRatio: () => 0,
    objectBoundsMatch: () => false,
  };
  const api = vm.runInNewContext(`${locate}\n${group}\n({ locatePageObjectForEdit, locateBoundLogicalTextGroupForEdit })`, context);
  const pdfium = {
    FPDFPage_CountObjects: () => objectCount,
    FPDFPage_GetObject: (_page, index) => 1000 + index,
    FPDFPageObj_GetType: () => 1,
  };
  return { api, pdfium, calls };
}

const members = indexes => indexes.map(index => ({
  locator: { objectIndex: index + 5000, typeName: 'text' }, // stale locator: forces the rebind scan
  fingerprint: { kind: 'text', id: index },
}));

test('all members of one logical line share a single candidate scan', () => {
  const { api, pdfium, calls } = harness(1000);
  const indexes = Array.from({ length: 57 }, (_, index) => 10 + index * 2);
  const match = api.locateBoundLogicalTextGroupForEdit(pdfium, 7, {
    objectIndex: indexes[0], pageIndex: 0, logicalTextGroup: { text: 'line', members: members(indexes) },
  });
  assert.deepEqual(Array.from(match.objects, object => object.objectIndex), indexes);
  // One 1,000-object scan (previously one per member: 57,000 descriptors).
  assert.equal(calls.describe, 1000);
});

test('the shared scan keeps fail-closed ambiguity per member', () => {
  const { api, pdfium } = harness(50, { ambiguous: true });
  const match = api.locateBoundLogicalTextGroupForEdit(pdfium, 7, {
    objectIndex: 1, pageIndex: 0, logicalTextGroup: { text: 'line', members: members([1, 3]) },
  });
  assert.equal(match, null);
});

test('a standalone lookup still scans on its own', () => {
  const { api, pdfium, calls } = harness(30);
  const edit = { objectIndex: 400, typeName: 'text', bindingFingerprint: { kind: 'text', id: 4 } };
  assert.equal(api.locatePageObjectForEdit(pdfium, 7, { ...edit }).objectIndex, 4);
  assert.equal(api.locatePageObjectForEdit(pdfium, 7, { ...edit }).objectIndex, 4);
  assert.equal(calls.describe, 60);
});
