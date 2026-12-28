import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, readBoundTextObjectInIsolation, saveDocument, fidelityBaselineYieldChannel };`,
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
  const page = document.addPage([300, 160]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F1: font.ref } }));
  page.node.addContentStream(document.context.register(document.context.flateStream(
    'q 25 80 120 35 re W n BT /F1 18 Tf 1 0 0 1 30 92 Tm ' +
    '(H) Tj 18 0 Td (E) Tj 18 0 Td (L) Tj 18 0 Td (L) Tj 18 0 Td (O) Tj ET Q\n' +
    'BT /F1 14 Tf 1 0 0 1 190 100 Tm (TWIN) Tj ET\n' +
    'BT /F1 14 Tf 1 0 0 1 190 100 Tm (TWIN) Tj ET',
  )));
  const nestedSource = await PDFDocument.create();
  const nestedPage = nestedSource.addPage([80, 40]);
  nestedPage.drawText('NEST', { x: 8, y: 14, size: 10 });
  const middle = await PDFDocument.create();
  const inner = (await middle.embedPdf(await nestedSource.save(), [0]))[0];
  middle.addPage([100, 60]).drawPage(inner, { x: 10, y: 10, width: 80, height: 40 });
  const outer = (await document.embedPdf(await middle.save(), [0]))[0];
  page.drawPage(outer, { x: 175, y: 15, width: 100, height: 60 });
  // PDF-lib appends drawPage() as another stream. The native envelope contract
  // deliberately admits only one indirect /Contents stream, so retain every
  // decoded operator in order and canonicalize the container, not its content.
  const contentsValue = document.context.lookup(page.node.get(PDFName.of('Contents')));
  const streams = contentsValue instanceof PDFArray
    ? Array.from({ length: contentsValue.size() }, (_, index) =>
      document.context.lookup(contentsValue.get(index)))
    : [contentsValue];
  assert.ok(streams.length > 1, 'fixture setup must exercise PDF-lib multi-stream flattening');
  const decodedOperators = stream => {
    if (stream instanceof PDFRawStream) {
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    }
    if (typeof stream?.getUnencodedContents === 'function') {
      return Buffer.from(stream.getUnencodedContents()).toString('latin1');
    }
    throw new TypeError('Fixture Contents entry is not a decodable PDF content stream.');
  };
  const operators = streams.map(decodedOperators).join('\n');
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(operators)));
  const canonical = document.context.lookup(page.node.get(PDFName.of('Contents')));
  assert.ok(canonical instanceof PDFRawStream, 'fixture must have one indirect Contents stream');
  const canonicalOperators = Buffer.from(decodePDFRawStream(canonical).decode()).toString('latin1');
  const owned = canonicalOperators.match(/q 25 80 120 35 re W n ([\s\S]*?) ET Q/u)?.[1] || '';
  assert.equal((owned.match(/\bBT\b/gu) || []).length, 1);
  assert.equal((owned.match(/\bTj\b/gu) || []).length, 5);
  assert.equal(/\bq\b|\bQ\b/u.test(owned), false, 'owned q scope contains no nested paint scope');
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function unionBounds(objects) {
  return objects.reduce((bounds, object) => ({
    left: Math.min(bounds.left, object.bounds.left),
    bottom: Math.min(bounds.bottom, object.bounds.bottom),
    right: Math.max(bounds.right, object.bounds.right),
    top: Math.max(bounds.top, object.bounds.top),
  }), { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity });
}

function seedLogicalTarget(api, pdfium, session, inspection) {
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  const isolated = [];
  try {
    for (const descriptor of inspection.objects.filter(object => !object.nested && object.typeName === 'text')) {
      const objectHandle = pdfium.FPDFPage_GetObject(page, descriptor.objectIndex);
      isolated.push({ ...descriptor, isolatedText: api.readBoundTextObjectInIsolation(pdfium, page,
        { objectHandle, objectIndex: descriptor.objectIndex, nested: false }) });
    }
  } finally {
    pdfium.FPDF_ClosePage(page);
  }
  isolated.sort((left, right) => left.objectIndex - right.objectIndex);
  let selected = null;
  for (let start = 0; start <= isolated.length - 5; start += 1) {
    const candidate = isolated.slice(start, start + 5);
    if (candidate.map(object => object.isolatedText).join('') === 'HELLO' &&
        candidate.every((object, index) => !index || object.objectIndex === candidate[index - 1].objectIndex + 1)) {
      selected = candidate;
      break;
    }
  }
  assert.ok(selected, `five contiguous isolated HELLO shows were not found: ${JSON.stringify(isolated.map(object => [object.objectIndex, object.isolatedText]))}`);
  for (let index = 1; index < selected.length; index += 1) {
    assert.equal(selected[index].objectIndex, selected[index - 1].objectIndex + 1);
  }
  const twinIndices = [selected.at(-1).objectIndex + 1, selected.at(-1).objectIndex + 2];
  const twins = twinIndices.map(objectIndex => isolated.find(object => object.objectIndex === objectIndex));
  assert.ok(twins.every(Boolean), 'coincident twins remain two distinct native Text objects');
  assert.deepEqual(twins.map(object => object.isolatedText), ['TWIN', 'TWIN']);
  const targetId = selected[0].stableId;
  const target = session.bindings.get(targetId);
  session.bindings.set(targetId, {
    ...target,
    logicalTextGroup: Object.freeze({
      text: 'HELLO', bounds: Object.freeze(unionBounds(selected)),
      members: Object.freeze(selected.map(object => {
        const binding = session.bindings.get(object.stableId);
        return Object.freeze({ locator: binding.locator, fingerprint: binding.fingerprint });
      })),
    }),
  });
  return { targetId, selected, twins };
}

function command(targetId, id, sourceText, text) {
  return { commandId: id, type: 'text.replace', targetId, payload: {
    semanticText: true, sourceText, text, allowNaturalWidth: true,
    fontOverride: false, fontSizeOverride: false, colorOverride: false,
  } };
}

function transaction(session, id, commandValue) {
  return { transactionId: id, revision: session.revision, payload: { commands: [commandValue] } };
}

function isolatedTopLevelText(api, pdfium, session, objectIndex) {
  const page = pdfium.FPDF_LoadPage(session.documentHandle, 0);
  try {
    const objectHandle = pdfium.FPDFPage_GetObject(page, objectIndex);
    return api.readBoundTextObjectInIsolation(pdfium, page,
      { objectHandle, objectIndex, nested: false });
  } finally {
    pdfium.FPDF_ClosePage(page);
  }
}

async function setup(t, id) {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  assert.equal(typeof pdfium.PDFiumExt_PrepareOwnedTextEnvelopeReplacement, 'function',
    'Repository PDFium runtime must contain the tracked owned text-envelope ABI.');
  const session = api.openEngineSession(pdfium, {
    payload: { bytes: await fixture(), pageIds: ['p0'], requestedSessionId: id, warmFidelityBaseline: false },
  });
  t.after(() => {
    if (!session.closed) api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary?.();
  });
  const inspection = api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
  const logical = seedLogicalTarget(api, pdfium, session, inspection);
  return { api, pdfium, session, inspection, ...logical };
}

function instrumentEnvelope(pdfium) {
  const originals = {
    apply: pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement,
    generate: pdfium.FPDFPage_GenerateContent,
    load: pdfium.FPDF_LoadPage,
    close: pdfium.FPDF_ClosePage,
  };
  const state = { generated: 0, applied: 0, oldLifetime: '', freshLifetime: '',
    generationByHandle: new Map(), closes: new Map() };
  const nextLifetime = handle => {
    const generation = (state.generationByHandle.get(handle) || 0) + 1;
    state.generationByHandle.set(handle, generation);
    return `${handle}:${generation}`;
  };
  pdfium.FPDF_LoadPage = (...args) => {
    const page = originals.load(...args);
    if (page) nextLifetime(page);
    return page;
  };
  pdfium.FPDFPage_GenerateContent = (...args) => { state.generated += 1; return originals.generate(...args); };
  pdfium.FPDF_ClosePage = page => {
    const lifetime = `${page}:${state.generationByHandle.get(page) || 0}`;
    state.closes.set(lifetime, (state.closes.get(lifetime) || 0) + 1);
    return originals.close(page);
  };
  pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement = (...args) => {
    state.applied += 1;
    state.oldLifetime = `${args[1]}:${state.generationByHandle.get(args[1]) || 0}`;
    state.closes.clear();
    const result = originals.apply(...args);
    if (result) {
      const freshPage = pdfium.pdfium.getValue(args[9], 'i32') >>> 0;
      state.freshLifetime = nextLifetime(freshPage);
    }
    return result;
  };
  return { state, restore() {
    pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement = originals.apply;
    pdfium.FPDFPage_GenerateContent = originals.generate;
    pdfium.FPDF_LoadPage = originals.load;
    pdfium.FPDF_ClosePage = originals.close;
  } };
}

test('owned-envelope fixture serializes as one indirect raw Contents stream', async () => {
  const document = await PDFDocument.load(await fixture(), { updateMetadata: false });
  const contents = document.context.lookup(document.getPage(0).node.get(PDFName.of('Contents')));
  assert.ok(contents instanceof PDFRawStream);
  const operators = Buffer.from(decodePDFRawStream(contents).decode()).toString('latin1');
  assert.equal((operators.match(/\bBT\b/gu) || []).length >= 3, true);
  const owned = operators.match(/q 25 80 120 35 re W n ([\s\S]*?) ET Q/u)?.[1] || '';
  assert.equal((owned.match(/\bBT\b/gu) || []).length, 1);
  assert.equal((owned.match(/\bTj\b/gu) || []).length, 5);
});

test('bundled worker applies and repeats an owned envelope without GenerateContent and preserves sibling identities cold', async t => {
  const { api, pdfium, session, inspection, targetId, twins } = await setup(t, 'envelope-success');
  const siblingIds = [...twins.map(object => object.stableId), ...inspection.objects
    .filter(object => object.typeName !== 'text' || object.nested)
    .map(object => object.stableId)].filter(Boolean);
  const instrumentation = instrumentEnvelope(pdfium);
  try {
    const first = await api.applySessionTransaction(pdfium, session,
      transaction(session, 'envelope-first', command(targetId, 'first', 'HELLO', 'IIIII')));
    assert.equal(first.committedRevision, 1);
    assert.equal(first.pageEpochs.p0, 1);
    assert.equal(first.effects[0].nativeTextPolicy, 'owned-content-envelope');
    assert.equal(instrumentation.state.generated, 0);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.oldLifetime), 1);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.freshLifetime), 1);
    api.inspectSessionPage(pdfium, session, { pageIndex: 0 });
    assert.equal(isolatedTopLevelText(api, pdfium, session,
      session.bindings.get(targetId).locator.objectIndex), 'IIIII');
    for (const stableId of siblingIds) assert.ok(session.bindings.has(stableId), `sibling Stable ID was lost: ${stableId}`);

    instrumentation.state.generated = 0;
    await api.applySessionTransaction(pdfium, session,
      transaction(session, 'envelope-second', command(targetId, 'second', 'IIIII', 'MMMMM')));
    assert.equal(session.revision, 2);
    assert.equal(instrumentation.state.generated, 0);
    const saved = api.saveDocument(pdfium, session.documentHandle);
    const cold = api.openEngineSession(pdfium, {
      payload: { bytes: saved, pageIds: ['cold-p0'], requestedSessionId: 'envelope-cold', warmFidelityBaseline: false },
    });
    try {
      const coldInspection = api.inspectSessionPage(pdfium, cold, { pageIndex: 0 });
      assert.equal(isolatedTopLevelText(api, pdfium, cold, 0), 'MMMMM');
      const coldPage = pdfium.FPDF_LoadPage(cold.documentHandle, 0);
      try {
        for (const objectIndex of [1, 2]) {
          const objectHandle = pdfium.FPDFPage_GetObject(coldPage, objectIndex);
          assert.equal(api.readBoundTextObjectInIsolation(pdfium, coldPage,
            { objectHandle, objectIndex, nested: false }), 'TWIN');
        }
      } finally {
        pdfium.FPDF_ClosePage(coldPage);
      }
      assert.ok(coldInspection.objects.some(object => object.nested && object.text === 'NEST'));
    } finally {
      api.closeEngineSession(pdfium, cold);
    }
  } finally {
    instrumentation.restore();
  }
});

test('native apply decline after real Prepare leaves revision, bytes and taint unchanged', async t => {
  const { api, pdfium, session, targetId } = await setup(t, 'envelope-decline');
  const before = api.saveDocument(pdfium, session.documentHandle);
  const original = pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement;
  let calls = 0;
  pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement = () => { calls += 1; return 0; };
  try {
    await assert.rejects(api.applySessionTransaction(pdfium, session,
      transaction(session, 'decline', command(targetId, 'decline-command', 'HELLO', 'IIIII'))));
    assert.equal(calls, 1, 'read-only Prepare admitted before injected Apply decline');
    assert.equal(session.revision, 0);
    assert.equal(session.tainted, false);
    assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), before);
  } finally {
    pdfium.PDFiumExt_ApplyOwnedTextEnvelopeReplacement = original;
  }
});

test('post-success descriptor failure is taken back and closes stale and fresh pages exactly once', async t => {
  const { api, pdfium, session, targetId } = await setup(t, 'envelope-post-success-failure');
  const instrumentation = instrumentEnvelope(pdfium);
  const originalTextLoad = pdfium.FPDFText_LoadPage;
  pdfium.FPDFText_LoadPage = page => instrumentation.state.applied > 0 ? 0 : originalTextLoad(page);
  try {
    await assert.rejects(api.applySessionTransaction(pdfium, session,
      transaction(session, 'descriptor-failure', command(targetId, 'descriptor-command', 'HELLO', 'IIIII'))),
    error => error.code === 'transaction-rejected' && error.details?.takenBack === true &&
      /could not be inspected/i.test(error.details?.originalMessage || ''));
    assert.equal(instrumentation.state.applied, 1);
    assert.equal(session.revision, 0);
    assert.notEqual(session.tainted, true);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.oldLifetime), 1);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.freshLifetime), 1);
  } finally {
    pdfium.FPDFText_LoadPage = originalTextLoad;
    instrumentation.restore();
  }
});

test('late structural reinspection failure after snapshot serialization is taken back before revision publication', async t => {
  const { api, pdfium, session, targetId } = await setup(t, 'envelope-late-finalization-failure');
  const instrumentation = instrumentEnvelope(pdfium);
  const instrumentedLoadPage = pdfium.FPDF_LoadPage;
  // The worker serialises through FPDF_SaveAsCopy with a JS block writer and
  // only falls back to the extension writer; count whichever path ran.
  const originalSaveAsCopy = pdfium.PDFiumExt_SaveAsCopy;
  const originalStandardSave = pdfium.FPDF_SaveAsCopy;
  let savesAfterApply = 0;
  let injectedLoads = 0;
  pdfium.PDFiumExt_SaveAsCopy = (...args) => {
    if (instrumentation.state.applied > 0) savesAfterApply += 1;
    return originalSaveAsCopy(...args);
  };
  pdfium.FPDF_SaveAsCopy = (...args) => {
    if (instrumentation.state.applied > 0) savesAfterApply += 1;
    return originalStandardSave(...args);
  };
  pdfium.FPDF_LoadPage = (...args) => {
    if (instrumentation.state.applied > 0 && savesAfterApply > 0) {
      injectedLoads += 1;
      return 0;
    }
    return instrumentedLoadPage(...args);
  };
  try {
    await assert.rejects(api.applySessionTransaction(pdfium, session,
      transaction(session, 'late-finalization', command(targetId, 'late-command', 'HELLO', 'IIIII'))),
    error => error.code === 'transaction-rejected' && error.details?.takenBack === true &&
      error.details?.originalCode === 'pdfium-failure' &&
      /load page|could not load|open page/i.test(error.details?.originalMessage || ''));
    assert.equal(instrumentation.state.applied, 1);
    assert.equal(savesAfterApply, 1, 'committed snapshot serialized before the injected reinspection failure');
    assert.ok(injectedLoads >= 2, 'candidate validation and authoritative inspection both reached the late seam');
    assert.notEqual(session.tainted, true);
    assert.equal(session.revision, 0);
    assert.equal(session.transactions.size, 0);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.oldLifetime), 1);
    assert.equal(instrumentation.state.closes.get(instrumentation.state.freshLifetime), 1);
    // The document before the change is whole again: the next change is written.
    pdfium.FPDF_LoadPage = instrumentedLoadPage;
    await api.applySessionTransaction(pdfium, session,
      transaction(session, 'after-failure', command(targetId, 'after-failure-command', 'HELLO', 'MMMMM')));
    assert.equal(instrumentation.state.applied, 2);
    assert.equal(session.revision, 1);
  } finally {
    pdfium.PDFiumExt_SaveAsCopy = originalSaveAsCopy;
    pdfium.FPDF_SaveAsCopy = originalStandardSave;
    pdfium.FPDF_LoadPage = instrumentedLoadPage;
    instrumentation.restore();
  }
});
