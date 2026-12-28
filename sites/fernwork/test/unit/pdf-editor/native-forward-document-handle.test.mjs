import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

test('verified transparent-page transforms share their verdict across move, resize, rotate and generated style edits', async t => {
  const url=new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js',import.meta.url),filename=fileURLToPath(url),source=await readFile(url,'utf8');
  const bundle=await build({stdin:{contents:`${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,fidelityBaselineYieldChannel};`,resolveDir:dirname(filename),sourcefile:filename},bundle:true,write:false,platform:'node',format:'cjs',define:{'import.meta.url':JSON.stringify(url.href)},external:['harfbuzzjs']});
  const module={exports:{}};new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({addEventListener(){},postMessage(){}},createRequire(url),module,module.exports,filename,dirname(filename));
  const api=module.exports;t.after(()=>{api.fidelityBaselineYieldChannel?.port1.close();api.fidelityBaselineYieldChannel?.port2.close();});
  const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
  const fixture=await PDFDocument.create(),page=fixture.addPage([240,160]);
  page.drawRectangle({x:30,y:40,width:70,height:45,color:rgb(.2,.4,.8),opacity:.55});
  const bytes=new Uint8Array(await fixture.save({useObjectStreams:false}));
  const session=api.openEngineSession(pdfium,{payload:{bytes,pageIds:['page-0'],requestedSessionId:'same-handle'}});
  try{
    const object=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(item=>item.typeName==='path'&&!item.nested);
    assert.ok(object?.matrix,JSON.stringify(object));
    const handle=session.documentHandle;
    const matrix=object.matrix;
    const first = await api.applySessionTransaction(pdfium,session,{transactionId:'move-transparent-path',revision:0,payload:{commands:[{commandId:'move-transparent-path',type:'object.transform',targetId:object.stableId,payload:{pageIndex:0,matrix:[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e+8,matrix.f+5],objectIndex:object.objectIndex,bindingFingerprint:object.bindingFingerprint}}]}});
    assert.equal(session.documentHandle,handle,'a normal verified forward commit must not swap the live PDFium document');
    assert.equal(session.revision,1);
    assert.equal(first.diagnostics.timing.fidelityProbes[0]?.cacheHit,false);
    assert.equal(session.contentGenerationSafety.get('0:safe-top-level-transform')?.safe,true);

    let current=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(item=>item.stableId===object.stableId);
    await api.applySessionTransaction(pdfium,session,{transactionId:'style-transparent-path',revision:1,payload:{commands:[{commandId:'style-transparent-path',type:'object.set-properties',targetId:current.stableId,payload:{pageIndex:0,objectIndex:current.objectIndex,bindingFingerprint:current.bindingFingerprint,opacityChannels:{fill:.45,stroke:.45}}}]}});
    assert.equal(session.contentGenerationSafety.has('0:safe-top-level'),false,
      'style edits still invalidate the broad page verdict');
    assert.equal(session.contentGenerationSafety.get('0:safe-top-level-transform')?.safe,true,
      'the narrower matrix-only verdict survives a successful generated-content edit');
    session.contentGenerationSafety.delete(`0:normalized:${object.stableId}`);

    current=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(item=>item.stableId===object.stableId);
    const next=current.matrix;
    const second=await api.applySessionTransaction(pdfium,session,{transactionId:'resize-transparent-path',revision:2,payload:{commands:[{commandId:'resize-transparent-path',type:'object.transform',targetId:current.stableId,payload:{pageIndex:0,matrix:[next.a*1.05,next.b*1.05,next.c*1.05,next.d*1.05,next.e,next.f],objectIndex:current.objectIndex,bindingFingerprint:current.bindingFingerprint}}]}});
    assert.equal(second.diagnostics.timing.fidelityProbes[0]?.cacheHit,true,
      'the first transform after a generated style edit must not run a cold probe');
  }finally{api.closeEngineSession(pdfium,session);pdfium.FPDF_DestroyLibrary?.();}
});
