import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, putSessionResource, initializeComplexTextShaper, executeEngineSessionRequest, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const module = { exports: {} };
  new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports, filename, dirname(filename));
  t.after(() => { module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function fixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([360, 260]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(
    'BT /F0 18 Tf 1 0 0 1 52 190 Tm (SOURCE) Tj ET')));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const paragraph = Object.freeze({ alignment:'start',lineHeight:1.2,spaceBefore:0,spaceAfter:0,
  indentStart:0,indentEnd:0,firstLineIndent:0,list:null });

async function request(api,pdfium,session,payload) {
  return (await api.executeEngineSessionRequest(pdfium,{ protocolVersion:1,requestId:'embedded-reflow',
    type:'renderTextFrameReflowPreview',sessionId:session.id,revision:session.revision,
    transactionId:null,payload:{jobId:'test:embedded-reflow',deadlineAt:Date.now()+3_600_000,...payload} })).response;
}

test('cold embedded rich frame reflows on one scratch handle without mutating or serializing live state', async t => {
  serveBundledFontsToWorker(t); // the saved frame holds a subset of Noto Sans; opening it again loads the whole face
  const api=await runtime(t);
  const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  await api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs',import.meta.url)));
  let session=api.openEngineSession(pdfium,{payload:{bytes:await fixture(),requestedSessionId:'embedded-reflow-live',warmFidelityBaseline:false}});
  try {
    const fontBytes=new Uint8Array(await readFile(new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf',import.meta.url)));
    const hash=createHash('sha256').update(fontBytes).digest('hex');
    const stored=await api.putSessionResource(pdfium,session,{hash,kind:'font',format:'ttf',bytes:fontBytes});
    const resource={resourceId:hash,kind:'embedded',family:stored.face.family,weight:String(stored.face.weight),style:String(stored.face.style)};
    const style={...resource,fontSize:18,color:'#2356bacc'},smallStyle={...style,fontSize:9};
    const text='EMBEDDED RICH FRAME WRAPS EXACTLY';
    const rich={version:1,...createRichTextDocument({text,fontResources:[resource],defaultCharacterStyle:style,
      defaultParagraphStyle:paragraph,runs:[{start:0,end:14,style},{start:14,end:text.length,style:smallStyle}]})};
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'create-embedded',revision:0,payload:{commands:[{
      commandId:'create-embedded',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,
        sourceText:source.text,text,richTextDocument:rich,fontResourceHash:hash,fontResourceHashes:[hash],
        block:{width:210,height:24,fontSize:18,minFontSize:6,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'shrink'}}}]}});
    const saved=api.saveDocument(pdfium,session.documentHandle);
    api.closeEngineSession(pdfium,session);
    session=api.openEngineSession(pdfium,{payload:{bytes:saved,requestedSessionId:'embedded-reflow-cold',warmFidelityBaseline:false}});
    assert.equal(session.complexTexts.size,0,'cold proof must not rely on a live complex-text cache');
    const inspectResponse=(await api.executeEngineSessionRequest(pdfium,{protocolVersion:1,requestId:'cold-inspect',
      type:'inspectPage',sessionId:session.id,revision:0,transactionId:null,payload:{pageIndex:0}})).response;
    assert.equal(inspectResponse.ok,true,JSON.stringify(inspectResponse.error));
    const inspected=inspectResponse.result;
    const frame=inspected.objects.find(object=>object.textFrame===true&&!object.nested);
    assert.ok(frame?.stableId&&frame.richTextDocument);
    assert.equal(frame.block.overflow,'shrink');
    assert.ok(frame.block.fontSize<18&&frame.block.fontSize>=6,'fixture must be a genuinely materialized legacy shrink frame');
    assert.deepEqual(frame.richTextDocument,rich,'cold descriptor must retain nominal 18/9 authoring sizes');
    const unrelatedBytes=new Uint8Array(8*1024*1024);
    const unrelatedHash=createHash('sha256').update(unrelatedBytes).digest('hex');
    await api.putSessionResource(pdfium,session,{hash:unrelatedHash,kind:'rgba8',width:2048,height:1024,
      bytes:unrelatedBytes});
    const unrelated=session.resources.get(unrelatedHash);
    let unrelatedCopies=0;
    Object.defineProperty(unrelated.bytes,'slice',{configurable:true,value:()=>{
      unrelatedCopies+=1;throw new Error('unrelated resource copied into reflow scratch');
    }});
    const revision=session.revision,epoch=session.pageEpochs.get(0)||0,before=api.saveDocument(pdfium,session.documentHandle);
    const originalSave=pdfium.FPDF_SaveAsCopy,originalLoadMem=pdfium.FPDF_LoadMemDocument;
    let liveSaves=0,reopens=0;
    pdfium.FPDF_SaveAsCopy=(documentHandle,...args)=>{if(documentHandle===session.documentHandle)liveSaves+=1;return originalSave(documentHandle,...args);};
    pdfium.FPDF_LoadMemDocument=(...args)=>{reopens+=1;return originalLoadMem(...args);};
    let response;
    try {
      response=await request(api,pdfium,session,{stableId:frame.stableId,pageIndex:0,pageEpoch:epoch,
        width:78,height:24,placement:{x:frame.pageBounds.left-inspected.pageBox.left,
          y:inspected.pageBox.top-frame.pageBounds.top,width:78,height:24},rotation:0,scale:1,maxEdge:512,
        hiddenNativeStableIds:[],hiddenAnnotationObjectNumbers:[]});
    } finally { pdfium.FPDF_SaveAsCopy=originalSave;pdfium.FPDF_LoadMemDocument=originalLoadMem; }
    assert.equal(response.ok,true,JSON.stringify(response.error));
    assert.equal(response.result.previewKind,'raster');
    assert.ok(response.result.foregroundPixels.some((_,index)=>index%4===3&&response.result.foregroundPixels[index]>0));
    assert.equal(response.result.reflow.block.width,78);
    assert.ok(response.result.reflow.block.contentHeight>frame.block.contentHeight);
    const previewSizes=response.result.reflow.richTextDocument.runs.map(run=>run.style.fontSize);
    assert.equal(previewSizes.length,2);
    assert.ok(Math.abs(previewSizes[0]/previewSizes[1]-2)<1e-6,'scratch reflow must preserve the nominal 18:9 run ratio');
    assert.ok(Math.abs(Math.max(...previewSizes)-frame.block.fontSize)<1e-5,
      'scratch reflow must freeze the original effective native size before changing width');
    assert.deepEqual(response.result.reflow.fontResourceHashes,[hash]);
    assert.equal(liveSaves,0);assert.equal(reopens,0);
    assert.equal(unrelatedCopies,0,'scratch must copy only the exact rehydrated font dependencies');
    assert.equal(session.revision,revision);assert.equal(session.pageEpochs.get(0),epoch);
    const liveAfter=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.stableId===frame.stableId);
    assert.deepEqual(liveAfter.richTextDocument,rich);assert.equal(liveAfter.block.overflow,'shrink');
    assert.equal(liveAfter.block.fontSize,frame.block.fontSize);
    assert.deepEqual(api.saveDocument(pdfium,session.documentHandle),before);

    const originalImport=pdfium.FPDF_ImportPagesByIndex;
    pdfium.FPDF_ImportPagesByIndex=(...args)=>{
      const result=originalImport(...args);
      session.cancelledRenders.add('cancel-after-import');
      return result;
    };
    try {
      await assert.rejects(()=>request(api,pdfium,session,{stableId:frame.stableId,pageIndex:0,pageEpoch:epoch,
        width:76,height:24,placement:{x:frame.pageBounds.left-inspected.pageBox.left,
          y:inspected.pageBox.top-frame.pageBounds.top,width:76,height:24},rotation:0,scale:1,maxEdge:512,
        hiddenNativeStableIds:[],hiddenAnnotationObjectNumbers:[],jobId:'cancel-after-import'}),
      error=>error?.code==='render-cancelled');
    } finally { pdfium.FPDF_ImportPagesByIndex=originalImport; }
    assert.equal(unrelatedCopies,0,'cancelled preview must not reach scratch resource copying');
    assert.deepEqual(api.saveDocument(pdfium,session.documentHandle),before);
  } finally { if(session?.documentHandle)api.closeEngineSession(pdfium,session); }
});

test('Base14 scratch reflow does not clone unrelated session resources',async t=>{
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  const session=api.openEngineSession(pdfium,{payload:{bytes:await fixture(),requestedSessionId:'base14-resource-isolation',warmFidelityBaseline:false}});
  try{
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    const font={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'};
    const style={...font,fontSize:18,color:'#2356bacc'},text='BASE FOURTEEN WRAPS WITHOUT RESOURCES';
    const rich={version:1,...createRichTextDocument({text,fontResources:[font],defaultCharacterStyle:style,
      defaultParagraphStyle:paragraph,runs:[{start:0,end:text.length,style}]})};
    await api.applySessionTransaction(pdfium,session,{transactionId:'base14-promote',revision:0,payload:{commands:[{
      commandId:'base14-promote',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:source.text,
        text,richTextDocument:rich,block:{width:190,height:24,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'}}}]}});
    const inspected=api.inspectSessionPage(pdfium,session,{pageIndex:0}),frame=inspected.objects.find(object=>object.stableId===source.stableId);
    const bytes=new Uint8Array(8*1024*1024),hash=createHash('sha256').update(bytes).digest('hex');
    await api.putSessionResource(pdfium,session,{hash,kind:'rgba8',width:2048,height:1024,bytes});
    let copies=0;Object.defineProperty(session.resources.get(hash).bytes,'slice',{configurable:true,value:()=>{
      copies+=1;throw new Error('unrelated Base14 scratch resource copy');}});
    const result=await request(api,pdfium,session,{stableId:frame.stableId,pageIndex:0,pageEpoch:session.pageEpochs.get(0)||0,
      width:82,height:24,placement:{x:frame.pageBounds.left-inspected.pageBox.left,y:inspected.pageBox.top-frame.pageBounds.top,
        width:82,height:24},rotation:0,scale:1,maxEdge:512,hiddenNativeStableIds:[],hiddenAnnotationObjectNumbers:[]});
    assert.equal(result.ok,true,JSON.stringify(result.error));assert.equal(result.result.previewKind,'raster');assert.equal(copies,0);
  }finally{api.closeEngineSession(pdfium,session);}
});
