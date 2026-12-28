// XC-6: a click on a dense page before its inspection is done gets the objects under it first (a hit inspection), and
// the page's whole inspection runs in portions with room for such answers in between. Both must give every object the
// Stable ID the page's inspection in one piece gives it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, inspectSessionPageSteps, acquireInspectionPage, releaseInspectionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename),
      sourcefile: filename,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) },
    external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

// A grid of 20 × 15 boxes of 14 × 10 pt every 20 × 20 pt from (10, 10) (PDF user space), and one large box under all.
const PAGE = [420, 320];
async function gridFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage(PAGE);
  page.drawRectangle({ x: 5, y: 5, width: 410, height: 310, color: rgb(0.95, 0.95, 0.9) });
  for (let row = 0; row < 15; row += 1) {
    for (let column = 0; column < 20; column += 1) {
      page.drawRectangle({ x: 10 + column * 20, y: 10 + row * 20, width: 14, height: 10,
        borderWidth: 1, borderColor: rgb(0.1, 0.2, 0.3) });
    }
  }
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

// One worker module and PDFium for the file (each takes seconds to build and instantiate).
let runtime = null;
async function openSession(t, id) {
  runtime ||= (async () => {
    const api = await workerRuntime(test);
    const pdfium = await api.init({
      wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
    });
    pdfium.PDFiumExt_Init();
    return { api, pdfium };
  })();
  const { api, pdfium } = await runtime;
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await gridFixture(), requestedSessionId: id, pageIds: ['grid-page'], warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  return { api, pdfium, session };
}

const stableIds = inspection => new Map(inspection.objects.map(object => [object.objectId, object.stableId]));
// The shell sends top-left page coordinates: (x, PAGE height - y) in PDF user space.
const topLeft = (x, y) => ({ x, y: PAGE[1] - y });

test('a hit inspection holds the objects under the point, with the Stable IDs of the whole page', async t => {
  const { api, pdfium, session } = await openSession(t, 'hit-first-fresh');
  // Inside the box of column 3, row 2 (x 70-84, y 50-60), over the large box.
  const hit = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(77, 55), tolerance: 1 } });
  assert.equal(hit.hitInspection.certain, true);
  assert.equal(hit.inspectionBatch.complete, false);
  const whole = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
  const boxes = whole.objects.filter(object => {
    const b = object.pageBounds || object.bounds;
    return b.left - 1 <= 77 && b.right + 1 >= 77 && b.bottom - 1 <= 55 && b.top + 1 >= 55;
  });
  assert.equal(boxes.length, 2, 'the large box and one grid box lie under the point');
  assert.deepEqual(hit.objects.map(object => object.objectId).sort(), boxes.map(object => object.objectId).sort());
  const wholeIds = stableIds(whole);
  for (const object of hit.objects) assert.equal(object.stableId, wholeIds.get(object.objectId));
  assert.equal(session.bindings.size, whole.objects.length, 'the whole page bound each object once');

  // Off every grid box: only the large box; outside the page content: nothing.
  const between = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(88, 63), tolerance: 0.5 } });
  assert.deepEqual(between.objects.map(object => object.objectId), [whole.objects[0].objectId]);
  const outside = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(2, 2), tolerance: 0.5 } });
  assert.equal(outside.objects.length, 0);
});

test('after the page was bound, a hit takes only the bindings the whole page keeps, else it is uncertain', async t => {
  const { api, pdfium, session } = await openSession(t, 'hit-first-bound');
  const whole = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
  const hit = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(77, 55), tolerance: 1 } });
  assert.equal(hit.hitInspection.certain, true);
  const wholeIds = stableIds(whole);
  for (const object of hit.objects) assert.equal(object.stableId, wholeIds.get(object.objectId));
  const bindingsBefore = session.bindings.size;

  // A binding the whole page would have to search for (another locator): the hit names no Stable ID for it.
  const target = hit.objects.find(object => !object.nested && object.objectIndex > 0);
  const binding = session.bindings.get(target.stableId);
  binding.locator = { ...binding.locator, objectId: 'p0:o99999', objectIndex: 99999 };
  const unsure = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(77, 55), tolerance: 1 } });
  assert.equal(unsure.hitInspection.certain, false);
  assert.equal(session.bindings.size, bindingsBefore, 'a hit on a bound page creates no binding');
});

test('the whole inspection in portions equals the one in one piece, with hit inspections run in between', async t => {
  const reference = await openSession(t, 'hit-first-reference');
  const oneShot = reference.api.inspectSessionPage(reference.pdfium, reference.session, { pageIndex: 0 });

  const { api, pdfium, session } = await openSession(t, 'hit-first-portions');
  const loaded = api.acquireInspectionPage(pdfium, session, 0);
  const steps = api.inspectSessionPageSteps(pdfium, session, { pageIndex: 0 }, loaded, { portionMs: 0.0001 });
  const hits = [];
  let portions = 1;
  let step = steps.next();
  while (!step.done) {
    portions += 1;
    if (portions === 3) {
      hits.push(api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { ...topLeft(377, 295), tolerance: 1 } },
        api.acquireInspectionPage(pdfium, session, 0)));
    }
    step = steps.next();
  }
  const whole = step.value;
  assert.ok(portions > 3, `the page was described in ${portions} portions`);
  assert.equal(whole.inspectionBatch.complete, true);
  assert.deepEqual(whole.objects.map(object => object.objectId), oneShot.objects.map(object => object.objectId));
  assert.deepEqual([...stableIds(whole).values()], [...stableIds(oneShot).values()],
    'the same Stable IDs as the inspection in one piece');
  const wholeIds = stableIds(whole);
  assert.equal(hits[0].objects.length, 2);
  for (const object of hits[0].objects) assert.equal(object.stableId, wholeIds.get(object.objectId));
  assert.equal(session.bindings.size, whole.objects.length);
  api.releaseInspectionPage(pdfium, session);
});
