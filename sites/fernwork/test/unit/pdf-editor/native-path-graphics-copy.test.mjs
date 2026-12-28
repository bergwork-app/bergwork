import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const source = await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is missing`);
  const parameters = source.indexOf('(', start);
  let parameterDepth = 0;
  let open = -1;
  for (let index = parameters; index < source.length; index += 1) {
    if (source[index] === '(') parameterDepth += 1;
    else if (source[index] === ')' && --parameterDepth === 0) {
      open = source.indexOf('{', index + 1);
      break;
    }
  }
  assert.ok(open > parameters, `${name} parameter list is incomplete`);
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue; }
    if (char === '{') depth += 1;
    if (char === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`${name} is incomplete`);
}

test('rebuilt existing paths copy native state within the exact page holder', () => {
  const create = functionSource('createPathObjectFromRebuildSegments');
  assert.match(create, /findPageObjectIndexByHandle\(pdfium, pageHandle, sourceObjectHandle\) < 0/u);
  assert.match(create, /PDFiumExt_CopyObjectGraphicsState\(objectHandle, sourceObjectHandle\)/u);
  assert.doesNotMatch(create, /FPDFPageObj_Set(?:Fill|Stroke)Color/u,
    'native colors and color spaces must not be reconstructed through RGB setters');
  assert.doesNotMatch(create, /addInternalPathStateMark/u,
    'copied content marks must not be duplicated');

  const detach = functionSource('detachTopLevelPathSubpath');
  assert.match(detach,
    /createPathObjectFromRebuildSegments\(\s*pdfium, pageHandle, remainingSegments, state, match\.objectHandle/u);
  assert.match(detach,
    /createPathObjectFromRebuildSegments\(\s*pdfium, pageHandle, detachedSegments, state, match\.objectHandle/u);
  const reattach = functionSource('reattachTopLevelPathSubpath');
  assert.match(reattach,
    /createPathObjectFromRebuildSegments\(\s*pdfium, pageHandle, originalSegments, remainingState, match\.objectHandle/u);
});

test('top-level replacement copies state before a narrowly requested alpha override', () => {
  const replace = functionSource('replaceTopLevelPathObject');
  const holderCheck = replace.indexOf('findPageObjectIndexByHandle(pdfium, pageHandle, match.objectHandle)');
  const copy = replace.indexOf('PDFiumExt_CopyObjectGraphicsState(replacement, match.objectHandle)');
  const alpha = replace.indexOf('PDFiumExt_SetObjectAlphaChannels(replacement, requestedAlpha, requestedAlpha)');
  assert.ok(holderCheck >= 0 && copy > holderCheck && alpha > copy,
    'holder validation, native copy, and explicit alpha override must remain ordered');
  assert.doesNotMatch(replace, /FPDFPageObj_Set(?:Fill|Stroke)Color/u);
  assert.doesNotMatch(replace, /FPDFPageObj_Set(?:StrokeWidth|LineCap|LineJoin|DashArray)/u);
  assert.doesNotMatch(replace, /addInternalPathStateMark/u);
});

async function nativeRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,readSafePathGraphicsState,pathGraphicsStatesEqual,readCompletePathRebuildSegments,detachTopLevelPathSubpath,reattachTopLevelPathSubpath,fidelityBaselineYieldChannel};`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

async function compoundPathFixture(miter = 6.5) {
  const document = await PDFDocument.create();
  const page = document.addPage([120, 80]);
  page.node.addContentStream(document.context.register(document.context.flateStream(
    `q ${miter} M 0 0 0 RG 2 w 10 20 m 45 20 l 65 20 m 105 20 l S Q`,
  )));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function openedDocument(pdfium, bytes) {
  const pointer = pdfium.pdfium.wasmExports.malloc(bytes.byteLength);
  pdfium.pdfium.HEAPU8.set(bytes, pointer);
  const documentHandle = pdfium.FPDF_LoadMemDocument(pointer, bytes.byteLength, '');
  assert.ok(documentHandle);
  return { pointer, documentHandle };
}

test('actual worker rejects unequal miter states and reattaches equal copied state exactly', async t => {
  const api = await nativeRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(
    new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url),
  ) });
  pdfium.PDFiumExt_Init();
  const opened = openedDocument(pdfium, await compoundPathFixture());
  const pageHandle = pdfium.FPDF_LoadPage(opened.documentHandle, 0);
  try {
    const sourceHandle = pdfium.FPDFPage_GetObject(pageHandle, 0);
    const originalSegments = api.readCompletePathRebuildSegments(pdfium, sourceHandle);
    const session = {
      id: 'path-miter', pageIds: ['page-0'], pageEpochs: new Map([[0, 0]]), bindings: new Map(),
    };
    const command = { commandId: 'detach', type: 'path.detach-subpath', targetId: 'compound' };
    const detached = api.detachTopLevelPathSubpath(pdfium, session, pageHandle, command, {
      pageIndex: 0, objectIndex: 0, detachedStableId: 'detached', subpathIndex: 1,
      expectedOriginalSegments: originalSegments, pathSegments: originalSegments,
    }, { typeName: 'path', nested: false, formPath: [], objectHandle: sourceHandle, objectIndex: 0 });
    session.pageEpochs.set(0, 1);
    const remainingMatch = { typeName: 'path', nested: false, formPath: [],
      objectHandle: detached.objectHandle, objectIndex: detached.objectIndex };
    const detachedMatch = { objectHandle: detached.detachedObjectHandle };
    const equalLeft = api.readSafePathGraphicsState(pdfium, remainingMatch);
    const equalRight = api.readSafePathGraphicsState(pdfium, {
      ...remainingMatch, objectHandle: detachedMatch.objectHandle,
    });
    assert.equal(equalLeft.miterLimit, 6.5);
    assert.equal(api.pathGraphicsStatesEqual(equalLeft, equalRight), true);
    assert.ok(pdfium.PDFiumExt_SetObjectMiterLimit(detachedMatch.objectHandle, 9));
    const unequalRight = api.readSafePathGraphicsState(pdfium, {
      ...remainingMatch, objectHandle: detachedMatch.objectHandle,
    });
    assert.equal(api.pathGraphicsStatesEqual(equalLeft, unequalRight), false);
    assert.throws(() => api.reattachTopLevelPathSubpath(pdfium, session, pageHandle,
      { commandId: 'reject', type: 'path.reattach-subpath', targetId: 'compound' },
      { pageIndex: 0, detachedStableId: 'detached', originalSegments }, remainingMatch),
    /no longer share identical graphics state/);
    assert.ok(pdfium.PDFiumExt_SetObjectMiterLimit(detachedMatch.objectHandle, 6.5));
    const restored = api.reattachTopLevelPathSubpath(pdfium, session, pageHandle,
      { commandId: 'restore', type: 'path.reattach-subpath', targetId: 'compound' },
      { pageIndex: 0, detachedStableId: 'detached', originalSegments }, remainingMatch);
    const restoredState = api.readSafePathGraphicsState(pdfium, {
      typeName: 'path', nested: false, formPath: [], objectHandle: restored.objectHandle,
      objectIndex: restored.objectIndex,
    });
    assert.equal(restoredState.miterLimit, 6.5);
  } finally {
    pdfium.FPDF_ClosePage(pageHandle);
    pdfium.FPDF_CloseDocument(opened.documentHandle);
    pdfium.pdfium.wasmExports.free(opened.pointer);
    pdfium.FPDF_DestroyLibrary?.();
  }
});
