import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const url=new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js',import.meta.url),filename=fileURLToPath(url);
  let source=await readFile(url,'utf8');
  const bundle=await build({stdin:{contents:`${source}\nexport {init,initializeComplexTextShaper,putSessionResource,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,prepareComplexFrameValidation,prepareBase14TextSourceCapability,verifiedBase14TextSourceEvidence,verifyBase14RichFrame,pageObjectDescriptorWithTextPage,readFontBaseName,readTextObjectFontSize,readPageObjectMatrix,readPageObjectColor,fidelityBaselineYieldChannel};`,resolveDir:dirname(filename),sourcefile:filename},bundle:true,write:false,platform:'node',format:'cjs',define:{'import.meta.url':JSON.stringify(url.href)},external:['harfbuzzjs']});
  const module={exports:{}};new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({addEventListener(){},postMessage(){}},createRequire(url),module,module.exports,filename,dirname(filename));
  t.after(()=>{module.exports.fidelityBaselineYieldChannel?.port1.close();module.exports.fidelityBaselineYieldChannel?.port2.close();});return module.exports;
}
async function fixture(custom=false){const doc=await PDFDocument.create(),page=doc.addPage([300,200]),font=await doc.embedFont(StandardFonts.Helvetica);page.node.set(PDFName.of('Resources'),doc.context.obj({Font:{F0:font.ref}}));page.node.set(PDFName.of('Contents'),doc.context.register(doc.context.flateStream('BT /F0 18 Tf 0.1 0.2 0.7 rg 1 0 0 1 40 120 Tm (ABCD) Tj ET')));let bytes=new Uint8Array(await doc.save({useObjectStreams:false}));if(custom){const changed=await PDFDocument.load(bytes),dict=changed.getPage(0).node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of('F0'));dict.set(PDFName.of('Widths'),changed.context.obj([600]));bytes=new Uint8Array(await changed.save({useObjectStreams:false}));}return bytes;}
async function fixtureWithEncoding(encoding){let bytes=await fixture();const changed=await PDFDocument.load(bytes),dict=changed.getPage(0).node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of('F0'));if(encoding==='StandardEncoding')dict.delete(PDFName.of('Encoding'));else dict.set(PDFName.of('Encoding'),PDFName.of(encoding));return new Uint8Array(await changed.save({useObjectStreams:false}));}
async function fixtureText(text){const doc=await PDFDocument.create(),page=doc.addPage([400,240]),font=await doc.embedFont(StandardFonts.Helvetica);page.node.set(PDFName.of('Resources'),doc.context.obj({Font:{F0:font.ref}}));page.node.set(PDFName.of('Contents'),doc.context.register(doc.context.flateStream(`BT /F0 18 Tf 0 0 0 rg 1 0 0 1 40 160 Tm (${text}) Tj ET`)));return new Uint8Array(await doc.save({useObjectStreams:false}));}
async function fixtureAngle(angle){const radians=angle*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians),doc=await PDFDocument.create(),page=doc.addPage([400,300]),font=await doc.embedFont(StandardFonts.Helvetica);page.node.set(PDFName.of('Resources'),doc.context.obj({Font:{F0:font.ref}}));page.node.set(PDFName.of('Contents'),doc.context.register(doc.context.flateStream(`BT /F0 18 Tf 0 0 0 rg ${c} ${s} ${-s} ${c} 80 170 Tm (ABCD) Tj ET`)));return new Uint8Array(await doc.save({useObjectStreams:false}));}
async function fixtureUnownedForm(){const donor=await PDFDocument.create(),donorPage=donor.addPage([200,100]),font=await donor.embedFont(StandardFonts.Helvetica);donorPage.drawText('ABCD',{x:20,y:50,size:18,font});const target=await PDFDocument.create(),page=target.addPage([300,200]),embedded=await target.embedPage(donorPage);page.drawPage(embedded,{x:40,y:60});return new Uint8Array(await target.save({useObjectStreams:false}));}
async function fixtureTiny(){const doc=await PDFDocument.create(),page=doc.addPage([200,120]),font=await doc.embedFont(StandardFonts.Helvetica);page.node.set(PDFName.of('Resources'),doc.context.obj({Font:{F0:font.ref}}));page.node.set(PDFName.of('Contents'),doc.context.register(doc.context.flateStream('BT /F0 0.5 Tf 0 0 0 rg 1 0 0 1 20 70 Tm (SUBPOINT SMALL) Tj ET')));return new Uint8Array(await doc.save({useObjectStreams:false}));}
const paragraph={alignment:'start',lineHeight:1.2,spaceBefore:0,spaceAfter:0,indentStart:0,indentEnd:0,firstLineIndent:0,list:null};
function rich(size=24,color='#cc2200ff'){const regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},bold={resourceId:'base14:Helvetica-Bold',kind:'base14',family:'Helvetica',weight:'700',style:'normal'},a={...regular,fontSize:18,color:'#1933b3ff'},b={...bold,fontSize:size,color};return{version:1,...createRichTextDocument({text:'ABCD',fontResources:[regular,bold],defaultCharacterStyle:a,defaultParagraphStyle:paragraph,runs:[{start:0,end:1,style:a},{start:1,end:3,style:b},{start:3,end:4,style:a}]})};}
function richWithUnused(){const regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},bold={resourceId:'base14:Helvetica-Bold',kind:'base14',family:'Helvetica',weight:'700',style:'normal'},oblique={resourceId:'base14:Helvetica-Oblique',kind:'base14',family:'Helvetica',weight:'400',style:'oblique'},boldOblique={resourceId:'base14:Helvetica-BoldOblique',kind:'base14',family:'Helvetica',weight:'700',style:'oblique'},a={...regular,fontSize:18,color:'#1933b3ff'},b={...boldOblique,fontSize:26,color:'#c02030ff'};return{version:1,...createRichTextDocument({text:'ABCD',fontResources:[regular,bold,oblique,boldOblique],defaultCharacterStyle:a,defaultParagraphStyle:paragraph,runs:[{start:0,end:1,style:a},{start:1,end:3,style:b},{start:3,end:4,style:a}]})};}
function richCrossFamily(){const regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},times={resourceId:'base14:Times-BoldItalic',kind:'base14',family:'Times',weight:'700',style:'italic'},courier={resourceId:'base14:Courier-Oblique',kind:'base14',family:'Courier',weight:'400',style:'oblique'},a={...regular,fontSize:18,color:'#1933b3ff'},b={...times,fontSize:24,color:'#cc2200ff'},c={...courier,fontSize:16,color:'#008844ff'};return{version:1,...createRichTextDocument({text:'ABCD',fontResources:[regular,times,courier],defaultCharacterStyle:a,defaultParagraphStyle:paragraph,runs:[{start:0,end:1,style:a},{start:1,end:3,style:b},{start:3,end:4,style:c}]})};}
function richWholeTimesWithStaleHelveticaDefault(){const regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},times={resourceId:'base14:Times-Roman',kind:'base14',family:'Times',weight:'400',style:'normal'},a={...regular,fontSize:18,color:'#000000ff'},b={...times,fontSize:18,color:'#000000ff'};return{version:1,...createRichTextDocument({text:'ABCD',fontResources:[regular,times],defaultCharacterStyle:a,defaultParagraphStyle:paragraph,runs:[{start:0,end:4,style:b}]})};}
function plainRich(text='ABCD',fontSize=18){const regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},style={...regular,fontSize,color:'#000000ff'};return{version:1,...createRichTextDocument({text,fontResources:[regular],defaultCharacterStyle:style,defaultParagraphStyle:paragraph,runs:[{start:0,end:text.length,style}]})};}
function plainTimesRich(text='ABCD',fontSize=18){const regular={resourceId:'base14:Times-Roman',kind:'base14',family:'Times',weight:'400',style:'normal'},style={...regular,fontSize,color:'#1457d9ff'};return{version:1,...createRichTextDocument({text,fontResources:[regular],defaultCharacterStyle:style,defaultParagraphStyle:paragraph,runs:[{start:0,end:text.length,style}]})};}
const command=(id,target,document,block)=>({commandId:id,type:'text-block.replace',targetId:target,payload:{pageIndex:0,sourceText:document.text,text:document.text,richTextDocument:document,block}});
async function open(api,pdfium,bytes,id){return api.openEngineSession(pdfium,{payload:{bytes,requestedSessionId:id,warmFidelityBaseline:false}});}
function render(pdfium,documentHandle){const page=pdfium.FPDF_LoadPage(documentHandle,0),width=600,height=400,bitmap=pdfium.FPDFBitmap_Create(width,height,1);try{pdfium.FPDFBitmap_FillRect(bitmap,0,0,width,height,0xffffffff);pdfium.FPDF_RenderPageBitmap(bitmap,page,0,0,width,height,0,0);const stride=Number(pdfium.FPDFBitmap_GetStride(bitmap)),ptr=Number(pdfium.FPDFBitmap_GetBuffer(bitmap));return Uint8Array.from(pdfium.pdfium.HEAPU8.subarray(ptr,ptr+stride*height));}finally{pdfium.FPDFBitmap_Destroy(bitmap);pdfium.FPDF_ClosePage(page);}}
function objectOpacity(pdfium,object){const fill=pdfium.pdfium.wasmExports.malloc(4),stroke=pdfium.pdfium.wasmExports.malloc(4);try{assert.equal(pdfium.PDFiumExt_GetObjectOpacity(object,fill,stroke),1);return[Number(pdfium.pdfium.getValue(fill,'float')),Number(pdfium.pdfium.getValue(stroke,'float'))];}finally{pdfium.pdfium.wasmExports.free(fill);pdfium.pdfium.wasmExports.free(stroke);}}
function topFormState(api,pdfium,session){const page=pdfium.FPDF_LoadPage(session.documentHandle,0);try{const form=pdfium.FPDFPage_GetObject(page,0),matrix=api.readPageObjectMatrix(pdfium,form),opacity=objectOpacity(pdfium,form),glyphs=[];for(let index=0;index<Number(pdfium.FPDFFormObj_CountObjects(form));index+=1){const child=pdfium.FPDFFormObj_GetObject(form,index);if(Number(pdfium.FPDFPageObj_GetType(child))===1)glyphs.push({font:api.readFontBaseName(pdfium,pdfium.FPDFTextObj_GetFont(child)).replace(/^\//u,''),size:api.readTextObjectFontSize(pdfium,child),matrix:api.readPageObjectMatrix(pdfium,child)});}return{matrix,opacity,glyphs};}finally{pdfium.FPDF_ClosePage(page);}}
const linear=matrix=>({a:matrix.a,b:matrix.b,c:matrix.c,d:matrix.d});

test('experimental Base14 writer survives two writes and two cold verifications',async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();let session=await open(api,pdfium,await fixture(),'base14-1');try{let frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.typeName==='text'&&!o.nested);const block={width:130,height:42,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};await api.applySessionTransaction(pdfium,session,{transactionId:'first',revision:0,payload:{commands:[command('first',frame.stableId,rich(),block)]}});let bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'base14-2');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.textFrame&&!o.nested);assert.ok(frame,JSON.stringify({failure:session.lastComplexFrameValidationFailure,approvals:[...session.approvedComplexFrames]}));const binding=session.bindings.get(frame.stableId);try{await api.applySessionTransaction(pdfium,session,{transactionId:'second',revision:0,payload:{commands:[command('second',frame.stableId,rich(20,'#009944ff'),frame.block)]}});}catch(error){throw new Error(JSON.stringify({message:error.message,code:error.code,details:error.details,binding,frame:{stableId:frame.stableId,typeName:frame.typeName,nativeTypeName:frame.nativeTypeName,frameResourceId:frame.frameResourceId,base14Rich:frame.base14Rich},failure:session.lastComplexFrameValidationFailure}));}bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'base14-3');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.textFrame&&!o.nested);assert.deepEqual(frame?.richTextDocument,rich(20,'#009944ff'));}finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}});

test('owned Base14 frame preflight and apply atomically convert to one exact embedded face', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = await open(api, pdfium, await fixture(), 'base14-to-embedded');
  try {
    const block = { width:130, height:42, fontSize:18, lineHeight:1.2, align:'left', verticalAlign:'top', overflow:'visible' };
    let frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId:'base14-seed', revision:0,
      payload:{ commands:[command('base14-seed', frame.stableId, plainRich(), block)] } });
    frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    assert.equal(frame.base14Rich, true);
    const bytes = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf', import.meta.url)));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const put = await api.putSessionResource(pdfium, session, { hash, kind:'font', format:'ttf', bytes });
    const descriptor = { resourceId:hash, kind:'embedded', family:put.face.family,
      weight:String(put.face.weight), style:String(put.face.style) };
    const style = { ...descriptor, fontSize:18, color:'#1457d9ff' };
    const document = { version:1, ...createRichTextDocument({ text:'ABCD', fontResources:[descriptor],
      defaultCharacterStyle:style, defaultParagraphStyle:paragraph, runs:[{ start:0, end:4, style }] }) };
    const replace = command('embedded-replace', frame.stableId, document, frame.block);
    replace.payload.fontResourceHash = hash;
    replace.payload.fontResourceHashes = [hash];
    const result = await api.applySessionTransaction(pdfium, session, { transactionId:'embedded-replace', revision:1,
      payload:{ commands:[replace] } });
    assert.equal(session.revision, 2);
    assert.match(result.effects[0].fontPolicy, /cidtype2/u);
    frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    assert.equal(frame.typeName, 'text');
    assert.equal(frame.nativeTypeName, 'form');
    const liveTimes = plainTimesRich();
    const liveBase14 = await api.applySessionTransaction(pdfium, session, { transactionId:'live-embedded-to-base14', revision:2,
      payload:{ commands:[command('live-embedded-to-base14', frame.stableId, liveTimes, frame.block)] } });
    assert.equal(liveBase14.effects[0].fontPolicy, 'verified-base14-rich');
    frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    const liveBack = command('live-base14-to-embedded', frame.stableId, document, frame.block);
    liveBack.payload.fontResourceHash = hash;
    liveBack.payload.fontResourceHashes = [hash];
    await api.applySessionTransaction(pdfium, session, { transactionId:'live-base14-to-embedded', revision:3,
      payload:{ commands:[liveBack] } });
    assert.equal(session.revision, 4);
    const saved = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = await open(api, pdfium, saved, 'base14-to-embedded-cold');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    assert.ok(frame, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame.base14Rich, false);
    assert.deepEqual(frame.richTextFontResources.map(resource => resource.resourceId), [hash]);
    assert.deepEqual(frame.richTextDocument, document);
    const timesDocument = plainTimesRich();
    const backToBase14 = await api.applySessionTransaction(pdfium, session, { transactionId:'embedded-to-base14', revision:0,
      payload:{ commands:[command('embedded-to-base14', frame.stableId, timesDocument, frame.block)] } });
    assert.equal(session.revision, 1);
    assert.equal(backToBase14.effects[0].fontPolicy, 'verified-base14-rich');
    let base14Saved = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = await open(api, pdfium, base14Saved, 'embedded-to-base14-cold');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    frame = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    assert.ok(frame, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame.base14Rich, true);
    assert.deepEqual(frame.richTextFontResources.map(resource => resource.resourceId), ['base14:Times-Roman']);
    assert.deepEqual(frame.richTextDocument, timesDocument);
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); }
});

test('rotated translucent embedded frame converts to Base14 and back without losing its outer state', async t => {
  const api=await runtime(t);await api.initializeComplexTextShaper(()=>import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs',import.meta.url).href));
  const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  let session=await open(api,pdfium,await fixtureAngle(30),'embedded-base14-state');
  try{
    const block={width:150,height:48,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    let frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'state-base14-seed',revision:0,payload:{commands:[command('state-base14-seed',frame.stableId,plainRich(),block)]}});
    let page=pdfium.FPDF_LoadPage(session.documentHandle,0);try{const form=pdfium.FPDFPage_GetObject(page,0);assert.equal(pdfium.PDFiumExt_SetObjectAlphaChannels(form,0.6,0.6),1);assert.equal(pdfium.FPDFPage_GenerateContent(page),true);}finally{pdfium.FPDF_ClosePage(page);}
    let bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'embedded-base14-state-alpha');await api.prepareComplexFrameValidation(pdfium,session,0);
    frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    const before=topFormState(api,pdfium,session),beforeBounds={...frame.pageBounds};assert.ok(Math.abs(before.opacity[0]-0.6)<1e-6&&Math.abs(before.opacity[1]-0.6)<1e-6);assert.equal(frame.block.width,150);assert.equal(frame.block.height,48);
    const fontBytes=new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf',import.meta.url))),hash=createHash('sha256').update(fontBytes).digest('hex'),put=await api.putSessionResource(pdfium,session,{hash,kind:'font',format:'ttf',bytes:fontBytes}),resource={resourceId:hash,kind:'embedded',family:put.face.family,weight:String(put.face.weight),style:String(put.face.style)},style={...resource,fontSize:18,color:'#1457d9ff'},embedded={version:1,...createRichTextDocument({text:'ABCD',fontResources:[resource],defaultCharacterStyle:style,defaultParagraphStyle:paragraph,runs:[{start:0,end:4,style}]})},toEmbedded=command('state-to-embedded',frame.stableId,embedded,frame.block);toEmbedded.payload.fontResourceHash=hash;toEmbedded.payload.fontResourceHashes=[hash];
    await api.applySessionTransaction(pdfium,session,{transactionId:'state-to-embedded',revision:0,payload:{commands:[toEmbedded]}});bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'state-embedded-cold');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    const times=plainTimesRich('ABCD',20);await api.applySessionTransaction(pdfium,session,{transactionId:'state-to-times',revision:0,payload:{commands:[command('state-to-times',frame.stableId,times,frame.block)]}});bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'state-times-cold');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);const timesState=topFormState(api,pdfium,session);
    assert.ok(Math.abs(timesState.opacity[0]-0.6)<1e-6&&Math.abs(timesState.opacity[1]-0.6)<1e-6);assert.deepEqual(linear(timesState.matrix),linear(before.matrix));assert.equal(frame.block.width,150);assert.equal(frame.block.height,48);for(const key of ['left','right','top','bottom'])assert.ok(Math.abs(frame.pageBounds[key]-beforeBounds[key])<1e-3,`${key} frame bound drifted`);assert.ok(timesState.glyphs.length===4&&timesState.glyphs.every(glyph=>glyph.font==='Times-Roman'&&Math.abs(glyph.size-20)<1e-4));
    await api.putSessionResource(pdfium,session,{hash,kind:'font',format:'ttf',bytes:fontBytes});const retry=command('state-back-embedded',frame.stableId,embedded,frame.block);retry.payload.fontResourceHash=hash;retry.payload.fontResourceHashes=[hash];await api.applySessionTransaction(pdfium,session,{transactionId:'state-back-embedded',revision:0,payload:{commands:[retry]}});bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'state-back-embedded-cold');await api.prepareComplexFrameValidation(pdfium,session,0);const finalState=topFormState(api,pdfium,session);assert.ok(Math.abs(finalState.opacity[0]-0.6)<1e-6);assert.deepEqual(linear(finalState.matrix),linear(before.matrix));assert.ok(finalState.glyphs.every(glyph=>Math.abs(glyph.size-18)<1e-4));
    api.closeEngineSession(pdfium,session);session=await open(api,pdfium,await fixtureUnownedForm(),'unowned-form');frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='form'&&!object.nested);const baseline=api.saveDocument(pdfium,session.documentHandle),unowned=command('unowned-base14',frame.stableId,times,{width:150,height:48,fontSize:20,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'});unowned.payload.textFrame=true;await assert.rejects(api.applySessionTransaction(pdfium,session,{transactionId:'unowned-base14',revision:0,payload:{commands:[unowned]}}),/not text|source proof|validation/u);assert.equal(session.revision,0);assert.deepEqual(api.saveDocument(pdfium,session.documentHandle),baseline);
  }finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}
});

test('cold whole-family replacement drops an unpainted old default without weakening font ownership',async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();let session=await open(api,pdfium,await fixture(),'base14-whole-source');try{let frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.typeName==='text'&&!o.nested),block={width:150,height:46,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};await api.applySessionTransaction(pdfium,session,{transactionId:'whole-first',revision:0,payload:{commands:[command('whole-first',frame.stableId,richCrossFamily(),block)]}});let bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'base14-whole-cold-1');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.textFrame&&!o.nested);assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));const requested=richWholeTimesWithStaleHelveticaDefault();await api.applySessionTransaction(pdfium,session,{transactionId:'whole-second',revision:0,payload:{commands:[command('whole-second',frame.stableId,requested,frame.block)]}});bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'base14-whole-cold-2');await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.textFrame&&!o.nested);assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));assert.deepEqual(frame.richTextFontResources.map(resource=>resource.resourceId),['base14:Times-Roman']);assert.equal(frame.richTextDocument.defaultCharacterStyle.resourceId,'base14:Times-Roman');assert.deepEqual(frame.richTextDocument.runs.map(run=>run.style.resourceId),['base14:Times-Roman']);}finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}});

test('experimental Base14 writer rejects custom metrics without changing its native snapshot',async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();const session=await open(api,pdfium,await fixture(true),'base14-reject');try{const baseline=api.saveDocument(pdfium,session.documentHandle),source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.typeName==='text'&&!o.nested);await assert.rejects(api.applySessionTransaction(pdfium,session,{transactionId:'reject',revision:0,payload:{commands:[command('reject',source.stableId,rich(),{width:130,height:42,fontSize:24,lineHeight:1.2,overflow:'visible'})]}}),/object-bound source proof/);assert.equal(session.revision,0);assert.deepEqual(api.saveDocument(pdfium,session.documentHandle),baseline);}finally{api.closeEngineSession(pdfium,session);}});

for (const encoding of ['WinAnsiEncoding','StandardEncoding']) test(`explicit cross-family Base14 writer is exact and cold-verifiable with ${encoding}`,async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();let session=await open(api,pdfium,await fixtureWithEncoding(encoding),`base14-cross-${encoding}`);try{const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.typeName==='text'&&!o.nested),document=richCrossFamily(),block={width:150,height:46,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};await api.applySessionTransaction(pdfium,session,{transactionId:'cross',revision:0,payload:{commands:[command('cross',source.stableId,document,block)]}});const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,`base14-cross-cold-${encoding}`);await api.prepareComplexFrameValidation(pdfium,session,0);const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.textFrame&&!o.nested);assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));assert.deepEqual(frame.richTextDocument,document);assert.deepEqual(frame.richTextFontResources.map(resource=>resource.resourceId),['base14:Helvetica','base14:Times-BoldItalic','base14:Courier-Oblique']);const page=pdfium.FPDF_LoadPage(session.documentHandle,0);try{const form=pdfium.FPDFPage_GetObject(page,0),fonts=[];for(let index=0;index<Number(pdfium.FPDFFormObj_CountObjects(form));index+=1){const child=pdfium.FPDFFormObj_GetObject(form,index);if(Number(pdfium.FPDFPageObj_GetType(child))===1)fonts.push(api.readFontBaseName(pdfium,pdfium.FPDFTextObj_GetFont(child)).replace(/^\//u,''));}assert.deepEqual(fonts,['Helvetica','Times-BoldItalic','Times-BoldItalic','Courier-Oblique']);}finally{pdfium.FPDF_ClosePage(page);}}finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}});

// A letter only the standard faces lack (Ā) is written from their embedded twins (letters-outside-standard-faces.test.mjs).
test('cross-family Base14 rejects a character no font has atomically instead of writing a stand-in',async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();const session=await open(api,pdfium,await fixture(),'base14-cross-unencodable');try{const baseline=api.saveDocument(pdfium,session.documentHandle),source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(o=>o.typeName==='text'&&!o.nested),template=richCrossFamily(),style=template.runs[1].style,text='AB🚧D',document={version:1,...createRichTextDocument({text,fontResources:template.fontResources,defaultCharacterStyle:template.defaultCharacterStyle,defaultParagraphStyle:paragraph,runs:[{start:0,end:1,style:template.runs[0].style},{start:1,end:4,style},{start:4,end:5,style:template.runs[2].style}]})},block={width:150,height:46,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'},edit={commandId:'reject-cross',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:'ABCD',text,richTextDocument:document,block}};await assert.rejects(api.applySessionTransaction(pdfium,session,{transactionId:'reject-cross',revision:0,payload:{commands:[edit]}}),/No font in Fernwork has.*🚧/u);assert.equal(session.revision,0);assert.deepEqual(api.saveDocument(pdfium,session.documentHandle),baseline);}finally{api.closeEngineSession(pdfium,session);}});

test('an empty Base14 frame retains exact dormant fonts and can be refilled after cold reopen', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = await open(api, pdfium, await fixture(), 'empty-base14');
  const block = { width: 130, height: 42, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
  const frame = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.textFrame && !object.nested);
  const cold = async id => {
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = await open(api, pdfium, bytes, id);
    await api.prepareComplexFrameValidation(pdfium, session, 0);
  };
  try {
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'promote-empty', revision: 0,
      payload: { commands: [command('promote-empty', source.stableId, rich(), block)] } });
    await cold('empty-before-clear');
    const before = frame(); assert.ok(before);
    const empty = { version: 1, ...createRichTextDocument({ ...before.richTextDocument, text: '', runs: [], paragraphs: undefined }) };
    const clear = command('clear', before.stableId, empty, block); clear.payload.sourceText = 'ABCD';
    await api.applySessionTransaction(pdfium, session, { transactionId: 'clear', revision: 0, payload: { commands: [clear] } });
    assert.ok(frame(), JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame().richTextDocument.text, '');
    await cold('empty-after-clear');
    const reopened = frame(); assert.ok(reopened, JSON.stringify(session.lastComplexFrameValidationFailure));
    const retainedEmpty = { ...empty, fontResources: empty.fontResources.filter(resource => resource.resourceId === empty.defaultCharacterStyle.resourceId) };
    assert.deepEqual(reopened.richTextDocument, retainedEmpty);
    const tampered = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle), { updateMetadata: false });
    const xobjects = tampered.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
    for (const [, ref] of xobjects.entries()) {
      const form = tampered.context.lookup(ref);
      form.dict?.lookup(PDFName.of('Resources'))?.delete(PDFName.of('Font'));
    }
    const forged = await open(api, pdfium, new Uint8Array(await tampered.save({ useObjectStreams: false })), 'empty-missing-font');
    try {
      await api.prepareComplexFrameValidation(pdfium, forged, 0);
      assert.equal(api.inspectSessionPage(pdfium, forged, { pageIndex: 0 }).objects.some(object => object.textFrame && !object.nested), false,
        'empty Base14 metadata must not bypass physical font ownership');
    } finally { api.closeEngineSession(pdfium, forged); }
    const refilled = { version: 1, ...createRichTextDocument({ ...retainedEmpty, text: 'REFILLED', runs: undefined, paragraphs: undefined }) };
    const refill = command('refill', reopened.stableId, refilled, block); refill.payload.sourceText = '';
    await api.applySessionTransaction(pdfium, session, { transactionId: 'refill', revision: 0, payload: { commands: [refill] } });
    await cold('empty-after-refill');
    assert.equal(frame()?.richTextDocument.text, 'REFILLED', JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(frame().richTextDocument.defaultCharacterStyle.resourceId, empty.defaultCharacterStyle.resourceId);
    assert.equal(frame().richTextDocument.defaultCharacterStyle.fontSize, empty.defaultCharacterStyle.fontSize);
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium, session); }
});

test('production Base14 promotion preserves the first native origin and writes exact selected faces, sizes and colors', async t => {
  const api=await runtime(t);
  const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  const session=await open(api,pdfium,await fixture(),'base14-native-evidence');
  try {
    const original=await api.verifiedBase14TextSourceEvidence(pdfium,session,0,0);
    await api.prepareBase14TextSourceCapability(pdfium,session,0);
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    const block={width:130,height:42,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    await api.applySessionTransaction(pdfium,session,{transactionId:'native-evidence',revision:0,payload:{commands:[command('native-evidence',source.stableId,rich(),block)]}});
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0);
    try {
      const form=pdfium.FPDFPage_GetObject(page,0), outer=api.readPageObjectMatrix(pdfium,form), glyphs=[];
      for(let index=0;index<Number(pdfium.FPDFFormObj_CountObjects(form));index+=1){
        const child=pdfium.FPDFFormObj_GetObject(form,index);
        if(Number(pdfium.FPDFPageObj_GetType(child))!==1)continue;
        const font=pdfium.FPDFTextObj_GetFont(child);
        glyphs.push({matrix:api.readPageObjectMatrix(pdfium,child),font:api.readFontBaseName(pdfium,font).replace(/^\//u,''),
          size:api.readTextObjectFontSize(pdfium,child),color:api.readPageObjectColor(pdfium,child,pdfium.FPDFPageObj_GetFillColor.bind(pdfium))});
      }
      assert.equal(glyphs.length,4);
      assert.deepEqual(glyphs.map(glyph=>glyph.font),['Helvetica','Helvetica-Bold','Helvetica-Bold','Helvetica']);
      assert.deepEqual(glyphs.map(glyph=>glyph.size),[18,24,24,18]);
      assert.deepEqual(glyphs.map(glyph=>[glyph.color.r,glyph.color.g,glyph.color.b,glyph.color.a]),
        [[25,51,179,255],[204,34,0,255],[204,34,0,255],[25,51,179,255]]);
      const first=glyphs[0].matrix;
      const world={x:outer.a*first.e+outer.c*first.f+outer.e,y:outer.b*first.e+outer.d*first.f+outer.f};
      assert.ok(Math.abs(world.x-original.characterOrigins[0].x)<=1e-3,JSON.stringify({world,original:original.characterOrigins[0]}));
      assert.ok(Math.abs(world.y-original.characterOrigins[0].y)<=1e-3,JSON.stringify({world,original:original.characterOrigins[0]}));
    } finally { pdfium.FPDF_ClosePage(page); }
  } finally { api.closeEngineSession(pdfium,session); }
});

test('native Base14 verification rejects displaced glyph geometry', async t => {
  const api=await runtime(t);
  const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  let session=await open(api,pdfium,await fixture(),'base14-tamper-source');
  try {
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'tamper-source',revision:0,payload:{commands:[command('tamper-source',source.stableId,rich(),{width:130,height:42,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'})]}});
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0);
    try {
      const form=pdfium.FPDFPage_GetObject(page,0);
      const glyphs=Array.from({length:Number(pdfium.FPDFFormObj_CountObjects(form))},(_,index)=>pdfium.FPDFFormObj_GetObject(form,index))
        .filter(child=>Number(pdfium.FPDFPageObj_GetType(child))===1);
      const textPage=pdfium.FPDFText_LoadPage(page);
      try {
        const verify=async()=>{const descriptor=api.pageObjectDescriptorWithTextPage(pdfium,page,form,0,{pageIndex:0,pageEpoch:1});
          const result=await api.verifyBase14RichFrame(pdfium,session,0,form,descriptor.complexTextCandidate);
          assert.deepEqual(result,{accepted:false,reason:'base14-glyph-geometry'});};
        pdfium.FPDFPageObj_Transform(glyphs[1],1,0,0,1,5,0);await verify();
        pdfium.FPDFPageObj_Transform(glyphs[1],1,0,0,1,-5,0);
        for(const glyph of glyphs)pdfium.FPDFPageObj_Transform(glyph,1,0,0,1,5,0);
        await verify();
        for(const glyph of glyphs)pdfium.FPDFPageObj_Transform(glyph,1,0,0,1,-5,0);
        for(const glyph of glyphs)pdfium.FPDFPageObj_Transform(glyph,1.1,0,0,1.1,0,0);
        await verify();
      } finally { pdfium.FPDFText_ClosePage(textPage); }
    } finally { pdfium.FPDF_ClosePage(page); }
  } finally { if(session?.documentHandle)api.closeEngineSession(pdfium,session); }
});

test('no-op Base14 promotion preserves every native glyph origin and the exact page raster', async t => {
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  const session=await open(api,pdfium,await fixture(),'base14-noop');
  try {
    const evidence=await api.verifiedBase14TextSourceEvidence(pdfium,session,0,0),before=render(pdfium,session.documentHandle);
    const resource={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'};
    const color=`#${[evidence.fillColor.r,evidence.fillColor.g,evidence.fillColor.b,evidence.fillColor.a].map(value=>value.toString(16).padStart(2,'0')).join('')}`;
    const style={...resource,fontSize:evidence.fontSize,color};
    const document={version:1,...createRichTextDocument({text:evidence.text,fontResources:[resource],defaultCharacterStyle:style,defaultParagraphStyle:paragraph,runs:[{start:0,end:evidence.text.length,style}]})};
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'noop',revision:0,payload:{commands:[command('noop',source.stableId,document,{width:130,height:42,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'})]}});
    assert.deepEqual(render(pdfium,session.documentHandle),before);
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0);
    try{const form=pdfium.FPDFPage_GetObject(page,0),outer=api.readPageObjectMatrix(pdfium,form),matrices=[];
      for(let index=0;index<Number(pdfium.FPDFFormObj_CountObjects(form));index+=1){const child=pdfium.FPDFFormObj_GetObject(form,index);if(Number(pdfium.FPDFPageObj_GetType(child))===1){const matrix=api.readPageObjectMatrix(pdfium,child);matrices.push({x:outer.a*matrix.e+outer.c*matrix.f+outer.e,y:outer.b*matrix.e+outer.d*matrix.f+outer.f});}}
      assert.equal(matrices.length,evidence.characterOrigins.length);
      matrices.forEach((origin,index)=>{assert.ok(Math.abs(origin.x-evidence.characterOrigins[index].x)<=1e-3);assert.ok(Math.abs(origin.y-evidence.characterOrigins[index].y)<=1e-3);});
    }finally{pdfium.FPDF_ClosePage(page);}
  }finally{api.closeEngineSession(pdfium,session);}
});

test('sub-point Base14 height-only resize preserves every origin while explicit width narrowing still reflows',async t=>{
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  const originsForFrame=session=>{const page=pdfium.FPDF_LoadPage(session.documentHandle,0);try{const form=pdfium.FPDFPage_GetObject(page,0),outer=api.readPageObjectMatrix(pdfium,form),origins=[];
    for(let index=0;index<Number(pdfium.FPDFFormObj_CountObjects(form));index+=1){const child=pdfium.FPDFFormObj_GetObject(form,index);if(Number(pdfium.FPDFPageObj_GetType(child))!==1)continue;const matrix=api.readPageObjectMatrix(pdfium,child);origins.push({x:outer.a*matrix.e+outer.c*matrix.f+outer.e,y:outer.b*matrix.e+outer.d*matrix.f+outer.f});}return origins;
  }finally{pdfium.FPDF_ClosePage(page);}};
  const run=async(width,id,cold=false)=>{let session=await open(api,pdfium,await fixtureTiny(),id);try{
    const evidence=await api.verifiedBase14TextSourceEvidence(pdfium,session,0,0),source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested),document=plainRich('SUBPOINT SMALL',0.5),block={width:width??evidence.frameWidth,height:0.75,fontSize:0.5,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'};
    assert.ok(evidence.frameWidth>0,JSON.stringify(evidence));
    await api.applySessionTransaction(pdfium,session,{transactionId:id,revision:0,payload:{commands:[command(id,source.stableId,document,block)]}});
    let origins=originsForFrame(session),frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(Math.abs(frame.block.width-block.width)<=1e-6,JSON.stringify({frame:block.width,actual:frame.block.width}));
    if(cold){const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,`${id}-cold`);await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));assert.ok(Math.abs(frame.block.width-block.width)<=1e-6);origins=originsForFrame(session);}
    return{evidence,origins};
  }finally{api.closeEngineSession(pdfium,session);}};
  const preserved=await run(undefined,'subpoint-height-only',true);
  assert.equal(preserved.origins.length,preserved.evidence.characterOrigins.length);
  preserved.origins.forEach((origin,index)=>{assert.ok(Math.abs(origin.x-preserved.evidence.characterOrigins[index].x)<=1e-3,JSON.stringify({index,origin,expected:preserved.evidence.characterOrigins[index]}));assert.ok(Math.abs(origin.y-preserved.evidence.characterOrigins[index].y)<=1e-3,JSON.stringify({index,origin,expected:preserved.evidence.characterOrigins[index]}));});
  // The shell sends the line's width from its origin to its ink end (U1b), a little wider than PDFium's ink-to-ink box
  // and still narrower than the advance: the line keeps its origins (one line) there too.
  const shellWidth=await run(preserved.evidence.frameWidth+0.01,'subpoint-height-only-shell-width');
  assert.equal(new Set(shellWidth.origins.map(origin=>origin.y.toFixed(4))).size,1,JSON.stringify(shellWidth.origins));
  shellWidth.origins.forEach((origin,index)=>assert.ok(Math.abs(origin.x-shellWidth.evidence.characterOrigins[index].x)<=1e-3,JSON.stringify({index,origin})));
  const narrowed=await run(preserved.evidence.frameWidth/2,'subpoint-width-narrow');
  assert.ok(new Set(narrowed.origins.map(origin=>origin.y.toFixed(4))).size>1,JSON.stringify(narrowed.origins));
});

for(const angle of [30,45,135])test(`Base14 promotion at ${angle}deg preserves glyph origins and requested logical frame bounds`,async t=>{const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();let session=await open(api,pdfium,await fixtureAngle(angle),`base14-angle-${angle}`);try{const evidence=await api.verifiedBase14TextSourceEvidence(pdfium,session,0,0),source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested),width=150,height=44,radians=angle*Math.PI/180,aabbW=Math.abs(Math.cos(radians))*width+Math.abs(Math.sin(radians))*height,aabbH=Math.abs(Math.sin(radians))*width+Math.abs(Math.cos(radians))*height,left=source.pageBounds.left+7,top=source.pageBounds.top+11,document=plainRich(),block={width,height,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'},edit=command(`angle-${angle}`,source.stableId,document,block);Object.assign(edit.payload,{targetSourceX:left,targetSourceY:300-top,targetSourceW:aabbW,targetSourceH:aabbH});await api.applySessionTransaction(pdfium,session,{transactionId:`angle-${angle}`,revision:0,payload:{commands:[edit]}});let frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);assert.ok(Math.abs(frame.pageBounds.left-left)<=1e-3,JSON.stringify({angle,expected:left,actual:frame.pageBounds}));assert.ok(Math.abs(frame.pageBounds.top-top)<=1e-3,JSON.stringify({angle,expected:top,actual:frame.pageBounds}));const firstWorld=()=>{const page=pdfium.FPDF_LoadPage(session.documentHandle,0);try{const form=pdfium.FPDFPage_GetObject(page,0),outer=api.readPageObjectMatrix(pdfium,form),glyphs=Array.from({length:Number(pdfium.FPDFFormObj_CountObjects(form))},(_,index)=>pdfium.FPDFFormObj_GetObject(form,index)).filter(child=>Number(pdfium.FPDFPageObj_GetType(child))===1),worlds=glyphs.map(glyph=>{const matrix=api.readPageObjectMatrix(pdfium,glyph);return{x:outer.a*matrix.e+outer.c*matrix.f+outer.e,y:outer.b*matrix.e+outer.d*matrix.f+outer.f};});assert.equal(worlds.length,evidence.characterOrigins.length);worlds.forEach((origin,index)=>{assert.ok(Math.abs(origin.x-evidence.characterOrigins[index].x)<=1e-3,JSON.stringify({angle,index,origin,expected:evidence.characterOrigins[index]}));assert.ok(Math.abs(origin.y-evidence.characterOrigins[index].y)<=1e-3,JSON.stringify({angle,index,origin,expected:evidence.characterOrigins[index]}));});return worlds[0];}finally{pdfium.FPDF_ClosePage(page);}};let world=firstWorld();assert.ok(Math.abs(world.x-evidence.characterOrigins[0].x)<=1e-3,JSON.stringify({world,expected:evidence.characterOrigins[0]}));assert.ok(Math.abs(world.y-evidence.characterOrigins[0].y)<=1e-3,JSON.stringify({world,expected:evidence.characterOrigins[0]}));const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,`base14-angle-cold-${angle}`);await api.prepareComplexFrameValidation(pdfium,session,0);frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));assert.ok(Math.abs(frame.pageBounds.left-left)<=1e-3);assert.ok(Math.abs(frame.pageBounds.top-top)<=1e-3);const width2=170,dw=width2-width,left2=left+Math.min(0,Math.cos(radians)*dw),top2=top+Math.max(0,Math.sin(radians)*dw),aabbW2=Math.abs(Math.cos(radians))*width2+Math.abs(Math.sin(radians))*height,aabbH2=Math.abs(Math.sin(radians))*width2+Math.abs(Math.cos(radians))*height,resize=command(`resize-${angle}`,frame.stableId,document,{...block,width:width2});Object.assign(resize.payload,{targetSourceX:left2,targetSourceY:300-top2,targetSourceW:aabbW2,targetSourceH:aabbH2});await api.applySessionTransaction(pdfium,session,{transactionId:`resize-${angle}`,revision:0,payload:{commands:[resize]}});frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);assert.ok(Math.abs(frame.pageBounds.left-left2)<=1e-3);assert.ok(Math.abs(frame.pageBounds.top-top2)<=1e-3);world=firstWorld();assert.ok(Math.abs(world.x-evidence.characterOrigins[0].x)<=1e-3);assert.ok(Math.abs(world.y-evidence.characterOrigins[0].y)<=1e-3);}finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}});

test('cold Base14 reopen projects all canonical faces while persisting only used resources', async t => {
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  let session=await open(api,pdfium,await fixture(),'base14-pool-source');
  try {
    const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'pool',revision:0,payload:{commands:[command('pool',source.stableId,rich(),{width:130,height:42,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'})]}});
    const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);
    session=await open(api,pdfium,bytes,'base14-pool-cold');await api.prepareComplexFrameValidation(pdfium,session,0);
    const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.equal(frame.richTextAvailableFontResources.length,12);
    assert.deepEqual(frame.richTextFontResources.map(resource=>resource.resourceId),[
      'base14:Helvetica','base14:Helvetica-Bold',
    ]);
    assert.ok(frame.richTextAvailableFontResources.some(resource=>resource.resourceId==='base14:Times-BoldItalic'));
  }finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}
});

test('unused availability faces are compacted before native persistence and immediate verification', async t => {
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  let session=await open(api,pdfium,await fixture(),'base14-unused-source');
  try{const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);
    await api.applySessionTransaction(pdfium,session,{transactionId:'unused',revision:0,payload:{commands:[command('unused',source.stableId,richWithUnused(),{width:130,height:42,fontSize:26,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'})]}});
    const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);
    session=await open(api,pdfium,bytes,'base14-unused-cold');await api.prepareComplexFrameValidation(pdfium,session,0);
    const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.deepEqual(frame.richTextDocument.fontResources.map(resource=>resource.resourceId),[
      'base14:Helvetica','base14:Helvetica-BoldOblique',
    ]);
  }finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}
});

test('wrapped Base14 text persists separator spaces as exact source glyphs', async t => {
  const text='BASE14 CHARACTER TEST',regular={resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal'},boldItalic={resourceId:'base14:Helvetica-BoldOblique',kind:'base14',family:'Helvetica',weight:'700',style:'oblique'},plain={...regular,fontSize:18,color:'#000000ff'},emphasis={...boldItalic,fontSize:26,color:'#c02030ff'};
  const document={version:1,...createRichTextDocument({text,fontResources:[regular,boldItalic],defaultCharacterStyle:plain,defaultParagraphStyle:paragraph,runs:[{start:0,end:7,style:plain},{start:7,end:16,style:emphasis},{start:16,end:text.length,style:plain}]})};
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();let session=await open(api,pdfium,await fixtureText(text),'base14-wrap-source');
  try{const source=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested),richCommand={commandId:'wrap',type:'text-block.replace',targetId:source.stableId,payload:{pageIndex:0,sourceText:text,text,richTextDocument:document,block:{width:125,height:70,fontSize:26,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'}}};
    await api.applySessionTransaction(pdfium,session,{transactionId:'wrap',revision:0,payload:{commands:[richCommand]}});
    const bytes=api.saveDocument(pdfium,session.documentHandle);api.closeEngineSession(pdfium,session);session=await open(api,pdfium,bytes,'base14-wrap-cold');await api.prepareComplexFrameValidation(pdfium,session,0);
    const frame=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.textFrame&&!object.nested);
    assert.ok(frame,JSON.stringify(session.lastComplexFrameValidationFailure));assert.equal(frame.text,text);
    assert.equal(frame.form.sampledChildren.filter(child=>child.typeName==='text').length,Array.from(text).length);
  }finally{if(session?.documentHandle)api.closeEngineSession(pdfium,session);}
});
