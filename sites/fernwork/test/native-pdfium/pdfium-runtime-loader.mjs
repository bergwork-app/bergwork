import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function firstFile(root, names) { for (const name of names) { const file=join(root,name); try { await access(file); return file; } catch {} } throw new Error(`Candidate runtime file missing under ${root}: ${names.join(' or ')}`); }

export async function loadCandidateRuntime(runtimePath) {
  const root=resolve(runtimePath);
  // The pinned upstream npm baseline is distributed as one bundled CommonJS
  // entry plus its matching WASM, rather than loose generated glue/functions.
  // Load that exact entry; never pair its WASM with candidate glue.
  const bundledEntry = join(root, 'index.cjs');
  try {
    await access(bundledEntry);
    const bundled = createRequireFor(bundledEntry)(bundledEntry);
    if (typeof bundled?.init !== 'function') {
      throw new Error(`Bundled PDFium runtime has no init contract: ${bundledEntry}`);
    }
    return bundled;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const glue=await firstFile(root,['pdfium.cjs','pdfium.js','vendor/pdfium.cjs','vendor/pdfium.js','src/vendor/pdfium.cjs','src/vendor/pdfium.js']);
  const map=await firstFile(root,['functions.ts','vendor/functions.ts','src/vendor/functions.ts']);
  const entry=`import createPdfium from ${JSON.stringify(glue)}; import {functions} from ${JSON.stringify(map)}; export async function init(overrides={}){const pdfium=await createPdfium(overrides);const module={pdfium};for(const [name,[args,ret]] of Object.entries(functions)){const call=pdfium.cwrap(name,ret,args);module[name]=ret==='boolean'?(...values)=>!!call(...values):call;}return module;} export {functions};`;
  const bundle=await build({stdin:{contents:entry,resolveDir:root,sourcefile:'candidate-runtime-entry.mjs'},bundle:true,write:false,platform:'node',format:'cjs'});
  const instance={exports:{}};
  new Function('require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)(createRequireFor(glue),instance,instance.exports,glue,dirname(glue));
  return instance.exports;
}

function createRequireFor(filename) { return createRequire(pathToFileURL(filename)); }

export function wasmAbi(bytes) {
  const module=new WebAssembly.Module(bytes);
  return {imports:WebAssembly.Module.imports(module).map(({module,name,kind})=>({module,name,kind})).sort(order),exports:WebAssembly.Module.exports(module).map(({name,kind})=>({name,kind})).sort(order)};
}
const order=(a,b)=>`${a.module||''}:${a.name}:${a.kind}`.localeCompare(`${b.module||''}:${b.name}:${b.kind}`);

// The runtime links without ASSERTIONS. These helpers only serve that mode's
// glue checks; no caller uses them, and the glue is always built with its WASM.
const ASSERTION_ONLY_EXPORTS=new Set(['emscripten_stack_get_base','emscripten_stack_get_end','emscripten_stack_get_free','emscripten_stack_init','fflush','strerror']);
const ASSERTION_ONLY_IMPORTS=new Set(['env\0__assert_fail']);

export function compareWasmAbi(shippedBytes,candidateBytes) {
  const shipped=wasmAbi(shippedBytes),candidate=wasmAbi(candidateBytes);
  const candidateExports=new Map(candidate.exports.map(item=>[item.name,item.kind]));
  const missingOrChanged=shipped.exports.filter(item=>candidateExports.get(item.name)!==item.kind&&!(ASSERTION_ONLY_EXPORTS.has(item.name)&&!candidateExports.has(item.name)));
  const shippedExports=new Set(shipped.exports.map(item=>item.name));
  const added=candidate.exports.filter(item=>!shippedExports.has(item.name));
  const shippedImports=new Map(shipped.imports.map(item=>[`${item.module}\0${item.name}`,item.kind]));
  const candidateImports=new Map(candidate.imports.map(item=>[`${item.module}\0${item.name}`,item.kind]));
  const importChanges=[...shippedImports].filter(([key,kind])=>candidateImports.get(key)!==kind&&!(ASSERTION_ONLY_IMPORTS.has(key)&&!candidateImports.has(key))).map(([key,kind])=>({key,shippedKind:kind,candidateKind:candidateImports.get(key)||null}));
  const candidateOnlyImports=[...candidateImports].filter(([key])=>!shippedImports.has(key)).map(([key,kind])=>({key,kind}));
  const matchingGlueAbiCompatible=missingOrChanged.length===0&&importChanges.length===0;
  return {compatible:matchingGlueAbiCompatible&&candidateOnlyImports.length===0,matchingGlueAbiCompatible,shippedGlueDropInCompatible:matchingGlueAbiCompatible&&candidateOnlyImports.length===0,missingOrChanged,importChanges,candidateOnlyImports,added,addedExtensions:added.filter(item=>/(PDFiumExt_|Ext_)/u.test(item.name)),shipped,candidate,signatureNote:'WebAssembly JS descriptors expose names and kinds, not function signatures. Matching functions.ts plus successful init and representative calls provide behavioral signature evidence, not a complete static signature proof.'};
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
  const shippedPath=resolve(process.argv[2]||'../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm'); const candidatePath=resolve(process.argv[3]||'../../packages/pdf-editor/pdfium/runtime/pdfium.wasm');
  const report=compareWasmAbi(await readFile(shippedPath),await readFile(candidatePath));
  // Deliberately incompatible valid empty module must be rejected by the oracle.
  const negative=compareWasmAbi(await readFile(shippedPath),Uint8Array.from([0,97,115,109,1,0,0,0]));
  assert.equal(negative.compatible,false); assert.ok(negative.missingOrChanged.length>0);
  const importNegative=compareWasmAbi(Uint8Array.from([0,97,115,109,1,0,0,0]),Uint8Array.from([0,97,115,109,1,0,0,0,1,4,1,96,0,0,2,7,1,1,120,1,121,0,0]));
  assert.equal(importNegative.shippedGlueDropInCompatible,false); assert.equal(importNegative.candidateOnlyImports.length,1);
  console.log(JSON.stringify({shippedPath,candidatePath,...report,deliberateNegative:{compatible:negative.compatible,missingCount:negative.missingOrChanged.length},candidateOnlyImportNegative:{dropInCompatible:importNegative.shippedGlueDropInCompatible,candidateOnlyImports:importNegative.candidateOnlyImports}},null,2));
  if(!report.compatible)process.exitCode=1;
}
