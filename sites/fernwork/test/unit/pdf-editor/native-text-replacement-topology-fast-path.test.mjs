import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, inspectSessionBinding, applySessionTransaction, saveDocument, captureOneToOneTextReplacementTopology, verifyOneToOneTextReplacementTopology, fidelityBaselineYieldChannel };`,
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

async function threeTextFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 220]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F1: font.ref } }));
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(
    'q /GS0 gs BT /F1 16 Tf 1 0 0 1 30 150 Tm (LEFT ANCHOR) Tj ET Q\n' +
    'q /GS0 gs BT /F1 16 Tf 1 0 0 1 155 150 Tm (TARGET) Tj ET Q\n' +
    'q /GS0 gs BT /F1 16 Tf 1 0 0 1 280 150 Tm (RIGHT ANCHOR) Tj ET Q',
  )));
  const resources = page.node.Resources();
  resources.set(PDFName.of('ExtGState'), document.context.obj({
    GS0: { Type: 'ExtGState', ca: 0.8, CA: 0.8 },
  }));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function textCommand(source) {
  return {
    commandId: 'replace-middle-font',
    type: 'text.replace',
    targetId: source.stableId,
    payload: {
      pageIndex: 0,
      pageId: source.pageId,
      ...source.locator,
      objectIndex: source.objectIndex,
      typeName: source.typeName,
      bindingFingerprint: source.fingerprint,
      semanticSourceId: 'topology-target',
      sourceText: source.text,
      text: 'TARGET REPLACED',
      allowNaturalWidth: true,
      fontKey: 'timesBold',
      fontOverride: true,
      fontSize: source.fontSize,
      fontSizeOverride: false,
      colorOverride: false,
      textBlock: false,
      textFrame: false,
      complexText: false,
    },
  };
}

test('one-for-one native text replacement advances untouched bindings without a full-page rebind', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, {
    payload: {
      bytes: await threeTextFixture(),
      requestedSessionId: 'topology-fast-path',
      warmFidelityBaseline: false,
    },
  });
  try {
    const inspected = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    const texts = inspected.objects.filter(object => object.typeName === 'text' && !object.nested);
    const left = texts.find(object => object.text.trim() === 'LEFT ANCHOR');
    const target = texts.find(object => object.text.trim() === 'TARGET');
    const right = texts.find(object => object.text.trim() === 'RIGHT ANCHOR');
    assert.ok(left && target && right,
      `fixture must expose three distinct native Text objects: ${JSON.stringify(texts.map(object => object.text))}`);
    const leftBefore = structuredClone(session.bindings.get(left.stableId));
    const rightBefore = structuredClone(session.bindings.get(right.stableId));

    const result = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'topology-fast-replace', revision: 0,
      payload: { commands: [textCommand(target)], resourceHashes: [] },
    });
    assert.deepEqual(result.diagnostics.timing.topologyPreservingTextReplacementPages, [0]);
    assert.equal(result.diagnostics.timing.fidelityProbes.length, 1,
      'the transparent fixture must exercise the clone forward/inverse proof');
    assert.equal(result.effects[0].structuralReplacement, true);
    assert.equal(result.effects[0].removedObjectCount, 1);
    assert.ok(result.effects[0].afterBinding,
      'the public transaction still publishes its authoritative after-binding');

    for (const [before, label] of [[leftBefore, 'left'], [rightBefore, 'right']]) {
      const after = session.bindings.get(before.stableId);
      assert.equal(after.status, 'bound', `${label} sibling remains bound`);
      assert.equal(after.pageEpoch, 1, `${label} sibling advances to the committed epoch`);
      assert.deepEqual(after.locator, before.locator, `${label} sibling locator is unchanged`);
      assert.deepEqual(after.fingerprint, before.fingerprint, `${label} sibling identity is unchanged`);
      assert.equal(
        api.inspectSessionBinding(pdfium, session, { stableId: before.stableId }).descriptor.text.trim(),
        label === 'left' ? 'LEFT ANCHOR' : 'RIGHT ANCHOR',
      );
    }
    const replaced = api.inspectSessionBinding(pdfium, session, { stableId: target.stableId });
    assert.equal(replaced.descriptor.text.trim(), 'TARGET REPLACED');
    assert.equal(replaced.page.pageEpoch, 1);

    const saved = api.saveDocument(pdfium, session.documentHandle);
    const reopened = api.openEngineSession(pdfium, {
      payload: { bytes: saved, requestedSessionId: 'topology-fast-path-reopened' },
    });
    try {
      const reopenedTexts = api.inspectSessionPage(pdfium, reopened, { pageIndex: 0 }).objects
        .filter(object => object.typeName === 'text' && !object.nested)
        .map(object => object.text.trim());
      assert.ok(reopenedTexts.includes('LEFT ANCHOR'));
      assert.ok(reopenedTexts.includes('TARGET REPLACED'));
      assert.ok(reopenedTexts.includes('RIGHT ANCHOR'));
    } finally {
      api.closeEngineSession(pdfium, reopened);
    }
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});

test('topology verifier rejects an untouched native-handle mismatch so the caller falls back', async t => {
  const api = await workerRuntime(t);
  let handles = [101, 202, 303];
  const pdfium = {
    FPDFPage_CountObjects: () => handles.length,
    FPDFPage_GetObject: (_page, index) => handles[index] || 0,
  };
  const ordered = [{
    command: { type: 'text.replace' },
    probeObjectIndexes: [1],
    nativeEnvelope: false,
    complexText: false,
    base14Rich: false,
  }];
  const snapshot = api.captureOneToOneTextReplacementTopology(pdfium, 77, ordered);
  assert.ok(snapshot);
  handles = [101, 909, 303];
  assert.equal(api.verifyOneToOneTextReplacementTopology(pdfium, 77, snapshot, 909), true);
  handles = [404, 909, 303];
  assert.equal(
    api.verifyOneToOneTextReplacementTopology(pdfium, 77, snapshot, 909),
    false,
    'a changed untouched handle must force the existing full-page rebind',
  );
});
