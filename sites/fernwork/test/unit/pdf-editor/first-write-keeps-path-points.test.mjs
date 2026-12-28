import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// first-write-shortens-zero-height-paths: PDFium's page writer wrote every path CFX_Path::IsRect() takes for a
// rectangle as `re` of its points 0 and 2 (CPDF_PageContentGenerator::ProcessPathPoints). That is right only for a
// path in `re`'s own order; on the first whole-page write (any first text edit or delete on a page) it shortened lines
// of zero height or width drawn as four points (dense plan A's map: 85 of them, 75 shorter), closed open paths, and
// turned a rectangle with a repeated point into a line (also as a clip, which then hid what it clipped). Patch
// path-rectangle-operator-exact writes `re` only for the path `re` parses to and every other path point by point.
//
// Every path of a page with all related shapes must come back from a parse of the written bytes with the same
// segments (type, close flag) and the same points. Tolerance 0: the writer writes floats as the shortest decimal that
// reads back as the same float (SkFloatToDecimal), and `re` only where x + (x2 - x) gives the corners back exactly.
// The page renders the same pixels before and after the write (outside the edited text).

const SHAPES = [
  ['zero-height line, closed', '1 w 20 190 m 60 190 l 15 190 l 20 190 l h B'],
  ['zero-height line, open', '1 w 20 180 m 60 180 l 15 180 l 20 180 l S'],
  ['zero-width line, closed', '1 w 190 20 m 190 60 l 190 15 l 190 20 l h B'],
  ['zero-width line, open', '1 w 180 20 m 180 60 l 180 15 l 180 20 l S'],
  ['point', '1 J 3 w 100 100 m 100 100 l 100 100 l 100 100 l h S'],
  ['open path, three sides', '2 w 20 100 m 60 100 l 60 140 l 20 140 l S'],
  ['four sides back to the start, open', '6 w 0 J 0 j 90 20 m 130 20 l 130 50 l 90 50 l 90 20 l S'],
  ['rectangle as re', '10 10 30 20 re f'],
  ['rectangle as lines in re order', '50 10 m 80 10 l 80 30 l 50 30 l h f'],
  ['rectangle as lines the other way round', '1 w 140 70 m 140 90 l 170 90 l 170 70 l h B'],
  ['degenerate rectangle as re', '1 w 70 60 20 0 re B'],
  ['empty rectangle as re', '1 w 1 J 120 120 0 0 re S'],
  ['rectangle with a repeated point', '1 w 150 100 m 150 100 l 185 100 l 185 125 l 150 125 l 150 100 l h B'],
  ['curve, open', '1 w 10 150 m 30 175 60 175 80 150 c S'],
  ['curve, closed', '1 w 100 150 m 120 175 150 175 170 150 c 150 140 l h B'],
  ['quadrilateral', '1 w 20 60 m 40 70 l 30 80 l 10 70 l h B'],
  ['two subpaths', '1 w 60 40 m 75 40 l 75 52 l 60 52 l h 62 42 m 70 42 l S'],
  ['clipped by a rectangle with a repeated point', '150 30 m 150 30 l 185 30 l 185 55 l 150 55 l 150 30 l h W n 140 20 60 50 re f'],
  ['clipped by a rectangle', '100 30 30 25 re W n 95 25 40 35 re f'],
];

let fixtureBytes = null;
async function fixture() {
  if (fixtureBytes) return fixtureBytes;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([200, 200]);
  page.drawText('Hallo', { x: 150, y: 3, size: 6, font });
  const content = SHAPES.map(([, operators], index) => `q ${(index % 5) / 10} g 0 0 1 RG ${operators} Q`).join('\n');
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(content)));
  fixtureBytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  return fixtureBytes;
}

const runtimeUrl = new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url);

async function loadWorker(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const exported = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction',
    'inspectSessionPage', 'acquireInspectionPage', 'prepareComplexFrameValidation', 'prepareBase14TextSourceCapability',
    'putSessionResource', 'fidelityBaselineYieldChannel', 'saveDocument'];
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
  });
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(runtimeUrl) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

function openDocument(pdfium, bytes) {
  const { malloc, free } = pdfium.pdfium.wasmExports;
  const pointer = malloc(bytes.length);
  pdfium.pdfium.HEAPU8.set(bytes, pointer);
  const documentHandle = pdfium.FPDF_LoadMemDocument(pointer, bytes.length, '');
  assert.ok(documentHandle, 'the document opens');
  const page = pdfium.FPDF_LoadPage(documentHandle, 0);
  assert.ok(page, 'the page opens');
  return { documentHandle, page, close() {
    pdfium.FPDF_ClosePage(page);
    pdfium.FPDF_CloseDocument(documentHandle);
    free(pointer);
  } };
}

// Every path of the page (paint order) and every clip path of every object: segments as [type, x, y, close].
function pathsOf(pdfium, page) {
  const { malloc, free } = pdfium.pdfium.wasmExports;
  const scratch = malloc(8);
  const segment = handle => {
    assert.ok(pdfium.FPDFPathSegment_GetPoint(handle, scratch, scratch + 4));
    return [pdfium.FPDFPathSegment_GetType(handle), pdfium.pdfium.HEAPF32[scratch >> 2],
      pdfium.pdfium.HEAPF32[(scratch >> 2) + 1], pdfium.FPDFPathSegment_GetClose(handle) ? 1 : 0];
  };
  try {
    const paths = [];
    const clips = [];
    for (let index = 0; index < pdfium.FPDFPage_CountObjects(page); index += 1) {
      const object = pdfium.FPDFPage_GetObject(page, index);
      if (pdfium.FPDFPageObj_GetType(object) === 2) {
        const segments = [];
        for (let at = 0; at < pdfium.FPDFPath_CountSegments(object); at += 1) {
          segments.push(segment(pdfium.FPDFPath_GetPathSegment(object, at)));
        }
        paths.push(segments);
      }
      const clip = pdfium.FPDFPageObj_GetClipPath(object);
      if (!clip) continue;
      for (let path = 0; path < pdfium.FPDFClipPath_CountPaths(clip); path += 1) {
        const segments = [];
        for (let at = 0; at < pdfium.FPDFClipPath_CountPathSegments(clip, path); at += 1) {
          segments.push(segment(pdfium.FPDFClipPath_GetPathSegment(clip, path, at)));
        }
        clips.push(segments);
      }
    }
    return { paths, clips };
  } finally {
    free(scratch);
  }
}

const SCALE = 4;
function render(pdfium, page) {
  const size = 200 * SCALE;
  const bitmap = pdfium.FPDFBitmap_Create(size, size, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, size, size, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, size, size, 0, 0);
    const buffer = pdfium.FPDFBitmap_GetBuffer(bitmap);
    return pdfium.pdfium.HEAPU8.slice(buffer, buffer + pdfium.FPDFBitmap_GetStride(bitmap) * size);
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
  }
}

// Pixels that differ, outside the band y < 12 pt where the edited text sits.
function differingPixels(before, after) {
  const size = 200 * SCALE;
  let count = 0;
  for (let y = 0; y < size - 12 * SCALE; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      if (before[at] !== after[at] || before[at + 1] !== after[at + 1] || before[at + 2] !== after[at + 2]) count += 1;
    }
  }
  return count;
}

function stateOf(pdfium, bytes) {
  const document = openDocument(pdfium, bytes);
  try {
    return { ...pathsOf(pdfium, document.page), pixels: render(pdfium, document.page) };
  } finally {
    document.close();
  }
}

function assertSamePaths(actual, expected, label) {
  // One path object per shape (a clip path ends in `n` and paints nothing).
  assert.equal(expected.paths.length, SHAPES.length, 'the page has its paths');
  assert.equal(expected.clips.length, 2, 'the page has its clip paths');
  assert.equal(actual.paths.length, expected.paths.length, `${label}: the number of paths`);
  const changed = [];
  for (const [index, segments] of expected.paths.entries()) {
    if (JSON.stringify(actual.paths[index]) !== JSON.stringify(segments)) {
      changed.push(`${SHAPES[index][0]}: ${JSON.stringify(segments)} -> ${JSON.stringify(actual.paths[index])}`);
    }
  }
  assert.deepEqual(changed, [], `${label}: every path keeps its segments and points`);
  assert.deepEqual(actual.clips, expected.clips, `${label}: every clip path keeps its segments and points`);
}

test('the first whole-page write after a text edit keeps every path of the page as it was drawn (native)', async () => {
  const pdfium = await (await import('../../../../../packages/pdf-editor/pdfium/tests/pdfium-acceptance-helpers.mjs'))
    .loadRuntime(new URL('../../../../../packages/pdf-editor/pdfium/runtime', import.meta.url).pathname, await readFile(runtimeUrl));
  const { saveAsCopy } = await import('../../../../../packages/pdf-editor/pdfium/tests/pdfium-acceptance-helpers.mjs');
  const write = bytes => {
    const document = openDocument(pdfium, bytes);
    try {
      let text = null;
      for (let index = 0; index < pdfium.FPDFPage_CountObjects(document.page) && !text; index += 1) {
        const object = pdfium.FPDFPage_GetObject(document.page, index);
        if (pdfium.FPDFPageObj_GetType(object) === 1) text = object;
      }
      assert.ok(text, 'the page has its text');
      const value = 'Hallo\0';
      const pointer = pdfium.pdfium.wasmExports.malloc(value.length * 2);
      for (let index = 0; index < value.length; index += 1) pdfium.pdfium.HEAPU16[(pointer >> 1) + index] = value.charCodeAt(index);
      try { assert.ok(pdfium.FPDFText_SetText(text, pointer), 'the text edit'); } finally { pdfium.pdfium.wasmExports.free(pointer); }
      assert.ok(pdfium.FPDFPage_GenerateContent(document.page), 'the whole-page write');
      return saveAsCopy(pdfium, document.documentHandle);
    } finally {
      document.close();
    }
  };
  const source = await fixture();
  const before = stateOf(pdfium, source);
  const first = write(source);
  const afterFirst = stateOf(pdfium, first);
  assertSamePaths(afterFirst, before, 'first write');
  assert.equal(differingPixels(before.pixels, afterFirst.pixels), 0, 'first write: the same pixels');
  // The text is rewritten in the same font: the whole page renders the same.
  assert.equal(createHash('sha256').update(afterFirst.pixels).digest('hex'),
    createHash('sha256').update(before.pixels).digest('hex'), 'first write: the same page');
  const afterSecond = stateOf(pdfium, write(first));
  assertSamePaths(afterSecond, before, 'second write');
  assert.equal(differingPixels(before.pixels, afterSecond.pixels), 0, 'second write: the same pixels');
});

test('a text edit and a delete through the worker keep every other path of the page as it was drawn', async t => {
  const { api, pdfium } = await loadWorker(t);
  const source = await fixture();
  const before = stateOf(pdfium, source);
  const session = api.openEngineSession(pdfium, { payload: { bytes: source, requestedSessionId: 'nullpfad',
    warmFidelityBaseline: false } });
  try {
    const inspect = async () => {
      const page = () => api.acquireInspectionPage(pdfium, session, 0);
      await api.prepareBase14TextSourceCapability(pdfium, session, 0, page());
      await api.prepareComplexFrameValidation(pdfium, session, 0, page(), { verifyOnPreloaded: true });
      return api.inspectSessionPage(pdfium, session, { pageIndex: 0 }, page());
    };
    let inspection = await inspect();
    const text = inspection.objects.find(object => !object.nested && object.typeName === 'text' && /Hallo/u.test(object.text || ''));
    assert.ok(text, 'the page has its text');
    await api.applySessionTransaction(pdfium, session, { transactionId: 't0', revision: session.revision,
      payload: { commands: [{ commandId: 'c0', type: 'text.replace', targetId: text.stableId, payload: { text: 'Hallo!' } }] } });
    const afterEdit = stateOf(pdfium, api.saveDocument(pdfium, session.documentHandle));
    assertSamePaths(afterEdit, before, 'text edit');
    assert.equal(differingPixels(before.pixels, afterEdit.pixels), 0, 'text edit: the same pixels outside the text');

    // A delete writes the page again; the shapes stay (the edited text is deleted).
    inspection = await inspect();
    const edited = inspection.objects.find(object => !object.nested && object.typeName === 'text');
    assert.ok(edited, 'the edited text');
    await api.applySessionTransaction(pdfium, session, { transactionId: 't1', revision: session.revision,
      payload: { commands: [{ commandId: 'c1', type: 'object.delete', targetId: edited.stableId, payload: {} }] } });
    const afterDelete = stateOf(pdfium, api.saveDocument(pdfium, session.documentHandle));
    assertSamePaths(afterDelete, before, 'delete');
    assert.equal(differingPixels(before.pixels, afterDelete.pixels), 0, 'delete: the same pixels outside the text');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
