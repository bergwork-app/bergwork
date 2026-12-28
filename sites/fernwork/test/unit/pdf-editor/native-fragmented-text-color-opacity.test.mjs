import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport {init,openEngineSession,closeEngineSession,inspectSessionPage,applySessionTransaction,saveDocument,putSessionResource,checkpointBindingRecords,fidelityBaselineYieldChannel};`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

async function fragmentedColorFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([320, 180]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('LEFT ', { x: 40, y: 115, size: 18, font, color: rgb(1, 0, 0) });
  page.drawText('RIGHT', { x: 85, y: 115, size: 18, font, color: rgb(0, 0, 1) });
  page.drawText('SIBLING', { x: 210, y: 45, size: 14, font, color: rgb(0, 1, 0) });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function seedIndependentAlpha(api, pdfium, bytes) {
  const session = api.openEngineSession(pdfium, {
    payload: { bytes, pageIds: ['p0'], requestedSessionId: 'fragmented-color-seed' },
  });
  const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const pairs = [[.4, .8], [.25, .65], [.3, .6]];
    assert.equal(pdfium.FPDFPage_CountObjects(pageHandle), pairs.length);
    for (let index = 0; index < pairs.length; index += 1) {
      const objectHandle = pdfium.FPDFPage_GetObject(pageHandle, index);
      assert.equal(pdfium.PDFiumExt_SetObjectAlphaChannels(objectHandle, ...pairs[index]), 1);
    }
    assert.equal(pdfium.FPDFPage_GenerateContent(pageHandle), true);
  } finally {
    pdfium.FPDF_ClosePage(pageHandle);
  }
  const seeded = api.saveDocument(pdfium, session.documentHandle);
  api.closeEngineSession(pdfium, session);
  return seeded;
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const topTexts = (api, pdfium, session) => api.inspectSessionPage(pdfium, session, { pageIndex: 0 })
  .objects.filter(object => object.typeName === 'text' && !object.nested)
  .sort((left, right) => left.bounds.left - right.bounds.left);

function logicalBinding(session, objects) {
  const seed = session.bindings.get(objects[0].stableId);
  assert.ok(seed, 'fragment carrier has no Stable Binding');
  session.bindings.set(objects[0].stableId, {
    ...seed,
    logicalTextGroup: {
      text: 'LEFT RIGHT',
      bounds: {
        left: objects[0].bounds.left,
        bottom: Math.min(objects[0].bounds.bottom, objects[1].bounds.bottom),
        right: objects[1].bounds.right,
        top: Math.max(objects[0].bounds.top, objects[1].bounds.top),
      },
      members: objects.slice(0, 2).map(object => {
        const member = session.bindings.get(object.stableId);
        assert.ok(member?.locator && member?.fingerprint, 'logical member has no exact binding record');
        return { locator: member.locator, fingerprint: member.fingerprint };
      }),
    },
  });
  return objects[0].stableId;
}

const colorCommand = (targetId, id) => ({
  commandId: id,
  type: 'object.set-properties',
  targetId,
  payload: {
    semanticText: true,
    sourceText: 'LEFT RIGHT',
    fillColor: '#19324b',
    strokeColor: '#6e5a46',
    preserveOpacityChannels: true,
  },
});

test('marked logical Text color updates every exact member while preserving each alpha pair, snapshot Undo, Redo and cold', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const seededBytes = seedIndependentAlpha(api, pdfium, await fragmentedColorFixture());
  let session = api.openEngineSession(pdfium, {
    payload: { bytes: seededBytes, pageIds: ['p0'], requestedSessionId: 'fragmented-color' },
  });
  try {
    const before = topTexts(api, pdfium, session);
    assert.equal(before.length, 3);
    assert.deepEqual(before.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]), [
      [Math.fround(.4), Math.fround(.8)],
      [Math.fround(.25), Math.fround(.65)],
    ]);
    const siblingBefore = structuredClone(before[2]);
    const targetId = logicalBinding(session, before);
    const baselineBytes = api.saveDocument(pdfium, session.documentHandle);
    const baselineHash = sha256(baselineBytes);
    await api.putSessionResource(pdfium, session, {
      kind: 'pdf-snapshot', hash: baselineHash, bytes: baselineBytes,
      bindings: api.checkpointBindingRecords(session),
    });

    const forward = colorCommand(targetId, 'fragment-color-forward');
    try {
      await api.applySessionTransaction(pdfium, session, {
        transactionId: forward.commandId, revision: session.revision,
        payload: { commands: [forward] },
      });
    } catch (error) {
      throw new Error(`fragmented color preflight failed: ${JSON.stringify({
        message: error?.message,
        code: error?.code,
        details: error?.details,
        safety: [...session.contentGenerationSafety.entries()],
        binding: session.bindings.get(targetId),
      })}`, { cause: error });
    }
    let changed = topTexts(api, pdfium, session);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillColor.r, object.fillColor.g, object.fillColor.b]),
      [[25, 50, 75], [25, 50, 75]]);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.strokeColor.r, object.strokeColor.g, object.strokeColor.b]),
      [[110, 90, 70], [110, 90, 70]]);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]),
      before.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]));
    assert.deepEqual(
      [changed[2].fillColor, changed[2].strokeColor, changed[2].fillOpacity, changed[2].strokeOpacity],
      [siblingBefore.fillColor, siblingBefore.strokeColor, siblingBefore.fillOpacity, siblingBefore.strokeOpacity],
      'an unrelated Text sibling changed',
    );

    await api.applySessionTransaction(pdfium, session, {
      transactionId: 'fragment-color-undo', revision: session.revision,
      payload: { commands: [{
        commandId: 'fragment-color-undo', type: 'document.restore-snapshot', targetId: 'document',
        payload: { resourceHash: baselineHash },
      }] },
    });
    assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baselineBytes,
      'snapshot Undo did not restore the exact original document');

    const restored = topTexts(api, pdfium, session);
    const restoredTargetId = logicalBinding(session, restored);
    const redo = colorCommand(restoredTargetId, 'fragment-color-redo');
    await api.applySessionTransaction(pdfium, session, {
      transactionId: redo.commandId, revision: session.revision,
      payload: { commands: [redo] },
    });
    const redoneBytes = api.saveDocument(pdfium, session.documentHandle);
    api.closeEngineSession(pdfium, session);
    session = api.openEngineSession(pdfium, {
      payload: { bytes: redoneBytes, pageIds: ['p0'], requestedSessionId: 'fragmented-color-cold' },
    });
    changed = topTexts(api, pdfium, session);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillColor.r, object.fillColor.g, object.fillColor.b]),
      [[25, 50, 75], [25, 50, 75]]);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]),
      before.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]));
    assert.deepEqual(
      [changed[2].fillColor, changed[2].strokeColor, changed[2].fillOpacity, changed[2].strokeOpacity],
      [siblingBefore.fillColor, siblingBefore.strokeColor, siblingBefore.fillOpacity, siblingBefore.strokeOpacity],
    );
  } finally {
    if (session?.documentHandle) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});

test('logical Text opacity applies and restores exact per-member channel lists in one transaction', async t => {
  const api = await runtime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const seededBytes = seedIndependentAlpha(api, pdfium, await fragmentedColorFixture());
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: seededBytes, pageIds: ['p0'], requestedSessionId: 'fragmented-opacity' },
  });
  try {
    const before = topTexts(api, pdfium, session);
    const targetId = logicalBinding(session, before);
    const grouped = topTexts(api, pdfium, session).find(object => object.stableId === targetId);
    assert.equal(grouped.logicalObjectCount, 2);
    assert.deepEqual(grouped.logicalTextMemberOpacityChannels.map(member => member.opacityChannels), [
      { fill: Math.fround(.4), stroke: Math.fround(.8) },
      { fill: Math.fround(.25), stroke: Math.fround(.65) },
    ]);
    const originalMembers = grouped.logicalTextMemberOpacityChannels;
    const reference = Math.max(...originalMembers.map(member => member.opacityChannels.fill));
    const scaledMembers = originalMembers.map(member => ({
      ...member,
      opacityChannels: {
        fill: Math.min(1, member.opacityChannels.fill * .2 / reference),
        stroke: Math.min(1, member.opacityChannels.stroke * .2 / reference),
      },
    }));
    const apply = async (id, memberOpacityChannels) => api.applySessionTransaction(pdfium, session, {
      transactionId: id,
      revision: session.revision,
      payload: { commands: [{
        commandId: id,
        type: 'object.set-properties',
        targetId,
        payload: { semanticText: true, sourceText: 'LEFT RIGHT', memberOpacityChannels },
      }] },
    });
    await apply('fragment-opacity-forward', scaledMembers);
    let changed = topTexts(api, pdfium, session);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]),
      scaledMembers.map(member => [Math.fround(member.opacityChannels.fill), Math.fround(member.opacityChannels.stroke)]));
    await apply('fragment-opacity-inverse', originalMembers);
    changed = topTexts(api, pdfium, session);
    assert.deepEqual(changed.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]),
      before.slice(0, 2).map(object => [object.fillOpacity, object.strokeOpacity]));
  } finally {
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});
