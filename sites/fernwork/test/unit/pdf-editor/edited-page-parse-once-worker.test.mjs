import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// PDF-P1/P6 (w15-partial): a commit of text, style or delete parses the edited page once per content state. On
// CAD plan a text commit parsed the page seven times (~0.1 s each): preflight's frame validation and its lookup,
// the write, the committed page's frame validation, re-inspection and after-binding, and the inspection after the
// answer. The shared page must not change what is written: every step is compared byte for byte with the same steps
// on pages parsed afresh (`__fernworkPdfNoPageSharing`).

const fallbackFont = name => readFile(new URL(`../../../tools/vendor/pdf-tools/fallback-fonts/${name}`, import.meta.url))
  .then(bytes => new Uint8Array(bytes));

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction',
    'inspectSessionPage', 'acquireInspectionPage', 'prepareComplexFrameValidation', 'prepareBase14TextSourceCapability', 'putSessionResource', 'fidelityBaselineYieldChannel', 'saveDocument'];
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
    delete globalThis.__fernworkPdfNoPageSharing;
    delete globalThis.__fernworkPdfNoPageAdoption;
  });
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

// A plan-like page: a turned label (the CAD plan case), a straight line, a coloured box and some line work around them.
// Made once: every run opens the same bytes (pdf-lib stamps the creation time).
let planBytes = null;
async function planPdf() {
  if (planBytes) return planBytes;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([500, 400]);
  for (let index = 0; index < 40; index += 1) {
    page.drawLine({ start: { x: 10 + index * 12, y: 10 }, end: { x: 30 + index * 12, y: 390 }, thickness: 0.5, color: rgb(0.3, 0.3, 0.3) });
  }
  page.drawText('788.70 N', { x: 200, y: 200, size: 14, font, rotate: degrees(33) });
  page.drawText('Zufahrt Nord', { x: 60, y: 320, size: 16, font });
  page.drawText('Maßstab 1:500', { x: 360, y: 20, size: 9, font });
  page.drawText('Plan 4', { x: 360, y: 380, size: 9, font });
  page.drawRectangle({ x: 320, y: 60, width: 90, height: 40, color: rgb(0.2, 0.5, 0.8) });
  planBytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  return planBytes;
}

// Parses of the live document's pages (the fidelity probe's private copies parse theirs).
function countPageLoads(pdfium, documentHandle) {
  const load = pdfium.FPDF_LoadPage;
  const counter = { count: 0, restore() { pdfium.FPDF_LoadPage = load; } };
  pdfium.FPDF_LoadPage = (...args) => {
    if (args[0] === documentHandle) counter.count += 1;
    return load.apply(pdfium, args);
  };
  return counter;
}

// The shell's inspection after an answer, as the worker's INSPECT_PAGE request runs it.
async function inspectLikeShell(api, pdfium, session, pageIndex) {
  await api.prepareBase14TextSourceCapability(pdfium, session, pageIndex, api.acquireInspectionPage(pdfium, session, pageIndex));
  await api.prepareComplexFrameValidation(pdfium, session, pageIndex, api.acquireInspectionPage(pdfium, session, pageIndex),
    { verifyOnPreloaded: true });
  return api.inspectSessionPage(pdfium, session, { pageIndex }, api.acquireInspectionPage(pdfium, session, pageIndex));
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const objectsOf = inspection => inspection.objects.map(({ descriptorId: _id, ...object }) => object);

// A frame writer names its resources with random bytes; both runs draw the same ones.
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

// Opens the plan, then commits like the shell: a command, the inspection after the answer, the next command.
async function runEdits(api, pdfium, sessionId, { sharing, random }) {
  globalThis.__fernworkPdfNoPageSharing = !sharing;
  // The kept written page (w16) renames resources less often than a fresh parse; it has its own byte-level test
  // (written-page-adoption-worker.test.mjs). This one compares the shared parse with fresh ones.
  globalThis.__fernworkPdfNoPageAdoption = true;
  random.seed = 1;
  const session = api.openEngineSession(pdfium, { payload: { bytes: await planPdf(), requestedSessionId: sessionId,
    warmFidelityBaseline: false } });
  const steps = [];
  try {
    const hashes = [];
    for (const name of ['NotoSans-Regular.ttf', 'NotoSansHebrew-Regular.ttf']) {
      const bytes = await fallbackFont(name);
      const hash = createHash('sha256').update(bytes).digest('hex');
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes });
      hashes.push(hash);
    }
    session.defaultFontResourceHashes = Object.freeze(hashes);
    let inspection = await inspectLikeShell(api, pdfium, session, 0);
    const find = predicate => inspection.objects.find(object => !object.nested && predicate(object));
    const label = find(object => object.typeName === 'text' && /788/u.test(object.text || ''));
    const line = find(object => object.typeName === 'text' && /Zufahrt/u.test(object.text || ''));
    const box = find(object => object.typeName === 'path' && object.fillColor?.b > 150);
    assert.ok(label && line && box, 'the plan has its label, line and box');
    const commands = [
      // The first edit of the turned label writes a complex-text frame (a Form), the second edits that frame.
      { type: 'text.replace', targetId: label.stableId, payload: { text: '788.70 N שלום', language: 'he' } },
      { type: 'text.replace', targetId: label.stableId, payload: { text: '788.70 N2 שלום', language: 'he' } },
      { type: 'text.replace', targetId: line.stableId, payload: { text: 'Zufahrt Nordost' } },
      { type: 'object.set-properties', targetId: box.stableId, payload: { fillColor: { r: 200, g: 40, b: 40, a: 255 } } },
      { type: 'object.delete', targetId: line.stableId, payload: {} },
    ];
    for (const [index, command] of commands.entries()) {
      const loads = countPageLoads(pdfium, session.documentHandle);
      try {
        await api.applySessionTransaction(pdfium, session, { transactionId: `t${index}`, revision: session.revision,
          payload: { commands: [{ commandId: `c${index}`, ...command }] } });
        inspection = await inspectLikeShell(api, pdfium, session, 0);
      } finally {
        loads.restore();
      }
      steps.push({ command: command.type, loads: loads.count, bytes: sha(api.saveDocument(pdfium, session.documentHandle)),
        objects: JSON.stringify(objectsOf(inspection)) });
    }
  } finally {
    api.closeEngineSession(pdfium, session);
  }
  return steps;
}

test('text, style and delete commits parse the edited page once and write the same bytes', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const random = seededRandomValues(t);
  // The first session warms the module's font and subset caches, which name objects in the written file.
  await runEdits(api, pdfium, 'parse-once', { sharing: false, random });
  const fresh = await runEdits(api, pdfium, 'parse-once', { sharing: false, random });
  const shared = await runEdits(api, pdfium, 'parse-once', { sharing: true, random });
  for (const [index, step] of shared.entries()) {

    assert.equal(step.bytes, fresh[index].bytes, `${step.command} #${index}: the same document as with fresh pages`);
    if (step.objects !== fresh[index].objects) {
      const left = JSON.parse(fresh[index].objects); const right = JSON.parse(step.objects);
      const at = right.findIndex((object, i) => JSON.stringify(object) !== JSON.stringify(left[i]));
      const keys = at < 0 ? [] : Object.keys({ ...left[at], ...right[at] })
        .filter(key => JSON.stringify(left[at]?.[key]) !== JSON.stringify(right[at]?.[key]));
      assert.fail(`${step.command} #${index}: inspection differs at ${at}: ${keys.map(key => `${key}: ${JSON.stringify(left[at]?.[key])} vs ${JSON.stringify(right[at]?.[key])}`).join('; ').slice(0, 600)}`);
    }
  }
  // Fresh pages: two to seven parses per commit and its inspection (the second label edit: seven).
  assert.ok(fresh[1].loads >= 5, `fresh pages parse the frame page ${fresh[1].loads} times`);
  // Shared: the committed page once, read by the commit's own checks and by the inspection after it; the next commit's
  // preflight reads it again and its write adopts it.
  for (const [index, step] of shared.entries()) {
    if (index === 0) continue;
    assert.ok(step.loads <= 1, `${step.command} #${index}: ${step.loads} page parses (fresh pages: ${fresh[index].loads})`);
  }
});

test('the shared page of the current state is released when a commit cannot use it', async t => {
  const { api, pdfium } = await loadRuntime(t);
  globalThis.__fernworkPdfNoPageSharing = false;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([300, 200]).drawText('Seite eins', { x: 40, y: 100, size: 16, font });
  pdf.addPage([300, 200]).drawText('Seite zwei', { x: 40, y: 100, size: 16, font });
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: new Uint8Array(await pdf.save({ useObjectStreams: false })), requestedSessionId: 'parse-release', warmFidelityBaseline: false,
  } });
  try {
    const second = (await inspectLikeShell(api, pdfium, session, 1)).objects.find(object => object.typeName === 'text');
    const first = (await inspectLikeShell(api, pdfium, session, 0)).objects.find(object => object.typeName === 'text');
    assert.equal(session.inspectionPage?.pageIndex, 0);
    // A commit on page 2 while page 1 is shared: page 1's handle is released before the write, never adopted.
    await api.applySessionTransaction(pdfium, session, { transactionId: 'p2', revision: session.revision,
      payload: { commands: [{ commandId: 'p2', type: 'text.replace', targetId: second.stableId, payload: { text: 'Seite 2' } }] } });
    assert.notEqual(session.inspectionPage?.pageIndex, 0, 'no handle of another page survives a write');
    const after = (await inspectLikeShell(api, pdfium, session, 1)).objects.find(object => object.typeName === 'text');
    assert.equal(after.text, 'Seite 2');
    assert.equal((await inspectLikeShell(api, pdfium, session, 0)).objects
      .find(object => object.typeName === 'text').stableId, first.stableId);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
  assert.equal(session.inspectionPage, null, 'closing the session releases the shared page');
});
