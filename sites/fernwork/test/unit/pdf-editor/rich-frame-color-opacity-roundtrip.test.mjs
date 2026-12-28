import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

async function worker(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,prepareComplexFrameValidation,fidelityBaselineYieldChannel};`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename),
  );
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function fixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream('BT /F0 18 Tf 0 0 0 rg 1 0 0 1 40 120 Tm (ABCD) Tj ET')));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

const paragraph = { alignment:'start', lineHeight:1.2, spaceBefore:0, spaceAfter:0, indentStart:0, indentEnd:0, firstLineIndent:0, list:null };
function rich(color, fontSize = 18) {
  const resource = { resourceId:'base14:Helvetica', kind:'base14', family:'Helvetica', weight:'400', style:'normal' };
  const style = { ...resource, fontSize, color };
  return { version:1, ...createRichTextDocument({ text:'ABCD', fontResources:[resource], defaultCharacterStyle:style, defaultParagraphStyle:paragraph, runs:[{ start:0, end:4, style }] }) };
}
const open = (api, pdfium, bytes, id) => api.openEngineSession(pdfium, { payload:{ bytes, requestedSessionId:id, warmFidelityBaseline:false } });
const outerFrame = (api, pdfium, session) => api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
function childChannels(pdfium, session, objectIndex) {
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0), form = pdfium.FPDFPage_GetObject(page, objectIndex);
  const fillPtr = pdfium.pdfium._malloc(4), strokePtr = pdfium.pdfium._malloc(4);
  try {
    const result = [];
    for (let index = 0; index < Number(pdfium.FPDFFormObj_CountObjects(form)); index += 1) {
      const child = pdfium.FPDFFormObj_GetObject(form, index);
      if (Number(pdfium.FPDFPageObj_GetType(child)) !== 1) continue;
      assert.equal(pdfium.PDFiumExt_GetObjectOpacity(child, fillPtr, strokePtr), 1);
      result.push({ fillOpacity:pdfium.pdfium.HEAPF32[fillPtr >> 2], strokeOpacity:pdfium.pdfium.HEAPF32[strokePtr >> 2] });
    }
    return result;
  } finally {
    pdfium.pdfium._free(fillPtr); pdfium.pdfium._free(strokePtr); pdfium.FPDF_ClosePage(page);
  }
}
const close = (api, pdfium, session) => { if (session?.documentHandle) api.closeEngineSession(pdfium, session); };

test('rich frame recolor preserves independently-set outer fill/stroke opacity live and cold', async t => {
  const api = await worker(t);
  const pdfium = await api.init({ wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = await open(api, pdfium, await fixture(), 'rich-alpha-source');
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    const block = { width:130, height:42, fontSize:18, lineHeight:1.2, align:'left', verticalAlign:'top', overflow:'visible' };
    const initial = rich('#1933b3ff');
    await api.applySessionTransaction(pdfium, session, { transactionId:'promote', revision:0, payload:{ commands:[{
      commandId:'promote', type:'text-block.replace', targetId:source.stableId,
      payload:{ pageIndex:0, sourceText:'ABCD', text:'ABCD', richTextDocument:initial, block },
    }] } });
    let frame = outerFrame(api, pdfium, session);
    assert.ok(frame, JSON.stringify(session.lastComplexFrameValidationFailure));
    await api.applySessionTransaction(pdfium, session, { transactionId:'channels', revision:session.revision, payload:{ commands:[{
      commandId:'channels', type:'object.set-properties', targetId:frame.stableId,
      payload:{ pageIndex:0, objectIndex:frame.objectIndex, bindingFingerprint:frame.bindingFingerprint, opacityChannels:{ fill:.4, stroke:.8 } },
    }] } });
    frame = outerFrame(api, pdfium, session);
    assert.ok(Math.abs(frame.fillOpacity - .4) < 1e-6, JSON.stringify(frame));
    assert.ok(Math.abs(frame.strokeOpacity - .8) < 1e-6, JSON.stringify(frame));
    const childBefore = childChannels(pdfium, session, frame.objectIndex);
    assert.ok(childBefore.length > 0);

    const recolored = rich('#d02030ff');
    await api.applySessionTransaction(pdfium, session, { transactionId:'recolor', revision:session.revision, payload:{ commands:[{
      commandId:'recolor', type:'text-block.replace', targetId:frame.stableId,
      payload:{ pageIndex:0, sourceText:'ABCD', text:'ABCD', richTextDocument:recolored, block:frame.block, color:'#d02030', colorOverride:true },
    }] } });
    frame = outerFrame(api, pdfium, session);
    assert.ok(Math.abs(frame.fillOpacity - .4) < 1e-6, JSON.stringify(frame));
    assert.ok(Math.abs(frame.strokeOpacity - .8) < 1e-6, JSON.stringify(frame));
    assert.deepEqual(childChannels(pdfium, session, frame.objectIndex), childBefore);

    const saved = api.saveDocument(pdfium, session.documentHandle);
    close(api, pdfium, session); session = null;
    session = await open(api, pdfium, saved, 'rich-alpha-cold');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    frame = outerFrame(api, pdfium, session);
    assert.ok(frame, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.ok(Math.abs(frame.fillOpacity - .4) < 1e-6, JSON.stringify(frame));
    assert.ok(Math.abs(frame.strokeOpacity - .8) < 1e-6, JSON.stringify(frame));
    assert.deepEqual(childChannels(pdfium, session, frame.objectIndex), childBefore);
    assert.deepEqual(frame.richTextDocument, recolored);

    await api.applySessionTransaction(pdfium, session, { transactionId:'zero-channels', revision:session.revision, payload:{ commands:[{
      commandId:'zero-channels', type:'object.set-properties', targetId:frame.stableId,
      payload:{ pageIndex:0, objectIndex:frame.objectIndex, bindingFingerprint:frame.bindingFingerprint, opacityChannels:{ fill:0, stroke:.8 } },
    }] } });
    frame = outerFrame(api, pdfium, session);
    const restyled = rich('#d02030ff', 20);
    await api.applySessionTransaction(pdfium, session, { transactionId:'restyle', revision:session.revision, payload:{ commands:[{
      commandId:'restyle', type:'text-block.replace', targetId:frame.stableId,
      payload:{ pageIndex:0, sourceText:'ABCD', text:'ABCD', richTextDocument:restyled, block:frame.block },
    }] } });
    frame = outerFrame(api, pdfium, session);
    assert.equal(frame.fillOpacity, 0);
    assert.ok(Math.abs(frame.strokeOpacity - .8) < 1e-6);
    const savedAgain = api.saveDocument(pdfium, session.documentHandle);
    close(api, pdfium, session); session = null;
    session = await open(api, pdfium, savedAgain, 'rich-alpha-second-cold');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    frame = outerFrame(api, pdfium, session);
    assert.ok(frame, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame.fillOpacity, 0);
    assert.ok(Math.abs(frame.strokeOpacity - .8) < 1e-6);
    assert.deepEqual(frame.richTextDocument, restyled);
  } finally { close(api, pdfium, session); }
});
