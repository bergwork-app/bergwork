import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Cache über die Wiederherstellung: the Undo of a page commit restores the exact snapshot taken just before it
// (`document.restore-snapshot`). Restoring opens the bytes as a new document and used to clear the whole descriptor
// cache, so the page was described cold (dense plan A's map: 43 518 objects, 1.6 s describing, 0.8 s binding, the whole
// page sent again). The cache of the state before the last page commit now survives that restore when the restored
// snapshot is exactly that state (its checkpoint hash at an unchanged revision): written pages get the cache of the
// state before back, the other pages keep theirs, and the inspection after is a delta of the one before the commit.
// An Undo of several steps, restored one after the other, keeps them at every step (three Undo after Bold, Italic,
// Underline on page 1 of a dense plan described the map cold from the second step on); a restore of an older state in
// one go, or one with an edit between the steps, stays cold. A cache that is not a parse of its bytes (a page written since its parse, or
// described on a kept written page not proven by `__fernworkPdfAdoptedPageCheck`) is carried with the check of every
// entry (type and bounds against the restored page); an exact one without it, unless `__fernworkPdfRestoredCacheCheck`.
// `__fernworkPdfNoCheckedCacheCarry` describes the inexact ones cold.

const SWITCHES = ['__fernworkPdfRestoredCacheCheck', '__fernworkPdfNoCheckedCacheCarry', '__fernworkPdfAdoptedPageCheck', '__fernworkPdfNoPageSharing',
  '__fernworkPdfNoPageAdoption'];

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'openEngineSession', 'closeEngineSession', 'executeEngineSessionRequest',
    'fidelityBaselineYieldChannel'];
  const bundle = await build({ stdin: { contents: `${source}\nexport { ${exported.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
    for (const name of SWITCHES) delete globalThis[name];
  });
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

// A small plan (lines, boxes, labels) and a second page.
let planBytes = null;
async function planPdf() {
  if (planBytes) return planBytes;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([500, 400]);
  for (let index = 0; index < 30; index += 1) {
    page.drawLine({ start: { x: 10 + index * 15, y: 10 }, end: { x: 30 + index * 15, y: 390 }, thickness: 0.5,
      color: rgb(0.3, 0.3, 0.3) });
  }
  for (let index = 0; index < 6; index += 1) {
    page.drawRectangle({ x: 40 + index * 70, y: 60, width: 50, height: 30, color: rgb(0.1 * index, 0.5, 0.8) });
  }
  page.drawText('Zufahrt Nord', { x: 60, y: 320, size: 16, font });
  page.drawText('Maßstab 1:500', { x: 360, y: 20, size: 9, font });
  page.drawText('Plan 4', { x: 360, y: 380, size: 9, font });
  pdf.addPage([400, 300]).drawText('Second page', { x: 40, y: 200, size: 18, font });
  planBytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  return planBytes;
}

function seededRandomValues(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'getRandomValues');
  t.after(() => {
    if (original) Object.defineProperty(globalThis.crypto, 'getRandomValues', original);
    else delete globalThis.crypto.getRandomValues;
  });
  const state = { seed: 1 };
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, writable: true, value: array => {
    for (let index = 0; index < array.length; index += 1) {
      state.seed = (state.seed * 1103515245 + 12345) % 2147483648;
      array[index] = state.seed & 0xff;
    }
    return array;
  } });
  return state;
}

let requestCounter = 0;
function request(session, type, payload = {}, extra = {}) {
  requestCounter += 1;
  return { protocolVersion: 1, requestId: `carry-${requestCounter}`, type, sessionId: session.id,
    revision: session.revision, transactionId: null, payload, ...extra };
}

async function ok(api, pdfium, message) {
  const answer = await api.executeEngineSessionRequest(pdfium, message);
  assert.equal(answer.response.ok, true, JSON.stringify(answer.response.error));
  return answer.response.result;
}

// The shell's view: one inspection per page, a delta against the last one it received.
function shellView(api, pdfium, session) {
  const known = new Map();
  return {
    async inspect(pageIndex) {
      const previous = known.get(pageIndex);
      const result = await ok(api, pdfium, request(session, 'inspectPage', { pageIndex,
        ...(previous ? { knownInspectionToken: previous.token } : {}) }));
      const objects = result.objects.map(entry => (typeof entry === 'number' ? previous.objects[entry] : entry));
      known.set(pageIndex, { token: result.inspectionToken, objects });
      const stats = session.lastInspectStats;
      return { objects, hits: stats.hits, misses: stats.misses, reused: result.reusedObjectCount || 0 };
    },
  };
}

const withoutSource = objects => objects.map(({ base14SourceEvidence: _source, ...object }) => object);
const withoutIds = objects => JSON.stringify(objects.map(({ descriptorId: _id, stableId: _stable, ...object }) => object));

function assertSameObjects(actual, expected, label) {
  if (withoutIds(actual) === withoutIds(expected)) return;
  const left = JSON.parse(withoutIds(expected));
  const right = JSON.parse(withoutIds(actual));
  const at = Math.max(left.length, right.length) === 0 ? -1
    : [...Array(Math.max(left.length, right.length)).keys()].find(i => JSON.stringify(left[i]) !== JSON.stringify(right[i]));
  const keys = Object.keys({ ...left[at], ...right[at] })
    .filter(key => JSON.stringify(left[at]?.[key]) !== JSON.stringify(right[at]?.[key]));
  assert.fail(`${label}: ${right.length} vs ${left.length} objects, first difference at ${at}: ${keys.map(key =>
    `${key}: ${JSON.stringify(right[at]?.[key])} (expected ${JSON.stringify(left[at]?.[key])})`).join('; ').slice(0, 800)}`);
}

async function openPlan(api, pdfium, sessionId) {
  return api.openEngineSession(pdfium, { payload: { bytes: await planPdf(), requestedSessionId: sessionId,
    warmFidelityBaseline: false } });
}

let transactionCounter = 0;
async function commit(api, pdfium, session, commands) {
  transactionCounter += 1;
  return ok(api, pdfium, request(session, 'applyTransaction', {
    commands: commands.map((command, index) => ({ commandId: `c${transactionCounter}-${index}`, ...command })),
  }, { transactionId: `t${transactionCounter}` }));
}

// Like the shell's exact Undo: a retained checkpoint before the commit, the restore of it afterwards.
async function checkpoint(api, pdfium, session) {
  return (await ok(api, pdfium, request(session, 'checkpoint', { retainAsResource: true }))).hash;
}
async function restore(api, pdfium, session, hash) {
  transactionCounter += 1;
  return ok(api, pdfium, request(session, 'applyTransaction', {
    commands: [{ commandId: `restore-${transactionCounter}`, type: 'document.restore-snapshot', targetId: 'document',
      payload: { resourceHash: hash } }],
    resourceHashes: [hash],
  }, { transactionId: `restore-${transactionCounter}` }));
}

// What a cold inspection of the same state gives: a session opened on the restored bytes.
async function freshInspection(api, pdfium, bytes, pageIndex) {
  const session = api.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: `fresh-${++requestCounter}`,
    warmFidelityBaseline: false } });
  try {
    return (await shellView(api, pdfium, session).inspect(pageIndex)).objects;
  } finally {
    api.closeEngineSession(pdfium, session);
  }
}

function findObjects(objects) {
  const top = objects.filter(object => !object.nested);
  return {
    boxes: top.filter(object => object.typeName === 'path' && object.fillColor?.b > 150),
    lines: top.filter(object => object.typeName === 'path' && object.strokeColor && !object.fillColor?.b),
    label: top.find(object => object.typeName === 'text' && /Zufahrt/u.test(object.text || '')),
  };
}

const UNDO_KINDS = {
  delete: objects => [{ type: 'object.delete', targetId: findObjects(objects).boxes[2].stableId, payload: {} }],
  colour: objects => [{ type: 'object.set-properties', targetId: findObjects(objects).boxes[1].stableId,
    payload: { fillColor: { r: 200, g: 40, b: 40, a: 255 } } }],
  'move of two objects': objects => findObjects(objects).boxes.slice(3, 5).map(box => ({ type: 'object.transform',
    targetId: box.stableId, payload: { matrix: [1, 0, 0, 1, 12.5, -4] } })),
};

for (const [kind, commands] of Object.entries(UNDO_KINDS)) {
  test(`the Undo of a ${kind} right after its commit keeps the descriptions of the state before`, async t => {
    const { api, pdfium } = await loadRuntime(t);
    seededRandomValues(t);
    globalThis.__fernworkPdfRestoredCacheCheck = true;
    const session = await openPlan(api, pdfium, `carry-${kind}`);
    try {
      const shell = shellView(api, pdfium, session);
      const before = await shell.inspect(0);
      const second = await shell.inspect(1);
      const objectCount = before.objects.length;
      assert.ok(objectCount >= 39 && second.objects.length >= 1);
      const hash = await checkpoint(api, pdfium, session);
      await commit(api, pdfium, session, commands(before.objects));
      // Like the map after a delete: no inspection between the commit and its Undo.
      const restored = await restore(api, pdfium, session, hash);
      assert.equal(restored.effects[0].restoredSnapshotHash, hash);
      assert.equal(restored.diagnostics.timing.descriptorCachePagesCarried, 2);
      const afterUndo = await shell.inspect(0);
      // The check found every carried entry at its index on the restored page.
      assert.deepEqual(session.restoredCacheChecks.map(({ pageIndex, entries, mismatches }) =>
        ({ pageIndex, entries, mismatches })), [{ pageIndex: 0, entries: objectCount, mismatches: 0 }]);
      const restoredBytes = session.resources.get(hash).bytes;
      assertSameObjects(afterUndo.objects, await freshInspection(api, pdfium, restoredBytes, 0), 'the inspection after the Undo is what a cold one gives');
      assertSameObjects(afterUndo.objects, before.objects, 'and what the shell had before the commit');
      // Every object a cached description, and every one goes to the shell as unchanged.
      assert.equal(afterUndo.misses, 0, `${afterUndo.misses} of ${objectCount} objects described again`);
      assert.equal(afterUndo.hits, objectCount);
      assert.equal(afterUndo.reused, objectCount, `${afterUndo.reused} of ${objectCount} objects sent as unchanged`);
      // The page the commit did not write keeps its cache.
      const secondAfter = await shell.inspect(1);
      assert.equal(secondAfter.misses, 0);
      assertSameObjects(secondAfter.objects, second.objects, 'same objects');
      // The bindings after the Undo name the objects at their indexes: the next edit lands on the right object.
      const label = findObjects(afterUndo.objects).label;
      await commit(api, pdfium, session, [{ type: 'object.delete', targetId: label.stableId, payload: {} }]);
      const afterDelete = await shell.inspect(0);
      assert.equal(afterDelete.objects.length, objectCount - 1);
      assert.equal(afterDelete.objects.some(object => /Zufahrt/u.test(object.text || '')), false);
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
}

test('an Undo over two steps and a redo stay cold', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  const session = await openPlan(api, pdfium, 'carry-two-steps');
  try {
    const shell = shellView(api, pdfium, session);
    const before = await shell.inspect(0);
    const first = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.delete(before.objects));
    const between = await shell.inspect(0);
    const second = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.colour(between.objects));
    await restore(api, pdfium, session, first);
    const cold = await shell.inspect(0);
    assert.equal(cold.hits, 0, 'a restore of an older state describes the page again');
    assertSameObjects(cold.objects, before.objects, 'same objects');
    // Redo: the state after the first commit, restored again.
    await restore(api, pdfium, session, second);
    const redo = await shell.inspect(0);
    assert.equal(redo.hits, 0);
    assertSameObjects(redo.objects, await freshInspection(api, pdfium, session.resources.get(second).bytes, 0), 'redo');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// Like three Undo after Bold, Italic, Underline: three commits on page 1, each after its exact-Undo checkpoint and with
// the shell's inspection after it; then their Undo one after the other. Every step keeps the descriptions: the page the
// commits wrote gets those of the state before each, the other page keeps its own, and each inspection is what a cold
// one of the restored bytes gives (every carried entry checked against the restored page).
test('an Undo of three steps one after the other keeps the descriptions at every step', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  globalThis.__fernworkPdfRestoredCacheCheck = true;
  const session = await openPlan(api, pdfium, 'carry-chain');
  try {
    const shell = shellView(api, pdfium, session);
    const states = [await shell.inspect(0)];
    const second = await shell.inspect(1);
    const hashes = [];
    const steps = [
      objects => UNDO_KINDS.colour(objects),
      objects => [{ type: 'object.set-properties', targetId: findObjects(objects).boxes[2].stableId,
        payload: { fillColor: { r: 40, g: 200, b: 160, a: 255 } } }],
      objects => UNDO_KINDS['move of two objects'](objects),
    ];
    for (const step of steps) {
      hashes.push(await checkpoint(api, pdfium, session));
      await commit(api, pdfium, session, step(states.at(-1).objects));
      states.push(await shell.inspect(0));
    }
    assert.equal(states.length, 4);
    for (let index = 2; index >= 0; index -= 1) {
      const checksBefore = (session.restoredCacheChecks || []).length;
      const restored = await restore(api, pdfium, session, hashes[index]);
      assert.equal(restored.diagnostics.timing.descriptorCachePagesCarried, 2, `Undo ${3 - index}: both pages carried`);
      const afterUndo = await shell.inspect(0);
      assert.equal(afterUndo.misses, 0, `Undo ${3 - index}: ${afterUndo.misses} objects described again`);
      assert.ok((session.restoredCacheChecks || []).slice(checksBefore).every(check => check.mismatches === 0),
        JSON.stringify(session.restoredCacheChecks));
      assertSameObjects(afterUndo.objects, await freshInspection(api, pdfium, session.resources.get(hashes[index]).bytes, 0),
        `Undo ${3 - index}: what a cold inspection gives`);
      // The objects the shell had before the commit (their source evidence names the bytes open then).
      assertSameObjects(withoutSource(afterUndo.objects), withoutSource(states[index].objects),
        `Undo ${3 - index}: what the shell had before the commit`);
      const secondAfter = await shell.inspect(1);
      assert.equal(secondAfter.misses, 0, `Undo ${3 - index}: the page no commit wrote keeps its cache`);
      assertSameObjects(secondAfter.objects, await freshInspection(api, pdfium, session.resources.get(hashes[index]).bytes, 1),
        `Undo ${3 - index}: second page, what a cold inspection gives`);
      assertSameObjects(withoutSource(secondAfter.objects), withoutSource(second.objects), 'second page: same objects');
    }
    // After the last step nothing is left to carry: a restore of another state is cold.
    await commit(api, pdfium, session, UNDO_KINDS.delete((await shell.inspect(0)).objects));
    assert.equal((await restore(api, pdfium, session, hashes[1])).diagnostics.timing.descriptorCachePagesCarried, 0);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('an edit between two Undo steps ends the chain: the next step is described cold', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  const session = await openPlan(api, pdfium, 'carry-chain-broken');
  try {
    const shell = shellView(api, pdfium, session);
    const before = await shell.inspect(0);
    const first = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.colour(before.objects));
    const between = await shell.inspect(0);
    const second = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.delete(between.objects));
    await shell.inspect(0);
    assert.equal((await restore(api, pdfium, session, second)).diagnostics.timing.descriptorCachePagesCarried, 1);
    const restored = await shell.inspect(0);
    // An edit on the restored state (not undone), then a restore of the state before the first commit.
    await commit(api, pdfium, session, [{ type: 'object.delete', targetId: findObjects(restored.objects).label.stableId, payload: {} }]);
    await shell.inspect(0);
    assert.equal((await restore(api, pdfium, session, first)).diagnostics.timing.descriptorCachePagesCarried, 0);
    const cold = await shell.inspect(0);
    assert.equal(cold.hits, 0, 'described again');
    assertSameObjects(cold.objects, before.objects, 'same objects');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// The cache of a page is a parse of its bytes until PDFium writes the page's stream for the first time: that write
// keeps the descriptions of the objects it did not change (same handles), and a parse of the written stream can
// describe them differently. Such a page is carried with the check of every entry and gets what the shell had before
// the commit; `__fernworkPdfNoCheckedCacheCarry` describes it cold. PDFium's writer gave such a difference until
// path-rectangle-operator-exact (pdf-lib's boxes, four lines, came back as `re` with their points in another order);
// it now writes every path as drawn, so the test makes that difference itself: the cached descriptions of the five
// boxes the colour does not change get their points in the other order before the shell reads the page, a difference
// the check (type and bounds) does not see.
function reorderCachedPathPoints(session, objects) {
  const byIndex = session.descriptorCache.get(0).byIndex;
  for (const [offset, object] of objects.entries()) {
    const [descriptor, ...rest] = byIndex.get(object.objectIndex);
    const segments = descriptor.path.sampledSegments;
    const reordered = [segments[0], ...segments.slice(1, -1).reverse(), segments.at(-1)]
      .map((segment, index) => ({ ...segment, index }));
    assert.notDeepEqual(reordered.map(segment => segment.point), segments.map(segment => segment.point));
    // A new description (the shell is sent it, not referred to the one it has).
    byIndex.set(object.objectIndex, [{ ...descriptor, path: { ...descriptor.path, sampledSegments: reordered },
      descriptorId: 1e9 + offset }, ...rest]);
  }
}

test('a page written for the first time before the commit is carried with the check: what the shell had before', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  const session = await openPlan(api, pdfium, 'carry-written');
  try {
    const shell = shellView(api, pdfium, session);
    const before = await shell.inspect(0);
    await commit(api, pdfium, session, UNDO_KINDS.colour(before.objects));
    reorderCachedPathPoints(session, findObjects(before.objects).boxes.filter((_, index) => index !== 1));
    const written = await shell.inspect(0);
    const hash = await checkpoint(api, pdfium, session);
    const fresh = await freshInspection(api, pdfium, session.resources.get(hash).bytes, 0);
    const differing = written.objects.filter((object, index) =>
      withoutIds([object]) !== withoutIds([fresh[index]])).map(object => object.objectIndex);
    // The five boxes the colour did not change: their cached descriptions are not what a parse gives now.
    assert.equal(differing.length, 5, `differing: ${differing}`);
    // In the product (no switch): carried, checked, what the shell had.
    await commit(api, pdfium, session, UNDO_KINDS.delete(written.objects));
    assert.equal((await restore(api, pdfium, session, hash)).diagnostics.timing.descriptorCachePagesCarried, 1);
    const carried = await shell.inspect(0);
    assert.equal(carried.misses, 0);
    assert.equal(carried.reused, written.objects.length);
    assert.deepEqual(session.restoredCacheChecks.map(({ carry, entries, mismatches }) => ({ carry, entries, mismatches })),
      [{ carry: 'checked', entries: written.objects.length, mismatches: 0 }]);
    assertSameObjects(carried.objects, written.objects, 'carried: what the shell had');
    // Carried again only with the check: the restored cache is still not the parse.
    const again = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.delete(carried.objects));
    await restore(api, pdfium, session, again);
    assert.equal((await shell.inspect(0)).misses, 0);
    assert.equal(session.restoredCacheChecks.at(-1).carry, 'checked');
    // The fallback switch: described cold, the parse of the restored bytes.
    globalThis.__fernworkPdfNoCheckedCacheCarry = true;
    const third = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, UNDO_KINDS.delete(carried.objects));
    assert.equal((await restore(api, pdfium, session, third)).diagnostics.timing.descriptorCachePagesCarried, 0);
    const cold = await shell.inspect(0);
    assert.equal(cold.hits, 0);
    assertSameObjects(cold.objects, fresh, 'cold: the parse of the restored bytes');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

// A kept written page (writtenPageAdoptable: the second write on a page) holds what a parse holds by contract. Its
// descriptions are exact once checkAdoptedWrittenPage proved that page (`__fernworkPdfAdoptedPageCheck`), else they are
// carried with the check. The cache is emptied before the inspection on the kept page (as dropDescriptorCache does after
// a Form or rotation commit), so every description of the state before is made on the kept page.
async function onKeptPage(api, pdfium, session) {
  const shell = shellView(api, pdfium, session);
  let inspection = await shell.inspect(0);
  for (const g of [10, 20]) {
    await commit(api, pdfium, session, [{ type: 'object.set-properties', targetId: findObjects(inspection.objects).boxes[0].stableId,
      payload: { fillColor: { r: 200, g, b: 200, a: 255 } } }]);
    if (g === 20) session.descriptorCache.delete(0);
    inspection = await shell.inspect(0);
  }
  assert.equal(session.inspectionPage?.written, true, 'the page of the state before is a kept written page');
  const hash = await checkpoint(api, pdfium, session);
  assertSameObjects(inspection.objects, await freshInspection(api, pdfium, session.resources.get(hash).bytes, 0),
    'the kept page is its parse');
  await commit(api, pdfium, session, UNDO_KINDS.delete(inspection.objects));
  const restored = await restore(api, pdfium, session, hash);
  const afterUndo = await shell.inspect(0);
  assertSameObjects(afterUndo.objects, inspection.objects, 'same objects');
  assert.equal(afterUndo.misses, 0);
  return { afterUndo, carried: restored.diagnostics.timing.descriptorCachePagesCarried,
    checks: (session.restoredCacheChecks || []).map(check => check.carry) };
}

test('the state before on a kept written page is exact once that page was proven equal to its parse, else checked', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  globalThis.__fernworkPdfNoPageSharing = false;
  let session = await openPlan(api, pdfium, 'carry-kept-unproven');
  try {
    const unproven = await onKeptPage(api, pdfium, session);
    assert.equal(unproven.carried, 1);
    assert.deepEqual(unproven.checks, ['checked'], 'unproven: carried with the check');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
  globalThis.__fernworkPdfAdoptedPageCheck = true;
  session = await openPlan(api, pdfium, 'carry-kept-proven');
  try {
    const proven = await onKeptPage(api, pdfium, session);
    assert.ok(session.adoptedPageChecks?.length >= 1 && session.adoptedPageChecks.every(check => check.equal),
      JSON.stringify(session.adoptedPageChecks));
    assert.equal(proven.carried, 1);
    assert.deepEqual(proven.checks, [], 'proven: exact, carried without the check');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('the check of a carried cache finds a wrong list: the page is described cold and nothing binds wrongly', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  const run = async ({ check, written = false }) => {
    globalThis.__fernworkPdfRestoredCacheCheck = check;
    const session = await openPlan(api, pdfium, `carry-wrong-${check}-${written}`);
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      const shell = shellView(api, pdfium, session);
      let before = await shell.inspect(0);
      if (written) {
        // A page written since its parse: its carry is always checked.
        await commit(api, pdfium, session, UNDO_KINDS.colour(before.objects));
        before = await shell.inspect(0);
      }
      const hash = await checkpoint(api, pdfium, session);
      await commit(api, pdfium, session, UNDO_KINDS.delete(before.objects));
      await restore(api, pdfium, session, hash);
      // A wrong list: two boxes' descriptions swapped.
      const { boxes } = findObjects(before.objects);
      const byIndex = session.descriptorCache.get(0)?.byIndex;
      assert.ok(byIndex?.size, 'the cache of the state before is carried');
      const [a, b] = [boxes[0].objectIndex, boxes[4].objectIndex];
      const entryA = byIndex.get(a);
      byIndex.set(a, byIndex.get(b));
      byIndex.set(b, entryA);
      const restoredBytes = session.resources.get(hash).bytes;
      const afterUndo = await shell.inspect(0);
      // Recolour what the inspection calls the first box.
      const first = afterUndo.objects.find(object => object.objectIndex === a);
      await commit(api, pdfium, session, [{ type: 'object.set-properties', targetId: first.stableId,
        payload: { fillColor: { r: 0, g: 200, b: 0, a: 255 } } }]);
      const after = await freshInspection(api, pdfium, (await ok(api, pdfium, request(session, 'checkpoint'))).bytes, 0);
      return { session, afterUndo, before, a, b, after, warnings, restoredBytes, checks: session.restoredCacheChecks || [] };
    } finally {
      console.warn = warn;
      api.closeEngineSession(pdfium, session);
    }
  };
  const checked = await run({ check: true });
  assert.equal(checked.checks.length, 1);
  assert.ok(checked.checks[0].mismatches >= 2, JSON.stringify(checked.checks));
  assert.ok(checked.warnings.some(args => /carried descriptor cache/u.test(String(args[0]))));
  assertSameObjects(checked.afterUndo.objects, checked.before.objects, 'described cold: right');
  // The recoloured object is the one at index a (the first box), and only it.
  const recoloured = checked.after.filter(object => object.fillColor?.g === 200 && object.fillColor?.r === 0);
  assert.deepEqual(recoloured.map(object => object.objectIndex), [checked.a]);
  // Without the check the swapped list is served: the case the check exists for.
  const unchecked = await run({ check: false });
  assert.notEqual(withoutIds(unchecked.afterUndo.objects), withoutIds(unchecked.before.objects));
  // A written page in the product (no switch): the check runs anyway and finds the swapped list.
  const written = await run({ check: false, written: true });
  assert.equal(written.checks.length, 1);
  assert.equal(written.checks[0].carry, 'checked');
  assert.ok(written.checks[0].mismatches >= 2, JSON.stringify(written.checks));
  assertSameObjects(written.afterUndo.objects, await freshInspection(api, pdfium,
    written.restoredBytes, 0), 'written: described cold');
  const writtenRecoloured = written.after.filter(object => object.fillColor?.g === 200 && object.fillColor?.r === 0);
  assert.deepEqual(writtenRecoloured.map(object => object.objectIndex), [written.a]);
});
