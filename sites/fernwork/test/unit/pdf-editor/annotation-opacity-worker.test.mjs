import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createIdentityHFreeTextFixture } from '../../helpers/create-identity-h-freetext-fixture.mjs';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName,
  PDFRawStream, PDFString, StandardFonts } from 'pdf-lib';

const ORIGINAL_TEXT = 'ALIASED FREETEXT ORIGINAL';

async function aliasedFreeTextFixture({ bbox = [0, 0, 240, 60], matrix = null } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.node.set(PDFName.of('CropBox'), document.context.obj([36, 24, 576, 756]));
  const font = await document.embedFont(StandardFonts.TimesRomanBoldItalic);
  const appearance = document.context.flateStream(
    `q BT /FCustom 18 Tf 0.15 0.25 0.65 rg ${bbox[0] + 8} ${bbox[1] + 30} Td (${ORIGINAL_TEXT}) Tj ET 0 0 1 RG 2 w ${bbox[0] + 4} ${bbox[1] + 4} m ${bbox[2] - 4} ${bbox[3] - 4} l S Q`,
    { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bbox,
      ...(matrix ? { Matrix: matrix } : {}),
      Resources: { Font: { FCustom: font.ref } } },
  );
  const annotation = document.context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [72, 600, 312, 660],
    Contents: PDFHexString.fromText(ORIGINAL_TEXT),
    DA: PDFString.of('/FCustom 18 Tf 0.15 0.25 0.65 rg'),
    AP: { N: document.context.register(appearance) }, F: 4,
  });
  page.node.set(PDFName.of('Annots'), document.context.obj([document.context.register(annotation)]));
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  await assertFixtureAppearance(bytes);
  return bytes;
}

async function assertFixtureAppearance(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const annotation = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const defaultAppearance = annotation.get(PDFName.of('DA'));
  assert.ok(defaultAppearance instanceof PDFString);
  assert.equal(defaultAppearance.decodeText(), '/FCustom 18 Tf 0.15 0.25 0.65 rg');
  const appearance = document.context.lookup(annotation.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N')));
  assert.ok(appearance instanceof PDFRawStream);
  const content = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
  const fonts = appearance.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
  assert.equal(String(fonts.lookup(PDFName.of('FCustom'), PDFDict).get(PDFName.of('BaseFont'))), '/Times-BoldItalic');
  assert.match(content, /\/FCustom 18 Tf/);
  assert.match(content, /0 0 1 RG 2 w .* m .* l S/);
}

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, extractCommentAnnotations, exportAnnotationAppearanceFragment, proveFreeTextAppearanceTextPreservable, readFreeTextRenderedAppearance, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

function transaction(session, id, commands) {
  return { transactionId: id, revision: session.revision, payload: { commands } };
}

function opacityCommand({ id, objectNumber, opacity, pageIndex = 0 }) {
  return Object.freeze({
    commandId: id, type: 'annotation.set', targetId: 'opaque-freetext',
    payload: Object.freeze({ pageIndex, annotationIndex: 0, annotationObjectNumber: objectNumber,
      subtypeName: 'freetext', opacity }),
  });
}
function textCommand({ id, objectNumber, contents }) {
  return Object.freeze({ commandId:id, type:'annotation.set', targetId:'opaque-freetext',
    payload:Object.freeze({ pageIndex:0, annotationIndex:0, annotationObjectNumber:objectNumber,
      subtypeName:'freetext', contents }) });
}

function pageInk(pdfium, session) {
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  const bitmap = pdfium.FPDFBitmap_Create(612, 792, 1);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, 612, 792, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, 612, 792, 0, 1);
    const stride = pdfium.FPDFBitmap_GetStride(bitmap);
    const ptr = pdfium.FPDFBitmap_GetBuffer(bitmap);
    let ink = 0;
    for (let y = 0; y < 792; y++) for (let x = 0; x < 612; x++) {
      const at = ptr + y * stride + x * 4;
      ink += 765 - pdfium.pdfium.HEAPU8[at] - pdfium.pdfium.HEAPU8[at + 1] - pdfium.pdfium.HEAPU8[at + 2];
    }
    return ink;
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

async function assertSavedProvenance(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const objects = document.context.enumerateIndirectObjects().map(([, value]) => value);
  const streams = objects.filter(value => value instanceof PDFRawStream)
    .map(value => Buffer.from(decodePDFRawStream(value).decode()).toString('latin1'));
  assert.ok(streams.some(content => content.includes(ORIGINAL_TEXT)));
  assert.ok(streams.some(content => /0 0 1 RG 2 w .* m .* l S/.test(content)));
  assert.ok(objects.some(value => value instanceof PDFDict &&
    String(value.get(PDFName.of('BaseFont'))) === '/Times-BoldItalic'));
}

test('actual worker preserves a simple imported FreeText AP through repeated native text transactions', async t => {
  const runtime = await workerRuntime(t);
  await runtime.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await runtime.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = runtime.openEngineSession(pdfium, { payload:{ bytes:await aliasedFreeTextFixture(),
    requestedSessionId:'text-worker', warmFidelityBaseline:false } });
  try {
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0), annot=pdfium.FPDFPage_GetAnnot(page,0);
    const objectNumber=Number(pdfium.EPDFAnnot_GetObjectNumber(annot));
    pdfium.FPDFPage_CloseAnnot(annot); pdfium.FPDF_ClosePage(page);
    for (const [index,text] of ['EDIT ONE','EDIT TWO','EDIT THREE',ORIGINAL_TEXT].entries()) {
      const result=await runtime.applySessionTransaction(pdfium,session,transaction(session,`text-${index}`,
        [textCommand({id:`text-${index}`,objectNumber,contents:text})]));
      assert.equal(result.committedRevision,index+1);
      const saved=runtime.saveDocument(pdfium,session.documentHandle);
      const reopened=await PDFDocument.load(saved,{updateMetadata:false});
      const streams=reopened.context.enumerateIndirectObjects().map(([,v])=>v).filter(v=>v instanceof PDFRawStream)
        .map(v=>Buffer.from(decodePDFRawStream(v).decode()).toString('latin1'));
      const savedAnnot=reopened.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict);
      assert.equal(savedAnnot.get(PDFName.of('Contents')).decodeText(),text);
      assert.ok(streams.some(value=>/0 0 1 RG 2 w .* m .* l S/.test(value)));
      assert.ok(reopened.context.enumerateIndirectObjects().some(([,v])=>v instanceof PDFDict &&
        String(v.get(PDFName.of('BaseFont')))==='/Times-BoldItalic'));
    }
  } finally { runtime.closeEngineSession(pdfium,session); }
});

test('actual worker edits only exactly verified Identity-H FreeText glyphs and rolls back rejected shaping', async t => {
  const runtime = await workerRuntime(t);
  await runtime.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await runtime.init({ wasmBinary: await readFile(new URL(
    '../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const capabilityFixture = await createIdentityHFreeTextFixture();
  const capability = await runtime.extractCommentAnnotations(pdfium, capabilityFixture.bytes, { maxPages: 1 });
  assert.equal(capability.length, 1);
  assert.equal(capability[0].appearanceReconstructible, false);
  if (capability[0].appearanceTextPreservable !== true) {
    const debugSession = runtime.openEngineSession(pdfium, { payload: { bytes: capabilityFixture.bytes,
      requestedSessionId: 'identity-h-capability-debug', warmFidelityBaseline: false } });
    try {
      const page = pdfium.FPDF_LoadPage(debugSession.documentHandle, 0);
      const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
      try {
        const fragment = runtime.exportAnnotationAppearanceFragment(pdfium, annotation);
        await runtime.proveFreeTextAppearanceTextPreservable(
          pdfium, debugSession.limits, fragment, capabilityFixture.text,
        );
      } finally { pdfium.FPDFPage_CloseAnnot(annotation); pdfium.FPDF_ClosePage(page); }
    } finally { runtime.closeEngineSession(pdfium, debugSession); }
  }
  assert.equal(capability[0].appearanceTextPreservable, true);

  const mismatchedDocument = await PDFDocument.load(capabilityFixture.bytes, { updateMetadata: false });
  const mismatchedAnnotation = mismatchedDocument.getPage(0).node
    .lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  mismatchedAnnotation.set(PDFName.of('Contents'), PDFHexString.fromText('BABA'));
  const mismatchedBytes = new Uint8Array(await mismatchedDocument.save({ useObjectStreams: false }));
  const mismatched = await runtime.extractCommentAnnotations(pdfium, mismatchedBytes, { maxPages: 1 });
  assert.equal(mismatched.length, 1, 'A failed no-op proof never drops the annotation.');
  assert.equal(mismatched[0].text, 'BABA');
  assert.notEqual(mismatched[0].appearanceTextPreservable, true,
    'Contents that do not match the native AP pixels cannot receive the capability.');

  const transformedFixture = await createIdentityHFreeTextFixture({ text: 'AB',
    appearanceMatrix: [1, 0, 0, 1, 1, 0] });
  const transformed = await runtime.extractCommentAnnotations(pdfium, transformedFixture.bytes, { maxPages: 1 });
  assert.equal(transformed.length, 1);
  assert.notEqual(transformed[0].appearanceTextPreservable, true,
    'A changed AP/source hash does not reuse the earlier positive cache entry.');
  const unsupported = await runtime.extractCommentAnnotations(pdfium, await aliasedFreeTextFixture(), { maxPages: 1 });
  assert.equal(unsupported.length, 1, 'An unsupported legacy custom appearance is still imported.');
  assert.notEqual(unsupported[0].appearanceTextPreservable, true,
    'The new capability never promotes the legacy Base14 replacement path.');
  const unicodeSession = runtime.openEngineSession(pdfium, { payload: { bytes: capabilityFixture.bytes,
    requestedSessionId: 'identity-h-unicode-edit', warmFidelityBaseline: false } });
  try {
    const page = pdfium.FPDF_LoadPage(unicodeSession.documentHandle, 0);
    const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
    const objectNumber = Number(pdfium.EPDFAnnot_GetObjectNumber(annotation));
    pdfium.FPDFPage_CloseAnnot(annotation);
    pdfium.FPDF_ClosePage(page);
    await runtime.applySessionTransaction(pdfium, unicodeSession, transaction(unicodeSession, 'identity-unicode', [
      textCommand({ id: 'identity-unicode', objectNumber, contents: 'éÄBA' }),
    ]));
    assert.equal(unicodeSession.revision, 1);
    const unicodeExport = await PDFDocument.load(runtime.saveDocument(pdfium, unicodeSession.documentHandle),
      { updateMetadata: false });
    assert.equal(unicodeExport.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray)
      .lookup(0, PDFDict).get(PDFName.of('Contents')).decodeText(), 'éÄBA');
  } finally { runtime.closeEngineSession(pdfium, unicodeSession); }
  let fixture = await createIdentityHFreeTextFixture({ text: 'ABfi', fontPath: new URL(
    '../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf', import.meta.url) });
  let session = runtime.openEngineSession(pdfium, { payload: { bytes: fixture.bytes,
    requestedSessionId: 'identity-h-freetext', warmFidelityBaseline: false } });
  try {
    const objectNumber = (() => {
      const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
      const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
      try { return Number(pdfium.EPDFAnnot_GetObjectNumber(annotation)); }
      finally { pdfium.FPDFPage_CloseAnnot(annotation); pdfium.FPDF_ClosePage(page); }
    })();
    try {
      await runtime.applySessionTransaction(pdfium, session, transaction(session, 'identity-positive', [
        textCommand({ id: 'identity-positive', objectNumber, contents: 'BABA' }),
      ]));
    } catch (error) {
      assert.fail(`verified Identity-H positive edit failed: ${JSON.stringify(error.details || error)}`);
    }
    assert.equal(session.revision, 1);
    const positive = runtime.saveDocument(pdfium, session.documentHandle);
    const external = await PDFDocument.load(positive, { updateMetadata: false });
    const savedAnnotation = external.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    assert.equal(savedAnnotation.get(PDFName.of('Contents')).decodeText(), 'BABA');
    const streams = external.context.enumerateIndirectObjects().map(([, value]) => value)
      .filter(value => value instanceof PDFRawStream)
      .map(value => Buffer.from(decodePDFRawStream(value).decode()).toString('latin1'));
    assert.ok(streams.some(value => value.includes(fixture.vectorOperator)),
      'The independent vector sibling survives the native text edit.');

    runtime.closeEngineSession(pdfium, session);
    session = runtime.openEngineSession(pdfium, { payload: { bytes: positive,
      requestedSessionId: 'identity-h-freetext-reopen', warmFidelityBaseline: false } });
    const reopenedObjectNumber = (() => {
      const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
      const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
      try { return Number(pdfium.EPDFAnnot_GetObjectNumber(annotation)); }
      finally { pdfium.FPDFPage_CloseAnnot(annotation); pdfium.FPDF_ClosePage(page); }
    })();
    for (const rejected of ['Z', 'A\nB', 'ffi', 'A'.repeat(32)]) {
      const before = runtime.saveDocument(pdfium, session.documentHandle);
      const revision = session.revision;
      await assert.rejects(runtime.applySessionTransaction(pdfium, session,
        transaction(session, `identity-reject-${rejected.length}`, [textCommand({
          id: `identity-reject-${rejected.length}`, objectNumber: reopenedObjectNumber, contents: rejected,
        })])), /cannot persist|cannot represent|mapping|shaping|single-line|native font/i);
      assert.equal(session.revision, revision);
      assert.deepEqual(runtime.saveDocument(pdfium, session.documentHandle), before,
        'Rejected identity/shaping input leaves the native document byte-identical.');
    }
    await runtime.applySessionTransaction(pdfium, session, transaction(session, 'identity-refill', [
      textCommand({ id: 'identity-refill', objectNumber: reopenedObjectNumber, contents: 'ABBA' }),
    ]));
    assert.equal(session.revision, 1);
  } finally { runtime.closeEngineSession(pdfium, session); }
});

test('actual worker rejects transformed imported FreeText text before mutation', async t => {
  const runtime=await workerRuntime(t), pdfium=await runtime.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  const session=runtime.openEngineSession(pdfium,{payload:{bytes:await aliasedFreeTextFixture({matrix:[.8,.15,-.1,.9,12,6]}),requestedSessionId:'text-transform-reject',warmFidelityBaseline:false}});
  try {
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0),annot=pdfium.FPDFPage_GetAnnot(page,0),objectNumber=Number(pdfium.EPDFAnnot_GetObjectNumber(annot));
    pdfium.FPDFPage_CloseAnnot(annot);pdfium.FPDF_ClosePage(page);
    const before=runtime.saveDocument(pdfium,session.documentHandle);
    await assert.rejects(runtime.applySessionTransaction(pdfium,session,transaction(session,'reject-transform',
      [textCommand({id:'reject-transform',objectNumber,contents:'MUST NOT APPLY'})])),/custom appearance|transformed/i);
    assert.equal(session.revision,0);assert.deepEqual(runtime.saveDocument(pdfium,session.documentHandle),before);
  } finally {runtime.closeEngineSession(pdfium,session);}
});

test('actual worker rejects unpersistable FreeText glyphs and empty text before live mutation', async t => {
  const runtime=await workerRuntime(t),pdfium=await runtime.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  const session=runtime.openEngineSession(pdfium,{payload:{bytes:await aliasedFreeTextFixture(),requestedSessionId:'text-glyph-reject',warmFidelityBaseline:false}});
  try{
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0),annot=pdfium.FPDFPage_GetAnnot(page,0),objectNumber=Number(pdfium.EPDFAnnot_GetObjectNumber(annot));pdfium.FPDFPage_CloseAnnot(annot);pdfium.FPDF_ClosePage(page);
    for(const contents of ['UNSUPPORTED 😀','مرحبا','','TWO\nLINES','THIS ASCII LINE IS FAR TOO LONG FOR THE PRESERVED ORIGINAL TEXT BOUNDS']){
      const before=runtime.saveDocument(pdfium,session.documentHandle),revision=session.revision;
      await assert.rejects(runtime.applySessionTransaction(pdfium,session,transaction(session,`reject-${contents.length}`,[textCommand({id:`reject-${contents.length}`,objectNumber,contents})])),/cannot persist|cannot represent|unsupported|native font/i);
      assert.equal(session.revision,revision);assert.deepEqual(runtime.saveDocument(pdfium,session.documentHandle),before);
    }
    await runtime.applySessionTransaction(pdfium,session,transaction(session,'refill',[textCommand({id:'refill',objectNumber,contents:'ASCII REFILL'})]));
    assert.equal(session.revision,1);
  }finally{runtime.closeEngineSession(pdfium,session);}
});

test('actual worker text envelope survives three separately opened worker sessions', async t => {
  const runtime=await workerRuntime(t),pdfium=await runtime.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  let bytes=await aliasedFreeTextFixture();
  for(const [index,contents] of ['FRESH ONE','FRESH TWO','FRESH THREE'].entries()){
    const session=runtime.openEngineSession(pdfium,{payload:{bytes,requestedSessionId:`fresh-${index}`,warmFidelityBaseline:false}});
    try{const page=pdfium.FPDF_LoadPage(session.documentHandle,0),annot=pdfium.FPDFPage_GetAnnot(page,0),objectNumber=Number(pdfium.EPDFAnnot_GetObjectNumber(annot));pdfium.FPDFPage_CloseAnnot(annot);pdfium.FPDF_ClosePage(page);
      await runtime.applySessionTransaction(pdfium,session,transaction(session,`fresh-${index}`,[textCommand({id:`fresh-${index}`,objectNumber,contents})]));
      bytes=runtime.saveDocument(pdfium,session.documentHandle);
      const external=await PDFDocument.load(bytes,{updateMetadata:false}),savedAnnot=external.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict);
      assert.equal(savedAnnot.get(PDFName.of('Contents')).decodeText(),contents);
    }finally{runtime.closeEngineSession(pdfium,session);}
  }
});

test('actual worker opacity preflight is atomic, budgeted, and remains usable after rejection', async t => {
  const runtime = await workerRuntime(t);
  const pdfium = await runtime.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const bytes = await aliasedFreeTextFixture();
  const session = runtime.openEngineSession(pdfium, {
    payload: { bytes, requestedSessionId: 'opacity-worker', warmFidelityBaseline: false },
  });
  try {
    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
    const objectNumber = Number(pdfium.EPDFAnnot_GetObjectNumber(annotation));
    pdfium.FPDFPage_CloseAnnot(annotation);
    pdfium.FPDF_ClosePage(page);
    assert.ok(Number.isSafeInteger(objectNumber) && objectNumber > 0);

    const baseline = runtime.saveDocument(pdfium, session.documentHandle);
    const initialBudget = session.appearanceImportBytes;
    await assert.rejects(
      runtime.applySessionTransaction(pdfium, session, transaction(session, 'reject-second', [
        opacityCommand({ id: 'would-change', objectNumber, opacity: 0.5 }),
        opacityCommand({ id: 'invalid-later-command', objectNumber, opacity: 0.25, pageIndex: 99 }),
      ])),
      /page index is invalid/i,
    );
    assert.equal(session.revision, 0);
    assert.equal(session.transactions.size, 0);
    assert.equal(session.appearanceImportBytes, initialBudget);
    assert.deepEqual(runtime.saveDocument(pdfium, session.documentHandle), baseline);

    const committed = await runtime.applySessionTransaction(pdfium, session,
      transaction(session, 'opacity-half', [opacityCommand({ id: 'half', objectNumber, opacity: 0.5 })]));
    assert.equal(committed.committedRevision, 1);
    assert.equal(session.transactions.size, 1);
    assert.ok(session.appearanceImportBytes > initialBudget);
    const budgetAfterHalf = session.appearanceImportBytes;
    const halfBytes = runtime.saveDocument(pdfium, session.documentHandle);

    session.limits.maxSessionAppearanceImportBytes = budgetAfterHalf;
    await assert.rejects(
      runtime.applySessionTransaction(pdfium, session,
        transaction(session, 'budget-reject', [opacityCommand({ id: 'full-budget', objectNumber, opacity: 1 })])),
      /budget exceeded/i,
    );
    assert.equal(session.revision, 1);
    assert.equal(session.transactions.size, 1);
    assert.equal(session.appearanceImportBytes, budgetAfterHalf);
    assert.deepEqual(runtime.saveDocument(pdfium, session.documentHandle), halfBytes);

    session.limits.maxSessionAppearanceImportBytes = budgetAfterHalf + 16 * 1024 * 1024;
    const restored = await runtime.applySessionTransaction(pdfium, session,
      transaction(session, 'opacity-full', [opacityCommand({ id: 'full', objectNumber, opacity: 1 })]));
    assert.equal(restored.committedRevision, 2);
    assert.ok(session.appearanceImportBytes > budgetAfterHalf, 'Undo/redo-style inverse updates retain cumulative import accounting.');
  } finally {
    runtime.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('a native failure after the import is taken back: the session goes on from the exact prestate', async t => {
  const runtime = await workerRuntime(t);
  const pdfium = await runtime.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const bytes = await aliasedFreeTextFixture();
  const session = runtime.openEngineSession(pdfium, {
    payload: { bytes, requestedSessionId: 'opacity-failure', warmFidelityBaseline: false },
  });
  const annotationIdentity = current => {
    const page = pdfium.FPDF_LoadPage(current.documentHandle, 0);
    const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
    const objectNumber = Number(pdfium.EPDFAnnot_GetObjectNumber(annotation));
    pdfium.FPDFPage_CloseAnnot(annotation);
    pdfium.FPDF_ClosePage(page);
    return objectNumber;
  };
  const baseline = runtime.saveDocument(pdfium, session.documentHandle);
  const originalSetMatrix = pdfium.EPDFAnnot_SetAPMatrix;
  let matrixCalls = 0;
  pdfium.EPDFAnnot_SetAPMatrix = (...args) => {
    matrixCalls += 1;
    if (matrixCalls === 1) return false;
    return originalSetMatrix(...args);
  };
  try {
    const objectNumber = annotationIdentity(session);
    await assert.rejects(
      runtime.applySessionTransaction(pdfium, session,
        transaction(session, 'native-post-import-failure', [opacityCommand({ id: 'fail-matrix', objectNumber, opacity: 0.5 })])),
      error => {
        assert.equal(error.code, 'transaction-rejected');
        assert.equal(error.details.takenBack, true);
        assert.equal(error.details.originalCode, 'pdfium-failure');
        assert.match(error.details.originalMessage, /matrix/i);
        return true;
      },
    );
    assert.equal(matrixCalls, 1, 'The failure occurs after the real native appearance import reaches matrix restoration.');
    assert.equal(session.tainted, false);
    assert.equal(session.revision, 0);
    assert.equal(session.transactions.size, 0);
    assert.ok(session.appearanceImportBytes > 0, 'A failed native import attempt remains charged.');
    assert.deepEqual(runtime.saveDocument(pdfium, session.documentHandle), baseline);
    pdfium.EPDFAnnot_SetAPMatrix = originalSetMatrix;
    const result = await runtime.applySessionTransaction(pdfium, session,
      transaction(session, 'valid-after-failure', [opacityCommand({ id: 'half', objectNumber: annotationIdentity(session), opacity: 0.5 })]));
    assert.equal(result.committedRevision, 1);
    assert.equal(session.tainted, false);
  } finally {
    pdfium.EPDFAnnot_SetAPMatrix = originalSetMatrix;
    if (session?.documentHandle) runtime.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('actual worker preserves a nonzero-BBox transformed FreeText through opacity and full restoration', async t => {
  const runtime = await workerRuntime(t);
  const pdfium = await runtime.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const matrix = [0.8, 0.15, -0.1, 0.9, 12, 6];
  const bytes = await aliasedFreeTextFixture({ bbox: [10, 20, 250, 80], matrix });
  const session = runtime.openEngineSession(pdfium, {
    payload: { bytes, requestedSessionId: 'opacity-matrix-bbox', warmFidelityBaseline: false },
  });
  try {
    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const annotation = pdfium.FPDFPage_GetAnnot(page, 0);
    const objectNumber = Number(pdfium.EPDFAnnot_GetObjectNumber(annotation));
    pdfium.FPDFPage_CloseAnnot(annotation);
    pdfium.FPDF_ClosePage(page);
    const baselineInk = pageInk(pdfium, session);
    const half = await runtime.applySessionTransaction(pdfium, session,
      transaction(session, 'matrix-half', [opacityCommand({ id: 'matrix-half-command', objectNumber, opacity: 0.5 })]));
    assert.equal(half.committedRevision, 1);
    const halfInk = pageInk(pdfium, session);
    assert.ok(halfInk > baselineInk * 0.4 && halfInk < baselineInk * 0.6);
    const full = await runtime.applySessionTransaction(pdfium, session,
      transaction(session, 'matrix-full', [opacityCommand({ id: 'matrix-full-command', objectNumber, opacity: 1 })]));
    assert.equal(full.committedRevision, 2);
    const fullInk = pageInk(pdfium, session);
    assert.ok(Math.abs(fullInk - baselineInk) / baselineInk < 0.01);
    await assertSavedProvenance(runtime.saveDocument(pdfium, session.documentHandle));
  } finally {
    runtime.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});
