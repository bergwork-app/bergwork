import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const output=process.argv[2];if(!output)throw new Error('Usage: node create-legacy-autofit-rich-fixture.mjs OUTPUT.pdf');
const height=Number(process.argv[3]||22);if(!Number.isFinite(height)||height<=0||height>1000)throw new Error('Invalid legacy fixture height.');
const workerUrl=new URL('../../../../packages/pdf-editor/src/pdfium-worker.js',import.meta.url),workerFilename=fileURLToPath(workerUrl);
const workerSource=await readFile(workerUrl,'utf8');
const bundle=await build({stdin:{contents:`${workerSource}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, putSessionResource, saveDocument, fidelityBaselineYieldChannel };`,resolveDir:dirname(workerFilename),sourcefile:workerFilename},bundle:true,write:false,platform:'node',format:'cjs',define:{'import.meta.url':JSON.stringify(workerUrl.href)},external:['harfbuzzjs']});
const module={exports:{}};new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({addEventListener(){},postMessage(){}},createRequire(workerUrl),module,module.exports,workerFilename,dirname(workerFilename));
const api=module.exports;await api.initializeComplexTextShaper(()=>import(new URL('../../../../node_modules/harfbuzzjs/dist/index.mjs',import.meta.url).href));
const pdfium=await api.init({wasmBinary:await readFile(new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm',import.meta.url))});pdfium.PDFiumExt_Init();
const source=await PDFDocument.create(),page=source.addPage([612,792]),seed='LEGACY LARGE small';
page.drawText(seed,{x:72,y:640,size:18,font:await source.embedFont(StandardFonts.Helvetica)});
const session=api.openEngineSession(pdfium,{payload:{bytes:new Uint8Array(await source.save({useObjectStreams:false})),requestedSessionId:'legacy-autofit-fixture',warmFidelityBaseline:false}});
try{
  const fontBytes=new Uint8Array(await readFile(new URL('../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf',import.meta.url)));
  const hash=createHash('sha256').update(fontBytes).digest('hex');const put=await api.putSessionResource(pdfium,session,{hash,kind:'font',format:'ttf',bytes:fontBytes});
  const target=api.inspectSessionPage(pdfium,session,{pageIndex:0}).objects.find(object=>object.typeName==='text'&&!object.nested);if(!target)throw new Error('Seed Text missing.');
  const text='LEGACY LARGE\nsmall legacy';const resource={resourceId:hash,kind:'embedded',...put.face};
  const large={resourceId:hash,family:put.face.family,weight:put.face.weight,style:put.face.style,fontSize:18,color:'#2048b0ff'};
  const small={...large,fontSize:9,color:'#c42b38ff'};
  const richTextDocument={version:1,...createRichTextDocument({text,fontResources:[resource],defaultCharacterStyle:large,runs:[{start:0,end:12,style:large},{start:12,end:text.length,style:small}]})};
  await api.applySessionTransaction(pdfium,session,{transactionId:'legacy-shrink',revision:0,payload:{commands:[{commandId:'legacy-shrink',type:'text-block.replace',targetId:target.stableId,payload:{pageIndex:0,sourceText:target.text,text,richTextDocument,textFrame:true,complexText:true,fontResourceHashes:[hash],fontFamilies:[put.face.family],block:{width:240,height,fontSize:18,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'shrink'}}}]}});
  if(session.revision!==1)throw new Error('Legacy shrink fixture did not commit.');
  const bytes=api.saveDocument(pdfium,session.documentHandle);await writeFile(resolve(output),bytes);
  process.stdout.write(`${JSON.stringify({text,fontHash:hash,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})}\n`);
}finally{api.closeEngineSession(pdfium,session);api.fidelityBaselineYieldChannel?.port1.close();api.fidelityBaselineYieldChannel?.port2.close();}
