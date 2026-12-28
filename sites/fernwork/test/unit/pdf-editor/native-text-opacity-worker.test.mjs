import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const url=new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js',import.meta.url),filename=fileURLToPath(url),source=await readFile(url,'utf8');
  const bundle=await build({stdin:{contents:`${source}\nexport {init,saveDocument,readPageObjectColor,setGraphicsObjectOpacity,fidelityBaselineYieldChannel};`,resolveDir:dirname(filename),sourcefile:filename},bundle:true,write:false,platform:'node',format:'cjs',define:{'import.meta.url':JSON.stringify(url.href)},external:['harfbuzzjs']});
  const module={exports:{}};new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)({addEventListener(){},postMessage(){}},createRequire(url),module,module.exports,filename,dirname(filename));
  t.after(()=>{module.exports.fidelityBaselineYieldChannel?.port1.close();module.exports.fidelityBaselineYieldChannel?.port2.close();});
  return module.exports;
}

test('shipped PDFium persists a native text alpha change in the same document',async t=>{
  const api=await runtime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  const fixture=await PDFDocument.create(),pageNode=fixture.addPage([240,120]),font=await fixture.embedFont(StandardFonts.Helvetica);
  const gs=fixture.context.register(fixture.context.obj({Type:'ExtGState',ca:.4,CA:.4}));
  pageNode.node.set(PDFName.of('Resources'),fixture.context.obj({Font:{F1:font.ref},ExtGState:{GS0:gs}}));
  pageNode.node.addContentStream(fixture.context.register(fixture.context.flateStream('/GS0 gs BT /F1 24 Tf 1 0 0 1 20 55 Tm (ALPHA TEXT) Tj ET')));
  const bytes=new Uint8Array(await fixture.save({useObjectStreams:false}));
  const ptr=pdfium.pdfium.wasmExports.malloc(bytes.length);pdfium.pdfium.HEAPU8.set(bytes,ptr);
  const documentHandle=pdfium.FPDF_LoadMemDocument(ptr,bytes.length,'');
  try{
    const page=pdfium.FPDF_LoadPage(documentHandle,0),object=pdfium.FPDFPage_GetObject(page,0);
    api.setGraphicsObjectOpacity(pdfium,object,.7);
    assert.ok(pdfium.FPDFPage_GenerateContent(page));
    pdfium.FPDF_ClosePage(page);
    const saved=api.saveDocument(pdfium,documentHandle),savedPtr=pdfium.pdfium.wasmExports.malloc(saved.length);
    pdfium.pdfium.HEAPU8.set(saved,savedPtr);
    const reopened=pdfium.FPDF_LoadMemDocument(savedPtr,saved.length,'');
    try{
      const reopenedPage=pdfium.FPDF_LoadPage(reopened,0);
      try {
        const color=api.readPageObjectColor(pdfium,pdfium.FPDFPage_GetObject(reopenedPage,0),pdfium.FPDFPageObj_GetFillColor.bind(pdfium));
        assert.equal(color.a, Math.round(.7 * 255), `native alpha did not persist: ${JSON.stringify(color)}`);
      } finally {
        pdfium.FPDF_ClosePage(reopenedPage);
      }
    }finally{pdfium.FPDF_CloseDocument(reopened);pdfium.pdfium.wasmExports.free(savedPtr);}
  }finally{pdfium.FPDF_CloseDocument(documentHandle);pdfium.pdfium.wasmExports.free(ptr);pdfium.FPDF_DestroyLibrary?.();}
});
