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
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin:{ contents:`${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,prepareBase14TextSourceCapability,prepareComplexFrameValidation,descriptorFingerprint,fidelityBaselineYieldChannel};`, resolveDir:dirname(filename), sourcefile:filename }, bundle:true, write:false, platform:'node', format:'cjs', define:{ 'import.meta.url':JSON.stringify(url.href) }, external:['harfbuzzjs'] });
  const module = { exports:{} };
  new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({ addEventListener(){}, postMessage(){} },createRequire(url),module,module.exports,filename,dirname(filename));
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function fixture(pageCount = 1) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font:{ F0:font.ref } }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream('BT /F0 18 Tf 0 0 0 rg 1 0 0 1 40 120 Tm (ABCD) Tj ET')));
  for (let index = 1; index < pageCount; index += 1) pdf.addPage([300, 200]);
  return new Uint8Array(await pdf.save({ useObjectStreams:false }));
}
const paragraph = { alignment:'start',lineHeight:1.2,spaceBefore:0,spaceAfter:0,indentStart:0,indentEnd:0,firstLineIndent:0,list:null };
function rich() { const resource={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},style={...resource,fontSize:18,color:'#000000ff'}; return {version:1,...createRichTextDocument({text:'ABCD',fontResources:[resource],defaultCharacterStyle:style,defaultParagraphStyle:paragraph,runs:[{start:0,end:4,style}]})}; }
const open = (api,pdfium,bytes,id) => api.openEngineSession(pdfium,{payload:{bytes,requestedSessionId:id,warmFidelityBaseline:false}});
const rotate = (id, rotation) => ({ commandId:id,type:'page.rotate',targetId:'page-0',payload:{pageIndex:0,rotation} });

test('rotation-only epochs reuse exact source/frame validation while native geometry identity remains unchanged', async t => {
  const api=await worker(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init(); let session=await open(api,pdfium,await fixture(),'rotation-cache-source');
  try {
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    let source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    assert.equal(source.richTextCapability,'verified-base14-rich-v1');
    const original={matrix:source.matrix,pageBounds:source.pageBounds,fingerprint:source.bindingFingerprint,stableId:source.stableId};
    assert.ok(Object.values(original.matrix).every(Number.isFinite));
    assert.ok(['left','bottom','right','top'].every(key=>Number.isFinite(original.pageBounds[key])));
    const sourceCounters={...session.validationDiagnostics};
    for (const [index,rotation] of [1,0].entries()) {
      await api.applySessionTransaction(pdfium,session,{transactionId:`source-rotation-${index}`,revision:session.revision,payload:{commands:[rotate(`source-rotation-${index}`,rotation)]}});
      await api.prepareBase14TextSourceCapability(pdfium,session,0);
      source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
      assert.equal(api.inspectSessionPage(pdfium,session,{pageIndex:0}).rotation,rotation);
      assert.equal(source.richTextCapability,'verified-base14-rich-v1');
      assert.deepEqual(source.matrix,original.matrix);
      assert.deepEqual(source.pageBounds,original.pageBounds);
      assert.equal(source.stableId,original.stableId);
      assert.deepEqual(session.validationDiagnostics,sourceCounters);
    }
    const document=rich(),block={width:130,height:42,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    await api.applySessionTransaction(pdfium,session,{transactionId:'promote',revision:session.revision,payload:{commands:[{commandId:'promote',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:'ABCD',text:'ABCD',richTextDocument:document,block}}]}});
    await api.prepareComplexFrameValidation(pdfium,session,0);
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    let frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
    const physical={matrix:frame.matrix,pageBounds:frame.pageBounds,stableId:frame.stableId,frameResourceId:frame.frameResourceId,locator:{...session.bindings.get(frame.stableId).locator},fingerprint:session.bindings.get(frame.stableId).fingerprint};
    assert.ok(Object.values(physical.matrix).every(Number.isFinite));
    assert.ok(['left','bottom','right','top'].every(key=>Number.isFinite(physical.pageBounds[key])));
    const counters={...session.validationDiagnostics};
    for (const [index,rotation] of [1,2,3,2,3].entries()) {
      await api.applySessionTransaction(pdfium,session,{transactionId:`rotation-${index}`,revision:session.revision,payload:{commands:[rotate(`rotation-${index}`,rotation)]}});
      await api.prepareBase14TextSourceCapability(pdfium,session,0);
      await api.prepareComplexFrameValidation(pdfium,session,0);
      frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
      assert.equal(api.inspectSessionPage(pdfium,session,{pageIndex:0}).rotation,rotation);
      assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
      assert.deepEqual(frame.matrix,physical.matrix);
      assert.deepEqual(frame.pageBounds,physical.pageBounds);
      assert.equal(frame.stableId,physical.stableId);
      const binding=session.bindings.get(frame.stableId);
      assert.deepEqual(binding.locator,physical.locator);
      assert.deepEqual(binding.fingerprint,physical.fingerprint);
      assert.equal(binding.pageEpoch,session.pageEpochs.get(0));
      assert.deepEqual(session.validationDiagnostics,counters,'rotation must hit migrated proofs instead of rerunning verifiers');
    }
    const liveBinding=session.bindings.get(frame.stableId),matrix=frame.matrix;
    await api.applySessionTransaction(pdfium,session,{transactionId:'post-rotation-edit',revision:session.revision,payload:{commands:[{
      commandId:'post-rotation-edit',type:'object.transform',targetId:frame.stableId,
      payload:{pageIndex:0,objectIndex:frame.objectIndex,bindingFingerprint:liveBinding.fingerprint,matrix:[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e+2,matrix.f+1]},
    }]}});
    frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,'the migrated live binding must accept the immediate next native edit');
    const editedPhysical={matrix:frame.matrix,pageBounds:frame.pageBounds,frameResourceId:frame.frameResourceId};
    const bytes=api.saveDocument(pdfium,session.documentHandle);
    api.closeEngineSession(pdfium,session); session=await open(api,pdfium,bytes,'rotation-cache-cold');
    await api.prepareComplexFrameValidation(pdfium,session,0);
    frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame.frameResourceId,physical.frameResourceId);
    assert.equal(frame.frameResourceId,editedPhysical.frameResourceId);
    assert.ok(frame.markNames.includes(`FWTextFrameOwner_${physical.frameResourceId}`));
    assert.deepEqual(frame.matrix,editedPhysical.matrix);
    assert.deepEqual(frame.pageBounds,editedPhysical.pageBounds);
    assert.deepEqual(frame.richTextDocument,document);
    assert.deepEqual(frame.richTextFontResources.map(resource=>resource.resourceId),['base14:Helvetica']);
    const coldPage=pdfium.FPDF_LoadPage(session.documentHandle,0);
    try { assert.equal(Number(pdfium.FPDFPage_GetRotation(coldPage)),3); }
    finally { pdfium.FPDF_ClosePage(coldPage); }
  } finally { if(session?.documentHandle) api.closeEngineSession(pdfium,session); }
});

test('rotation migrates negative and null proofs but never fabricates absent validation', async t => {
  const api=await worker(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init(); const session=await open(api,pdfium,await fixture(),'rotation-cache-negative');
  try {
    session.approvedComplexFrames.set('0:0:7','!candidate-hash');
    session.base14TextSourceCapabilities.set('0:0',null);
    await api.applySessionTransaction(pdfium,session,{transactionId:'negative-rotate',revision:0,payload:{commands:[rotate('negative-rotate',1)]}});
    assert.equal(session.approvedComplexFrames.get('0:1:7'),'!candidate-hash');
    assert.equal(session.approvedComplexFrames.has('0:0:7'),false);
    assert.equal(session.base14TextSourceCapabilities.has('0:1'),true);
    assert.equal(session.base14TextSourceCapabilities.get('0:1'),null);
    session.approvedComplexFrames.clear(); session.base14TextSourceCapabilities.clear();
    await api.applySessionTransaction(pdfium,session,{transactionId:'absent-rotate',revision:1,payload:{commands:[rotate('absent-rotate',2)]}});
    assert.equal(session.approvedComplexFrames.size,0);
    assert.equal(session.base14TextSourceCapabilities.size,0);
  } finally { api.closeEngineSession(pdfium,session); }
});

test('a same-page rotation mixed with content mutation takes the full invalidation and verifier path', async t => {
  const api=await worker(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init(); const session=await open(api,pdfium,await fixture(),'rotation-cache-mixed');
  try {
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    const document=rich(),block={width:130,height:42,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    await api.applySessionTransaction(pdfium,session,{transactionId:'mixed-promote',revision:0,payload:{commands:[{commandId:'mixed-promote',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:'ABCD',text:'ABCD',richTextDocument:document,block}}]}});
    await api.prepareComplexFrameValidation(pdfium,session,0);
    const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
    const before=session.validationDiagnostics.complexVerifierRuns;
    const matrix=frame.matrix;
    await api.applySessionTransaction(pdfium,session,{transactionId:'mixed-rotation-transform',revision:session.revision,payload:{commands:[
      rotate('mixed-rotation',1),
      {commandId:'mixed-transform',type:'object.transform',targetId:frame.stableId,payload:{pageIndex:0,objectIndex:frame.objectIndex,bindingFingerprint:frame.bindingFingerprint,matrix:[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e+2,matrix.f]}},
    ]}});
    assert.ok(session.validationDiagnostics.complexVerifierRuns>before,'mixed content mutation must rerun the frame verifier');
    const currentEpoch=session.pageEpochs.get(0);
    assert.ok([...session.approvedComplexFrames.keys()].every(key=>!key.startsWith(`0:${currentEpoch-1}:`)));
    const current=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(current,JSON.stringify(session.lastComplexFrameValidationFailure));
  } finally { api.closeEngineSession(pdfium,session); }
});

test('cross-page duplication disqualifies a destination rotation bucket from validation reuse', async t => {
  const api=await worker(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init(); const session=await open(api,pdfium,await fixture(2),'rotation-cache-cross-page');
  try {
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    const document=rich(),block={width:130,height:42,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    await api.applySessionTransaction(pdfium,session,{transactionId:'cross-promote',revision:0,payload:{commands:[{commandId:'cross-promote',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:'ABCD',text:'ABCD',richTextDocument:document,block}}]}});
    await api.prepareComplexFrameValidation(pdfium,session,0);
    const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
    const destinationEpoch=session.pageEpochs.get(1)||0;
    session.approvedComplexFrames.set(`1:${destinationEpoch}:99`,'destination-proof-must-not-migrate');
    const before=session.validationDiagnostics.complexVerifierRuns;
    await api.applySessionTransaction(pdfium,session,{transactionId:'rotate-and-cross-duplicate',revision:session.revision,payload:{commands:[
      {commandId:'rotate-destination',type:'page.rotate',targetId:'page-1',payload:{pageIndex:1,rotation:1}},
      {commandId:'duplicate-to-destination',type:'object.duplicate',targetId:frame.stableId,payload:{pageIndex:0,destinationPageIndex:1,newStableId:'cross-page-copy',dx:5,dy:-5}},
    ]}});
    const nextEpoch=session.pageEpochs.get(1);
    assert.equal(session.approvedComplexFrames.has(`1:${nextEpoch}:99`),false);
    assert.ok(session.validationDiagnostics.complexVerifierRuns>before);
    const destination=api.inspectSessionPage(pdfium,session,{pageIndex:1});
    assert.equal(destination.rotation,1);
    assert.ok(destination.objects.some(object=>object.textFrame&&!object.nested),JSON.stringify(session.lastComplexFrameValidationFailure));
  } finally { api.closeEngineSession(pdfium,session); }
});

test('a bypassed rotation never relabels Base14 evidence from a stale committed snapshot', async t => {
  const api=await worker(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init(); const session=await open(api,pdfium,await fixture(),'rotation-cache-bypass');
  try {
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    assert.ok(session.base14TextSourceCapabilities.get('0:0'));
    session.contentGenerationProbeBypass=true;
    await api.applySessionTransaction(pdfium,session,{transactionId:'bypassed-rotate',revision:0,payload:{commands:[rotate('bypassed-rotate',1)]}});
    assert.equal(session.base14TextSourceCapabilities.has('0:1'),false);
    assert.equal(session.base14TextSourceCapabilities.has('0:0'),false);
  } finally { api.closeEngineSession(pdfium,session); }
});

test('mixed rotation and content mutation does not use the rotation-only cache exception', async () => {
  const source=await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js',import.meta.url),'utf8');
  assert.match(source,/rotationOnly = ordered\.length > 0 && ordered\.every\(item => item\.pageRotation === true\)/u);
  assert.match(source,/if \(rotationOnlyPageIndexes\.has\(pageIndex\)\)[\s\S]*?else \{[\s\S]*?approvedComplexFrames\.delete/u);
  assert.match(source,/if \(\s*!rotationOnlyPageIndexes\.has\(pageIndex\) &&\s*!topologyPreservingTextReplacementPageIndexes\.has\(pageIndex\) &&\s*!shiftedDeletePageIndexes\.has\(pageIndex\)\s*\) textFramePages\.add\(pageIndex\)/u);
  const topologyStart = source.indexOf('function captureOneToOneTextReplacementTopology(');
  const topologyEnd = source.indexOf('function verifyOneToOneTextReplacementTopology(', topologyStart);
  const capture = new Function(`${source.slice(topologyStart, topologyEnd)}; return captureOneToOneTextReplacementTopology;`)();
  assert.equal(capture({}, 0, [{ pageRotation: true }, { command: { type: 'text.replace' } }]), null,
    'Mixed rotation and content cannot use the new one-for-one text-only exception either');
});
