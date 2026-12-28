import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { prefetchHeldMove } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/tile-dirty-patch.js';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// PDF-P1/K7 (w16-native): the page a commit wrote is kept as the committed page instead of parsing the written stream
// again, and the next write on it copies every untouched object from that stream (EPDFPage_GenerateSplicedContent).
// Neither may change what is shown, extracted or inspected. Against pages parsed afresh and written whole
// (`__fernworkPdfNoPageAdoption`, `__fernworkPdfNoSplicedContent`) every step must render the same pixels, extract the
// same text, pass qpdf --check and inspect the same; the bytes differ only in resource names, which a fresh parse
// renames on every write (its name caches start empty). The kept page is compared with a fresh parse of the same state
// (adoptedWrittenPageDifference), and the spliced writes byte for byte with the whole-page writer on the same kept page
// (`__fernworkPdfSplicedContentCheck`, and the run with splicing off).

const fallbackFont = name => readFile(new URL(`../../../tools/vendor/pdf-tools/fallback-fonts/${name}`, import.meta.url))
  .then(bytes => new Uint8Array(bytes));

const SWITCHES = ['__fernworkPdfNoPageSharing', '__fernworkPdfNoPageAdoption', '__fernworkPdfNoSplicedContent',
  '__fernworkPdfSplicedContentCheck', '__fernworkPdfNoCommittedPageRender'];

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['executeEngineSessionRequest', 'enqueueSessionOperation', 'init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction',
    'inspectSessionPage', 'acquireInspectionPage', 'prepareComplexFrameValidation', 'prepareBase14TextSourceCapability',
    'putSessionResource', 'fidelityBaselineYieldChannel', 'saveDocument', 'adoptedWrittenPageDifference', 'renderableCommittedPage'];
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
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

// A plan-like page: a turned label, straight lines, a coloured box, line work in marked content (a layer, as CAD
// exports write it) and a clipped group.
let planBytes = null;
async function planPdf(clipped = true) {
  if (clipped && planBytes) return planBytes;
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
  // A Form XObject with children (a CAD block) after the objects the edits delete: its children move index with it.
  const block = await PDFDocument.create();
  const blockPage = block.addPage([120, 80]);
  blockPage.drawText('Block A', { x: 10, y: 50, size: 12, font: await block.embedFont(StandardFonts.Helvetica) });
  blockPage.drawRectangle({ x: 10, y: 10, width: 60, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  blockPage.drawLine({ start: { x: 80, y: 10 }, end: { x: 110, y: 70 }, thickness: 1, color: rgb(0.5, 0, 0.5) });
  const [form] = await pdf.embedPdf(await block.save());
  page.drawPage(form, { x: 20, y: 200, xScale: 0.8, yScale: 0.8 });
  const operators = ['/Layer1 BMC', '0 0.4 0 RG 1.25 w', '40 40 m 140 90 l S', '40 60 m 140 110 l S', 'EMC',
    '/Layer1 BMC', '/Span << /ActualText (x) >> BDC', '0.8 0 0 rg 150 150 30 20 re f', 'EMC', 'EMC',
    clipped ? 'q 200 100 120 60 re W n 0 0 1 rg 190 90 80 80 re f Q' : 'q 190 90 80 80 re 0 0 1 rg f Q',
    '0.33333 0.666667 0 rg 400.123456 300.987654 12.3456 7.891 re f'];
  page.node.addContentStream(pdf.context.register(pdf.context.stream(`q\n${operators.join('\n')}\nQ\n`)));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  if (clipped) planBytes = bytes;
  return bytes;
}

async function inspectLikeShell(api, pdfium, session, pageIndex) {
  await api.prepareBase14TextSourceCapability(pdfium, session, pageIndex, api.acquireInspectionPage(pdfium, session, pageIndex));
  await api.prepareComplexFrameValidation(pdfium, session, pageIndex, api.acquireInspectionPage(pdfium, session, pageIndex),
    { verifyOnPreloaded: true });
  return api.inspectSessionPage(pdfium, session, { pageIndex }, api.acquireInspectionPage(pdfium, session, pageIndex));
}

function countPageLoads(pdfium, documentHandle) {
  const load = pdfium.FPDF_LoadPage;
  const counter = { count: 0, restore() { pdfium.FPDF_LoadPage = load; } };
  pdfium.FPDF_LoadPage = (...args) => {
    if (args[0] === documentHandle) counter.count += 1;
    return load.apply(pdfium, args);
  };
  return counter;
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function pixelsOf(pdfium, page) {
  const [width, height] = [1000, 800];
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const buffer = pdfium.FPDFBitmap_GetBuffer(bitmap);
    return sha(pdfium.pdfium.HEAPU8.subarray(buffer, buffer + pdfium.FPDFBitmap_GetStride(bitmap) * height));
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
  }
}

// What a viewer and a reader get from saved bytes: page 1 at twice its size, and its text (PDFium).
function exportOf(pdfium, bytes) {
  const { malloc, free } = pdfium.pdfium.wasmExports;
  const pointer = malloc(bytes.length);
  pdfium.pdfium.HEAPU8.set(bytes, pointer);
  const documentHandle = pdfium.FPDF_LoadMemDocument(pointer, bytes.length, '');
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  const textPage = pdfium.FPDFText_LoadPage(page);
  try {
    const pixels = pixelsOf(pdfium, page);
    const count = Number(pdfium.FPDFText_CountChars(textPage));
    const text = malloc((count + 1) * 2);
    try {
      pdfium.FPDFText_GetText(textPage, 0, count, text);
      return { pixels, text: Buffer.from(pdfium.pdfium.HEAPU8.slice(text, text + count * 2)).toString('utf16le') };
    } finally {
      free(text);
    }
  } finally {
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(documentHandle);
    free(pointer);
  }
}

// qpdf --check and pdftotext of saved bytes, when the tools are installed (null otherwise).
function toolsOf(bytes) {
  const directory = mkdtempSync(join(tmpdir(), 'fw-written-page-'));
  try {
    const file = join(directory, 'step.pdf');
    writeFileSync(file, bytes);
    let qpdf = null;
    let text = null;
    try { qpdf = execFileSync('qpdf', ['--check', file], { encoding: 'utf8' }).includes('No syntax or stream encoding errors'); } catch (error) { qpdf = error.code === 'ENOENT' ? null : false; }
    try { text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { qpdf, text };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const objectsOf = inspection => inspection.objects.map(({ descriptorId: _id, ...object }) => object);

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

// Opens the plan and commits like the shell: a command, the inspection after the answer, the next command.
async function runEdits(api, pdfium, sessionId, { adopt, splice, random }) {
  globalThis.__fernworkPdfNoPageSharing = false;
  globalThis.__fernworkPdfNoPageAdoption = !adopt;
  globalThis.__fernworkPdfNoSplicedContent = !splice;
  globalThis.__fernworkPdfSplicedContentCheck = splice === 'check';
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
    const scale = find(object => object.typeName === 'text' && /Maßstab/u.test(object.text || ''));
    const box = find(object => object.typeName === 'path' && object.fillColor?.b > 150 && object.fillColor?.r < 100);
    const layered = inspection.objects.filter(object => !object.nested && object.typeName === 'path' &&
      object.strokeColor?.g > 90 && object.strokeColor?.r === 0 && object.fillColor?.r === 0 && object.fillColor?.b === 0);
    const odd = find(object => object.typeName === 'path' && object.fillColor?.g > 160 && object.fillColor?.r > 80);
    assert.ok(label && line && scale && box && odd && layered.length === 2, 'the plan has its objects');
    const commands = [
      { type: 'text.replace', targetId: line.stableId, payload: { text: 'Zufahrt Nordost' } },
      // As the shell sends a plain line edit: a native text-envelope candidate.
      { type: 'text.replace', targetId: line.stableId, payload: { text: 'Zufahrt Nordost 2', sourceText: 'Zufahrt Nordost',
        semanticText: true, allowNaturalWidth: true, fontOverride: false, fontSizeOverride: false, colorOverride: false } },
      { type: 'object.set-properties', targetId: box.stableId, payload: { fillColor: { r: 200, g: 40, b: 40, a: 255 } } },
      { type: 'object.set-properties', targetId: layered[0].stableId, payload: { strokeColor: { r: 0, g: 0, b: 200, a: 255 } } },
      { type: 'object.transform', targetId: odd.stableId, payload: { matrix: [1, 0, 0, 1, 7.25, -3.5] } },
      { type: 'object.delete', targetId: layered[1].stableId, payload: {} },
      { type: 'text.replace', targetId: scale.stableId, payload: { text: 'Maßstab 1:250' } },
      // The turned label becomes a complex-text frame (a Form): not kept, parsed afresh.
      { type: 'text.replace', targetId: label.stableId, payload: { text: '788.70 N שלום', language: 'he' } },
      { type: 'object.delete', targetId: line.stableId, payload: {} },
      { type: 'text.replace', targetId: scale.stableId, payload: { text: 'Maßstab 1:200', sourceText: 'Maßstab 1:250',
        semanticText: true, allowNaturalWidth: true, fontOverride: false, fontSizeOverride: false, colorOverride: false } },
    ];
    for (const [index, command] of commands.entries()) {
      const loads = countPageLoads(pdfium, session.documentHandle);
      let result;
      try {
        result = await api.applySessionTransaction(pdfium, session, { transactionId: `t${index}`, revision: session.revision,
          payload: { commands: [{ commandId: `c${index}`, ...command }] } });
        inspection = await inspectLikeShell(api, pdfium, session, 0);
      } finally {
        loads.restore();
      }
      const timing = result.diagnostics.timing;
      const kept = session.inspectionPage?.written === true;
      const render = kept ? api.renderableCommittedPage(session, 0) : null;
      if (kept) assert.ok(render, command.type);
      const pixels = render && pixelsOf(pdfium, render.pageHandle);
      const saved = api.saveDocument(pdfium, session.documentHandle);
      const reopened = exportOf(pdfium, saved);
      if (kept) assert.equal(pixels, reopened.pixels, command.type);
      steps.push({ command: command.type, loads: loads.count, adopted: timing.writtenPageAdopted,
        spliced: timing.splicedPagesWritten, bytes: sha(saved), export: reopened, tools: toolsOf(saved),
        objects: JSON.stringify(objectsOf(inspection)),
        // The proof: the kept page against a fresh parse of the same state.
        difference: kept ? api.adoptedWrittenPageDifference(pdfium, session, session.inspectionPage) : null });
    }
    steps.checks = session.splicedContentChecks || [];
  } finally {
    api.closeEngineSession(pdfium, session);
  }
  return steps;
}

function assertSameSteps(actual, expected, label, { bytes = true } = {}) {
  for (const [index, step] of actual.entries()) {
    if (bytes) assert.equal(step.bytes, expected[index].bytes, `${label} ${step.command} #${index}: the same document`);
    assert.equal(step.export.pixels, expected[index].export.pixels, `${label} ${step.command} #${index}: the same pixels`);
    assert.equal(step.export.text, expected[index].export.text, `${label} ${step.command} #${index}: the same text`);
    assert.equal(step.tools.text, expected[index].tools.text, `${label} ${step.command} #${index}: the same pdftotext`);
    assert.notEqual(step.tools.qpdf, false, `${label} ${step.command} #${index}: qpdf --check`);
    if (step.objects !== expected[index].objects) {
      const left = JSON.parse(expected[index].objects); const right = JSON.parse(step.objects);
      const at = right.findIndex((object, i) => JSON.stringify(object) !== JSON.stringify(left[i]));
      const keys = at < 0 ? [] : Object.keys({ ...left[at], ...right[at] })
        .filter(key => JSON.stringify(left[at]?.[key]) !== JSON.stringify(right[at]?.[key]));
      assert.fail(`${label} ${step.command} #${index}: inspection differs at ${at}: ${keys.map(key =>
        `${key}: ${JSON.stringify(left[at]?.[key])} vs ${JSON.stringify(right[at]?.[key])}`).join('; ').slice(0, 600)}`);
    }
  }
}

test('a kept written page and spliced writes show, extract and inspect like fresh pages; a splice writes the whole-page bytes', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const random = seededRandomValues(t);
  // The first session warms the module's font and subset caches, which name objects in the written file.
  await runEdits(api, pdfium, 'adopt', { adopt: false, splice: false, random });
  const fresh = await runEdits(api, pdfium, 'adopt', { adopt: false, splice: false, random });
  const adopted = await runEdits(api, pdfium, 'adopt', { adopt: true, splice: false, random });
  const spliced = await runEdits(api, pdfium, 'adopt', { adopt: true, splice: true, random });
  const checked = await runEdits(api, pdfium, 'adopt', { adopt: true, splice: 'check', random });
  // Against today's path: what is shown, extracted and inspected.
  assertSameSteps(adopted, fresh, 'kept page', { bytes: false });
  assertSameSteps(spliced, fresh, 'spliced', { bytes: false });
  // On the kept page, a splice writes the whole-page writer's bytes.
  assertSameSteps(spliced, adopted, 'spliced against whole-page writes');
  assertSameSteps(checked, adopted, 'checked splice');
  for (const [index, step] of [...adopted, ...spliced].entries()) {
    assert.equal(step.difference, null, `${step.command} #${index}: the kept page is its fresh parse`);
  }
  // Kept: a write on a page whose stream PDFium wrote before parses nothing. The first write of the source stream,
  // the move (transform-only writer) and the write after it parse afresh.
  for (const [index, step] of adopted.entries()) {
    if (step.adopted) assert.equal(step.loads, 0, `${step.command} #${index}: ${step.loads} parses`);
  }
  assert.ok(adopted.filter(step => step.adopted).length >= 7, `kept pages: ${adopted.map(step => step.adopted)}`);
  assert.ok(fresh.every(step => !step.adopted && step.loads >= 1), 'fresh pages are parsed for every commit');
  // Spliced: every write on a kept page after the first copies from the previous one.
  assert.ok(spliced.filter(step => step.spliced).length >= 5, `spliced writes: ${spliced.map(step => step.spliced)}`);
  assert.ok(checked.checks.length >= 5 && checked.checks.every(check => check.equal),
    `every checked splice is the whole-page program: ${JSON.stringify(checked.checks)}`);
});

test('a clipped path move, Undo and Redo render the committed pixels without a second parse (PDF-A1)', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await planPdf(), requestedSessionId: 'clipped',
    warmFidelityBaseline: false } });
  try {
    const inspection = await inspectLikeShell(api, pdfium, session, 0);
    // The blue path crosses its clip. The transform-only writer must refuse the move.
    const target = inspection.objects.find(object => !object.nested && object.typeName === 'path' &&
      object.fillColor?.b === 255 && object.fillColor.r === 0 && object.fillColor.g === 0);
    assert.ok(target);
    const images = [];
    const routed = [];
    const prefetch = [];
    const { a, b, c, d, e, f } = target.matrix;
    // The shell publishes a logical ID so the reply reads back the committed binding.
    const semanticSourceId = `p0:object:${target.objectId}`;
    for (const [step, dx] of [['move', 12], ['undo', 0], ['redo', 12]]) {
      const result = await api.applySessionTransaction(pdfium, session, { transactionId: step, revision: session.revision,
        payload: { commands: [{ commandId: step, type: 'object.transform', targetId: target.stableId,
          payload: { semanticSourceId, matrix: [a, b, c, d, e + dx, f] } }] } });
      assert.equal(result.diagnostics.timing.transformOnlyContentResult, 3, step);
      assert.equal(result.diagnostics.timing.writtenPageAdopted, step !== 'move', step);
      const entry = session.inspectionPage;
      assert.ok(entry?.pageHandle, step);
      routed.push(api.renderableCommittedPage(session, 0) === entry);
      const [pageId] = result.dirtyPages;
      prefetch.push(prefetchHeldMove(result, pageId));
      if (step === 'redo') {
        assert.ok(result.dirtyRegions?.[pageId]?.length);
        assert.equal(prefetchHeldMove(result, 'other'), false);
        assert.equal(prefetchHeldMove({ ...result, dirtyRegions: {} }, pageId), false);
        assert.equal(prefetchHeldMove({ ...result, effects: [{ ...result.effects[0], action: 'annotation.add' }] }, pageId), false);
        const timing = { ...result.diagnostics.timing, writtenPageAdopted: false };
        assert.equal(prefetchHeldMove({ ...result, diagnostics: { timing } }, pageId), false);
      }
      const pixels = pixelsOf(pdfium, entry.pageHandle);
      assert.equal(pixels, exportOf(pdfium, api.saveDocument(pdfium, session.documentHandle)).pixels, step);
      images.push(pixels);
      await inspectLikeShell(api, pdfium, session, 0);
    }
    assert.notEqual(images[0], images[1]);
    assert.equal(images[0], images[2]);
    assert.deepEqual(routed, [true, true, true]);
    assert.deepEqual(prefetch, [false, true, true], 'the first rewrite repaints whole, subsequent moves can patch early');
    const entry = session.inspectionPage;
    for (const change of [{ stamp: 'stale' }, { reparsedForRender: false }]) {
      session.inspectionPage = { ...entry, ...change };
      assert.equal(api.renderableCommittedPage(session, 0), null);
    }
    session.inspectionPage = entry;
    session.writtenPageAdoptionOff = true;
    assert.equal(api.renderableCommittedPage(session, 0), null);
    session.writtenPageAdoptionOff = false;
    globalThis.__fernworkPdfNoCommittedPageRender = true;
    assert.equal(api.renderableCommittedPage(session, 0), null);
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('only the same reparsed path can reuse the adopted page for its next move (PDF-A1)', async t => {
  const { api, pdfium } = await loadRuntime(t);
  globalThis.__fernworkPdfSplicedContentCheck = true;
  const session = api.openEngineSession(pdfium, { payload: { bytes: await planPdf(), requestedSessionId: 'path-reuse',
    warmFidelityBaseline: false } });
  try {
    const inspection = await inspectLikeShell(api, pdfium, session, 0);
    const paths = inspection.objects.filter(object => !object.nested && object.typeName === 'path');
    const clipped = paths.find(object => object.fillColor?.b === 255 && !object.fillColor.r && !object.fillColor.g);
    const other = paths.find(object => object.fillColor?.b > 150 && object.fillColor.b < 240);
    assert.ok(clipped && other);
    async function apply(step, target, payload, type = 'object.transform') {
      const counter = countPageLoads(pdfium, session.documentHandle);
      let result;
      try {
        result = await api.applySessionTransaction(pdfium, session, { transactionId: step, revision: session.revision,
          payload: { commands: [{ commandId: step, type, targetId: target.stableId,
            payload: { semanticSourceId: `p0:object:${target.objectId}`, ...payload } }] } });
      } finally {
        counter.restore();
      }
      const entry = api.renderableCommittedPage(session, 0);
      assert.ok(entry, step);
      const pixels = pixelsOf(pdfium, entry.pageHandle);
      assert.equal(pixels, exportOf(pdfium, api.saveDocument(pdfium, session.documentHandle)).pixels, step);
      await inspectLikeShell(api, pdfium, session, 0);
      return { result, pixels, loads: counter.count, entry };
    }
    function move(step, dx, target = clipped) {
      const { a, b, c, d, e, f } = target.matrix;
      return apply(step, target, { matrix: [a, b, c, d, e + dx, f] });
    }
    const first = await move('move', 12);
    const undo = await move('undo', 0);
    assert.equal(undo.entry.written, true);
    assert.equal(undo.entry, api.renderableCommittedPage(session, 0));
    const redo = await move('redo', 12);
    assert.equal(redo.pixels, first.pixels);
    assert.notEqual(redo.pixels, undo.pixels);
    assert.equal(redo.entry.written, true);

    // Keep the page but break the chain of moves by editing a sibling.
    const styled = await apply('style', other, { fillColor: { r: 220, g: 40, b: 40, a: 255 } }, 'object.set-properties');
    assert.equal(styled.entry.written, true);
    const afterStyle = await move('after-style', 16);
    assert.ok(afterStyle.loads > 0, 'another edit on this page invalidates the reuse');
    assert.equal(afterStyle.entry.written, true);
    const different = await move('different', 5, other);
    assert.ok(different.loads > 0, 'another path needs a fresh parse for its paint span');
    assert.equal(different.result.diagnostics.timing.transformOnlyPagesWritten, 1);

    assert.equal(redo.loads, 0, 'the same path after Undo already has a current parse');
    assert.equal(redo.result.diagnostics.timing.splicedPagesWritten, 1);
    assert.ok(session.splicedContentChecks?.some(check => check.revision === redo.result.committedRevision && check.equal),
      'the native splice matches the whole /Contents program byte for byte');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('the first path rewrite repaints whole without changing group or multi-selection handling (PDF-A1)', async () => {
  const { firstPathRewrite } = await import('../../../../../packages/pdf-editor/src/pdf-editor/rendering/tile-dirty-patch.js');
  const timing = { transformOnlyContentResult: 3, splicedContentResult: 3, writtenPageAdopted: false };
  const path = { pageId: 'p', kind: 'path', descriptor: { nested: false, formPath: [] } };
  const move = { action: 'object.transform', afterBinding: path };
  const result = { diagnostics: { timing }, dirtyPages: ['p'], effects: [move] };
  const accepts = change => firstPathRewrite({ ...result, ...change });
  assert.equal(accepts({ diagnostics: null }), false);
  assert.equal(accepts({ dirtyPages: ['p', 'p2'] }), false);
  assert.equal(accepts({ effects: [move, move] }), false, 'multi-selection');
  for (const binding of [{ kind: 'form' }, { descriptor: { nested: true } }, { descriptor: { formPath: [0] } },
    { pageId: 'p2' }, { kind: 'image' }]) {
    assert.equal(accepts({ effects: [{ ...move, afterBinding: { ...path, ...binding } }] }), false);
  }
  assert.equal(accepts({ effects: [{ ...move, action: 'annotation.add' }] }), false);
  assert.equal(accepts({ dirtyRegions: { p: [{}] } }), false);
  for (const change of [{ writtenPageAdopted: true }, { splicedContentResult: 0 }, { transformOnlyContentResult: 0 }]) {
    assert.equal(accepts({ diagnostics: { timing: { ...timing, ...change } } }), false);
  }
  assert.equal(accepts({}), true);
});

for (const clipped of [true, false]) {
  test(`cold path and immediate sibling moves survive a fresh parse at each Undo and Redo (clip=${clipped})`, async t => {
    const { api, pdfium } = await loadRuntime(t);
    const session = api.openEngineSession(pdfium, { payload: { bytes: await planPdf(clipped),
      requestedSessionId: 'cold-path', warmFidelityBaseline: false } });
    try {
      const inspection = await inspectLikeShell(api, pdfium, session, 0);
      const paths = inspection.objects.filter(object => !object.nested && object.typeName === 'path');
      const first = paths.find(object => object.fillColor?.b === 255 && !object.fillColor.r && !object.fillColor.g);
      const sibling = paths.find(object => object.fillColor?.b > 150 && object.fillColor.b < 240);
      assert.ok(first && sibling);
      const images = [];
      for (const [step, target, dx] of [['move', first, 12], ['sibling', sibling, -20],
        ['undo sibling', sibling, 0], ['undo move', first, 0], ['redo move', first, 12], ['redo sibling', sibling, -20]]) {
        const { a, b, c, d, e, f } = target.matrix;
        const result = await api.applySessionTransaction(pdfium, session, { transactionId: step, revision: session.revision,
          payload: { commands: [{ commandId: step, type: 'object.transform', targetId: target.stableId,
            payload: { semanticSourceId: `p0:object:${target.objectId}`, matrix: [a, b, c, d, e + dx, f] } }] } });
        const entry = api.renderableCommittedPage(session, 0);
        assert.ok(entry, step);
        if (step === 'move') {
          assert.equal(result.diagnostics.timing.transformOnlyContentResult, 3);
          assert.equal(result.diagnostics.timing.splicedContentResult, 3);
          assert.equal(result.dirtyRegions?.[result.dirtyPages[0]], undefined);
        }
        const pixels = pixelsOf(pdfium, entry.pageHandle);
        assert.equal(pixels, exportOf(pdfium, api.saveDocument(pdfium, session.documentHandle)).pixels, step);
        images.push(pixels);
      }
      assert.notEqual(images[0], images[1]);
      assert.notEqual(images[2], images[3]);
      assert.deepEqual(images.slice(4), images.slice(0, 2));
    } finally {
      api.closeEngineSession(pdfium, session);
    }
  });
}

// PDF-A1. Put the warm render and the next transaction into PDFium's real
// session queue behind one barrier. The two preview cancels seen on release
// address a different job. A visible raster must never be treated as warm.
test('a write retires only its page and revision warm-up, including after an annotation and through history', async t => {
  const { api, pdfium } = await loadRuntime(t);
  const pdf = await PDFDocument.load(await planPdf());
  pdf.addPage([500, 400]);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await pdf.save(), requestedSessionId: 'warm',
    warmFidelityBaseline: false, renderWorkers: true } });
  let seq = 0;
  const request = (type, payload, extra = {}) => api.executeEngineSessionRequest(pdfium, {
    type, sessionId: session.id, requestId: 'n' + (++seq), revision: session.revision, payload, ...extra,
  });
  const draw = async target => {
    const { response } = await request('render', {
      jobId: 'picture-' + seq, pageIndex: 0, scale: 1, tile: null, byteOrder: 'RGBA', annotationMode: 'document',
    }, { sessionId: target.id, revision: target.revision });
    const { pixels, width, height } = response.result;
    return createHash('sha256').update(width + 'x' + height + ':').update(pixels).digest('hex');
  };
  const result = promise => promise.then(({ response }) => response.result, err => err.code);
  try {
    await api.applySessionTransaction(pdfium, session, { transactionId: 'annotation', revision: 0,
      payload: { commands: [{ commandId: 'insert', type: 'annotation.set', targetId: 'note', payload: {
        pageIndex: 0, subtypeName: 'freetext', contents: 'Note', bounds: { left: 80, bottom: 120, right: 180, top: 150 },
        fontFamily: 5, fontSize: 12, fontColor: '#111111', backgroundColor: 'transparent',
        borderColor: 'transparent', borderWidth: 0,
      } }] } });
    const inspection = await inspectLikeShell(api, pdfium, session, 0);
    const target = inspection.objects.find(o => o.typeName === 'path' && o.fillColor?.b === 255 && !o.fillColor.r);
    assert.ok(target);
    const { a, b, c, d, e, f } = target.matrix;
    const pictures = [];
    const cancelled = [];
    for (const [step, dx, mode] of [['first', 10, 'same'], ['second', 20, 'same'],
      ['undo second', 10, 'other page'], ['undo first', 0, 'old revision'],
      ['redo first', 10, 'visible'], ['redo second', 20, 'same']]) {
      const index = mode === 'other page' ? 1 : 0;
      const requestId = 'warm-' + seq;
      const jobId = 'edit-warm-' + requestId;
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      const gate = api.enqueueSessionOperation(session, () => hold);
      const render = result(request('render', {
        jobId, pageIndex: index, pageId: session.pageIds[index], scale: 0.02, tile: null,
        editWarm: mode !== 'visible', hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
      }, { requestId, revision: mode === 'old revision' ? session.revision - 1 : session.revision }));
      for (let i = 0; i < 2; ++i) await request('cancelRender', { jobId: 'preview' });
      const write = request('applyTransaction', { commands: [{ commandId: step, type: 'object.transform',
        targetId: target.stableId, payload: { matrix: [a, b, c, d, e + dx, f] } }] }, { transactionId: step });
      release();
      await gate;
      const [raster, edit] = await Promise.all([render, write]);
      if (mode === 'same') cancelled.push(raster === 'render-cancelled');
      else if (mode === 'old revision') {
        assert.equal(raster, 'revision-conflict');
        assert.equal(session.cancelledRenders.has(jobId), false);
      } else assert.equal(raster.pageIndex, index, mode);
      assert.equal(edit.response.revision, pictures.length + 2);
      const pixels = await draw(session);
      const copy = api.openEngineSession(pdfium, { payload: { bytes: api.saveDocument(pdfium, session.documentHandle),
        requestedSessionId: 'check-' + seq, warmFidelityBaseline: false } });
      try { assert.equal(pixels, await draw(copy), step); } finally { api.closeEngineSession(pdfium, copy); }
      pictures.push(pixels);
    }
    assert.notEqual(pictures[0], pictures[1]);
    assert.deepEqual(pictures.slice(4), pictures.slice(0, 2));
    assert.equal(pictures[2], pictures[0]);
    assert.deepEqual(cancelled, [true, true, true], 'matching warm render still completed');
  } finally { api.closeEngineSession(pdfium, session); }
});

test('a speculative full raster belongs only to its parsed page, view and revision (PDF-A1)', async () => {
  const { firstPathOverviewRequest } = await import('../../../../../packages/pdf-editor/src/pdf-editor/rendering/tile-dirty-patch.js');
  const timing = { transformOnlyContentResult: 3, splicedContentResult: 3, writtenPageAdopted: false };
  const path = { pageId: 'p', kind: 'path', descriptor: { nested: false, formPath: [] } };
  const move = { action: 'object.transform', afterBinding: path };
  const result = { diagnostics: { timing }, dirtyPages: ['p'], effects: [move],
    editCommittedPageIndexes: [1], committedRevision: 7 };
  const page = { id: 'p', sourceIndex: 1, rotation: 90 };
  let zooming = false;
  const view = { rotation: 90, scale: 1.2, zoom: 2, hiddenVisibilityKey: '|', zoomActive: () => zooming };
  const engine = { revision: 7, sessionId: 'own' };
  const runtime = { engine, atomicOverviewViews: new Map([['p', view]]) };
  const ask = change => firstPathOverviewRequest(runtime, { ...result, ...change }, page);
  for (const change of [{ editCommittedPageIndexes: null }, { editCommittedPageIndexes: [2] },
    { committedRevision: 6 }, { effects: [move, move] }, { dirtyRegions: { p: [{}] } }]) {
    assert.equal(ask(change), null);
  }
  const request = ask({});
  assert.equal(request.scale, 1.2);
  assert.equal(request.displayRotation, 90);
  assert.equal(request.tile, null);
  runtime.atomicOverviewViews.set('p', { ...view });
  assert.equal(request.acceptOverview(), true);
  zooming = true;
  assert.equal(request.acceptOverview(), false, 'compositor has zoomed before the view updates');
  assert.equal(ask({}), null);
  zooming = false;
  for (const change of [{ zoom: 3 }, { scale: 2 }, { rotation: 0 }, { hiddenVisibilityKey: 'x|' },
    { hiddenVisibilityKey: '|123' }]) {
    runtime.atomicOverviewViews.set('p', { ...view, ...change });
    assert.equal(request.acceptOverview(), false);
    if (change.hiddenVisibilityKey || change.rotation === 0) assert.equal(ask({}), null);
  }
  runtime.atomicOverviewViews.delete('p');
  assert.equal(request.acceptOverview(), false);
  runtime.atomicOverviewViews.set('p', view);
  engine.sessionId = 'other';
  assert.equal(request.acceptOverview(), false);
  engine.sessionId = 'own';
  engine.revision++;
  assert.equal(request.acceptOverview(), false);
});
