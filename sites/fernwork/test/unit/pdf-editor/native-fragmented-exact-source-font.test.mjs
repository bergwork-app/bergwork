import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, checkpointBindingRecords, putSessionResource, applySessionTransaction, saveDocument, collectTextObjectCandidates, exactAdjacentTextGroupForBoundObject, normalizeCommandEdit, locateSemanticTextTargetForEdit, readTextAppearance, readEmbeddedFontIdentity, base14FontIdentitiesMatch, matchedTextObjectsShareExactSourceFont, probeSourceFontReplacement, fidelityBaselineYieldChannel };`,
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

const compact = value => String(value || '').replace(/\s+/gu, '').toLowerCase();
const realAh77Pdf = process.env.FERNWORK_AH77_PDF || '';

test('ah77 fragmented Times New Roman line reuses its exact embedded font after copy and move', {
  skip: !realAh77Pdf || !existsSync(realAh77Pdf)
    ? 'set FERNWORK_AH77_PDF to the licensed local regression PDF'
    : false,
}, async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const originalText = 'folgt der letzten Ausgabe von 2019.';
  const replacementText = 'hshhshd';
  const sourceBytes = new Uint8Array(await readFile(realAh77Pdf));
  const session = api.openEngineSession(pdfium, {
    payload: {
      bytes: sourceBytes,
      requestedSessionId: 'ah77-fragmented-exact-font',
      warmFidelityBaseline: false,
    },
  });
  let reopened = null;
  try {
    const pageIndex = 1;
    const initial = api.inspectSessionPage(pdfium, session, { pageIndex });
    const pageHandle = pdfium.FPDF_LoadPage(session.documentHandle, pageIndex);
    const textPageHandle = pdfium.FPDFText_LoadPage(pageHandle);
    let group;
    let appearance;
    try {
      const candidates = api.collectTextObjectCandidates(pdfium, pageHandle, textPageHandle);
      const carrier = candidates.find(candidate => compact(candidate.text) === 'folgt');
      assert.ok(carrier, 'the real page must expose the bound first fragment');
      group = api.exactAdjacentTextGroupForBoundObject(
        pdfium, candidates, carrier, compact(originalText),
      );
      assert.ok(group);
      assert.equal(group.objects.length, 4);
      appearance = api.readTextAppearance(pdfium, group.objectHandle, {});
      assert.equal(appearance.fontEmbedded, true);
      assert.match(appearance.fontBaseName, /TimesNewRomanPSMT$/u);
      assert.equal(api.matchedTextObjectsShareExactSourceFont(pdfium, group, appearance, {}), true);
      const foreignFontObject = candidates.find(candidate =>
        api.readTextAppearance(pdfium, candidate.objectHandle, {}).font !== appearance.font);
      assert.ok(foreignFontObject);
      const foreignAppearance = api.readTextAppearance(pdfium, foreignFontObject.objectHandle, {});
      const [sourceIdentity, foreignIdentity] = await Promise.all([
        api.readEmbeddedFontIdentity(pdfium, appearance),
        api.readEmbeddedFontIdentity(pdfium, foreignAppearance),
      ]);
      assert.ok(sourceIdentity?.fontData?.hash);
      assert.equal(api.base14FontIdentitiesMatch(sourceIdentity, {
        ...sourceIdentity,
        fontData: { ...sourceIdentity.fontData, hash: '0'.repeat(64) },
      }), false, 'an embedded program hash mismatch must be rejected');
      assert.equal(
        api.base14FontIdentitiesMatch(sourceIdentity, foreignIdentity),
        false,
        'a different embedded program or descriptor must fail exact-font equivalence',
      );
      assert.equal(api.matchedTextObjectsShareExactSourceFont(pdfium, {
        ...group,
        objects: [...group.objects.slice(0, -1), foreignFontObject],
      }, appearance, {}), false, 'a mixed-font fragmented run must retain the rejection path');
      assert.equal(api.probeSourceFontReplacement(
        pdfium, session, pageIndex, group, appearance, { text: replacementText },
      ), true, 'the imported exact font must encode and round-trip the requested replacement');
    } finally {
      pdfium.FPDFText_ClosePage(textPageHandle);
      pdfium.FPDF_ClosePage(pageHandle);
    }

    const carrierDescriptor = initial.objects.find(object =>
      object.objectIndex === group.objectIndex && object.typeName === 'text' && !object.nested);
    assert.ok(carrierDescriptor?.stableId);
    const memberDescriptors = group.objects.map(member => initial.objects.find(object =>
      object.objectIndex === member.objectIndex && object.typeName === 'text' && !object.nested));
    assert.ok(memberDescriptors.every(Boolean));
    const sourceSeed = api.checkpointBindingRecords(session).find(binding =>
      binding.stableId === carrierDescriptor.stableId);
    const logicalSeed = { ...sourceSeed, logicalTextGroup: {
      text: originalText,
      bounds: {
        left: Math.min(...memberDescriptors.map(object => object.bounds.left)),
        bottom: Math.min(...memberDescriptors.map(object => object.bounds.bottom)),
        right: Math.max(...memberDescriptors.map(object => object.bounds.right)),
        top: Math.max(...memberDescriptors.map(object => object.bounds.top)),
      },
      members: memberDescriptors.map(object => ({ locator: object.locator, fingerprint: object.fingerprint })),
    } };
    const sourceHash = createHash('sha256').update(sourceBytes).digest('hex');
    await api.putSessionResource(pdfium, session, {
      kind: 'pdf-snapshot', hash: sourceHash, bytes: sourceBytes, bindings: [logicalSeed],
    });
    const paste = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'ah77-paste', revision: 0,
      payload: { commands: [{
        commandId: 'ah77-paste', type: 'object.paste', targetId: 'ah77-copy',
        payload: { pageIndex, resourceHash: sourceHash, sourceStableId: logicalSeed.stableId,
          sourceText: originalText, transform: [1, 0, 0, 1, 18, -85] },
      }] },
    });
    assert.equal(paste.effects[0].logicalObjectCount, 4);
    const pastedReplaceCommand = {
      commandId: 'ah77-pasted-replace', type: 'text.replace', targetId: 'ah77-copy',
      payload: { pageIndex, semanticText: true, sourceText: originalText, text: replacementText,
        fontOverride: false, fontSizeOverride: false },
    };
    const pastedPage = pdfium.FPDF_LoadPage(session.documentHandle, pageIndex);
    try {
      const pastedMatch = api.locateSemanticTextTargetForEdit(
        pdfium, pastedPage, api.normalizeCommandEdit(session, pastedReplaceCommand),
      );
      assert.equal(pastedMatch.objects.length, 4);
      const pastedFonts = pastedMatch.objects.map(object =>
        api.readTextAppearance(pdfium, object.objectHandle, {}));
      assert.equal(new Set(pastedFonts.map(item => item.font)).size, 4,
        'clipboard import must exercise four distinct embedded font handles');
      assert.ok(pastedFonts.every(item => item.fontEmbedded === true));
    } finally {
      pdfium.FPDF_ClosePage(pastedPage);
    }
    const pastedReplace = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'ah77-pasted-replace', revision: 1,
      payload: { commands: [pastedReplaceCommand] },
    });
    assert.equal(pastedReplace.effects[0].removedObjectCount, 4);
    assert.equal(pastedReplace.effects[0].fontPolicy, 'source-font-reuse');
    const semanticLocator = { pageIndex, semanticText: true, sourceText: originalText };
    const matrix = carrierDescriptor.matrix;
    const move = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'ah77-move', revision: 2,
      payload: { commands: [{
        commandId: 'ah77-move', type: 'object.transform', targetId: carrierDescriptor.stableId,
        payload: {
          ...semanticLocator,
          matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e + 18, matrix.f - 85],
        },
      }] },
    });
    assert.equal(move.effects[0].logicalObjectCount, 4);

    const replace = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'ah77-replace', revision: 3,
      payload: { commands: [{
        commandId: 'ah77-replace', type: 'text.replace', targetId: carrierDescriptor.stableId,
        payload: {
          ...semanticLocator,
          text: replacementText,
          fontOverride: false,
          fontSizeOverride: false,
        },
      }] },
    });
    assert.equal(replace.effects[0].removedObjectCount, 4);
    assert.equal(replace.effects[0].structuralReplacement, true);
    assert.equal(replace.effects[0].fontPolicy, 'source-font-reuse');
    assert.notEqual(replace.effects[0].fontPolicy, 'standard-font-fallback');

    const saved = api.saveDocument(pdfium, session.documentHandle);
    reopened = api.openEngineSession(pdfium, {
      payload: { bytes: saved, requestedSessionId: 'ah77-fragmented-exact-font-reopen', warmFidelityBaseline: false },
    });
    const reopenedInspection = api.inspectSessionPage(pdfium, reopened, { pageIndex });
    const persisted = reopenedInspection.objects.filter(object => object.text === replacementText);
    assert.equal(persisted.length, 2, 'original and pasted replacements must remain native after save/reopen');
    const reopenedPage = pdfium.FPDF_LoadPage(reopened.documentHandle, pageIndex);
    const reopenedTextPage = pdfium.FPDFText_LoadPage(reopenedPage);
    try {
      const persistedCandidate = api.collectTextObjectCandidates(pdfium, reopenedPage, reopenedTextPage)
        .find(candidate => candidate.objectIndex === persisted[0].objectIndex && candidate.text === replacementText);
      assert.ok(persistedCandidate);
      const persistedAppearance = api.readTextAppearance(pdfium, persistedCandidate.objectHandle, {});
      assert.equal(persistedAppearance.fontEmbedded, true);
      assert.match(persistedAppearance.fontBaseName, /TimesNewRomanPSMT$/u);
    } finally {
      pdfium.FPDFText_ClosePage(reopenedTextPage);
      pdfium.FPDF_ClosePage(reopenedPage);
    }
  } finally {
    if (reopened) api.closeEngineSession(pdfium, reopened);
    api.closeEngineSession(pdfium, session);
    pdfium.FPDF_DestroyLibrary();
  }
});
