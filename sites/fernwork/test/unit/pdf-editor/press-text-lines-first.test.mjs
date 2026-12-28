// erstklick (01.12.): a press on text of a dense page whose first whole inspection still runs waited for that whole
// inspection's line list (dense plan A's map: 3.9-7.6 s on the PC). The page's text objects and lines now come first
// (a text-only inspection with `press`, run between two portions of the whole one like a hit inspection). They must be
// the lines of the whole inspection, under the same Stable IDs, and leave a later hit on the page certain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const shellUrl = new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url);

async function workerRuntime(t) {
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, inspectSessionPageSteps, acquireInspectionPage, releaseInspectionPage, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

// 300 short strokes (a plan's lines) and labels among them.
const PAGE = [420, 320];
const LABELS = ['Flur 12', 'Wohnen 24,5 m²', 'Bad', 'Kueche 8,2', 'Schlafen 14,0'];
async function planFixture() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage(PAGE);
  for (let index = 0; index < 300; index += 1) {
    const x = 10 + (index % 20) * 20, y = 10 + Math.floor(index / 20) * 20;
    page.drawLine({ start: { x, y }, end: { x: x + 14, y: y + 4 }, thickness: 0.5, color: rgb(0.1, 0.2, 0.3) });
  }
  LABELS.forEach((text, index) => page.drawText(text, { x: 30 + index * 70, y: 250 - index * 40, size: 9, font }));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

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
    payload: { bytes: await planFixture(), requestedSessionId: id, pageIds: ['plan-page'], warmFidelityBaseline: false },
  });
  t.after(() => api.closeEngineSession(pdfium, session));
  return { api, pdfium, session };
}

const lineKeys = inspection => (inspection.textLines || []).map(line => `${line.stableId}|${line.text}`).sort();
const stableIds = inspection => new Map(inspection.objects.map(object => [object.objectId, object.stableId]));
// The label "Bad" at (170, 170) PDF user space; the shell sends top-left page coordinates.
const ON_LABEL = { x: 175, y: PAGE[1] - 172, tolerance: 2 };

test('the press lines between two portions are the whole inspection\'s lines, under its Stable IDs', async t => {
  const reference = await openSession(t, 'press-lines-reference');
  const oneShot = reference.api.inspectSessionPage(reference.pdfium, reference.session, { pageIndex: 0 });
  assert.equal(oneShot.textLines.length, LABELS.length);

  const { api, pdfium, session } = await openSession(t, 'press-lines-portions');
  const loaded = api.acquireInspectionPage(pdfium, session, 0);
  const steps = api.inspectSessionPageSteps(pdfium, session, { pageIndex: 0 }, loaded, { portionMs: 0.0001 });
  let hit = null;
  let lines = null;
  let later = null;
  let portions = 1;
  let step = steps.next();
  while (!step.done) {
    portions += 1;
    // As the shell asks: the objects under the press, then (they hold text) the page's lines.
    if (portions === 3) {
      hit = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: ON_LABEL }, api.acquireInspectionPage(pdfium, session, 0));
      lines = api.inspectSessionPage(pdfium, session, { pageIndex: 0, textOnly: true, press: true },
        api.acquireInspectionPage(pdfium, session, 0));
    }
    // A second click before the page is done: its hit stays certain after the press lines bound the texts.
    if (portions === 5) {
      later = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: { x: 37, y: PAGE[1] - 252, tolerance: 2 } },
        api.acquireInspectionPage(pdfium, session, 0));
    }
    step = steps.next();
  }
  const whole = step.value;
  api.releaseInspectionPage(pdfium, session);
  assert.ok(portions > 5, `the page was described in ${portions} portions`);
  assert.equal(hit.hitInspection.certain, true);
  assert.ok(hit.objects.some(object => object.typeName === 'text'), 'the press lies on text');
  assert.equal(lines.textOnlyInspection, true);
  assert.equal(lines.textLines.length, LABELS.length, 'every label is a line of the press answer');
  assert.equal(later.hitInspection.certain, true, 'a later hit is certain');
  assert.deepEqual(lineKeys(lines), lineKeys(whole), 'the same lines under the same Stable IDs as the whole page');
  assert.deepEqual([...stableIds(whole).values()], [...stableIds(oneShot).values()],
    'the whole page keeps the Stable IDs of the inspection in one piece');
  const wholeIds = stableIds(whole);
  for (const object of [...hit.objects, ...lines.objects, ...later.objects]) {
    assert.equal(object.stableId, wholeIds.get(object.objectId), `${object.objectId} keeps its Stable ID`);
  }
  assert.equal(session.bindings.size, whole.objects.length, 'one binding per object');
});

test('the press lines before the hit: the hit is certain and the whole page keeps their Stable IDs', async t => {
  const { api, pdfium, session } = await openSession(t, 'press-lines-first');
  const lines = api.inspectSessionPage(pdfium, session, { pageIndex: 0, textOnly: true, press: true });
  const hit = api.inspectSessionPage(pdfium, session, { pageIndex: 0, hitPoint: ON_LABEL });
  assert.equal(hit.hitInspection.certain, true);
  const whole = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
  assert.deepEqual(lineKeys(lines), lineKeys(whole));
  assert.equal(session.bindings.size, whole.objects.length);
});

test('source: the worker runs a press\'s text-only inspection between portions; the shell asks for it and waits by it', async () => {
  const worker = await readFile(workerUrl, 'utf8');
  assert.match(worker, /const hitInspection = request\.type === EngineRequestType\.INSPECT_PAGE && \(request\.payload\?\.hitPoint != null \|\|\n\s+\(request\.payload\?\.textOnly === true && request\.payload\?\.press === true\)\);/u);
  const shell = await readFile(shellUrl, 'utf8');
  const start = shell.indexOf('const waitForPageObjects = (waiting) => {');
  const wait = shell.slice(start, shell.indexOf('return true;\n  };', start));
  assert.match(wait, /pressTextLinesServeHit\(answer\) && waiting\.needsText\?\.\(\)\) \{/u);
  assert.match(wait, /void pdfiumRuntime\.loadPressTextLines\(page, pageIndex\);/u);
  // The lines decide a press only where no plain Form lies under it (its texts are lines of the whole page only).
  assert.match(shell, /\(!linesPending \|\| !waiting\.needsText\?\.\(\) \|\| pressLinesShown\(waiting\)\)/u);
  assert.match(shell, /const pressLinesShown = waiting => hitAnswered\(waiting\) && pressTextLinesServeHit\(waiting\.hit\) &&/u);
});
