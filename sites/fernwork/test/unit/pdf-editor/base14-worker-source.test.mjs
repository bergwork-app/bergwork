import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  let source = await readFile(workerUrl, 'utf8');
  const bundled = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, prepareBase14TextSourceCapability, projectBase14TextSourceEvidence, verifiedBase14TextSourceEvidence, verifiedCanonicalBase14TextObjectEvidence, verifyOwnedBase14RichFrameFonts, textFrameModeVerificationPolicy, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundled.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

test('versioned frame modes cannot fall back to unverified legacy carrier metadata', async t => {
  const api = await runtime(t);
  assert.equal(api.textFrameModeVerificationPolicy(''), 'legacy-carrier');
  assert.equal(api.textFrameModeVerificationPolicy('complex'), 'native-verifier');
  assert.equal(api.textFrameModeVerificationPolicy('base14-rich'), 'native-verifier');
  assert.equal(api.textFrameModeVerificationPolicy('fabricated-future-mode'), 'reject');
  assert.equal(api.textFrameModeVerificationPolicy('standard'), 'reject');
});

const paragraph = { alignment:'start', lineHeight:1.2, spaceBefore:0, spaceAfter:0,
  indentStart:0, indentEnd:0, firstLineIndent:0, list:null };
const regular = { resourceId:'base14:Times-Roman', kind:'base14', family:'Times', weight:'400', style:'normal' };
function richMetadata(id='2'.repeat(32)) {
  const character = { resourceId:regular.resourceId, family:regular.family, fontSize:18,
    weight:'400', style:'normal', color:'#000000ff' };
  return { version:1, frameResourceId:id, glyphMatrix:{a:1,b:0,c:0,d:1},
    fontResources:[{ ...regular, baseFont:'Times-Roman', encoding:'WinAnsiEncoding' }],
    richTextDocument:{ version:1, text:'AB', fontResources:[regular], defaultCharacterStyle:character,
      defaultParagraphStyle:paragraph, runs:[{start:0,end:2,style:character}],
      paragraphs:[{start:0,end:2,style:paragraph}] },
    block:{ width:100, height:30, contentHeight:30, fontSize:18, lineHeight:1.2,
      align:'left', verticalAlign:'top', overflow:'visible' } };
}

async function ownedFormFixture({ tampered=false }={}) {
  const id='2'.repeat(32), document=await PDFDocument.create(), page=document.addPage([300,200]);
  const font=await document.embedFont(StandardFonts.TimesRoman);
  const form=document.context.flateStream(`/FWTextFrameBounds <</FrameResourceId (${id})>> BDC EMC`,{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,100,30],Resources:{Font:{F0:font.ref}},
  });
  const formRef=document.context.register(form);
  page.node.set(PDFName.of('Resources'),document.context.obj({XObject:{Owned:formRef}}));
  page.node.set(PDFName.of('Contents'),document.context.register(document.context.flateStream(
    `/FWTextFrameV1BoundsAlpha0 <</FrameResourceId (${id})>> BDC /Owned Do EMC`,
  )));
  let bytes=new Uint8Array(await document.save({useObjectStreams:false}));
  if (tampered) {
    const loaded=await PDFDocument.load(bytes), owned=loaded.getPage(0).node.Resources().lookup(PDFName.of('XObject')).lookup(PDFName.of('Owned'));
    owned.dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('Font')).lookup(PDFName.of('F0'))
      .set(PDFName.of('Widths'),loaded.context.obj([600]));
    bytes=new Uint8Array(await loaded.save({useObjectStreams:false}));
  }
  return bytes;
}

async function fixture({ content = 'BT /F0 18 Tf 1 0 0 1 40 120 Tm (ABCD) Tj ET', customWidths = false } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([300, 200]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(content)));
  let bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  if (customWidths) {
    const modified = await PDFDocument.load(bytes);
    const dictionary = modified.getPage(0).node.Resources().lookup(PDFName.of('Font'))
      .lookup(PDFName.of('F0'));
    dictionary.set(PDFName.of('FirstChar'), modified.context.obj(65));
    dictionary.set(PDFName.of('LastChar'), modified.context.obj(68));
    dictionary.set(PDFName.of('Widths'), modified.context.obj([600, 600, 600, 600]));
    bytes = new Uint8Array(await modified.save({ useObjectStreams: false }));
  }
  return bytes;
}

async function withSession(t, bytes, callback) {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes, requestedSessionId: `base14-${Math.random()}`, warmFidelityBaseline: false,
  } });
  try { return await callback(api, pdfium, session); }
  finally { api.closeEngineSession(pdfium, session); }
}

test('actual PDFium proves one exact canonical Base14 text source from committed bytes and origins', async t => {
  await withSession(t, await fixture(), async (api, pdfium, session) => {
    const evidence = await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 0);
    assert.ok(evidence);
    assert.equal(evidence.kind, 'verified-base14-text-source-v1');
    assert.equal(evidence.baseFont, 'Helvetica');
    assert.equal(evidence.text, 'ABCD');
    assert.equal(evidence.characterOrigins.length, 4);
    assert.match(evidence.sourcePdfSha256, /^[a-f0-9]{64}$/u);
    assert.ok(Object.isFrozen(evidence) && Object.isFrozen(evidence.matrix) &&
      Object.isFrozen(evidence.characterOrigins));
    assert.equal(await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 1), null);
  });
});

test('enabled object-bound proof projects the canonical original Base14 Rich entry contract', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await fixture(), requestedSessionId: 'base14-capability', warmFidelityBaseline: false,
  } });
  try {
    await api.prepareBase14TextSourceCapability(pdfium, session, 0);
    const descriptor = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    assert.equal(descriptor.textFrame, undefined);
    assert.equal(descriptor.richTextCapability, 'verified-base14-rich-v1');
    assert.equal(descriptor.richTextDocument.text, 'ABCD');
    assert.deepEqual(descriptor.richTextFontResources, [{
      resourceId:'base14:Helvetica', kind:'base14', family:'Helvetica', weight:'400', style:'normal',
    }]);
    assert.equal(descriptor.richTextAvailableFontResources.length, 12);
    assert.ok(descriptor.richTextAvailableFontResources.some(resource => resource.resourceId === 'base14:Times-BoldItalic'));
    assert.ok(descriptor.richTextAvailableFontResources.some(resource => resource.resourceId === 'base14:Courier-Oblique'));
  } finally { api.closeEngineSession(pdfium, session); }
});

test('selected object evidence projects a read-only Base14 Rich capability', async t => {
  const api = await runtime(t);
  const descriptor = { typeName:'text', objectIndex:7, text:'ABCD' };
  const evidence = {
    kind:'verified-canonical-base14-text-object-v1', objectIndex:7, pageIndex:0,
    sourcePdfSha256:'a'.repeat(64), baseFont:'Helvetica', encoding:'WinAnsiEncoding',
    renderMode:0, text:'ABCD', fontSize:18, fillColor:{ r:0, g:0, b:0, a:255 }, matrix:{ a:1, b:0, c:0, d:1, e:40, f:120 },
  };
  // A size that is in the matrix is not the one of the document ("1 Tf"): the line stays a line.
  const scaled = { typeName:'text', objectIndex:7, text:'ABCD' };
  assert.equal(api.projectBase14TextSourceEvidence(scaled, { ...evidence, matrix:{ a:22, b:0, c:0, d:22, e:40, f:120 } }), false);
  assert.equal(scaled.richTextDocument, undefined);
  assert.equal(api.projectBase14TextSourceEvidence(descriptor, evidence), true);
  assert.equal(descriptor.richTextCapability, 'verified-base14-rich-v1');
  assert.equal(descriptor.richTextDocument.text, 'ABCD');
  assert.equal(descriptor.richTextDocument.defaultCharacterStyle.resourceId, 'base14:Helvetica');
  assert.equal(descriptor.richTextAvailableFontResources.length, 12);
});

test('Base14 proof rejects custom width dictionaries and residual TJ positioning', async t => {
  await withSession(t, await fixture({ customWidths: true }), async (api, pdfium, session) => {
    assert.equal(await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 0), null);
  });
  await withSession(t, await fixture({
    content: 'BT /F0 18 Tf 1 0 0 1 40 120 Tm [(A) 120 (BCD)] TJ ET',
  }), async (api, pdfium, session) => {
    assert.equal(await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 0), null);
  });
  for (const operator of ['1 Tc', '2 Tw', '90 Tz', '1 Tr']) {
    await withSession(t, await fixture({
      content: `BT /F0 18 Tf ${operator} 1 0 0 1 40 120 Tm (ABCD) Tj ET`,
    }), async (api, pdfium, session) => {
      assert.equal(await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 0), null,
        `${operator} is not eligible for the zero-residual Base14 seed.`);
    });
  }
});

test('object-bound Base14 proof accepts one canonical target among sibling text objects', async t => {
  const content = [
    'BT /F0 18 Tf 1 0 0 1 40 120 Tm (ABCD) Tj ET',
    'BT /F0 12 Tf 1 0 0 1 40 80 Tm (WXYZ) Tj ET',
  ].join('\n');
  await withSession(t, await fixture({ content }), async (api, pdfium, session) => {
    assert.equal(await api.verifiedBase14TextSourceEvidence(pdfium, session, 0, 0), null);
    const evidence = await api.verifiedCanonicalBase14TextObjectEvidence(pdfium, session, 0, 0);
    assert.ok(evidence);
    assert.equal(evidence.kind, 'verified-canonical-base14-text-object-v1');
    assert.equal(evidence.baseFont, 'Helvetica');
    assert.equal(evidence.text, 'ABCD');
    assert.equal(evidence.characterOrigins.length, 4);
    const sibling = await api.verifiedCanonicalBase14TextObjectEvidence(pdfium, session, 0, 1);
    assert.equal(sibling.text, 'WXYZ');
  });
  await withSession(t, await fixture({ content, customWidths: true }), async (api, pdfium, session) => {
    assert.equal(await api.verifiedCanonicalBase14TextObjectEvidence(pdfium, session, 0, 0), null);
  });
  await withSession(t, await fixture({ content: content.replace('(ABCD) Tj', '[(A) 120 (BCD)] TJ') }),
    async (api, pdfium, session) => {
      assert.equal(await api.verifiedCanonicalBase14TextObjectEvidence(pdfium, session, 0, 0), null);
    });
});

test('cold verification binds canonical Base14 dictionaries to the exact owner XObject', async t => {
  await withSession(t,await ownedFormFixture(),async(api,_pdfium,session)=>{
    const verified=await api.verifyOwnedBase14RichFrameFonts(session,0,richMetadata());
    assert.ok(verified); assert.equal(verified.fontResources[0].baseFont,'Times-Roman');
  });
  await withSession(t,await ownedFormFixture({tampered:true}),async(api,_pdfium,session)=>{
    assert.equal(await api.verifyOwnedBase14RichFrameFonts(session,0,richMetadata()),null);
  });
});
