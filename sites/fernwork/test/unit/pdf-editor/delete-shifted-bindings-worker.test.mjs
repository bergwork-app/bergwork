import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';


// Delete of an early-picked object on a dense page (PDF note delete-early-picked-path-rebind): the shell picks an
// object of a page whose whole inspection is still running (a hit inspection bound the objects under the click), and
// Delete goes ahead of the rest of that inspection. The commit used to inspect the whole page again before its answer
// (dense plan A's map: 3.1 s in the worker while the map was being inspected, 1.1 s once it was). A top-level delete whose
// untouched objects provably kept their handles moves their bindings to the new indexes (remapDescriptorCacheAfterObjectCountChange)
// and leaves the page to the shell's inspection after the answer; what that inspection then gives is unchanged.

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

// The centre of a box in the shell's top-left page space (page 0 is 400 pt high).
const boxCentre = index => ({ x: 40 + index * 70 + 25, y: 400 - 75, tolerance: 0 });

async function hitInspect(api, pdfium, session, pageIndex, hitPoint) {
  const result = await ok(api, pdfium, request(session, 'inspectPage', { pageIndex, hitPoint }));
  return result.objects.filter(object => typeof object === 'object');
}

for (const inspectedBefore of [false, true]) {
  test(`a top-level delete ${inspectedBefore ? 'on an inspected page' : 'right after a hit inspection'} moves the bindings and inspects the page only after the answer`, async t => {
    const { api, pdfium } = await loadRuntime(t);
    seededRandomValues(t);
    const session = await openPlan(api, pdfium, `shift-${inspectedBefore}`);
    try {
      const shell = shellView(api, pdfium, session);
      const before = inspectedBefore ? (await shell.inspect(0)).objects : null;
      const [picked] = (await hitInspect(api, pdfium, session, 0, boxCentre(2))).filter(object => object.typeName === 'path' && object.fillColor?.b > 150);
      const [other] = (await hitInspect(api, pdfium, session, 0, boxCentre(4))).filter(object => object.typeName === 'path' && object.fillColor?.b > 150);
      assert.ok(picked?.stableId && other?.stableId, 'the hits name the two boxes');
      if (before) assert.equal(picked.stableId, findObjects(before).boxes[2].stableId);
      const otherBefore = session.bindings.get(other.stableId);
      const otherIndex = Number(otherBefore.locator.objectIndex);
      assert.ok(otherIndex > Number(picked.objectIndex), 'the other box comes after the deleted one');
      const epochBefore = session.pageEpochs.get(0) || 0;
      session.lastInspectStats = null;
      const result = await commit(api, pdfium, session, [{ type: 'object.delete', targetId: picked.stableId, payload: {} }]);
      assert.equal(session.lastInspectStats, null, 'the commit does not inspect the page before its answer');
      assert.deepEqual(result.diagnostics.timing.shiftedDeletePages, [0]);
      assert.ok(result.dirtyPages.length === 1);
      // The binding of the untouched box moved with it to the committed epoch, one index down.
      const moved = session.bindings.get(other.stableId);
      assert.equal(moved.pageEpoch, session.pageEpochs.get(0));
      assert.equal(session.pageEpochs.get(0), epochBefore + 1);
      assert.equal(Number(moved.locator.objectIndex), otherIndex - 1);
      assert.equal(pageLocalId(moved.locator.objectId), `o${otherIndex - 1}`);
      // The shell's inspection of the committed page gives what a cold one of the committed bytes gives, and the moved
      // box keeps its Stable ID.
      const after = await shell.inspect(0);
      const hash = await checkpoint(api, pdfium, session);
      assertSameObjects(after.objects, await freshInspection(api, pdfium, session.resources.get(hash).bytes, 0), 'after the delete');
      // On a page only hit-inspected before, an object without a binding takes the Stable ID its locator names, which
      // can be the deleted one's (as before this change); on an inspected page the deleted ID is gone.
      if (before) assert.equal(after.objects.some(object => object.stableId === picked.stableId), false, 'the deleted box is gone');
      assert.equal(after.objects.some(object => object.objectIndex === Number(picked.objectIndex) &&
        JSON.stringify(object.bounds) === JSON.stringify(picked.bounds)), false, 'the deleted box is gone');
      assert.equal(after.objects.find(object => object.objectIndex === otherIndex - 1)?.stableId, other.stableId);
      if (before) {
        assert.equal(after.objects.length, before.length - 1);
        // Every untouched object keeps its Stable ID.
        const ids = new Set(after.objects.map(object => object.stableId));
        assert.deepEqual(before.filter(object => object.stableId !== picked.stableId && !ids.has(object.stableId)).map(object => object.objectId), []);
      }
      // The next command on the moved box lands on it.
      await commit(api, pdfium, session, [{ type: 'object.transform', targetId: other.stableId, payload: { matrix: [1, 0, 0, 1, 10, 0] } }]);
      const afterMove = await shell.inspect(0);
      const movedBox = afterMove.objects.find(object => object.stableId === other.stableId);
      const original = after.objects.find(object => object.stableId === other.stableId);
      assert.ok(movedBox && JSON.stringify(movedBox.bounds) !== JSON.stringify(original.bounds), 'the move lands on the box');
      assert.deepEqual(afterMove.objects.filter(object => object.stableId !== other.stableId).map(object => object.bounds),
        after.objects.filter(object => object.stableId !== other.stableId).map(object => object.bounds), 'and on nothing else');
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
}

test('the Undo of a delete right after a hit inspection gives the page before', async t => {
  const { api, pdfium } = await loadRuntime(t);
  seededRandomValues(t);
  const session = await openPlan(api, pdfium, 'shift-undo');
  try {
    const shell = shellView(api, pdfium, session);
    const [picked] = (await hitInspect(api, pdfium, session, 0, boxCentre(3))).filter(object => object.typeName === 'path');
    const hash = await checkpoint(api, pdfium, session);
    await commit(api, pdfium, session, [{ type: 'object.delete', targetId: picked.stableId, payload: {} }]);
    await restore(api, pdfium, session, hash);
    const afterUndo = await shell.inspect(0);
    assertSameObjects(afterUndo.objects, await freshInspection(api, pdfium, await planPdf(), 0), 'the Undo gives the page before');
    assert.equal(afterUndo.objects.find(object => object.objectIndex === picked.objectIndex)?.stableId, picked.stableId,
      'the deleted box is back under its Stable ID');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

const pageLocalId = id => String(id).replace(/^p\d+:/u, '');
