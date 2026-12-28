import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { deriveTrueTypeCmap } from '../../../../../packages/pdf-editor/src/pdf-editor/text/derived-truetype-cmap.js';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function cmaplessTrueType(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = [];
  for (let index = 0; index < view.getUint16(4, false); index += 1) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.slice(record, record + 4));
    if (tag === 'cmap') continue;
    const offset = view.getUint32(record + 8, false), length = view.getUint32(record + 12, false);
    tables.push([tag, bytes.slice(offset, offset + length)]);
  }
  const align4 = value => (value + 3) & ~3;
  const sum = value => {
    let result = 0;
    for (let offset = 0; offset < align4(value.length); offset += 4) result = (result + ((((value[offset] || 0) << 24) |
      ((value[offset + 1] || 0) << 16) | ((value[offset + 2] || 0) << 8) | (value[offset + 3] || 0)) >>> 0)) >>> 0;
    return result;
  };
  const count = tables.length, power = 2 ** Math.floor(Math.log2(count));
  let cursor = align4(12 + count * 16), headOffset = -1;
  const output = new Uint8Array(tables.reduce((length, [, table]) => length + align4(table.length), cursor));
  const target = new DataView(output.buffer);
  target.setUint32(0, 0x00010000, false); target.setUint16(4, count, false);
  target.setUint16(6, power * 16, false); target.setUint16(8, Math.log2(power), false);
  target.setUint16(10, count * 16 - power * 16, false);
  tables.sort(([left], [right]) => left.localeCompare(right)).forEach(([tag, source], index) => {
    const table = new Uint8Array(source);
    if (tag === 'head') { table.fill(0, 8, 12); headOffset = cursor; }
    const record = 12 + index * 16;
    output.set([...tag].map(char => char.charCodeAt(0)), record);
    target.setUint32(record + 4, sum(table), false); target.setUint32(record + 8, cursor, false);
    target.setUint32(record + 12, table.length, false); output.set(table, cursor); cursor += align4(table.length);
  });
  target.setUint32(headOffset + 8, (0xb1b0afba - sum(output)) >>> 0, false);
  return output;
}

async function runtime(t) {
  serveBundledFontsToWorker(t);
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, initializeComplexTextShaper, openEngineSession, closeEngineSession, inspectSessionPage, readSessionBindingAtLocator, exactFaceHashesForTextFrame, pageObjectDescriptor, putSessionResource, applySessionTransaction, saveDocument, checkpointBindingRecords, prepareComplexFrameValidation, rehydrateComplexTextFontResources, verifyRehydratedComplexTextFrame, fidelityBaselineYieldChannel, loadedRichFallbackResources, richDocumentForFallbackShaping, richDocumentWithExactFallbacks, richShapingResources, shapeComplexFramePayload };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return instance.exports;
}

async function fixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([400, 300]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('repeat repeat source', { x: 50, y: 220, size: 16, font });
  document.addPage([400, 300]);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function limits() {
  return { maxDocumentBytes: 64 * 1024 * 1024, maxResourceBytes: 8 * 1024 * 1024,
    maxSessionResourceBytes: 32 * 1024 * 1024, maxResources: 64, maxObjectsPerPage: 10000 };
}

function renderPageRgba(pdfium, documentHandle, pageIndex, scale = 2) {
  const page = pdfium.FPDF_LoadPage(documentHandle, pageIndex);
  assert.ok(page);
  const width = Math.ceil(pdfium.FPDF_GetPageWidthF(page) * scale);
  const height = Math.ceil(pdfium.FPDF_GetPageHeightF(page) * scale);
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 1);
  assert.ok(bitmap);
  try {
    pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const stride = Number(pdfium.FPDFBitmap_GetStride(bitmap));
    const pointer = Number(pdfium.FPDFBitmap_GetBuffer(bitmap));
    return { width, height, stride, pixels: Uint8Array.from(
      pdfium.pdfium.HEAPU8.subarray(pointer, pointer + stride * height)), scale };
  } finally {
    pdfium.FPDFBitmap_Destroy(bitmap);
    pdfium.FPDF_ClosePage(page);
  }
}

function changedPixelsOutsidePdfBounds(a, b, bounds, margin = 1) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  const left = Math.floor(bounds.left * a.scale) - margin;
  const right = Math.ceil(bounds.right * a.scale) + margin;
  const top = Math.floor(a.height - bounds.top * a.scale) - margin;
  const bottom = Math.ceil(a.height - bounds.bottom * a.scale) + margin;
  let changed = 0;
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (x >= left && x < right && y >= top && y < bottom) continue;
      const offset = y * a.stride + x * 4;
      if (a.pixels[offset] !== b.pixels[offset] || a.pixels[offset + 1] !== b.pixels[offset + 1] ||
          a.pixels[offset + 2] !== b.pixels[offset + 2] || a.pixels[offset + 3] !== b.pixels[offset + 3]) changed += 1;
    }
  }
  return changed;
}

test('actual PDFium writes, exports, and strictly rehydrates canonical mixed rich text', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(), requestedSessionId: 'rich-roundtrip', warmFidelityBaseline: false } });
  try {
    const regularBytes = new Uint8Array(await readFile(new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf', import.meta.url)));
    const boldBytes = new Uint8Array(await readFile(new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Bold.ttf', import.meta.url)));
    const regularId = sha256(regularBytes);
    const boldId = sha256(boldBytes);
    assert.deepEqual(api.exactFaceHashesForTextFrame({
      fontResourceHashes: [regularId, boldId], usedFontResourceHashes: [regularId, boldId],
    }), [], 'Legacy multi-resource frames expose no guessed one-face rich seed.');
    const regularPut = await api.putSessionResource(pdfium, session, { hash: regularId, kind: 'font', format: 'ttf', bytes: regularBytes });
    const boldPut = await api.putSessionResource(pdfium, session, { hash: boldId, kind: 'font', format: 'ttf', bytes: boldBytes });
    assert.deepEqual((({ family, weight, style }) => ({ family, weight, style }))(regularPut.face),
      { family: 'Noto Sans', weight: '400', style: 'normal' });
    assert.deepEqual((({ family, weight, style }) => ({ family, weight, style }))(boldPut.face),
      { family: 'Noto Sans', weight: '700', style: 'normal' });
    const text = 'repeat repeat\nrepeat repeat';
    const richTextDocument = { version: 1, ...createRichTextDocument({ text,
      fontResources: [
        { resourceId: regularId, kind: 'embedded', ...regularPut.face },
        { resourceId: boldId, kind: 'embedded', ...boldPut.face },
      ],
      defaultCharacterStyle: { resourceId: regularId, family: 'Noto Sans', weight: '400', style: 'normal', fontSize: 11, color: '#224466ff' },
      runs: [
        { start: 0, end: 7, style: {} },
        { start: 7, end: 13, style: { resourceId: boldId, family: 'Noto Sans', weight: '700', fontSize: 19, color: '#cc2200ff' } },
        { start: 13, end: text.length, style: { fontSize: 13, color: '#008844ff' } },
      ],
    }) };
    const initial = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const source = initial.objects.find(object => object.typeName === 'text' && !object.nested);
    assert.ok(source?.stableId);
    const command = { commandId: 'rich-write', type: 'text-block.replace', targetId: source.stableId,
      payload: { pageIndex: 0, text, richTextDocument, textFrame: true, complexText: true,
        fontResourceHashes: [regularId, boldId], fontFamilies: ['Noto Sans', 'Noto Sans'],
        block: { width: 92, height: 90, overflow: 'visible', align: 'left', verticalAlign: 'top', fontSize: 19 } } };
    const unsupportedParagraph = { ...richTextDocument,
      paragraphs: richTextDocument.paragraphs.map((paragraph, index) => index
        ? paragraph : { ...paragraph, style: { ...paragraph.style, alignment: 'center' } }) };
    await assert.rejects(api.applySessionTransaction(pdfium, session, {
      transactionId: 'unsupported-paragraph', revision: session.revision,
      payload: { commands: [{ ...command, commandId: 'unsupported-paragraph',
        payload: { ...command.payload, richTextDocument: unsupportedParagraph } }] },
    }), /Rich-text command metadata/);
    assert.equal(session.revision, 0);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rich-write-tx', revision: session.revision,
      payload: { commands: [command] } });
    const liveBinding = session.bindings.get(source.stableId);
    const committedDescriptor = api.readSessionBindingAtLocator(pdfium, session, liveBinding).descriptor;
    assert.deepEqual(committedDescriptor?.richTextFontResources, richTextDocument.fontResources,
      'Immediate post-commit binding-locator projection exposes exact byte-derived faces.');
    const exported = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: exported, requestedSessionId: 'rich-reopen', warmFidelityBaseline: false } });
    assert.equal(session.resources.size, 0, 'Fresh verification owns no caller-reseeded font programs.');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    assert.deepEqual([...session.resources.keys()].sort(), [regularId, boldId].sort(),
      'Fresh verification rehydrates the exact font programs solely from the exported Form.');
    const reopened = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const frame = reopened.objects.find(object => object.textFrame === true && !object.nested);
    assert.ok(frame, `fresh strict inspection recognizes the written rich text frame: ${JSON.stringify({
      objects: reopened.objects.map(object => ({ typeName: object.typeName, nativeTypeName: object.nativeTypeName,
        textFrame: object.textFrame, stableId: object.stableId, complexTextCandidate: Boolean(object.complexTextCandidate) })),
      approvals: [...session.approvedComplexFrames.entries()],
      failure: session.lastComplexFrameValidationFailure,
    })}`);
    assert.deepEqual(frame.markNames.filter(name => name.startsWith('FWTextFrameOwner_')),
      [`FWTextFrameOwner_${frame.frameResourceId}`], 'New frames carry one exact native owner mark.');
    assert.deepEqual(frame.richTextDocument, richTextDocument);
    assert.deepEqual(frame.richTextFontResources, richTextDocument.fontResources);
    assert.equal(frame.text, text);
    await assert.rejects(api.applySessionTransaction(pdfium, session, {
      transactionId: 'plain-flatten-reject', revision: session.revision,
      payload: { commands: [{ commandId: 'plain-flatten-reject', type: 'text-block.replace',
        targetId: frame.stableId, payload: { pageIndex: 0, text: `${text}!`, textFrame: true,
          block: { ...frame.block } } }] },
    }), /complete canonical rich-text document/);
    assert.equal(session.revision, 0);

    const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const textPage = pdfium.FPDFText_LoadPage(page);
    const form = pdfium.FPDFPage_GetObject(page, frame.objectIndex);
    const descriptor = api.pageObjectDescriptor(pdfium, form, frame.objectIndex,
      { pageIndex: 0, pageEpoch: 0, textPageHandle: textPage });
    const hashes = await api.rehydrateComplexTextFontResources(
      pdfium, session, form, descriptor.complexTextCandidate,
    );
    assert.equal((await api.verifyRehydratedComplexTextFrame(
      pdfium, session, form, descriptor.complexTextCandidate, hashes,
    )).accepted, true);
    const tamperedRich = structuredClone(descriptor.complexTextCandidate);
    tamperedRich.richTextDocument.runs[0].style.color = '#ffffffff';
    assert.equal((await api.verifyRehydratedComplexTextFrame(
      pdfium, session, form, tamperedRich, hashes,
    )).accepted, false, 'Changing persisted style metadata cannot approve unchanged native glyphs.');
    const firstResource = session.resources.get(hashes[0]);
    session.resources.set(hashes[0], Object.freeze({ ...firstResource,
      face: Object.freeze({ ...firstResource.face, weight: '900' }) }));
    assert.equal((await api.verifyRehydratedComplexTextFrame(
      pdfium, session, form, descriptor.complexTextCandidate, hashes,
    )).accepted, false, 'A mismatched byte-derived resource face fails closed.');
    session.resources.set(hashes[0], firstResource);
    pdfium.FPDFText_ClosePage(textPage);
    pdfium.FPDF_ClosePage(page);

    const secondText = 'repeat BOLD\nrepeat second';
    const secondRichTextDocument = { version: 1, ...createRichTextDocument({
      text: secondText,
      fontResources: richTextDocument.fontResources,
      defaultCharacterStyle: richTextDocument.defaultCharacterStyle,
      runs: [
        { start: 0, end: 7, style: {} },
        { start: 7, end: 11, style: { resourceId: boldId, family: 'Noto Sans', weight: '700',
          fontSize: 19, color: '#cc2200ff' } },
        { start: 11, end: secondText.length, style: { fontSize: 13, color: '#008844ff' } },
      ],
    }) };
    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'rich-second-tx', revision: session.revision,
      payload: { commands: [{ ...command, commandId: 'rich-second', targetId: frame.stableId,
        payload: { ...command.payload, text: secondText, richTextDocument: secondRichTextDocument } }] },
    });
    const liveSecondFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.equal(liveSecondFrame.frameResourceId, frame.frameResourceId,
      'Replacing the exact validated frame logical frame preserves its native/PDF.js owner identity.');
    const secondExport = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: secondExport, requestedSessionId: 'rich-second-reopen', warmFidelityBaseline: false },
    });
    assert.equal(session.resources.size, 0);
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const secondInspection = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const secondFrame = secondInspection.objects.find(object => object.textFrame === true && !object.nested);
    assert.ok(secondFrame, 'A second-generation rich frame passes strict fresh verification.');
    assert.equal(secondFrame.text, secondText);
    assert.deepEqual(secondFrame.richTextDocument, secondRichTextDocument);
    assert.deepEqual(secondFrame.richTextFontResources, secondRichTextDocument.fontResources);

    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(),
      requestedSessionId: 'legacy-family-frame', warmFidelityBaseline: false } });
    const legacyBytes = new Uint8Array(await readFile(new URL(
      '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Bold.ttf', import.meta.url,
    )));
    const legacyId = sha256(legacyBytes);
    const legacyPut = await api.putSessionResource(pdfium, session, { hash: legacyId, kind: 'font', format: 'ttf',
      family: 'LiberationSans-Bold', bytes: legacyBytes });
    assert.equal(legacyPut.face.family, 'Liberation Sans');
    const legacySource = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'legacy-write', revision: 0,
      payload: { commands: [{ commandId: 'legacy-write', type: 'text-block.replace', targetId: legacySource.stableId,
        payload: { pageIndex: 0, text: 'legacy bold frame', textFrame: true, complexText: true,
          colorOverride: true, color: '#1457d9',
          fontResourceHashes: [legacyId], fontFamilies: ['LiberationSans-Bold'],
          block: { width: 120, height: 40, overflow: 'visible', align: 'left', verticalAlign: 'top', fontSize: 16 } } }] } });
    const legacyExport = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: legacyExport,
      requestedSessionId: 'legacy-family-reopen', warmFidelityBaseline: false } });
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const legacyFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(legacyFrame, `Legacy display-family aliases remain verifiable: ${JSON.stringify(
      session.lastComplexFrameValidationFailure)}`);
    assert.deepEqual(legacyFrame.fontFamilies, ['LiberationSans-Bold']);
    assert.equal(legacyFrame.uniformTextAppearance, true);
    assert.equal(legacyFrame.fontSize, 16);
    assert.equal(legacyFrame.color, '#1457d9ff');
    assert.deepEqual(legacyFrame.richTextFontResources, [{ resourceId: legacyId, kind: 'embedded',
      family: 'Liberation Sans', weight: '700', style: 'normal' }]);

    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(),
      requestedSessionId: 'legacy-regular-to-rich', warmFidelityBaseline: false } });
    const liberationRegularBytes = new Uint8Array(await readFile(new URL(
      '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf', import.meta.url,
    )));
    const liberationBoldBytes = new Uint8Array(await readFile(new URL(
      '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Bold.ttf', import.meta.url,
    )));
    const liberationRegularId = sha256(liberationRegularBytes);
    const liberationBoldId = sha256(liberationBoldBytes);
    const liberationRegularPut = await api.putSessionResource(pdfium, session, {
      hash: liberationRegularId, kind: 'font', format: 'ttf', family: 'LiberationSans-Regular',
      bytes: liberationRegularBytes,
    });
    const liberationBoldPut = await api.putSessionResource(pdfium, session, {
      hash: liberationBoldId, kind: 'font', format: 'ttf', family: 'LiberationSans-Bold',
      bytes: liberationBoldBytes,
    });
    const conversionSource = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    const conversionText = 'BOLD regular text';
    await api.applySessionTransaction(pdfium, session, { transactionId: 'legacy-regular-write', revision: 0,
      payload: { commands: [{ commandId: 'legacy-regular-write', type: 'text-block.replace',
        targetId: conversionSource.stableId, payload: { pageIndex: 0, text: conversionText,
          textFrame: true, complexText: true, fontResourceHashes: [liberationRegularId],
          fontFamilies: ['LiberationSans-Regular'], block: { width: 180, height: 45,
            overflow: 'visible', align: 'left', verticalAlign: 'top', fontSize: 18 } } }] } });
    const regularFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(regularFrame, 'The legacy Regular frame remains bound before rich conversion.');
    const conversionDocument = { version: 1, ...createRichTextDocument({ text: conversionText,
      fontResources: [
        { resourceId: liberationRegularId, kind: 'embedded', ...liberationRegularPut.face },
        { resourceId: liberationBoldId, kind: 'embedded', ...liberationBoldPut.face },
      ],
      defaultCharacterStyle: { resourceId: liberationRegularId, family: 'Liberation Sans',
        weight: '400', style: 'normal', fontSize: 18, color: '#000000ff' },
      runs: [
        { start: 0, end: 4, style: { resourceId: liberationBoldId, family: 'Liberation Sans',
          weight: '700', style: 'normal', fontSize: 28, color: '#ff0000ff' } },
        { start: 4, end: conversionText.length, style: {} },
      ],
    }) };
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rich-conversion',
      revision: session.revision, payload: { commands: [{ commandId: 'rich-conversion',
        type: 'text-block.replace', targetId: regularFrame.stableId, payload: { pageIndex: 0,
          text: conversionText, richTextDocument: conversionDocument, textFrame: true, complexText: true,
          fontResourceHashes: [liberationRegularId, liberationBoldId],
          fontFamilies: ['Liberation Sans', 'Liberation Sans'], block: { ...regularFrame.block,
            width: 180, height: 55, fontSize: 28 } } }] } });
    assert.deepEqual(
      [session.resources.get(liberationRegularId).family, session.resources.get(liberationBoldId).family],
      ['LiberationSans-Regular', 'LiberationSans-Bold'],
      'The live session deliberately retains legacy display-family aliases.',
    );
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const liveConvertedFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(liveConvertedFrame,
      `Same-session verification accepts canonical rich faces over legacy aliases: ${JSON.stringify(
        session.lastComplexFrameValidationFailure)}`);
    assert.deepEqual(liveConvertedFrame.richTextDocument, conversionDocument);
    const conversionExport = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: conversionExport,
      requestedSessionId: 'legacy-regular-to-rich-reopen', warmFidelityBaseline: false } });
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const convertedFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(convertedFrame, `Legacy Regular to mixed Rich conversion verifies after reopening: ${JSON.stringify(
      session.lastComplexFrameValidationFailure)}`);
    assert.deepEqual(convertedFrame.richTextDocument, conversionDocument);
    assert.deepEqual(convertedFrame.usedFontResourceHashes,
      [liberationRegularId, liberationBoldId], 'Used font metadata follows canonical resource order, not first glyph order.');

    const liberationItalicBytes = new Uint8Array(await readFile(new URL(
      '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Italic.ttf', import.meta.url)));
    const liberationBoldItalicBytes = new Uint8Array(await readFile(new URL(
      '../../../tools/vendor/pdf-runtime/standard_fonts/LiberationSans-BoldItalic.ttf', import.meta.url)));
    const liberationItalicId = sha256(liberationItalicBytes);
    const liberationBoldItalicId = sha256(liberationBoldItalicBytes);
    const liberationItalicPut = await api.putSessionResource(pdfium, session, {
      hash: liberationItalicId, kind: 'font', format: 'ttf', family: 'LiberationSans-Italic', bytes: liberationItalicBytes });
    const liberationBoldItalicPut = await api.putSessionResource(pdfium, session, {
      hash: liberationBoldItalicId, kind: 'font', format: 'ttf', family: 'LiberationSans-BoldItalic', bytes: liberationBoldItalicBytes });
    const fourFaces = [conversionDocument.fontResources[0], conversionDocument.fontResources[1],
      { resourceId: liberationItalicId, kind: 'embedded', ...liberationItalicPut.face },
      { resourceId: liberationBoldItalicId, kind: 'embedded', ...liberationBoldItalicPut.face }];
    const onlyBoldDocument = { version: 1, ...createRichTextDocument({ text: conversionText,
      fontResources: fourFaces,
      defaultCharacterStyle: { resourceId: liberationBoldId, family: 'Liberation Sans',
        weight: '700', style: 'normal', fontSize: 20, color: '#223344ff' },
      runs: [{ start: 0, end: conversionText.length, style: {} }],
    }) };
    await api.applySessionTransaction(pdfium, session, { transactionId: 'four-faces-only-bold', revision: session.revision,
      payload: { commands: [{ commandId: 'four-faces-only-bold', type: 'text-block.replace',
        targetId: convertedFrame.stableId, payload: { pageIndex: 0, text: conversionText,
          richTextDocument: onlyBoldDocument, textFrame: true, complexText: true,
          fontResourceHashes: fourFaces.map(face => face.resourceId), fontFamilies: fourFaces.map(face => face.family),
          block: { ...convertedFrame.block, fontSize: 20 } } }] } });
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const liveFourFaceFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(liveFourFaceFrame,
      `Same-session four-face/Bold frame passes a cold strict approval: ${JSON.stringify(
        session.lastComplexFrameValidationFailure)}`);
    assert.deepEqual(liveFourFaceFrame.richTextFontResources, fourFaces);
    assert.deepEqual(liveFourFaceFrame.richTextDocument, onlyBoldDocument);
    assert.deepEqual([...session.resources.keys()].sort(), fourFaces.map(face => face.resourceId).sort());
    const fourFaceExport = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: { bytes: fourFaceExport,
      requestedSessionId: 'four-faces-only-bold-reopen', warmFidelityBaseline: false } });
    assert.equal(session.resources.size, 0);
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const fourFaceFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(fourFaceFrame, `All four catalog resources survive with only Bold glyphs: ${JSON.stringify(
      session.lastComplexFrameValidationFailure)}`);
    assert.deepEqual(fourFaceFrame.richTextFontResources, fourFaces);
    assert.deepEqual([...session.resources.keys()].sort(), fourFaces.map(face => face.resourceId).sort());
    const catalogPage = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const catalogForm = pdfium.FPDFPage_GetObject(catalogPage, fourFaceFrame.objectIndex);
    const catalogDescriptor = api.pageObjectDescriptor(pdfium, catalogForm, fourFaceFrame.objectIndex,
      { pageIndex: 0, pageEpoch: 0 });
    assert.ok(catalogDescriptor.complexTextCandidate.retainedFontResources.length > 0,
      'The worker-internal candidate retains the verified resource catalog.');
    assert.equal(Object.prototype.propertyIsEnumerable.call(
      catalogDescriptor.complexTextCandidate, 'retainedFontResources'), false);
    assert.equal(JSON.stringify(catalogDescriptor).includes('FontResource_'), false);
    assert.equal(structuredClone(catalogDescriptor).complexTextCandidate.retainedFontResources, undefined,
      'Public inspection/effect structured clones never expose the retained font bytes.');
    const tamperedCatalog = structuredClone(catalogDescriptor.complexTextCandidate);
    Object.defineProperty(tamperedCatalog, 'retainedFontResources', {
      value: structuredClone(catalogDescriptor.complexTextCandidate.retainedFontResources), enumerable: false,
    });
    tamperedCatalog.retainedFontResources[0].data = `${tamperedCatalog.retainedFontResources[0].data.slice(0, -1)}A`;
    await assert.rejects(api.rehydrateComplexTextFontResources(
      pdfium, session, catalogForm, tamperedCatalog,
    ), /failed verification|catalog is invalid/);
    pdfium.FPDF_ClosePage(catalogPage);

    const laterItalicDocument = { version: 1, ...createRichTextDocument({ text: conversionText,
      fontResources: fourFaces,
      defaultCharacterStyle: { resourceId: liberationItalicId, family: 'Liberation Sans',
        weight: '400', style: 'italic', fontSize: 20, color: '#223344ff' },
      runs: [{ start: 0, end: conversionText.length, style: {} }],
    }) };
    await api.applySessionTransaction(pdfium, session, { transactionId: 'later-italic', revision: session.revision,
      payload: { commands: [{ commandId: 'later-italic', type: 'text-block.replace', targetId: fourFaceFrame.stableId,
        payload: { pageIndex: 0, text: conversionText, richTextDocument: laterItalicDocument,
          textFrame: true, complexText: true, fontResourceHashes: fourFaces.map(face => face.resourceId),
          fontFamilies: fourFaces.map(face => face.family), block: { ...fourFaceFrame.block, fontSize: 20 } } }] } });
    const lineMetricText = 'A\nB';
    const lineMetricDocument = secondSize => ({ version: 1, ...createRichTextDocument({ text: lineMetricText,
      fontResources: fourFaces, defaultCharacterStyle: { ...laterItalicDocument.defaultCharacterStyle,
        fontSize: 18 },
      runs: [{ start: 0, end: 2, style: {} }, { start: 2, end: 3, style: { fontSize: secondSize } }],
    }) });
    const lineMatrices = () => {
      const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
      const current = inspected.objects.find(object => object.textFrame === true && !object.nested);
      const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
      try {
        const objectHandle = pdfium.FPDFPage_GetObject(pageHandle, current.objectIndex);
        const descriptor = api.pageObjectDescriptor(pdfium, objectHandle, current.objectIndex,
          { pageIndex: 0, pageEpoch: 0 });
        const parent = descriptor.pageMatrix;
        return descriptor.form.sampledChildren.filter(child => child.typeName === 'text').map(child => ({
          a: parent.a * child.matrix.a + parent.c * child.matrix.b,
          b: parent.b * child.matrix.a + parent.d * child.matrix.b,
          c: parent.a * child.matrix.c + parent.c * child.matrix.d,
          d: parent.b * child.matrix.c + parent.d * child.matrix.d,
          e: parent.a * child.matrix.e + parent.c * child.matrix.f + parent.e,
          f: parent.b * child.matrix.e + parent.d * child.matrix.f + parent.f,
        }));
      } finally {
        pdfium.FPDF_ClosePage(pageHandle);
      }
    };
    const uniformLineDocument = lineMetricDocument(18);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'uniform-line-metrics', revision: session.revision,
      payload: { commands: [{ commandId: 'uniform-line-metrics', type: 'text-block.replace',
        targetId: fourFaceFrame.stableId, payload: { pageIndex: 0, text: lineMetricText,
          richTextDocument: uniformLineDocument, textFrame: true, complexText: true,
          fontResourceHashes: fourFaces.map(face => face.resourceId), fontFamilies: fourFaces.map(face => face.family),
          block: { ...fourFaceFrame.block, width: 180, height: 90, fontSize: 18, lineHeight: 1.2,
            align: 'left', verticalAlign: 'top', overflow: 'visible' } } }] } });
    const uniformMatrices = lineMatrices();
    const mixedLineDocument = lineMetricDocument(28);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'mixed-line-metrics', revision: session.revision,
      payload: { commands: [{ commandId: 'mixed-line-metrics', type: 'text-block.replace',
        targetId: fourFaceFrame.stableId, payload: { pageIndex: 0, text: lineMetricText,
          richTextDocument: mixedLineDocument, textFrame: true, complexText: true,
          fontResourceHashes: fourFaces.map(face => face.resourceId), fontFamilies: fourFaces.map(face => face.family),
          block: { ...fourFaceFrame.block, width: 180, height: 90, fontSize: 28, lineHeight: 1.2,
            align: 'left', verticalAlign: 'top', overflow: 'visible' } } }] } });
    const mixedMatrices = lineMatrices();
    assert.deepEqual(mixedMatrices[0], uniformMatrices[0],
      'Increasing only a later line does not move or scale the first native glyph line.');
    assert.ok(Math.abs(Math.abs(mixedMatrices[1].f - mixedMatrices[0].f) - 31.6) < 1e-3,
      'The second native baseline uses the first 18pt line advance and its own 28pt ascent.');
    const clippedText = 'visible first\nclipped second';
    const clippedDocument = { version: 1, ...createRichTextDocument({ text: clippedText,
      fontResources: fourFaces, defaultCharacterStyle: laterItalicDocument.defaultCharacterStyle,
      runs: [{ start: 0, end: clippedText.length, style: {} }],
    }) };
    const clipPageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const clipPageHeight = Number(pdfium.FPDF_GetPageHeightF(clipPageHandle));
    pdfium.FPDF_ClosePage(clipPageHandle);
    const preClipSourceFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rich-before-clip', revision: session.revision,
      payload: { commands: [{ commandId: 'rich-before-clip', type: 'text-block.replace', targetId: fourFaceFrame.stableId,
        payload: { pageIndex: 0, text: clippedText, richTextDocument: clippedDocument,
          textFrame: true, complexText: true, fontResourceHashes: fourFaces.map(face => face.resourceId),
          fontFamilies: fourFaces.map(face => face.family),
          targetSourceX: preClipSourceFrame.pageBounds.left,
          targetSourceY: clipPageHeight - preClipSourceFrame.pageBounds.top,
          targetSourceW: 180, targetSourceH: 60,
          block: { ...fourFaceFrame.block,
            width: 180, height: 60, fontSize: 20, lineHeight: 1.2, overflow: 'visible' } } }] } });
    const beforeClipMatrices = lineMatrices();
    const beforeClipFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rich-clip', revision: session.revision,
      payload: { commands: [{ commandId: 'rich-clip', type: 'text-block.replace', targetId: fourFaceFrame.stableId,
        payload: { pageIndex: 0, text: clippedText, richTextDocument: clippedDocument,
          textFrame: true, complexText: true, fontResourceHashes: fourFaces.map(face => face.resourceId),
          fontFamilies: fourFaces.map(face => face.family),
          targetSourceX: beforeClipFrame.pageBounds.left,
          targetSourceY: clipPageHeight - beforeClipFrame.pageBounds.top,
          targetSourceW: 180, targetSourceH: 22,
          block: { ...fourFaceFrame.block,
            width: 180, height: 22, fontSize: 20, lineHeight: 1.2, overflow: 'clip' } } }] } });
    const afterClipMatrices = lineMatrices();
    assert.equal(afterClipMatrices.length, beforeClipMatrices.length);
    for (const [index, matrix] of afterClipMatrices.entries()) {
      for (const field of ['a', 'b', 'c', 'd', 'e', 'f']) {
        assert.ok(Math.abs(matrix[field] - beforeClipMatrices[index][field]) < 1e-4,
          `Choosing Clip preserves glyph ${index} world-matrix ${field} within PDF Float32 precision.`);
      }
    }
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const clippedInspection = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const clippedFrame = clippedInspection.objects
      .find(object => object.textFrame === true && !object.nested);
    assert.ok(clippedFrame, `A clipped rich frame passes its exact owned-envelope verifier: ${JSON.stringify(
      { failure: session.lastComplexFrameValidationFailure, objects: clippedInspection.objects.map(object => ({
        typeName: object.typeName, clipPathCount: object.clipPathCount, validation: object.textFrameValidation,
      })) })}`);
    assert.equal(clippedFrame.clipPathCount, 0,
      'The owned Form BBox is the clipping envelope; no mutable outer clip path is accepted.');
    assert.ok(Math.abs((clippedFrame.pageBounds.right - clippedFrame.pageBounds.left) - 180) < 1e-3);
    assert.ok(Math.abs((clippedFrame.pageBounds.top - clippedFrame.pageBounds.bottom) - 22) < 1e-3,
      'The imported native Form has the exact persisted clipping height.');
    assert.equal(clippedFrame.text, clippedText, 'Clipping preserves the complete semantic rich document.');
    const clippedRaster = renderPageRgba(pdfium, session.documentHandle, 0);
    const coldClip = api.openEngineSession(pdfium, { payload: {
      bytes: api.saveDocument(pdfium, session.documentHandle),
      requestedSessionId: 'cold-clip-frame-anchor', warmFidelityBaseline: false,
    } });
    try {
      await api.prepareComplexFrameValidation(pdfium, coldClip, 0);
      const coldFrame = api.inspectSessionPage(pdfium, coldClip, { pageIndex: 0 }).objects
        .find(object => object.textFrame === true && !object.nested);
      assert.ok(coldFrame, `The exported Clip frame must verify cold: ${JSON.stringify(
        coldClip.lastComplexFrameValidationFailure)}`);
      const coldTop = coldFrame.pageBounds.top;
      const coldPageHandle = pdfium.FPDF_LoadPage(coldClip.documentHandle, 0);
      assert.ok(coldPageHandle, 'The cold Clip page opens for the real top-left resize payload.');
      const coldPageHeight = Number(pdfium.FPDF_GetPageHeightF(coldPageHandle));
      pdfium.FPDF_ClosePage(coldPageHandle);
      await api.applySessionTransaction(pdfium, coldClip, { transactionId: 'cold-clip-expand',
        revision: coldClip.revision, payload: { commands: [{ commandId: 'cold-clip-expand',
          type: 'text-block.replace', targetId: coldFrame.stableId, payload: {
            pageIndex: 0, text: clippedText, richTextDocument: clippedDocument,
            textFrame: true, complexText: true,
            fontResourceHashes: fourFaces.map(face => face.resourceId),
            fontFamilies: fourFaces.map(face => face.family),
            targetSourceX: coldFrame.pageBounds.left,
            targetSourceY: coldPageHeight - coldFrame.pageBounds.top,
            targetSourceW: coldFrame.pageBounds.right - coldFrame.pageBounds.left,
            targetSourceH: 60,
            block: { ...coldFrame.block, height: 60 },
          } }] } });
      coldClip.approvedComplexFrames.clear();
      await api.prepareComplexFrameValidation(pdfium, coldClip, 0);
      const coldExpanded = api.inspectSessionPage(pdfium, coldClip, { pageIndex: 0 }).objects
        .find(object => object.textFrame === true && !object.nested);
      assert.ok(coldExpanded);
      assert.ok(Math.abs(coldExpanded.pageBounds.top - coldTop) < 1e-3,
        'A cold Clip resize preserves the authoritative logical frame top edge exactly.');
      assert.ok(Math.abs((coldExpanded.pageBounds.top - coldExpanded.pageBounds.bottom) - 60) < 1e-3);
    } finally {
      api.closeEngineSession(pdfium, coldClip);
    }
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rich-clip-expand', revision: session.revision,
      payload: { commands: [{ commandId: 'rich-clip-expand', type: 'text-block.replace',
        targetId: clippedFrame.stableId, payload: { pageIndex: 0, text: clippedText,
          richTextDocument: clippedDocument, textFrame: true, complexText: true,
          fontResourceHashes: fourFaces.map(face => face.resourceId),
          fontFamilies: fourFaces.map(face => face.family),
          targetSourceX: clippedFrame.pageBounds.left,
          targetSourceY: clipPageHeight - clippedFrame.pageBounds.top,
          targetSourceW: clippedFrame.pageBounds.right - clippedFrame.pageBounds.left,
          targetSourceH: 60,
          block: { ...clippedFrame.block, height: 60 } } }] } });
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const expandedFrame = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame === true && !object.nested);
    assert.equal(expandedFrame.text, clippedText);
    assert.ok(Math.abs((expandedFrame.pageBounds.top - expandedFrame.pageBounds.bottom) - 60) < 1e-3);
    const expandedRaster = renderPageRgba(pdfium, session.documentHandle, 0);
    assert.ok(changedPixelsOutsidePdfBounds(clippedRaster, expandedRaster, clippedFrame.pageBounds) > 20,
      'Expanding the exact native Form BBox reveals rasterized glyph pixels outside the former clip envelope.');
    // UI Duplicate actually uses a frozen snapshot paste, unlike direct native
    // Duplicate. The new destination has no original upload/kernel resources.
    const frozenBytes = api.saveDocument(pdfium, session.documentHandle);
    const frozenHash = sha256(frozenBytes);
    const destination = api.openEngineSession(pdfium, { payload: { bytes: frozenBytes,
      requestedSessionId: 'rich-snapshot-destination', warmFidelityBaseline: false } });
    try {
      const snapshotBindings = api.checkpointBindingRecords(session);
      await api.putSessionResource(pdfium, destination, { kind: 'pdf-snapshot', hash: frozenHash,
        bytes: frozenBytes, bindings: snapshotBindings });
      const snapshotResource = destination.resources.get(frozenHash);
      const baselineBytes = api.saveDocument(pdfium, destination.documentHandle);
      const baselineBindingIds = [...destination.bindings.keys()];
      destination.resources.set(frozenHash, Object.freeze({ ...snapshotResource,
        bindings: Object.freeze([...snapshotBindings, { ...snapshotBindings.find(
          binding => binding.stableId === fourFaceFrame.stableId) }]) }));
      await assert.rejects(api.applySessionTransaction(pdfium, destination, {
        transactionId: 'rich-snapshot-duplicate-source-id', revision: 0,
        payload: { commands: [{ commandId: 'rich-snapshot-duplicate-source-id', type: 'object.paste',
          targetId: 'ambiguous-rich-snapshot-copy', payload: { pageIndex: 0, resourceHash: frozenHash,
            sourceStableId: fourFaceFrame.stableId, sourceText: clippedText,
            transform: [1, 0, 0, 1, 10, -10] } }] },
      }), /clipboard snapshot or paste destination is invalid/i);
      assert.equal(destination.revision, 0);
      assert.deepEqual([...destination.bindings.keys()], baselineBindingIds);
      assert.deepEqual(api.saveDocument(pdfium, destination.documentHandle), baselineBytes,
        'Ambiguous snapshot source IDs reject before mutating native bytes.');
      destination.resources.set(frozenHash, snapshotResource);
      await api.applySessionTransaction(pdfium, destination, { transactionId: 'rich-snapshot-paste', revision: 0,
        payload: { commands: [{ commandId: 'rich-snapshot-paste', type: 'object.paste', targetId: 'rich-snapshot-copy',
          payload: { pageIndex: 0, resourceHash: frozenHash, sourceStableId: fourFaceFrame.stableId,
            sourceText: clippedText, transform: [1, 0, 0, 1, 10, -10] } }] } });
      await api.prepareComplexFrameValidation(pdfium, destination, 0);
      const pasted = api.inspectSessionPage(pdfium, destination, { pageIndex: 0 }).objects
        .filter(object => object.textFrame === true && !object.nested && object.stableId === 'rich-snapshot-copy');
      assert.equal(pasted.length, 1, 'Snapshot-only rich paste must yield one verified editable frame.');
      assert.equal(pasted[0].text, clippedText);
      assert.notEqual(pasted[0].frameResourceId, fourFaceFrame.frameResourceId);
      assert.deepEqual(pasted[0].richTextDocument, clippedDocument);

      // A logical native-text selection temporarily creates deterministic
      // fragment IDs. An existing binding under any derived name must make the
      // whole transaction fail before the first fragment is imported.
      const fragmentedPdf = await PDFDocument.create();
      const fragmentedPage = fragmentedPdf.addPage([400, 300]);
      const fragmentedFont = await fragmentedPdf.embedFont(StandardFonts.Helvetica);
      const leftText = 'LEFT ';
      fragmentedPage.drawText(leftText, { x: 50, y: 220, size: 16, font: fragmentedFont });
      fragmentedPage.drawText('RIGHT', { x: 50 + fragmentedFont.widthOfTextAtSize(leftText, 16),
        y: 220, size: 16, font: fragmentedFont });
      const fragmentedBytes = new Uint8Array(await fragmentedPdf.save({ useObjectStreams: false }));
      const fragmentedHash = sha256(fragmentedBytes);
      const fragmentedSource = api.openEngineSession(pdfium, { payload: { bytes: fragmentedBytes,
        requestedSessionId: 'fragmented-snapshot-source', warmFidelityBaseline: false } });
      const fragmentedDestination = api.openEngineSession(pdfium, { payload: { bytes: fragmentedBytes,
        requestedSessionId: 'fragmented-snapshot-destination', warmFidelityBaseline: false } });
      try {
        const sourceObjects = api.inspectSessionPage(pdfium, fragmentedSource, { pageIndex: 0 }).objects
          .filter(object => object.typeName === 'text' && !object.nested)
          .sort((left, right) => left.bounds.left - right.bounds.left);
        assert.equal(sourceObjects.length, 2);
        const sourceSeed = api.checkpointBindingRecords(fragmentedSource)
          .find(binding => binding.stableId === sourceObjects[0].stableId);
        const logicalSeed = { ...sourceSeed, logicalTextGroup: {
          text: 'LEFT RIGHT', bounds: {
            left: sourceObjects[0].bounds.left, bottom: sourceObjects[0].bounds.bottom,
            right: sourceObjects[1].bounds.right, top: sourceObjects[0].bounds.top,
          }, members: sourceObjects.map(object => ({ locator: object.locator, fingerprint: object.fingerprint })),
        } };
        await api.putSessionResource(pdfium, fragmentedDestination, { kind: 'pdf-snapshot',
          hash: fragmentedHash, bytes: fragmentedBytes, bindings: [logicalSeed] });
        const collisionId = 'fragmented-copy:fragment:1';
        const existingBinding = fragmentedDestination.bindings.values().next().value;
        fragmentedDestination.bindings.set(collisionId, { ...existingBinding, stableId: collisionId });
        const beforeBytes = api.saveDocument(pdfium, fragmentedDestination.documentHandle);
        const beforeBindings = [...fragmentedDestination.bindings.entries()];
        await assert.rejects(api.applySessionTransaction(pdfium, fragmentedDestination, {
          transactionId: 'fragmented-derived-id-collision', revision: 0,
          payload: { commands: [{ commandId: 'fragmented-derived-id-collision', type: 'object.paste',
            targetId: 'fragmented-copy', payload: { pageIndex: 0, resourceHash: fragmentedHash,
              sourceStableId: logicalSeed.stableId, sourceText: 'LEFT RIGHT',
              transform: [1, 0, 0, 1, 10, -10] } }] },
        }), /overwrite an existing object identity/i);
        assert.equal(fragmentedDestination.revision, 0);
        assert.deepEqual([...fragmentedDestination.bindings.entries()], beforeBindings);
        assert.deepEqual(api.saveDocument(pdfium, fragmentedDestination.documentHandle), beforeBytes);
      } finally {
        api.closeEngineSession(pdfium, fragmentedDestination);
        api.closeEngineSession(pdfium, fragmentedSource);
      }
    } finally { api.closeEngineSession(pdfium, destination); }
    await api.applySessionTransaction(pdfium, session, { transactionId: 'duplicate-rich-same-page',
      revision: session.revision, payload: { commands: [{ commandId: 'duplicate-rich-same-page',
        type: 'object.duplicate', targetId: fourFaceFrame.stableId,
        payload: { pageIndex: 0, newStableId: 'rich-copy-same-page', dx: 15, dy: -20 } }] } });
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const samePageFrames = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .filter(object => object.textFrame === true && !object.nested);
    assert.equal(samePageFrames.length, 2);
    assert.equal(new Set(samePageFrames.map(object => object.frameResourceId)).size, 2,
      'A same-page native duplicate receives a distinct logical owner identity.');
    await api.applySessionTransaction(pdfium, session, { transactionId: 'duplicate-rich-cross-page',
      revision: session.revision, payload: { commands: [{ commandId: 'duplicate-rich-cross-page',
        type: 'object.duplicate', targetId: fourFaceFrame.stableId,
        payload: { pageIndex: 0, destinationPageIndex: 1, newStableId: 'rich-copy-cross-page', dx: 10, dy: -10 } }] } });
    session.approvedComplexFrames.clear();
    await api.prepareComplexFrameValidation(pdfium, session, 1);
    const crossPageFrames = api.inspectSessionPage(pdfium, session, { pageIndex: 1 }).objects
      .filter(object => object.textFrame === true && !object.nested);
    assert.equal(crossPageFrames.length, 1);
    assert.notEqual(crossPageFrames[0].frameResourceId, fourFaceFrame.frameResourceId,
      'A cross-page native duplicate receives a distinct logical owner identity.');
    const ownerPage = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const ownerForm = pdfium.FPDFPage_GetObject(ownerPage, fourFaceFrame.objectIndex);
    const validationMark = pdfium.FPDFPageObj_GetMark(ownerForm, 2);
    assert.ok(validationMark);
    const malformedCatalogs = [
      [{ index: 0, hash: liberationRegularId, byteLength: 1, chunkCount: 9_000_000 }],
      [{ index: -1, hash: liberationRegularId, byteLength: 1, chunkCount: 1 }],
      [{ index: 0, hash: liberationRegularId, byteLength: 12_001, chunkCount: 1 }],
    ];
    for (const malformed of malformedCatalogs) {
      assert.ok(pdfium.FPDFPageObjMark_SetStringParam(session.documentHandle, ownerForm, validationMark,
        'RetainedFontResources', JSON.stringify(malformed)));
      assert.equal(api.pageObjectDescriptor(pdfium, ownerForm, fourFaceFrame.objectIndex,
        { pageIndex: 0, pageEpoch: 0 }).complexTextCandidate, undefined,
      'Malformed retained-resource manifests fail before allocating declared chunks.');
    }
    const validManifest = fourFaceFrame.complexTextCandidate.retainedFontResources.map(
      ({ index, hash, byteLength, chunkCount }) => ({ index, hash, byteLength, chunkCount }));
    assert.ok(pdfium.FPDFPageObjMark_SetStringParam(session.documentHandle, ownerForm, validationMark,
      'RetainedFontResources', JSON.stringify(validManifest)));
    assert.ok(pdfium.FPDFPageObj_AddMark(ownerForm, 'FWTextFrameOwner_00000000000000000000000000000000'));
    const ownerTampered = api.pageObjectDescriptor(pdfium, ownerForm, fourFaceFrame.objectIndex,
      { pageIndex: 0, pageEpoch: session.pageEpochs.get(0) || 0,
        approvedComplexFrames: session.approvedComplexFrames });
    assert.equal(ownerTampered.textFrame, undefined,
      'An additional mismatched owner marker fails closed instead of claiming the logical frame.');
    pdfium.FPDF_ClosePage(ownerPage);
  } finally {
    if (session && !session.closed) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  }
});

test('embedded rich text persists only the exact bundled fallback faces actually painted', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, { payload: { bytes: await fixture(), requestedSessionId: 'rich-fallback', warmFidelityBaseline: false } });
  try {
    const fullPrimaryBytes = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf', import.meta.url)));
    const primaryBytes = deriveTrueTypeCmap(cmaplessTrueType(fullPrimaryBytes), [
      [0x20, 3], [0x41, 36], [0x49, 44], [0x4c, 47], [0x4e, 49], [0x54, 55],
    ]).bytes;
    const fallbackBytes = new Uint8Array(await readFile(new URL('../../../tools/vendor/pdf-tools/fallback-fonts/NotoSansDevanagari-Variable.ttf', import.meta.url)));
    const arbitraryBytes = new Uint8Array(await readFile(new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Bold.ttf', import.meta.url)));
    const primaryId = sha256(primaryBytes), fallbackId = sha256(fallbackBytes), arbitraryId = sha256(arbitraryBytes);
    const primary = await api.putSessionResource(pdfium, session, { hash:primaryId, kind:'font', format:'ttf', bytes:primaryBytes });
    const fallback = await api.putSessionResource(pdfium, session, { hash:fallbackId, kind:'font', format:'ttf', bytes:fallbackBytes });
    await api.putSessionResource(pdfium, session, { hash:arbitraryId, kind:'font', format:'ttf', bytes:arbitraryBytes });
    session.defaultFontResourceHashes = Object.freeze([fallbackId]);
    const source = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.typeName === 'text' && !object.nested);
    const primaryStyle = { resourceId:primaryId, family:primary.face.family, weight:primary.face.weight,
      style:primary.face.style, fontSize:16, color:'#112233ff' };
    const fallbackStyle = { resourceId:fallbackId, family:fallback.face.family, weight:fallback.face.weight,
      style:fallback.face.style, fontSize:16, color:'#112233ff' };
    const makeDocument = text => ({ version:1, ...createRichTextDocument({ text,
      fontResources:[
        { resourceId:primaryId, kind:'embedded', ...primary.face },
        { resourceId:fallbackId, kind:'embedded', ...fallback.face },
      ],
      defaultCharacterStyle:fallbackStyle,
      runs:text ? [{ start:0, end:text.length, style:primaryStyle }] : [],
    }) });
    const verifiedFallbacks = api.loadedRichFallbackResources(session);
    assert.deepEqual(verifiedFallbacks.map(resource => [resource.hash, resource.fallback]), [[fallbackId, true]],
      'Verified default-pool membership elevates an identical cold-retained ordinary font without mutating session storage.');
    assert.equal(session.resources.get(fallbackId).fallback, false);
    const emptyDocument = makeDocument('');
    assert.equal(api.richDocumentForFallbackShaping(emptyDocument, '', verifiedFallbacks), emptyDocument,
      'An empty frame does not persist or shape unused fallback resources.');
    const probeDocument = api.richDocumentForFallbackShaping(makeDocument('LATIN नम'), 'LATIN नम', verifiedFallbacks);
    const probeResources = api.richShapingResources([session.resources.get(primaryId), session.resources.get(fallbackId)], probeDocument);
    const probeShape = api.shapeComplexFramePayload('LATIN नम', probeResources, 16,
      { width:180, height:55, overflow:'visible', align:'left', verticalAlign:'top', fontSize:16 },
      { richTextDocument:probeDocument });
    assert.deepEqual([...new Set(probeShape.shaped.glyphs.map(glyph => glyph.fontIndex))], [0, 1],
      JSON.stringify(probeShape.shaped.runs));
    const coveredDocument = api.richDocumentForFallbackShaping(makeDocument('LATIN'), 'LATIN', verifiedFallbacks);
    const coveredResources = api.richShapingResources([session.resources.get(primaryId), session.resources.get(fallbackId)], coveredDocument);
    const coveredShape = api.shapeComplexFramePayload('LATIN', coveredResources, 16,
      { width:180, height:55, overflow:'visible', align:'left', verticalAlign:'top', fontSize:16 },
      { richTextDocument:coveredDocument });
    assert.deepEqual([...new Set(coveredShape.shaped.glyphs.map(glyph => glyph.fontIndex))], [0],
      'A fully covered run must not paint or later persist an unused fallback face.');
    const command = (id, text) => ({ commandId:id, type:'text-block.replace', targetId:source.stableId,
      payload:{ pageIndex:0, sourceText:'repeat repeat source', text, richTextDocument:makeDocument(text),
        fontResourceHashes:[primaryId, arbitraryId], textFrame:true, complexText:true,
        block:{ width:180, height:55, overflow:'visible', align:'left', verticalAlign:'top', fontSize:16 } } });
    await api.applySessionTransaction(pdfium, session, { transactionId:'fallback-write', revision:0,
      payload:{ commands:[command('fallback-write', 'LATIN नम')] } });
    let descriptor = api.readSessionBindingAtLocator(pdfium, session, session.bindings.get(source.stableId)).descriptor;
    assert.deepEqual(descriptor.richTextFontResources.map(resource => resource.resourceId), [primaryId, fallbackId]);
    assert.deepEqual(descriptor.usedFontResourceHashes, [primaryId, fallbackId]);
    assert.ok(descriptor.richTextDocument.runs.some(run => run.style.resourceId === fallbackId),
      JSON.stringify(descriptor.richTextDocument));
    assert.ok(descriptor.richTextDocument.runs.every(run => run.style.resourceId !== arbitraryId));
    let bytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload:{ bytes, requestedSessionId:'rich-fallback-cold', warmFidelityBaseline:false } });
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    descriptor = api.inspectSessionPage(pdfium, session, { pageIndex:0 }).objects.find(object => object.textFrame && !object.nested);
    assert.ok(descriptor, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.deepEqual(descriptor.usedFontResourceHashes, [primaryId, fallbackId]);
    assert.deepEqual(descriptor.richTextFontResources.map(resource => resource.resourceId), [primaryId, fallbackId]);
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
  }
});

test('a fallback-shaped inserted frame stays bound through the next page epoch and can be emptied', async t => {
  const api = await runtime(t);
  await api.initializeComplexTextShaper(() => import(new URL(
    '../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url,
  ).href));
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let session = api.openEngineSession(pdfium, { payload: {
    bytes: await fixture(), requestedSessionId: 'inserted-fallback-epoch', warmFidelityBaseline: false,
  } });
  try {
    const defaultFiles = [
      'NotoSans-Regular.ttf', 'NotoNaskhArabic-Regular.ttf', 'NotoSansHebrew-Regular.ttf',
      'NotoSansDevanagari-Variable.ttf', 'NotoSansSC-Regular.ttf',
    ];
    const defaultHashes = [];
    for (const filename of defaultFiles) {
      const bytes = new Uint8Array(await readFile(new URL(
        `../../../tools/vendor/pdf-tools/fallback-fonts/${filename}`, import.meta.url,
      )));
      const hash = sha256(bytes);
      await api.putSessionResource(pdfium, session, { hash, kind: 'font', format: 'ttf', fallback: true, bytes });
      defaultHashes.push(hash);
    }
    session.defaultFontResourceHashes = Object.freeze(defaultHashes);
    const source = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.typeName === 'text' && !object.nested);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'replace-source', revision: 0,
      payload: { commands: [{ commandId: 'replace-source', type: 'text.replace', targetId: source.stableId,
        payload: { text: 'مرحبا Fernwork 123', language: 'ar' } }] } });
    const insertedTransaction = await api.applySessionTransaction(pdfium, session, { transactionId: 'insert-fallback', revision: 1,
      payload: { commands: [{ commandId: 'insert-fallback', type: 'object.insert', targetId: 'inserted-fallback',
        payload: { pageIndex: 0, kind: 'text', text: 'إدراج fallback 456 नमस्ते 编辑', language: 'ar',
          semanticSourceId: 'created-text-annotation',
          fontSize: 18, bounds: { left: 72, bottom: 100, right: 330, top: 140 } } }] } });
    const insertedEffect = insertedTransaction.effects.find(effect => effect.commandId === 'insert-fallback');
    assert.equal(insertedEffect?.semanticSourceId, 'created-text-annotation');
    assert.equal(insertedEffect?.afterBindingError, undefined, JSON.stringify(insertedEffect?.afterBindingError));
    assert.equal(insertedEffect?.afterBinding?.stableId, 'inserted-fallback');
    assert.equal(insertedEffect?.afterBinding?.descriptor?.typeName, 'text');
    assert.equal(insertedEffect?.afterBinding?.descriptor?.nativeTypeName, 'form');
    assert.equal(insertedEffect?.afterBinding?.descriptor?.textFrame, true);
    assert.ok(insertedEffect?.afterBinding?.descriptor?.fontFamilies?.length > 0);
    assert.ok(insertedEffect.afterBinding.descriptor.fontFamilies.every(family => typeof family === 'string' && family.length > 0),
      'Fallback family metadata comes from the verified font program, never an empty upload label.');
    const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const inserted = inspected.objects
      .find(object => object.stableId === 'inserted-fallback');
    assert.ok(inserted?.textFrame, JSON.stringify({ binding:session.bindings.get('inserted-fallback'),
      objects:inspected.objects.map(object => ({ stableId:object.stableId, typeName:object.typeName,
        nativeTypeName:object.nativeTypeName, textFrame:object.textFrame, text:object.text })) }));
    const expectedText = 'إدراج fallback 456 नमस्ते 编辑';
    const expectedHashes = [...inserted.usedFontResourceHashes];
    const expectedBounds = { ...inserted.pageBounds };
    const expectedOwner = inserted.frameResourceId;
    const bytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, { payload: {
      bytes, requestedSessionId: 'inserted-fallback-cold', warmFidelityBaseline: false,
    } });
    assert.equal(session.resources.size, 0, 'Cold verification starts without reseeding any font resource.');
    await api.prepareComplexFrameValidation(pdfium, session, 0);
    const cold = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.textFrame && object.text === expectedText && !object.nested);
    assert.ok(cold, JSON.stringify(session.lastComplexFrameValidationFailure));
    assert.equal(cold.frameResourceId, expectedOwner);
    assert.ok(cold.markNames.includes(`FWTextFrameOwner_${expectedOwner}`));
    assert.deepEqual(cold.pageBounds, expectedBounds);
    assert.deepEqual(cold.usedFontResourceHashes, expectedHashes);
    assert.ok(cold.fontFamilies.length > 0 && cold.fontFamilies.every(family => family.length > 0));
    assert.ok(cold.textFrameValidation.continuationPathCount > 0,
      'The cold verifier accepts the independently checked continuation-outline children.');
    assert.equal(cold.textFrameValidation.continuationPathCount,
      cold.textFrameValidation.persistedContinuationCount);
    const coldPage = pdfium.FPDF_LoadPage(session.documentHandle, 0);
    const coldTextPage = pdfium.FPDFText_LoadPage(coldPage);
    const coldForm = pdfium.FPDFPage_GetObject(coldPage, cold.objectIndex);
    const coldDescriptor = api.pageObjectDescriptor(pdfium, coldForm, cold.objectIndex,
      { pageIndex: 0, pageEpoch: 0, textPageHandle: coldTextPage });
    const coldHashes = await api.rehydrateComplexTextFontResources(
      pdfium, session, coldForm, coldDescriptor.complexTextCandidate,
    );
    const forgedVisual = structuredClone(coldDescriptor.complexTextCandidate);
    forgedVisual.visualText += ' forged';
    assert.equal((await api.verifyRehydratedComplexTextFrame(
      pdfium, session, coldForm, forgedVisual, coldHashes,
    )).reason, 'visual-text-mismatch', 'Forged visual text cannot approve unchanged native glyphs.');
    const forgedContinuation = structuredClone(coldDescriptor.complexTextCandidate);
    forgedContinuation.continuationGlyphs[0].pathDigest = 'forged';
    assert.equal((await api.verifyRehydratedComplexTextFrame(
      pdfium, session, coldForm, forgedContinuation, coldHashes,
    )).accepted, false, 'Forged continuation metadata cannot approve the native outline child.');
    pdfium.FPDFText_ClosePage(coldTextPage);
    pdfium.FPDF_ClosePage(coldPage);
    await api.applySessionTransaction(pdfium, session, { transactionId: 'empty-fallback', revision: 0,
      payload: { commands: [{ commandId: 'empty-fallback', type: 'text.replace', targetId: cold.stableId,
        payload: { text: '' } }] } });
    assert.equal(session.revision, 1);
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
  }
});
