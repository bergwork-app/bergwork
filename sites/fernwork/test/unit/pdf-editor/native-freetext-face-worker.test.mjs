import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createIdentityHFreeTextFixture } from '../../helpers/create-identity-h-freetext-fixture.mjs';

async function loadRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, inspectSessionPage, extractCommentAnnotations, putSessionResource, executeEngineSessionRequest, isSimpleReconstructibleFreeTextAppearance, exportAnnotationAppearanceFragment, renderFreeTextFragmentProof, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['harfbuzzjs'],
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self','require','module','exports','__filename','__dirname',bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => { instance.exports.fidelityBaselineYieldChannel?.port1.close(); instance.exports.fidelityBaselineYieldChannel?.port2.close(); });
  // Isolated native candidates are verified with their own matching glue and
  // bindings before product import. Normal tests always use the shipped tree.
  if (process.env.FERNWORK_TEST_PDFIUM_RUNTIME) {
    const root=resolve(process.env.FERNWORK_TEST_PDFIUM_RUNTIME);
    const glue=join(root,'pdfium.cjs');
    const entry=`import createPdfium from ${JSON.stringify(glue)}; import {functions} from ${JSON.stringify(join(root,'functions.ts'))}; export async function init(overrides){const pdfium=await createPdfium(overrides);const module={pdfium};for(const [name,[args,ret]] of Object.entries(functions)){const call=pdfium.cwrap(name,ret,args);module[name]=ret==="boolean"?(...values)=>!!call(...values):call;}return module;}`;
    const candidateBundle=await build({stdin:{contents:entry,resolveDir:root,sourcefile:'candidate-entry.mjs'},bundle:true,write:false,platform:'node',format:'cjs'});
    const candidate={exports:{}};
    new Function('require','module','exports','__filename','__dirname',candidateBundle.outputFiles[0].text)(createRequire(glue),candidate,candidate.exports,glue,root);
    const candidateWasm=await readFile(join(root,'pdfium.wasm'));
    return {...instance.exports,init:options=>candidate.exports.init({...options,wasmBinary:candidateWasm})};
  }
  return instance.exports;
}

const command = (id, revision, fontFamily) => ({ transactionId:id, revision, payload:{commands:[{
  commandId:id, type:'annotation.set', targetId:'signature', payload:{pageIndex:0,annotationIndex:0,
    subtypeName:'freetext',bounds:{left:80,bottom:120,right:340,top:180},fontFamily,fontSize:34,
    fontColor:'#111111',backgroundColor:'transparent',borderColor:'transparent',borderWidth:0},
}]}});

function baseFont(bytes) {
  return PDFDocument.load(bytes).then(pdf => {
    const annot = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const stream = annot.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    const fonts = stream.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
    return fonts.lookup(fonts.keys()[0], PDFDict).get(PDFName.of('BaseFont')).toString();
  });
}

async function appearanceDigest(bytes) {
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false});
  const annot=pdf.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict);
  const stream=annot.lookup(PDFName.of('AP'),PDFDict).lookup(PDFName.of('N'),PDFRawStream);
  return createHash('sha256').update(stream.contents).update(stream.dict.toString()).digest('hex');
}

function visibleTextChildren(object) {
  return (object?.form?.sampledChildren || []).filter(child =>
    child.typeName === 'text' && typeof child.text === 'string' && child.text.length > 0);
}

test('created standard text blocks preserve requested native glyph color and alpha live and cold', async t => {
  const api = await loadRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 300]);
  let session = api.openEngineSession(pdfium, {
    payload: {
      bytes: new Uint8Array(await pdf.save()),
      requestedSessionId: 'created-standard-color',
      warmFidelityBaseline: false,
    },
  });
  const inspect = async requestId => {
    const response = await api.executeEngineSessionRequest(pdfium, {
      protocolVersion: 1,
      requestId,
      type: 'inspectPage',
      sessionId: session.id,
      revision: session.revision,
      transactionId: null,
      payload: { pageIndex: 0 },
    });
    assert.equal(response.response.ok, true);
    return response.response.result;
  };
  const insert = (id, revision, text, fillColor, bottom) => api.applySessionTransaction(pdfium, session, {
    transactionId: id,
    revision,
    payload: { commands: [{
      commandId: id,
      type: 'object.insert',
      targetId: id,
      payload: {
        pageIndex: 0,
        kind: 'text',
        text,
        // One line: "BLUE TRANSLUCENT" is about 267 pt wide in Helvetica 26 pt (new frames are laid out with its glyph widths).
        bounds: { left: 40, bottom, right: 340, top: bottom + 40 },
        fontName: 'Helvetica',
        fontSize: 26,
        ...(fillColor ? { fillColor } : {}),
        textBlock: true,
        block: {
          align: 'left', fontSize: 26, height: 40, lineHeight: 1.2,
          overflow: 'visible', verticalAlign: 'top', width: 300,
        },
      },
    }] },
  });
  const assertPaint = (inspection, text, expected) => {
    const frames = inspection.objects.filter(object =>
      object.text === text && object.nativeTypeName === 'form');
    assert.equal(frames.length, 1, `${text} has exactly one matching native text Form`);
    const [frame] = frames;
    const glyphs = visibleTextChildren(frame);
    assert.ok(glyphs.length > 0, `${text} has painted native text children`);
    assert.equal(glyphs.map(glyph => glyph.text).join('').trim(), text,
      `${text} is completely represented by its painted native children`);
    for (const glyph of glyphs) {
      assert.deepEqual(glyph.fillColor, expected);
      assert.equal(glyph.fillOpacity, Math.fround(expected.a / 255),
        'PDFium reports opacity in its native float32 representation');
    }
  };
  try {
    await insert('blue', 0, 'BLUE TRANSLUCENT', [0, 102, 204, 102], 190);
    await insert('default', 1, 'DEFAULT BLACK', null, 120);
    let inspection = await inspect('created-standard-color-live-inspect');
    assertPaint(inspection, 'BLUE TRANSLUCENT', { r: 0, g: 102, b: 204, a: 102 });
    assertPaint(inspection, 'DEFAULT BLACK', { r: 0, g: 0, b: 0, a: 255 });

    const exported = api.saveDocument(pdfium, session.documentHandle);
    assert.ok(exported.byteLength > 0);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: {
        bytes: exported,
        requestedSessionId: 'created-standard-color-cold',
        warmFidelityBaseline: false,
      },
    });
    inspection = await inspect('created-standard-color-cold-inspect');
    assertPaint(inspection, 'BLUE TRANSLUCENT', { r: 0, g: 102, b: 204, a: 102 });
    assertPaint(inspection, 'DEFAULT BLACK', { r: 0, g: 0, b: 0, a: 255 });
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('PDFium-generated standard FreeText changes real faces repeatedly while custom AP remains protected', async t => {
  const api = await loadRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const pdf = await PDFDocument.create(); pdf.addPage([420,300]);
  let session = api.openEngineSession(pdfium,{payload:{bytes:new Uint8Array(await pdf.save()),requestedSessionId:'faces',warmFidelityBaseline:false}});
  try {
    const inserted = await api.applySessionTransaction(pdfium,session,{transactionId:'insert',revision:0,payload:{commands:[{commandId:'insert',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,subtypeName:'freetext',contents:'TIMES SIGNATURE',bounds:{left:80,bottom:120,right:340,top:180},fontFamily:11,fontSize:34,fontColor:'#111111',backgroundColor:'transparent',borderColor:'transparent',borderWidth:0}}]}});
    assert.equal(inserted.effects[0].appearanceTextOverflow, true,
      'The native AP reports that its wrapped second line extends beyond the narrow frame.');
    await api.applySessionTransaction(pdfium,session,command('bold-italic',1,10));
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)),'/Times-BoldItalic');
    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const annot = pdfium.FPDFPage_GetAnnot(page, 0);
    assert.equal(api.isSimpleReconstructibleFreeTextAppearance(pdfium, annot, session), true,
      'Every wrapped generated text line remains authorized for the next same-session style edit.');
    assert.ok(pdfium.FPDFAnnot_GetObjectCount(annot) >= 2,
      'The regression exercises the multi-line native AP that previously revoked itself.');
    pdfium.FPDFPage_CloseAnnot(annot);
    pdfium.FPDF_ClosePage(page);
    await api.applySessionTransaction(pdfium,session,command('bold',2,9));
    await api.applySessionTransaction(pdfium,session,{transactionId:'bounds-only',revision:3,payload:{commands:[{commandId:'bounds-only',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,annotationIndex:0,subtypeName:'freetext',bounds:{left:80,bottom:70,right:340,top:180}}}]}});
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)), '/Times-Bold',
      'A bounds-only regeneration preserves the verified inherited native face.');
    const roomy = await api.applySessionTransaction(pdfium,session,{transactionId:'roomy',revision:4,payload:{commands:[{commandId:'roomy',type:'annotation.set',targetId:'roomy',payload:{pageIndex:0,subtypeName:'freetext',contents:'FACE',bounds:{left:40,bottom:20,right:360,top:100},fontFamily:4,fontSize:18,fontColor:'#111111',backgroundColor:'transparent',borderColor:'transparent',borderWidth:0}}]}});
    assert.equal(roomy.effects[0].appearanceTextOverflow, false,
      'A generated line wholly inside its frame reports a measured non-overflow.');
    const bytes=api.saveDocument(pdfium,session.documentHandle);
    assert.equal(await baseFont(bytes),'/Times-Bold');
    const extracted = await api.extractCommentAnnotations(pdfium, bytes);
    const byText = new Map(extracted.map(annotation => [annotation.text, annotation]));
    assert.equal(byText.get('TIMES SIGNATURE').appearanceReconstructible, true,
      'The native /BS width now matches the logical frame, allowing exact cold regeneration.');
    assert.equal(byText.get('TIMES SIGNATURE').appearanceTextOverflow, false,
      'The enlarged standard frame has independently measured room for both lines.');
    assert.equal(byText.get('FACE').appearanceReconstructible, true,
      'Cold editability requires an independent exact AP regeneration proof.');
    assert.equal(byText.get('FACE').appearanceTextOverflow, false,
      'An exactly proven cold standard frame retains its measured non-overflow.');
    api.closeEngineSession(pdfium,session);
    session=api.openEngineSession(pdfium,{payload:{bytes,requestedSessionId:'faces-cold',warmFidelityBaseline:false,bindingSeeds:[{stableId:'signature',pageIndex:0,annotationIndex:0,kind:'annotation'}]}});
    await api.applySessionTransaction(pdfium,session,command('cold-italic',0,11));
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)),'/Times-Italic');
  } finally { if(session?.documentHandle) api.closeEngineSession(pdfium,session); pdfium.FPDF_DestroyLibrary(); }

  const customPdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  customPdfium.PDFiumExt_Init();
  const customFixture = await createIdentityHFreeTextFixture();
  const custom=api.openEngineSession(customPdfium,{payload:{bytes:customFixture.bytes,requestedSessionId:'custom',warmFidelityBaseline:false,bindingSeeds:[{stableId:'signature',pageIndex:0,annotationIndex:0,kind:'annotation'}]}});
  try { await assert.rejects(api.applySessionTransaction(customPdfium,custom,command('reject-custom',0,10)),/custom appearance/i); }
  finally { api.closeEngineSession(customPdfium,custom); customPdfium.FPDF_DestroyLibrary(); }
});

test('cold standard FreeText permits an equivalent font alias but rejects unused resources', async t => {
  const api = await loadRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const pdf = await PDFDocument.create(); pdf.addPage([420, 300]);
  const session = api.openEngineSession(pdfium, { payload: { bytes: await pdf.save(),
    requestedSessionId: 'font-alias-source', warmFidelityBaseline: false } });
  try {
    await api.applySessionTransaction(pdfium, session, { transactionId: 'insert-alias', revision: 0,
      payload: { commands: [{ commandId: 'insert-alias', type: 'annotation.set', targetId: 'alias',
        payload: { pageIndex: 0, subtypeName: 'freetext', contents: 'ALIAS FRAME',
          bounds: { left: 40, bottom: 40, right: 300, top: 110 }, fontFamily: 4, fontSize: 12,
          fontColor: '#112233', backgroundColor: '#ffffff', borderColor: '#ff0000', borderWidth: 1 } }] } });
    const edited = await PDFDocument.load(api.saveDocument(pdfium, session.documentHandle), { updateMetadata: false });
    const annotation = edited.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const appearances = annotation.lookup(PDFName.of('AP'), PDFDict);
    const stream = appearances.lookup(PDFName.of('N'), PDFRawStream);
    const fonts = stream.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
    assert.equal(fonts.keys().length, 1);
    const originalName = fonts.keys()[0], fontRef = fonts.get(originalName);
    const aliasName = PDFName.of('FXF_Helvetica');
    const originalProgram = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    assert.ok(originalProgram.includes(`${originalName} `));
    const program = originalProgram.split(`${originalName} `).join(`${aliasName} `);
    fonts.delete(originalName); fonts.set(aliasName, fontRef);
    const replacement = edited.context.stream(program);
    for (const [key, value] of stream.dict.entries()) {
      if (!['/Length', '/Filter', '/DecodeParms'].includes(String(key))) replacement.dict.set(key, value);
    }
    appearances.set(PDFName.of('N'), edited.context.register(replacement));
    const aliasBytes = await edited.save({ useObjectStreams: false });
    const projected = (await api.extractCommentAnnotations(pdfium, aliasBytes)).find(item => item.text === 'ALIAS FRAME');
    assert.equal(projected?.appearanceReconstructible, true, 'A font resource alias does not change the exact standard appearance.');
    assert.equal(projected.fontSize, 12);
    fonts.set(PDFName.of('UnusedExtraFont'), fontRef);
    const extraBytes = await edited.save({ useObjectStreams: false });
    const rejected = (await api.extractCommentAnnotations(pdfium, extraBytes)).find(item => item.text === 'ALIAS FRAME');
    assert.equal(rejected?.appearanceReconstructible, false, 'Unused resource content cannot be silently erased by regeneration.');
  } finally { api.closeEngineSession(pdfium, session); pdfium.FPDF_DestroyLibrary(); }
});

test('explicit named Base14 conversion replaces custom FreeText once and snapshot undo restores its exact AP',async t=>{
  const api=await loadRuntime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();const fixture=await createIdentityHFreeTextFixture();
  const session=api.openEngineSession(pdfium,{payload:{bytes:fixture.bytes,requestedSessionId:'explicit-custom-replacement',
    warmFidelityBaseline:false,bindingSeeds:[{stableId:'signature',pageIndex:0,annotationIndex:0,kind:'annotation'}]}});
  try{
    const original=api.saveDocument(pdfium,session.documentHandle),originalDigest=await appearanceDigest(original);
    const snapshotHash=createHash('sha256').update(original).digest('hex');
    await api.putSessionResource(pdfium,session,{hash:snapshotHash,kind:'pdf-snapshot',bytes:original,bindings:[]});
    const converted=await api.applySessionTransaction(pdfium,session,{transactionId:'explicit-replace',revision:0,payload:{commands:[{
      commandId:'explicit-replace',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,annotationIndex:0,
        subtypeName:'freetext',replaceCustomAppearance:true,replacementFontName:'Times-Roman',contents:'EXPLICIT REPLACEMENT',
        bounds:{left:80,bottom:120,right:340,top:200},fontFamily:8,fontSize:20,fontColor:'#112233',
        backgroundColor:'#ffffff',borderColor:'#ff0000',borderWidth:1,opacity:0.4}}]}});
    assert.equal(converted.effects[0].appearanceReconstructible,true);
    assert.equal(converted.effects[0].replacementFontName,'Times-Roman');
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)),'/Times-Roman');
    const page=pdfium.FPDF_LoadPage(session.documentHandle,0),annot=pdfium.FPDFPage_GetAnnot(page,0);
    assert.equal(api.isSimpleReconstructibleFreeTextAppearance(pdfium,annot,session),true);
    const bitmap=api.renderFreeTextFragmentProof(pdfium,api.exportAnnotationAppearanceFragment(pdfium,annot));
    let white=0,red=0,ink=0;
    for(let offset=0;offset<bitmap.bytes.length;offset+=4){
      const [b,g,r,a]=bitmap.bytes.subarray(offset,offset+4);
      if(a>=95 && a<=110){
        if(r>245 && g>245 && b>245)white++;
        if(r>245 && g<10 && b<10)red++;
      }
      // Native /ca=0.4 paints the glyph over a 0.4-alpha white background:
      // output alpha=.64 and straight RGB approximately (106,117,128).
      if(a>=155 && a<=170 && r>=95 && r<=115 && g>=105 && g<=128 && b>=115 && b<=140)ink++;
    }
    assert.ok(white>1000,`Expected a visibly white background, got ${white} pixels.`);
    assert.ok(red>100,`Expected an independently red border, got ${red} pixels.`);
    assert.ok(ink>100,`Expected independently dark glyphs, got ${ink} pixels.`);
    pdfium.FPDFPage_CloseAnnot(annot);pdfium.FPDF_ClosePage(page);
    const convertedBytes=api.saveDocument(pdfium,session.documentHandle);
    const convertedPdf=await PDFDocument.load(convertedBytes,{updateMetadata:false});
    const convertedAnnot=convertedPdf.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict);
    assert.deepEqual(convertedAnnot.lookup(PDFName.of('C'),PDFArray).asArray().map(value=>Math.round(value.asNumber()*255)),[255,255,255]);
    assert.deepEqual(convertedAnnot.lookup(PDFName.of('IC'),PDFArray).asArray().map(value=>Math.round(value.asNumber()*255)),[255,0,0]);
    assert.equal(Math.round(convertedAnnot.lookup(PDFName.of('CA')).asNumber()*255),102);
    const coldProjection=(await api.extractCommentAnnotations(pdfium,convertedBytes)).find(item=>item.text==='EXPLICIT REPLACEMENT');
    assert.equal(coldProjection.appearanceReconstructible,true);
    assert.equal(coldProjection.backgroundColor,'#ffffff');
    assert.equal(coldProjection.borderColor,'#ff0000');
    assert.equal(coldProjection.opacity,0.4);
    const cold=api.openEngineSession(pdfium,{payload:{bytes:convertedBytes,requestedSessionId:'cold-explicit-custom-replacement',
      warmFidelityBaseline:false,bindingSeeds:[{stableId:'signature',pageIndex:0,annotationIndex:0,kind:'annotation'}]}});
    try {
      const coldEdit=await api.applySessionTransaction(pdfium,cold,{transactionId:'cold-standard-edit',revision:0,payload:{commands:[{
        commandId:'cold-standard-edit',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,annotationIndex:0,
          subtypeName:'freetext',bounds:{left:80,bottom:120,right:340,top:200},fontFamily:9,fontSize:20,
          fontColor:'#112233',backgroundColor:'#ffffff',borderColor:'#ff0000',borderWidth:1}}]}});
      assert.equal(coldEdit.effects[0].appearanceUpdate.appearanceGenerated,true);
      const coldBytes=api.saveDocument(pdfium,cold.documentHandle);
      assert.equal(await baseFont(coldBytes),'/Times-Bold');
      const coldPdf=await PDFDocument.load(coldBytes,{updateMetadata:false});
      assert.equal(Math.round(coldPdf.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict)
        .lookup(PDFName.of('CA')).asNumber()*255),102,'A face-only edit preserves inherited opacity despite opaque color setters.');
    } finally { api.closeEngineSession(pdfium,cold); }
    // Reuse the already positively cached AP with contradictory metadata.
    // Neither its unchanged stream nor client-supplied ownership may bypass
    // independent regeneration from the actual Contents.
    convertedAnnot.set(PDFName.of('Contents'),PDFHexString.fromText('DIFFERENT CONTENT WITH THE SAME AP'));
    const mismatchBytes=new Uint8Array(await convertedPdf.save());
    assert.equal(await appearanceDigest(mismatchBytes),await appearanceDigest(convertedBytes));
    const mismatch=api.openEngineSession(pdfium,{payload:{bytes:mismatchBytes,requestedSessionId:'same-ap-mismatched-contents',
      warmFidelityBaseline:false,bindingSeeds:[{stableId:'signature',pageIndex:0,annotationIndex:0,kind:'annotation'}]}});
    try { await assert.rejects(api.applySessionTransaction(pdfium,mismatch,command('mismatched-cache',0,9)),/custom appearance/i); }
    finally { api.closeEngineSession(pdfium,mismatch); }
    await api.applySessionTransaction(pdfium,session,{transactionId:'restore-original-ap',revision:1,
      payload:{resourceHashes:[snapshotHash],commands:[{commandId:'restore-original-ap',type:'document.restore-snapshot',
        targetId:'document',payload:{resourceHash:snapshotHash}}]}});
    assert.equal(await appearanceDigest(api.saveDocument(pdfium,session.documentHandle)),originalDigest,
      'snapshot inverse must restore the original custom AP stream and resources exactly');
  }finally{api.closeEngineSession(pdfium,session);pdfium.FPDF_DestroyLibrary();}
});

test('a failed FreeText appearance generation is taken back before revision or transaction publication', async t => {
  const api = await loadRuntime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const pdf = await PDFDocument.create(); pdf.addPage([420, 300]);
  const session = api.openEngineSession(pdfium, {
    payload: {
      bytes: new Uint8Array(await pdf.save()),
      requestedSessionId: 'freetext-appearance-failure',
      warmFidelityBaseline: false,
    },
  });
  const originalGenerateAppearance = pdfium.EPDFAnnot_GenerateAppearance;
  let generationAttempts = 0;
  pdfium.EPDFAnnot_GenerateAppearance = () => {
    generationAttempts += 1;
    return false;
  };
  const insert = {
    transactionId: 'failed-signature', revision: 0, payload: { commands: [{
      commandId: 'failed-signature', type: 'annotation.set', targetId: 'signature', payload: {
        pageIndex: 0, subtypeName: 'freetext', contents: 'SIGNATURE',
        bounds: { left: 80, bottom: 120, right: 340, top: 180 },
        fontFamily: 4, fontSize: 34, fontColor: '#111111',
        backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0,
      },
    }] },
  };
  try {
    await assert.rejects(
      api.applySessionTransaction(pdfium, session, insert),
      error => error.code === 'transaction-rejected' && error.details?.takenBack === true &&
        error.details?.originalCode === 'pdfium-failure' &&
        /regenerate.*FreeText.*appearance/i.test(error.details?.originalMessage || ''),
    );
    assert.equal(generationAttempts, 1);
    assert.equal(session.revision, 0);
    assert.equal(session.transactions.size, 0);
    assert.equal(session.annotationBindings.has('signature'), false);
    assert.equal(session.tainted, false);
    pdfium.EPDFAnnot_GenerateAppearance = originalGenerateAppearance;
    const result = await api.applySessionTransaction(pdfium, session, { ...insert, transactionId: 'signature-again' });
    assert.equal(result.committedRevision, 1, 'the session goes on');
    assert.equal(session.annotationBindings.has('signature'), true);
  } finally {
    pdfium.EPDFAnnot_GenerateAppearance = originalGenerateAppearance;
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('selection can prove the 27th cold standard FreeText without changing the PDF or revision', async t => {
  const api=await loadRuntime(t),pdfium=await api.init({wasmBinary:await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm',import.meta.url))});
  pdfium.PDFiumExt_Init();
  const pdf=await PDFDocument.create();pdf.addPage([420,300]);
  let session=api.openEngineSession(pdfium,{payload:{bytes:new Uint8Array(await pdf.save()),requestedSessionId:'many-standard',warmFidelityBaseline:false}});
  try {
    await api.applySessionTransaction(pdfium,session,{transactionId:'many-insert',revision:0,payload:{commands:Array.from({length:27},(_,index)=>({
      commandId:`many-${index}`,type:'annotation.set',targetId:`many-${index}`,payload:{pageIndex:0,subtypeName:'freetext',
        contents:`STANDARD NUMBER ${index}`,bounds:{left:20,bottom:20,right:320,top:80},fontFamily:9,fontSize:18,
        fontColor:'#112233',backgroundColor:'#ffffff',borderColor:'#ff0000',borderWidth:1,opacity:0.4},
    }))}});
    const bytes=api.saveDocument(pdfium,session.documentHandle);
    api.closeEngineSession(pdfium,session);
    session=api.openEngineSession(pdfium,{payload:{bytes,requestedSessionId:'many-standard-cold',warmFidelityBaseline:false,
      bindingSeeds:Array.from({length:27},(_,index)=>({stableId:`many-${index}`,pageIndex:0,locator:{annotationIndex:index},kind:'annotation'}))}});
    const annotations=await api.extractCommentAnnotations(pdfium,bytes);
    const target=annotations.find(item=>item.text==='STANDARD NUMBER 26');
    assert.equal(target.appearanceReconstructible,false,'The startup probe budget deliberately does not cover this target.');
    const before=createHash('sha256').update(api.saveDocument(pdfium,session.documentHandle)).digest('hex');
    const request={protocolVersion:1,requestId:'selection-27',type:'probeFreeTextCapability',sessionId:session.id,revision:0,
      transactionId:null,payload:{stableId:'many-26',annotationIndex:26,annotationObjectNumber:target.objectNumber,
        pageIndex:0,pageEpoch:session.pageEpochs.get(0)||0,revision:0}};
    const response=await api.executeEngineSessionRequest(pdfium,request);
    assert.equal(response.response.ok,true);
    assert.equal(response.response.result.appearanceReconstructible,true);
    assert.equal(response.response.result.fontFamily,9);
    assert.equal(response.response.result.opacity,0.4);
    assert.equal(session.revision,0);
    assert.equal(session.transactions.size,0);
    assert.equal(createHash('sha256').update(api.saveDocument(pdfium,session.documentHandle)).digest('hex'),before);
    await assert.rejects(api.executeEngineSessionRequest(pdfium,{...request,requestId:'stale-selection-27',
      payload:{...request.payload,annotationObjectNumber:target.objectNumber+1}}),error=>error.code==='revision-conflict');
  } finally { api.closeEngineSession(pdfium,session);pdfium.FPDF_DestroyLibrary(); }
});

test('created embedded text followed by a Signature keeps both objects and a valid generated appearance', async t => {
  const api = await loadRuntime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  )));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const regularBytes = new Uint8Array(await readFile(new URL(
    '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf', import.meta.url,
  )));
  const regularHash = createHash('sha256').update(regularBytes).digest('hex');
  const pdf = await PDFDocument.create(); pdf.addPage([612, 792]);
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: new Uint8Array(await pdf.save()), requestedSessionId: 'created-then-signature', warmFidelityBaseline: false },
  });
  try {
    await api.putSessionResource(pdfium, session, {
      hash: regularHash, kind: 'font', format: 'ttf', family: 'Liberation Sans', bytes: regularBytes,
    });
    const created = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'created', revision: 0, payload: { resourceHashes: [regularHash], commands: [{
        commandId: 'created', type: 'object.insert', targetId: 'created', payload: {
          pageIndex: 0, kind: 'text', text: 'CREATED FACE TARGET',
          bounds: { left: 165, bottom: 581.8, right: 325, top: 607 },
          fillColor: [17, 17, 17, 255], fontName: 'Helvetica', fontSize: 18,
          fontResourceHashes: [regularHash], textBlock: true,
          block: { align: 'left', fontSize: 18, height: 25.2, lineHeight: 1.2, overflow: 'visible', verticalAlign: 'top', width: 160 },
          semanticSourceId: 'created-source',
        },
      }] },
    });
    assert.equal(created.committedRevision, 1);
    const signature = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'signature', revision: 1, payload: { commands: [{
        commandId: 'signature', type: 'annotation.set', targetId: 'signature', payload: {
          pageIndex: 0, subtypeName: 'freetext', contents: 'SIGNED FACE TARGET',
          bounds: { left: 141.1845703125, bottom: 455.65, right: 498.8154296875, top: 508.35 },
          fontFamily: 11, fontSize: 34, fontColor: '#111111',
          backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0,
          opacity: 1, title: '', semanticSourceId: 'signature-source',
        },
      }] },
    });
    assert.equal(signature.committedRevision, 2);
    assert.equal(signature.effects[0].appearanceUpdate.appearanceGenerated, true);
    assert.equal(signature.effects[0].appearanceUpdate.ownerSet, true);
    const liveInspection = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    assert.ok(liveInspection.objects.some(object => object.text === 'CREATED FACE TARGET'),
      'creating the Signature must not remove the preceding embedded text Form');

    const saved = api.saveDocument(pdfium, session.documentHandle);
    assert.equal(new TextDecoder('latin1').decode(saved).includes('/Helv 0 0 R'), false,
      'the saved AcroForm default resources must not contain a null font reference');
    const parsed = await PDFDocument.load(saved);
    const annotation = parsed.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    assert.ok(appearance instanceof PDFRawStream && appearance.getContentsSize() > 0,
      'the Signature owns a nonempty normal appearance stream');

    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: saved, requestedSessionId: 'created-then-signature-cold', warmFidelityBaseline: false },
    });
    const coldAnnotations = await api.extractCommentAnnotations(pdfium, saved);
    assert.ok(coldAnnotations.some(item => item.text === 'SIGNED FACE TARGET'),
      'the generated Signature remains a readable annotation after cold reopen');
    const coldInspectionResponse = await api.executeEngineSessionRequest(pdfium, {
      protocolVersion: 1,
      requestId: 'created-then-signature-cold-inspect',
      type: 'inspectPage',
      sessionId: session.id,
      revision: 0,
      transactionId: null,
      payload: { pageIndex: 0 },
    });
    assert.equal(coldInspectionResponse.response.ok, true);
    assert.ok(coldInspectionResponse.response.result.objects.some(
      object => object.text === 'CREATED FACE TARGET',
    ), 'the actual cold worker inspection rehydrates the preceding embedded text Form');
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('only an exact worker checkpoint restores generated FreeText ownership after delete undo', async t => {
  const api = await loadRuntime(t);
  const wasmBinary = await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url));
  const pdfium = await api.init({ wasmBinary });
  pdfium.PDFiumExt_Init();
  const pdf = await PDFDocument.create(); pdf.addPage([420,300]);
  let session = api.openEngineSession(pdfium,{payload:{bytes:new Uint8Array(await pdf.save()),requestedSessionId:'owner-history',warmFidelityBaseline:false}});
  let snapshotBytes;
  let snapshotHash;
  let noteObjectNumber;
  try {
    await api.applySessionTransaction(pdfium,session,{transactionId:'owner-insert',revision:0,payload:{commands:[
      {commandId:'owner-insert',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,subtypeName:'freetext',contents:'FACE',bounds:{left:80,bottom:120,right:340,top:200},fontFamily:8,fontSize:28,fontColor:'#111111',backgroundColor:'transparent',borderColor:'transparent',borderWidth:0}},
      {commandId:'owner-note',type:'annotation.set',targetId:'note',payload:{pageIndex:0,subtypeName:'text',contents:'note',bounds:{left:20,bottom:20,right:40,top:40}}},
    ]}});
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const noteHandle = pdfium.FPDFPage_GetAnnot(pageHandle, 1);
    noteObjectNumber = Number(pdfium.EPDFAnnot_GetObjectNumber(noteHandle));
    pdfium.FPDFPage_CloseAnnot(noteHandle);
    pdfium.FPDF_ClosePage(pageHandle);
    assert.ok(Number.isSafeInteger(noteObjectNumber) && noteObjectNumber > 0);
    const checkpointRequest = { protocolVersion:1, requestId:'owner-checkpoint', type:'checkpoint',
      sessionId:session.id, revision:1, transactionId:null, payload:{} };
    const checkpoint = await api.executeEngineSessionRequest(pdfium, checkpointRequest);
    snapshotBytes = checkpoint.response.result.bytes;
    snapshotHash = createHash('sha256').update(snapshotBytes).digest('hex');
    const resourcePayload = { hash:snapshotHash, kind:'pdf-snapshot', bytes:snapshotBytes, bindings:[] };
    await api.executeEngineSessionRequest(pdfium, { ...checkpointRequest, requestId:'owner-put',
      type:'putResource', payload:resourcePayload });
    await api.executeEngineSessionRequest(pdfium, { ...checkpointRequest, requestId:'owner-release',
      type:'releaseResource', payload:{ hash:snapshotHash } });
    await api.executeEngineSessionRequest(pdfium, { ...checkpointRequest, requestId:'owner-rehydrate',
      type:'putResource', payload:resourcePayload });
    await api.applySessionTransaction(pdfium,session,{transactionId:'owner-delete',revision:1,payload:{commands:[{commandId:'owner-delete',type:'annotation.set',targetId:'signature',payload:{pageIndex:0,annotationIndex:0,deleted:true}}]}});
    await api.applySessionTransaction(pdfium,session,{transactionId:'owner-undo',revision:2,payload:{resourceHashes:[snapshotHash],commands:[{commandId:'owner-undo',type:'document.restore-snapshot',targetId:'document',payload:{resourceHash:snapshotHash}}]}});
    await api.applySessionTransaction(pdfium,session,command('owner-bold',3,9));
    await api.applySessionTransaction(pdfium,session,command('owner-bold-italic',4,10));
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)), '/Times-BoldItalic');
    const trustedResource = session.resources.get(snapshotHash);
    session.resources.set(snapshotHash, Object.freeze({
      ...trustedResource,
      trustedFreeTextObjectNumbers: Object.freeze([noteObjectNumber]),
    }));
    const originalCloseDocument = pdfium.FPDF_CloseDocument;
    let rejectedDocumentCloses = 0;
    pdfium.FPDF_CloseDocument = handle => {
      rejectedDocumentCloses += 1;
      return originalCloseDocument(handle);
    };
    await assert.rejects(api.applySessionTransaction(pdfium,session,{transactionId:'wrong-subtype',revision:5,payload:{resourceHashes:[snapshotHash],commands:[{commandId:'wrong-subtype',type:'document.restore-snapshot',targetId:'document',payload:{resourceHash:snapshotHash}}]}}),
      /wrong annotation subtype/i);
    assert.equal(rejectedDocumentCloses, 1, 'The rejected replacement document is closed exactly once.');
    assert.equal(await baseFont(api.saveDocument(pdfium,session.documentHandle)), '/Times-BoldItalic',
      'A rejected provenance restore leaves the live document unchanged.');
  } finally {
    api.closeEngineSession(pdfium,session);
    pdfium.FPDF_DestroyLibrary();
  }

  const coldPdfium = await api.init({ wasmBinary });
  coldPdfium.PDFiumExt_Init();
  // Keep the provenance-negative fixture genuinely unreconstructible: a
  // matching standard AP is now allowed only through independent proof.
  const mismatchedPdf = await PDFDocument.load(snapshotBytes,{updateMetadata:false});
  mismatchedPdf.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict)
    .set(PDFName.of('Contents'),PDFHexString.fromText('NOT THE TEXT SHOWN BY THIS AP'));
  snapshotBytes = new Uint8Array(await mismatchedPdf.save());
  snapshotHash = createHash('sha256').update(snapshotBytes).digest('hex');
  session = api.openEngineSession(coldPdfium,{payload:{bytes:snapshotBytes,requestedSessionId:'owner-cold',warmFidelityBaseline:false}});
  try {
    await api.putSessionResource(coldPdfium, session, {
      hash:snapshotHash, kind:'pdf-snapshot', bytes:snapshotBytes, bindings:[],
      trustedFreeTextObjectNumbers:[1],
    });
    await api.applySessionTransaction(coldPdfium,session,{transactionId:'cold-restore',revision:0,payload:{resourceHashes:[snapshotHash],commands:[{commandId:'cold-restore',type:'document.restore-snapshot',targetId:'document',payload:{resourceHash:snapshotHash}}]}});
    await assert.rejects(api.applySessionTransaction(coldPdfium,session,command('cold-forged-owner',1,9)),/custom appearance/i,
      'Client-provided provenance cannot authorize a cold snapshot whose Contents contradict its AP.');
  } finally {
    api.closeEngineSession(coldPdfium,session);
    coldPdfium.FPDF_DestroyLibrary();
  }
});
