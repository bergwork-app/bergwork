import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('async function applySessionTransaction(');
const end = source.indexOf('function supportsIsolatedImagePreview(', start);
assert.ok(start >= 0 && end > start);

const emptyHelperStart = source.indexOf('function sessionHasEmptyComplexTextFrame(');
const emptyHelperEnd = source.indexOf('function restoreBindingSeeds(', emptyHelperStart);
assert.ok(emptyHelperStart >= 0 && emptyHelperEnd > emptyHelperStart);
const snapshotHelpers = new Function(
  `${source.slice(emptyHelperStart, emptyHelperEnd)}; return {sessionHasEmptyComplexTextFrame,sessionHasSnapshotDependentTextFrame};`,
)();
const { sessionHasEmptyComplexTextFrame, sessionHasSnapshotDependentTextFrame } = snapshotHelpers;
const taintStart = source.indexOf('function taintedMutationError(');
const taintEnd = source.indexOf('function readAnnotationRotation(', taintStart);
assert.ok(taintStart >= 0 && taintEnd > taintStart);

function runtime({ probe = false, failSave = false } = {}) {
  const calls = [];
  const currentBytes = new Uint8Array([2, 37, 80, 68, 70]);
  const command = { type: 'text-block.replace', commandId: 'clear', targetId: 'frame', payload: { semanticSourceId: 'source' } };
  const state = {
    id: 'session', documentHandle: 101, revision: 1, tainted: false,
    limits: { maxCommandsPerTransaction: 10, maxTransactionsPerSession: 100 },
    transactions: new Map(), resources: new Map(), bindings: new Map(),
    semanticBindings: new Map(), complexTexts: new Map(), pageEpochs: new Map([[0, 1]]),
    approvedComplexFrames: new Map(), emptyComplexFrameWitnesses: new Map(),
    contentGenerationSafety: new Map(), committedSnapshotBytes: new Uint8Array([1]),
    contentGenerationProbeBypass: probe, opacityPostprocessRequired: false,
  };
  const dependencies = {
    pdfEngineError: (code, message, details) => Object.assign(new Error(message), { code, details }),
    EngineErrorCode: { PDFIUM_FAILURE: 'pdfium-failure', SESSION_TAINTED: 'session-tainted', INTERNAL: 'internal' },
    CONTENT_REGENERATION_PROBE_LIMITS: { maxDocumentBytes: 1024 },
    sessionHasEmptyComplexTextFrame,
    canonicalSerialize: JSON.stringify,
    hashString: value => value,
    disposeDetachedDeletedObjects: () => {},
    preflightSessionTransaction: async () => [{ pageIndex: 0, command, complexText: true }],
    // This harness mutates an empty complex frame, not an eligible one-for-one
    // plain-text replacement. Keep it on the canonical validation path.
    captureOneToOneTextReplacementTopology: () => null,
    verifyOneToOneTextReplacementTopology: () => assert.fail('A complex frame cannot use the plain-text topology fast path'),
    releaseFidelityBaselineCache: () => {},
    applyPreparedCommand: () => {
      state.complexTexts.set('frame', { text: '' });
      state.emptyComplexFrameWitnesses.set('0:id', { formHandle: 201 });
      calls.push('mutate');
      return { stableId: 'frame', action: command.type, typeName: 'text', structuralReplacement: true };
    },
    invalidatePageContentGenerationSafety: () => {},
    sessionPageId: () => 'page-0',
    saveDocument: () => {
      calls.push('save');
      if (failSave) throw new Error('save failed');
      return currentBytes;
    },
    reloadSessionDocument: () => {
      calls.push('reload');
      state.emptyComplexFrameWitnesses.clear();
    },
    prepareComplexFrameValidation: async () => {
      calls.push('validate');
      assert.deepEqual(state.committedSnapshotBytes, currentBytes,
        'Empty-frame font validation must read the current generated PDF, not the pre-clear revision');
    },
    inspectSessionPage: () => { calls.push('rebind'); },
    effectsWithAuthoritativeAfterBindings: (_pdfium, session, effects) => {
      calls.push('publish-bindings');
      assert.ok(calls.includes('validate'));
      assert.deepEqual(session.committedSnapshotBytes, currentBytes);
      return effects.map(effect => ({ ...effect, afterBinding: { stableId: effect.stableId } }));
    },
    cancelFidelityBaselineWarmup: () => {},
    // Descriptor-cache bookkeeping is a no-op for this isolated harness.
    capturePageObjectHandles: () => null,
    captureCommitPaintBefore: () => null,
    commitPaintBounds: () => null,
    invalidateDescriptorCacheAfterPageMutation: () => null,
    dropDescriptorCache: () => {},
    dropRenderPageCache: () => {},
  };
  const apply = new Function(...Object.keys(dependencies), `${source.slice(taintStart, taintEnd)}; ${source.slice(start, end)}; return applySessionTransaction;`)(...Object.values(dependencies));
  const pdfium = {
    FPDF_LoadPage: () => 102,
    FPDF_ClosePage: () => { calls.push('close-page'); },
    FPDFPage_GenerateContent: () => true,
  };
  const request = { transactionId: 'empty', revision: 1, payload: { commands: [command] } };
  return { run: () => apply(pdfium, state, request), calls, state, currentBytes };
}

for (const options of [{}, { probe: true }]) {
  test(`current empty-frame snapshot precedes validation and binding publication ${JSON.stringify(options)}`, async () => {
    const harness = runtime(options);
    const result = await harness.run();
    assert.equal(result.committedRevision, 2);
    assert.equal(harness.calls.filter(value => value === 'save').length, 1, 'Reuse the existing transaction save');
    assert.ok(harness.calls.indexOf('close-page') < harness.calls.indexOf('validate'));
    assert.ok(harness.calls.indexOf('save') < harness.calls.indexOf('validate'));
    if (options.probe) {
      assert.equal(harness.calls.includes('publish-bindings'), false,
        'Private fidelity clones validate the current snapshot but do not publish UI bindings');
    } else {
      assert.ok(harness.calls.indexOf('validate') < harness.calls.indexOf('publish-bindings'));
    }
    const callCount = harness.calls.length;
    assert.equal(await harness.run(), result, 'Retry returns the exact recorded transaction');
    assert.equal(harness.calls.length, callCount);
  });
}

test('snapshot failure after mutation taints the session without publishing a revision', async () => {
  const harness = runtime({ failSave: true });
  await assert.rejects(harness.run, error => {
    assert.equal(error.code, 'session-tainted');
    assert.deepEqual(error.details, { originalCode: 'internal', originalMessage: 'save failed' });
    return true;
  });
  assert.equal(harness.state.tainted, true);
  assert.equal(harness.state.revision, 1);
  assert.equal(harness.state.transactions.size, 0);
  assert.equal(harness.calls.includes('validate'), false);
  assert.equal(harness.calls.includes('publish-bindings'), false);
});

test('fidelity clones retain snapshot bytes only for native verification that needs committed bytes', () => {
  assert.equal(sessionHasSnapshotDependentTextFrame({
    complexTexts: new Map([['empty-custom', { text: '', standardTextFrame: false }]]),
  }), true);
  assert.equal(sessionHasSnapshotDependentTextFrame({
    complexTexts: new Map([['empty-standard', { text: '', standardTextFrame: true }]]),
  }), false);
  assert.equal(sessionHasSnapshotDependentTextFrame({
    complexTexts: new Map([['nonempty-custom', { text: 'A', standardTextFrame: false }]]),
  }), false);
  assert.equal(sessionHasSnapshotDependentTextFrame({
    complexTexts: new Map([['base14', { text: 'A', base14Rich: true }]]),
  }), true);
  const probeStart = source.indexOf('async function probePageContentRegeneration(');
  const probeEnd = source.indexOf('\n\nfunction pageHasAnyTransparency(', probeStart);
  const probeSource = source.slice(probeStart, probeEnd);
  assert.match(probeSource, /if \(!sessionHasSnapshotDependentTextFrame\(cloneSession\)\) \{\s*cloneSession\.committedSnapshotBytes = null;/u);
});
