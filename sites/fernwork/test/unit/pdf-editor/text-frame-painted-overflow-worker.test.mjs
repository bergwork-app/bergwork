import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({ stdin:{ contents:`${source}\nexport { init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,executeEngineSessionRequest,fidelityBaselineYieldChannel };`, resolveDir:dirname(filename), sourcefile:filename }, bundle:true, write:false, platform:'node', format:'cjs', define:{ 'import.meta.url':JSON.stringify(url.href) }, external:['harfbuzzjs'] });
  const module = { exports:{} };
  new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({ addEventListener(){},postMessage(){} },createRequire(url),module,module.exports,filename,dirname(filename));
  t.after(()=>{ module.exports.fidelityBaselineYieldChannel?.port1.close(); module.exports.fidelityBaselineYieldChannel?.port2.close(); });
  return module.exports;
}

async function angledFixture() {
  const document = await PDFDocument.create(), page = document.addPage([400,300]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'),document.context.obj({ Font:{ F0:font.ref } }));
  page.node.set(PDFName.of('Contents'),document.context.register(document.context.flateStream('BT /F0 26 Tf 0 0 0 rg 0 1 -1 0 90 170 Tm (SOURCE) Tj ET')));
  return new Uint8Array(await document.save({ useObjectStreams:false }));
}

const paragraph = { alignment:'start',lineHeight:1.2,spaceBefore:0,spaceAfter:0,indentStart:0,indentEnd:0,firstLineIndent:0,list:null };
function richDocument() {
  const font = { resourceId:'base14:Helvetica',kind:'base14',family:'Helvetica',weight:'400',style:'normal' };
  const visible = { ...font,fontSize:26,color:'#2266ccff' };
  const hidden = { ...font,fontSize:26,color:'#ee000000' };
  const visibleText = 'VISIBLE\nOVERFLOW\n', text = `${visibleText}HIDDEN`;
  return { version:1,...createRichTextDocument({ text,fontResources:[font],defaultCharacterStyle:visible,defaultParagraphStyle:paragraph,runs:[{ start:0,end:visibleText.length,style:visible },{ start:visibleText.length,end:text.length,style:hidden }] }) };
}
const bbox = points => points.reduce((box,point)=>({ left:Math.min(box.left,point.x),bottom:Math.min(box.bottom,point.y),right:Math.max(box.right,point.x),top:Math.max(box.top,point.y) }),{ left:Infinity,bottom:Infinity,right:-Infinity,top:-Infinity });
function closeBounds(actual,expected) { for (const key of ['left','bottom','right','top']) assert.ok(Math.abs(actual[key]-expected[key])<1e-4,`${key}: ${actual[key]} != ${expected[key]}`); }
async function inspect(api,pdfium,session,id) {
  const result = await api.executeEngineSessionRequest(pdfium,{
    protocolVersion:1,requestId:id,type:'inspectPage',sessionId:session.id,
    revision:session.revision,transactionId:null,payload:{ pageIndex:0 },
  });
  assert.equal(result.response.ok,true,JSON.stringify(result.response.error));
  return result.response.result.objects.find(object=>object.textFrame&&!object.nested);
}

test('cold rotated short frame keeps logical bounds and exposes only actual painted native overflow',async t=>{
  const api = await runtime(t), pdfium = await api.init({ wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium,{ payload:{ bytes:await angledFixture(),requestedSessionId:'painted-overflow-live',warmFidelityBaseline:false } });
  try {
    const source = api.inspectSessionPage(pdfium,session,{ pageIndex:0 }).objects.find(object=>object.typeName==='text'&&!object.nested);
    const document = richDocument(), block = { width:145,height:18,fontSize:26,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible' };
    assert.equal(source.text.trim(),'SOURCE');
    await api.applySessionTransaction(pdfium,session,{ transactionId:'painted-overflow',revision:0,payload:{ commands:[{ commandId:'painted-overflow',type:'text-block.replace',targetId:source.stableId,payload:{ pageIndex:0,sourceText:source.text,text:document.text,richTextDocument:document,block } }] } });
    const assertFrame = frame => {
      assert.ok(frame);
      assert.equal(frame.fontSize,26);
      assert.deepEqual([frame.block.width,frame.block.height],[145,18]);
      assert.ok(Math.abs(frame.pageMatrix.a)<1e-5);
      assert.ok(Math.abs(frame.pageMatrix.b-1)<1e-5);
      assert.ok(Math.abs(frame.pageMatrix.c+1)<1e-5);
      assert.ok(Math.abs(frame.pageMatrix.d)<1e-5);
      assert.equal(frame.paintedPageQuad.length,4);
      assert.ok(frame.paintedLocalBounds.top-frame.paintedLocalBounds.bottom>18);
      const texts = frame.form.sampledChildren.filter(child=>child.typeName==='text'&&child.active!==false&&String(child.text||'').trim());
      const visible = texts.filter(child=>Number(child.fillColor?.a||0)>0);
      const hidden = texts.filter(child=>Number(child.fillColor?.a||0)===0);
      assert.ok(visible.length>=2,'two painted lines must establish actual visible overflow');
      assert.ok(hidden.length>0,'transparent native text child must remain present as an exclusion control');
      assert.ok(texts.every(child=>Math.abs(child.fontSize-26)<1e-4));
      closeBounds(frame.paintedPageBounds,bbox(visible.flatMap(child=>child.pageQuad)));
      const edge=(quad,a,b)=>Math.hypot(quad[b].x-quad[a].x,quad[b].y-quad[a].y);
      assert.ok(Math.abs(edge(frame.pageQuad,0,1)-145)<1e-4);
      assert.ok(Math.abs(edge(frame.pageQuad,0,3)-18)<1e-4);
      assert.ok(Math.abs(edge(frame.paintedPageQuad,0,1)-(frame.paintedLocalBounds.right-frame.paintedLocalBounds.left))<1e-4);
      assert.ok(Math.abs(edge(frame.paintedPageQuad,0,3)-(frame.paintedLocalBounds.top-frame.paintedLocalBounds.bottom))<1e-4);
      return frame;
    };
    const live = assertFrame(await inspect(api,pdfium,session,'painted-overflow-live-inspect'));
    const bytes = api.saveDocument(pdfium,session.documentHandle);
    api.closeEngineSession(pdfium,session);
    session = api.openEngineSession(pdfium,{ payload:{ bytes,requestedSessionId:'painted-overflow-cold',warmFidelityBaseline:false } });
    const frame = assertFrame(await inspect(api,pdfium,session,'painted-overflow-cold-inspect'));
    closeBounds(frame.paintedLocalBounds,live.paintedLocalBounds);
    closeBounds(frame.paintedPageBounds,live.paintedPageBounds);
    for (let index=0;index<4;index+=1) {
      assert.ok(Math.abs(frame.paintedPageQuad[index].x-live.paintedPageQuad[index].x)<1e-4);
      assert.ok(Math.abs(frame.paintedPageQuad[index].y-live.paintedPageQuad[index].y)<1e-4);
    }
  } finally { if (session?.documentHandle) api.closeEngineSession(pdfium,session); }
});
