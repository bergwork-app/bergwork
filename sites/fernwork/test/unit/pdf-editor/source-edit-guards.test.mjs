import test from 'node:test';
import assert from 'node:assert/strict';
import { bundledFontPrograms, isFallbackFontProgram } from '../../../../../packages/pdf-editor/src/pdf-editor/text/bundled-font-programs.js';
import { readFileSync } from 'node:fs';
import { chosenFontResourceHashes } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { documentPageBox } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';
import { applyCharacterFormatting, createRichTextDocument, replaceRichTextPlainProjection } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { replaceRichTextDocumentWholeFont } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-whole-font.js';

const shellSource = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8',
) + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-coalescer.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-edit-commit.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/text/font-preview.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');
const workerSource = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url),
  'utf8',
);
const fontSelectorSource = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/font-selector-options.js', import.meta.url),
  'utf8',
);

function sourceFunction(source, name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${nextName}(`, start + 1);
  assert.notEqual(start, -1, `Missing function ${name}`);
  assert.notEqual(end, -1, `Missing function ${nextName}`);
  return source.slice(start, end);
}

// Review U5a, finding 2: a slice between two markers fails when a marker is missing (indexOf -1 would otherwise slice
// almost the whole source, and checks for presence would pass on nothing).
function sourceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + 1);
  assert.ok(start >= 0, `Missing start marker ${JSON.stringify(startMarker)}`);
  assert.ok(end > start, `Missing end marker ${JSON.stringify(endMarker)}`);
  return source.slice(start, end);
}

// Umbau U5a2: commitLiveSourceEdit builds its commands in buildSourceEditCommands (model/source-edit-commands.js, read
// above); the checks on the commit read both.
const sourceEditCommandBuilder = sourceBetween(shellSource,
  'async function buildSourceEditCommands(',
  '// Umbau U5a3: the commit of a live source edit',
);
// Umbau U5a3: the commit itself is createLiveSourceCommitter's function in model/live-source-committer.js (read last).
const liveSourceCommitter = sourceBetween(shellSource,
  '  return async function commitLiveSourceEdit(',
  '\n/** Umbau U5a3: the documents once the commit closed',
);
// Umbau U5a4: the coalescer (model/live-source-coalescer.js) and the commit core of updateTextEdit
// (model/text-edit-commit.js) are read last as well.
const liveSourceCoalescer = sourceBetween(shellSource,
  '  return function queueCoalescedSourceTransform(',
  '\n}\n',
);
const textEditCommit = sourceBetween(shellSource,
  '  return function updateTextEdit(sourceId, edit, options = {}) {',
  '\n}\n',
);

test('multi-selection native moves require canonical matrices and never fall back to bounds scaling', () => {
  // The function itself: up to the next one named here lay half the shell, Find and replace included.
  const implementation = sourceBetween(shellSource, 'async function commitLiveMultiMove(', '\n}\n');
  assert.match(implementation, /Transform target has no canonical PDF matrix/);
  assert.doesNotMatch(implementation, /bounds:\s*topLeftEditToPdfBounds/);
  assert.doesNotMatch(implementation, /FORM_DEEP_EDIT|sharedFormPolicy/);
});

test('nested Form child editing uses the Form writer while the untyped legacy command stays retired', () => {
  assert.match(workerSource, /EPDFFormObj_GetSharingInfo/);
  assert.match(workerSource, /EPDFFormObj_GenerateContent/);
  assert.match(workerSource, /nested-form-deep-edit-command-retired/);
  assert.doesNotMatch(workerSource, /nested-form-content-read-only/);
  assert.doesNotMatch(
    workerSource,
    /cloneTopLevelFormForEdit|locateNestedFormObjectByIndexes|supportsFormCloneOnWrite|cloneOnWrite/,
  );
  assert.doesNotMatch(shellSource, /sharedFormPolicy|clone-selected|edit-all/);
});

test('native deleted-object handles remain transaction-scoped on every exit path', () => {
  const preflight = sourceFunction(workerSource, 'preflightSessionTransaction', 'writePdfPoints');
  const insert = sourceFunction(workerSource, 'insertSessionObject', 'reorderTopLevelSessionObject');
  const apply = sourceFunction(workerSource, 'applyPreparedCommand', 'committedEffectInspectionError');
  const transaction = sourceFunction(workerSource, 'applySessionTransaction', 'renderSessionPage');

  assert.match(preflight, /transactionRestoreTargets/);
  assert.match(preflight, /Exact deleted-object handles are transaction-scoped/);
  assert.match(insert, /session\.deletedObjects\.delete\(command\.targetId\)/);
  assert.match(apply, /if \(item\.retainDeletedObjects\)/);
  assert.match(apply, /FPDFPageObj_Destroy\(object\.objectHandle\)/);
  assert.match(transaction, /catch \(error\) \{\s*disposeDetachedDeletedObjects\(pdfium, session\)/);
});

test('queued source edits retain their validated runtime and reject a closed captured session', () => {
  const commit = liveSourceCommitter;
  assert.match(commit, /queuedContext = options\.queuedCommitContext \|\| null/);
  assert.match(commit, /runtime = queuedContext\?\.runtime \|\| livePdfRuntimeRef\.current/);
  assert.match(commit, /doc = queuedContext\?\.doc \|\| activeDoc/);
  assert.match(commit, /runtime\.documentId !== doc\.id \|\| runtime\.ready !== true/);
  assert.match(commit, /if \(!queuedContext\) return false;[\s\S]*error\.code = 'session-closed';[\s\S]*throw error/);
  for (const kind of ['text', 'image', 'object']) {
    assert.match(shellSource, new RegExp(
      `commitLiveSourceEdit\\('${kind}'[\\s\\S]{0,500}queuedCommitContext: \\{ runtime, doc: activeDoc \\}`,
    ), `${kind} commits must carry the queue-owned session context`);
  }
});

test('a source commit waiting for persistence retains its session through viewport retirement', async () => {
  const start = shellSource.indexOf('return async function commitLiveSourceEdit(');
  const body = shellSource.indexOf(') {', start) + 3;
  const guardEnd = shellSource.indexOf('    const safety = liveRuntimeSafetyState(', body);
  assert.ok(start >= 0 && body > start && guardEnd > body);
  const mutableRef = { current: null };
  const commit = new Function('livePdfRuntimeRef', 'activeDoc', 'window',
    `return async options => { ${shellSource.slice(body, guardEnd)} return { runtime, doc }; };`)(
    mutableRef, { id: 'other-document' }, {},
  );
  let releaseBaseline;
  const baseline = new Promise(resolve => { releaseBaseline = resolve; });
  const enqueue = new Function('persistLiveUiBaseline', 'window', 'uid', 'refreshableBindingError', 'noteFailedChange', 'noteTakenBackChange',
    `${sourceFunction(shellSource, 'enqueueLiveNativeCommit', 'isLatestLiveEditCommit')} return enqueueLiveNativeCommit;`)(
    () => baseline, {}, () => 'captured-session-test', () => false, () => {}, () => {},
  );
  let persisted = 0;
  const runtime = { documentId: 'owned-document', kernel: {}, ready: true,
    pendingCommits: new Set(), persistUiState: async () => { persisted += 1; } };
  const doc = { id: runtime.documentId };
  mutableRef.current = runtime;
  const queuedCommitContext = { runtime, doc };
  const pending = enqueue(runtime, () => commit({ queuedCommitContext }), doc);
  await Promise.resolve();
  mutableRef.current = { documentId: 'new-document', kernel: {}, ready: true };
  releaseBaseline();
  assert.deepEqual(await pending, { runtime, doc });
  assert.equal(persisted, 1);
  runtime.ready = false;
  await assert.rejects(enqueue(runtime, () => commit({ queuedCommitContext }), doc),
    error => error.code === 'session-closed');
  assert.equal(persisted, 1, 'a closed captured session must not persist a successful optimistic edit');
});

test('same-session standard FreeText authorization follows native object lifetime', () => {
  const annotationApply = sourceFunction(
    workerSource,
    'applySessionAnnotation',
    'replaceSessionImage',
  );
  const snapshotRestore = sourceFunction(
    workerSource,
    'restoreSessionDocumentSnapshot',
    'exportDocumentWithAppliedRedactions',
  );
  const documentReload = sourceFunction(
    workerSource,
    'reloadSessionDocument',
    'restoreSessionDocumentSnapshot',
  );

  assert.match(annotationApply, /removedStandardFreeTextObjectNumbers/);
  assert.match(annotationApply, /EPDFAnnot_GetObjectNumber\(removedAnnotation\)/);
  assert.match(annotationApply, /FPDFPage_RemoveAnnot[\s\S]*standardFreeTextObjectNumbers\?\.delete\(objectNumber\)/);
  assert.match(snapshotRestore, /standardFreeTextObjectNumbers\?\.clear\(\)/);
  assert.match(documentReload, /standardFreeTextObjectNumbers\?\.clear\(\)/);
  assert.doesNotMatch(annotationApply, /standardFreeTextObjectNumbers\?\.clear\(\)/);
});

test('normal native transactions never promote a serialized forward document', () => {
  assert.doesNotMatch(workerSource, /verifiedForwardPromotions|takeVerifiedForwardPromotion|commitVerifiedForwardPromotion/);
});

test('native clipboard snapshots own embedded font programs without requiring uploaded kernel resources', () => {
  const start = shellSource.indexOf('const copySelection = useCallback(');
  const end = shellSource.indexOf('const pasteSelectionSnapshot = useCallback(', start);
  assert.notEqual(start, -1, 'Missing copySelection');
  assert.notEqual(end, -1, 'Missing pasteSelectionSnapshot');
  const copySelection = shellSource.slice(start, end);

  assert.match(copySelection, /checkpointToPdfSnapshotResource\(runtime\.engine\)/u);
  assert.match(copySelection, /snapshot\.bindings\.find\(binding => binding\.stableId === item\.stableId\)/u);
  assert.doesNotMatch(
    copySelection,
    /binding\.complexText\?\.fontResourceHashes[\s\S]*fontHashes\.add/u,
  );
  // An uploaded or chosen font goes along, the engine's own fallback fonts do not: the kernel has none of them.
  assert.match(copySelection, /of chosenFontResourceHashes\(source\)\) fontHashes\.add/u);
});

test('non-retained deletes forget only their own live binding before structural rebind', () => {
  const cleanupSource = sourceFunction(
    workerSource,
    'removeDeletedSessionObjectState',
    'applyPreparedCommand',
  );
  const cleanup = Function(`return (${cleanupSource.trim()})`)();
  const session = {
    bindings: new Map([['deleted', { stableId: 'deleted' }], ['sibling', { stableId: 'sibling' }]]),
    complexTexts: new Map([['deleted', { text: 'same' }], ['sibling', { text: 'same' }]]),
  };
  cleanup(session, 'deleted');
  assert.deepEqual([...session.bindings.keys()], ['sibling']);
  assert.deepEqual([...session.complexTexts.keys()], ['sibling']);

  const apply = sourceFunction(workerSource, 'applyPreparedCommand', 'committedEffectInspectionError');
  const retainedStart = apply.indexOf('if (item.retainDeletedObjects)');
  const nonRetainedStart = apply.indexOf('} else {', retainedStart);
  const retainedBranch = apply.slice(retainedStart, nonRetainedStart);
  const nonRetainedBranch = apply.slice(
    nonRetainedStart,
    apply.indexOf('return {', nonRetainedStart),
  );
  assert.doesNotMatch(retainedBranch, /removeDeletedSessionObjectState/);
  assert.match(nonRetainedBranch, /removeDeletedSessionObjectState\(session, command\.targetId\)/);
});

test('embedded font extraction uses the shipped four-argument PDFium ABI and validates font magic', () => {
  const registration = sourceFunction(workerSource, 'putSessionResource', 'reusableFontEmbeddingPolicy');
  const policy = sourceFunction(workerSource, 'reusableFontEmbeddingPolicy', 'extractReusableFontProgram');
  const implementation = sourceFunction(workerSource, 'extractReusableFontProgram', 'extractSessionFontResource');
  assert.match(implementation, /FPDFFont_GetFontData\(font, 0, 0, outLength\)/);
  assert.match(implementation, /FPDFFont_GetFontData\(font, ptr, byteLength, outLength\)/);
  assert.match(implementation, /signature !== 'OTTO'/);
  assert.match(implementation, /signature !== 'ttcf'/);
  assert.match(implementation, /bytes\[0\] === 0 && bytes\[1\] === 1/);
  assert.match(policy, /fsType & 0x0002/);
  assert.match(policy, /fsType & 0x0004/);
  assert.match(policy, /fsType & 0x0008/);
  assert.match(policy, /fsType & 0x0200/);
  assert.match(implementation, /does not permit reuse in editable text/);
  assert.match(registration, /reusableFontEmbeddingPolicy\(bytes\)/);
  assert.match(registration, /does not permit reuse in editable text/);
  const extraction = sourceFunction(workerSource, 'extractSessionFontResource', 'markedComplexFrameXObjectNames');
  assert.match(extraction, /await prepareComplexFrameValidation/);
  assert.match(extraction, /frame\?\.fontResourceHashes/);
  assert.match(extraction, /frameResource\.bytes\.slice\(\)/);
  assert.match(extraction, /descriptor\.textFrame === true && descriptor\.complexText === true/);
  assert.match(extraction, /descriptor\.requestedFontResourceHash[\s\S]*descriptor\.usedFontResourceHashes/);
  assert.match(extraction, /unicodeMappingRequired:[\s\S]*!sfntHasTable/);
  assert.match(extraction, /ownedHashes\.includes\(frameHash\)/);
  assert.match(workerSource, /case EngineRequestType\.EXTRACT_FONT_RESOURCE:[\s\S]*result = await extractSessionFontResource/);
  const rehydration = sourceFunction(workerSource, 'rehydrateComplexTextFontResources', 'releaseSessionResource');
  assert.match(rehydration, /FPDFFormObj_CountObjects/);
  assert.match(rehydration, /extractReusableFontProgram/);
  assert.match(rehydration, /expectedFamilies/);
  assert.match(rehydration, /fontFamilyIdentityKey\(family\)/);
  assert.match(rehydration, /fontFamilyIdentityKey\(program\.family\)/);
  const familyIdentity = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/text/font-family-identity.js', import.meta.url), 'utf8');
  assert.match(familyIdentity, /\.replace\(\/regular\$\/u, ''\)/);
  assert.doesNotMatch(familyIdentity, /bold\|italic\|oblique/);
  assert.doesNotMatch(rehydration, /bold\|italic\|oblique/);
  assert.match(rehydration, /putSessionResource/);
  const complexFrame = sourceFunction(workerSource, 'createComplexTextForm', 'pageObjectTypeName');
  assert.match(complexFrame, /initiallyUsedFontIndices/);
  assert.match(complexFrame, /resources = initiallyUsedFontIndices\.map\(index => resources\[index\]\)/);
  assert.match(complexFrame, /const usedFontIndices = usedComplexFontMetadata\(shaped\.glyphs, resources\)\.indices/);
  assert.match(complexFrame, /shapeComplexFrameBeforeWriting\(replacementText, resources/);
  assert.match(complexFrame, /FontFamilies', JSON\.stringify\(resources\.map/);
  assert.match(complexFrame, /UsedFontResourceHashes/);
  assert.match(complexFrame, /embeddedFontResourceHashes: Object\.freeze\(resources\.map/);
  const fontImportStart = shellSource.indexOf('const importTextFontFromPdf');
  const fontImportEnd = shellSource.indexOf('const updateImageEdit', fontImportStart);
  assert.ok(fontImportStart >= 0 && fontImportEnd > fontImportStart);
  const fontImport = shellSource.slice(fontImportStart, fontImportEnd);
  assert.match(fontImport, /extracted\.unicodeMappingRequired === true[\s\S]*deriveTrueTypeCmap/);
  assert.doesNotMatch(fontImport, /verifiedMappings\.length \? deriveTrueTypeCmap/);
  const approval = sourceFunction(workerSource, 'prepareComplexFrameValidation', 'releaseSessionResource');
  assert.match(approval, /await initializeComplexTextShaper\(\);[\s\S]*await rehydrateComplexTextFontResources/);
  const descriptor = sourceFunction(workerSource, 'pageObjectDescriptor', 'appendDescriptorWithFormChildren');
  assert.match(descriptor, /descriptor\.fontResourceHashes = textFrameFontResourceHashes\.filter/);
  assert.match(descriptor, /descriptor\.frameResourceId = textFrameResourceId/);
  const preflight = sourceFunction(workerSource, 'preflightSessionTransaction', 'writePdfPoints');
  assert.match(preflight, /rehydrateComplexTextFontResources\([\s\S]*fontFamilies: matchedTextFrame\.fontFamilies/);
  assert.match(preflight, /fontResourceHashes: matchedTextFrame\.fontResourceHashes/);
  assert.match(preflight, /frameResourceId: matchedTextFrame\.frameResourceId/);
  assert.match(preflight, /semanticText: String\(matchedTextFrame\.text \?\? ''\)/);
  assert.match(preflight, /block: matchedTextFrame\.block/);
  const liveInspectorProjection = sourceFunction(shellSource, 'liveInspectorTextFrameItem', 'inspectorLayers');
  assert.match(liveInspectorProjection, /pdfiumRuntime\?\.documentId !== doc\.id/);
  assert.match(liveInspectorProjection, /selected\.pageId !== pageId/);
  assert.match(liveInspectorProjection, /richTextCapability === 'verified-base14-rich-v1'/);
  assert.match(liveInspectorProjection, /descriptor\?\.textFrame !== true && !verifiedBase14Original/);
  const semanticBindingStart = shellSource.indexOf('const bindSemanticTextTarget =');
  const semanticBindingEnd = shellSource.indexOf('const executeNativePageTopology =', semanticBindingStart);
  const semanticBinding = shellSource.slice(semanticBindingStart, semanticBindingEnd);
  assert.match(semanticBinding, /needsSelectedBase14Proof/);
  assert.match(semanticBinding, /sourceFontHasStandardVariants\(item\)/);
  assert.match(semanticBinding, /richTextCapability !== 'verified-base14-rich-v1'/);
  assert.match(workerSource, /result = await bindSessionSemanticTextWithCapabilities/);
  assert.match(workerSource, /verifiedCanonicalBase14TextObjectEvidence[\s\S]*projectBase14TextSourceEvidence/);
  const inspectorProjection = sourceFunction(shellSource, 'inspectorLayers', 'Inspector');
  assert.match(inspectorProjection, /liveStableId: liveItem\.stableId/);
  assert.match(inspectorProjection, /fontResourceHashes: \[\.\.\.\(liveItem\.fontResourceHashes \|\| \[\]\)\]/);
  assert.match(inspectorProjection, /frameResourceId: liveItem\.frameResourceId \|\| ''/);
});

test('Inspector projects frame fonts only from the exact current native session descriptor', () => {
  const implementation = sourceFunction(shellSource, 'liveInspectorTextFrameItem', 'inspectorLayers');
  const makeHelper = new Function(
    'resolveLiveStableId',
    'liveObjectDescriptor',
    'sessionObjectToSceneObject',
    'documentPageBox',
    `return (${implementation.replace(/^function liveInspectorTextFrameItem/u, 'function')});`,
  );
  const descriptor = {
    stableId: 'frame-a', textFrame: true, complexText: true,
    fontResourceHashes: ['verified-hash'], frameResourceId: 'verified-frame',
  };
  const helper = makeHelper(
    (_runtime, sourceId) => sourceId === 'page-a:txt:native:frame-a' ? 'frame-a' : '',
    (inspection, stableId) => inspection?.objects?.find(item => item.stableId === stableId) || null,
    value => ({ ...value }),
    documentPageBox,
  );
  const doc = { id: 'doc-a', pages: [{ id: 'page-a', height: 792 }] };
  const runtime = {
    documentId: 'doc-a',
    pageInspections: new Map([['page-a', { objects: [descriptor, { ...descriptor, stableId: 'frame-b' }] }]]),
  };
  const selected = {
    type: 'text', pageId: 'page-a', sourceId: 'page-a:txt:native:frame-a',
    item: { textFrame: false, fontResourceHashes: [] },
  };
  assert.deepEqual(helper(doc, 'page-a', selected, runtime)?.fontResourceHashes, ['verified-hash']);
  const originalBase14 = {
    stableId: 'frame-a', typeName: 'text', nativeTypeName: 'text',
    textFrame: false, complexText: false, richTextCapability: 'verified-base14-rich-v1',
    richTextDocument: { version: 1, text: 'Base14' },
  };
  const originalRuntime = {
    ...runtime,
    pageInspections: new Map([['page-a', { objects: [originalBase14] }]]),
  };
  assert.equal(helper(doc, 'page-a', selected, originalRuntime)?.richTextCapability,
    'verified-base14-rich-v1');
  assert.equal(helper(doc, 'page-a', selected, {
    ...originalRuntime,
    pageInspections: new Map([['page-a', { objects: [{ ...originalBase14, richTextCapability: '' }] }]]),
  }), null);
  assert.equal(helper(doc, 'page-a', selected, { ...runtime, documentId: 'doc-b' }), null);
  assert.equal(helper(doc, 'page-b', selected, runtime), null);
  assert.equal(helper(doc, 'page-a', selected, {
    ...runtime,
    pageInspections: new Map([['page-a', { objects: [{ ...descriptor, textFrame: false }] }]]),
  }), null);
  assert.equal(runtime.pageInspections.get('page-a').objects[1].stableId, 'frame-b');
});

test('verified complex Form fonts are provenance while new uploads stay transaction dependencies', () => {
  const identitySource = sourceFunction(shellSource, 'textFontIdentity', 'complexTextTransactionFontDependencies');
  const dependencySource = sourceFunction(
    shellSource,
    'complexTextTransactionFontDependencies',
    'deletionSnapshotFromDescriptor',
  );
  const textFontIdentity = Function(`return (${identitySource.trim()})`)();
  const dependencies = Function(
    'textFontIdentity', 'chosenFontResourceHashes',
    `return (${dependencySource.trim()});`,
  )(textFontIdentity, chosenFontResourceHashes);
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const c = 'c'.repeat(64);
  const verified = {
    textFrame: true,
    complexText: true,
    nativeTypeName: 'form',
    fontResourceHashes: [a, b],
  };
  const previous = { fontOverride: true, fontResourceHash: a, fontResourceHashes: [a, b] };

  assert.deepEqual(
    dependencies({ ...previous, text: '' }, previous, verified),
    { fontResourceHashes: [], fontResourceHash: '' },
  );
  assert.deepEqual(
    dependencies({ ...previous, fontResourceHash: c, fontResourceHashes: [a, b, c] }, previous, verified),
    { fontResourceHashes: [c], fontResourceHash: c },
  );
  assert.deepEqual(
    dependencies({ ...previous, fontResourceHashes: [a, b, c] }, previous, verified),
    { fontResourceHashes: [c], fontResourceHash: '' },
  );
  assert.deepEqual(
    dependencies(previous, previous, { ...verified, complexText: false }),
    { fontResourceHashes: [a, b], fontResourceHash: a },
  );
  assert.deepEqual(
    dependencies(previous, previous, { ...verified, nativeTypeName: 'text' }),
    { fontResourceHashes: [a, b], fontResourceHash: a },
  );

  // A draft of 0.1.2 names all five fallback fonts, the frame has only those its text needs: the engine loads them itself.
  const [latin, arabic] = bundledFontPrograms().filter(entry => isFallbackFontProgram(entry.sha256)).map(entry => entry.sha256);
  const draft = { ...previous, fontResourceHashes: [a, latin, arabic] };
  assert.deepEqual(dependencies({ ...draft, text: 'more' }, draft, { ...verified, fontResourceHashes: [a, latin] }),
    { fontResourceHashes: [], fontResourceHash: '' });
  // Chosen by the user now, it stays asked for.
  assert.deepEqual(dependencies({ ...draft, fontResourceHash: arabic }, draft, { ...verified, fontResourceHashes: [a, latin] }),
    { fontResourceHashes: [arabic], fontResourceHash: arabic });
  // Arabic letters in the text: its formatting names the font they are written in. The engine put it there, nobody uploaded it.
  const mixed = { ...draft, richTextDocument: { fontResources: [{ kind: 'embedded', resourceId: a }, { kind: 'embedded', resourceId: arabic }] } };
  assert.deepEqual(chosenFontResourceHashes(mixed), [a]);
  assert.deepEqual(chosenFontResourceHashes(draft), [a]);
  assert.deepEqual(chosenFontResourceHashes({ fontResourceHash: b }), [b]);
  assert.deepEqual(chosenFontResourceHashes(), []);

  const kernelSource = readFileSync(
    new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js', import.meta.url),
    'utf8',
  );
  assert.match(kernelSource, /PDF transaction resource is unavailable: \$\{hash\}/);
});

test('only worker-registered complex text Forms can retain a native text binding', () => {
  const implementation = sourceFunction(shellSource, 'resolveLiveStableId', 'createLiveSourceCommitter');
  const inspection = sourceFunction(workerSource, 'inspectSessionPage', 'readSessionBindingAtLocator');
  assert.match(
    implementation,
    /kind === 'text' && pinnedObject\.typeName === 'form' && pinnedObject\.complexText === true/,
  );
  assert.doesNotMatch(
    implementation,
    /edit\.textBlock === true && pinnedObject\.typeName === 'form'/,
  );
  assert.match(inspection, /session\.complexTexts\.get\(descriptor\.stableId\)/);
  assert.match(inspection, /descriptor\.complexText = true/);
});

test('uploaded font face detection tokenizes joined BoldItalic family names', () => {
  const implementation = sourceFunction(shellSource, 'fontTraits', 'closestFontKey');
  assert.match(implementation, /\(\[a-z\]\)\(\[A-Z\]\)/);
  assert.match(implementation, /semi\[-\\s\]\?bold/);
  assert.match(implementation, /italic\|oblique\|kursiv/);
});

test('created Text requires actual uploaded faces while annotation Signatures keep standard AP fonts', () => {
  const annotationStart = shellSource.indexOf("{(layer.item.type === 'text' || layer.item.type === 'signature') && (");
  const annotationEnd = shellSource.indexOf("{layer.item.type === 'image' && (", annotationStart);
  const annotationControls = shellSource.slice(annotationStart, annotationEnd);
  assert.match(annotationControls, /<FontSelect[\s\S]*?uploadedFontSelectionPatch/u);
  assert.match(annotationControls,
    // A text box written as FreeText (freeTextHost, way A) is created text too: it lists uploaded fonts.
    /uploadedFonts=\{layer\.item\.type === 'text' && \(layer\.item\.annotationIndex == null \|\| layer\.item\.freeTextHost === true\) \? \(doc\.fontCatalog \|\| \[\]\) : \[\]\}/u);
  assert.match(annotationControls, /Bold[\s\S]*?canToggleRealFontVariant|canToggleRealFontVariant[\s\S]*?Bold/u);
  assert.match(annotationControls, /Italic[\s\S]*?canToggleRealFontVariant|canToggleRealFontVariant[\s\S]*?Italic/u);
  // Since PDF-A18 one ToggleGroup builds a { fontWeight } or { fontStyle } patch and routes it through the uploaded faces.
  assert.match(annotationControls, /\{ fontWeight: next\.includes\('bold'\)[\s\S]*?\{ fontStyle: next\.includes\('italic'\)/u);
  assert.match(annotationControls, /uploadedFontStylePatch\(doc\.fontCatalog \|\| \[\], layer\.item, patch\)/u);
  assert.match(annotationControls, /Upload the matching regular or bold face to enable this style\./u);
});

test('typed Signature aliases use their declared PDF face and committed native AP preview', () => {
  assert.match(fontSelectorSource, /id: 'impact', get label\(\) \{ return tr\("Headline \(Helvetica Bold\)"\); \}[\s\S]*pdf: 'helveticaBold'/u);
  assert.match(fontSelectorSource, /id: 'script', get label\(\) \{ return tr\("Signature \(Times Italic\)"\); \}[\s\S]*pdf: 'timesItalic'/u);
  const nativeFont = sourceFunction(shellSource, 'pdfiumStandardFontForTextLike', 'pdfiumStandardFontNameForTextLike');
  assert.match(nativeFont, /const key = fontOption\(requestedKey\)\.pdf/u);
  assert.match(nativeFont, /timesRoman: 8/u);
  // Umbau U5b3: fontFamilyForText moved into text/font-preview.js; the slice ends at the shell's next declaration.
  const preview = sourceBetween(shellSource, 'function fontPreviewStyleForTextLike(', '\nconst UPLOADED_FONT_OPTION_PREFIX');
  assert.match(preview, /fontOption\(fontKeyWithTraits\(/u);
  assert.match(preview, /\/bold\/u\.test\(face\)/u);
  assert.match(preview, /\/italic\|oblique\/u\.test\(face\)/u);
  const annotation = sourceFunction(shellSource, 'AnnotationObject', 'signatureImageFromDraw');
  assert.match(annotation, /nativeAppearanceBacked = isTextLike && ann\.liveCommitted === true && ann\.annotationIndex != null/u);
  // A drawn shape carries its opacity in its own picture, so it is on the same side of the condition.
  assert.match(annotation, /opacity: importedCustomFreeText \|\| nativeAppearanceBacked \|\| DRAWN_SHAPE_TYPES\.has\(ann\.type\) \? 1/u);
  assert.match(annotation, /nativeAppearanceBacked[\s\S]*<LazyImageBitmap/u);
});

test('uploaded browser font previews are bound through the real PdfPage and text editors', () => {
  const page = sourceFunction(shellSource, 'PdfPage', 'textGeometryFromPdfItem');
  assert.match(page, /uploadedPreviewFamilies = null/u);
  assert.match(page, /uploadedPreviewStatuses = null/u);
  assert.match(page, /<MemoTextItem[\s\S]*uploadedPreviewFamilies=\{uploadedPreviewFamilies\}/u);
  assert.match(page, /<TextEditObject[\s\S]*uploadedPreviewFamilies=\{uploadedPreviewFamilies\}/u);
  assert.match(page, /<AnnotationObject[\s\S]*uploadedPreviewFamilies=\{uploadedPreviewFamilies\}/u);
  const status = sourceFunction(shellSource, 'uploadedFontPreviewStatus', 'fontFamilyForText');
  assert.match(status, /Loading exact embedded font preview/u);
  assert.match(status, /Browser preview unavailable\. The exported PDF still uses the embedded font\./u);
});

test('created Text commits carry canonical rich runs forward and backward', () => {
  const definition = sourceFunction(shellSource, 'verifiedCreatedTextRichSeed', 'createdTextInverseRichDocument');
  const project = new Function('snapshotsEqual', 'FONT_OPTIONS', 'fontOption', 'fontKeyWithTraits', 'richFontResourcesFromCatalog',
    'base14RichResources', 'replaceRichTextPlainProjection', 'createRichTextDocument',
    'applyCharacterFormatting', 'replaceRichTextDocumentWholeFont', `${definition}; return createdTextRichDocumentForCommit;`)(
    (left, right) => JSON.stringify(left) === JSON.stringify(right),
    [{ id: 'helvetica' }, { id: 'times' }, { id: 'timesBold' }, { id: 'timesItalic' }, { id: 'timesBoldItalic' }], key => ({
      times: { pdf: 'timesRoman' }, timesBold: { pdf: 'timesBold' }, timesItalic: { pdf: 'timesItalic' },
      timesBoldItalic: { pdf: 'timesBoldItalic' },
      helvetica: { pdf: 'helvetica' },
    }[key] || { pdf: 'helvetica' }),
    (key, weight, style) => {
      const family = key.startsWith('times') ? 'times' : 'helvetica';
      const bold = weight == null ? /Bold/u.test(key) : String(weight) === '700';
      const italic = style == null ? /Italic/u.test(key) : String(style) === 'italic';
      return `${family}${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}`;
    },
    catalog => catalog.flatMap(entry => entry?.hash && entry?.richTextFace?.family ? [{
      resourceId: entry.hash, kind: 'embedded', ...entry.richTextFace,
    }] : []),
    () => [
      { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' },
      { resourceId: 'base14:Times-Roman', kind: 'base14', family: 'Times', weight: '400', style: 'normal' },
      { resourceId: 'base14:Times-Bold', kind: 'base14', family: 'Times', weight: '700', style: 'normal' },
      { resourceId: 'base14:Times-Italic', kind: 'base14', family: 'Times', weight: '400', style: 'italic' },
      { resourceId: 'base14:Times-BoldItalic', kind: 'base14', family: 'Times', weight: '700', style: 'italic' },
    ],
    replaceRichTextPlainProjection, createRichTextDocument, applyCharacterFormatting, replaceRichTextDocumentWholeFont,
  );
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const resources = [
    { resourceId: a, kind: 'embedded', family: 'A', weight: '400', style: 'normal' },
    { resourceId: b, kind: 'embedded', family: 'B', weight: '700', style: 'normal' },
  ];
  const document = { version: 1, ...createRichTextDocument({ text: 'ABCD', fontResources: resources,
    defaultCharacterStyle: { ...resources[0], fontSize: 18, color: '#111111ff' },
    runs: [
      { start: 0, end: 2, style: { ...resources[0], fontSize: 18, color: '#111111ff' } },
      { start: 2, end: 4, style: { ...resources[1], fontSize: 18, color: '#111111ff' } },
    ] }) };
  const previous = { text: 'ABCD', fontSize: 18, color: '#111111', fontResourceHash: a, richTextDocument: document };
  const replaced = project(previous, { ...previous, text: 'ABxCD' });
  assert.equal(replaced.text, 'ABxCD');
  assert.equal(replaced.runs[0].style.resourceId, a);
  assert.equal(replaced.runs.at(-1).style.resourceId, b);
  const colored = project({ ...previous, richTextDocument: replaced, text: replaced.text },
    { ...previous, richTextDocument: replaced, text: replaced.text, color: '#1457d9', fontSize: 22 });
  assert.ok(colored.runs.every(run => run.style.color === '#1457d9ff' && run.style.fontSize === 22));
  assert.equal(colored.defaultCharacterStyle.color, '#1457d9ff');
  assert.equal(colored.defaultCharacterStyle.fontSize, 22);
  const times = { resourceId: 'base14:Times-Roman', kind: 'base14', family: 'Times', weight: '400', style: 'normal' };
  const switched = project({ ...previous, fontKey: '', fontFamily: 'A' }, {
    ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '',
  });
  assert.ok(switched.runs.every(run => run.style.resourceId === times.resourceId));
  assert.equal(switched.defaultCharacterStyle.resourceId, times.resourceId);
  const timesBold = project({ ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '' }, {
    ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '', fontWeight: '700', fontStyle: 'normal',
  });
  assert.ok(timesBold.runs.every(run => run.style.resourceId === 'base14:Times-Bold'));
  const timesBoldItalic = project({ ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '', fontWeight: '700', fontStyle: 'normal', richTextDocument: timesBold }, {
    ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '', fontWeight: '700', fontStyle: 'italic', richTextDocument: timesBold,
  });
  assert.ok(timesBoldItalic.runs.every(run => run.style.resourceId === 'base14:Times-BoldItalic'));
  const timesItalic = project({ ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '', fontWeight: '700', fontStyle: 'italic', richTextDocument: timesBoldItalic }, {
    ...previous, fontKey: 'times', fontFamily: 'Times', fontResourceHash: '', fontWeight: '400', fontStyle: 'italic', richTextDocument: timesBoldItalic,
  });
  assert.ok(timesItalic.runs.every(run => run.style.resourceId === 'base14:Times-Italic'));
  assert.throws(() => project(previous, {
    ...previous, fontResourceHash: 'c'.repeat(64), richTextFontResources: [],
  }), /not verified/u);
  assert.throws(() => project(previous, {
    ...previous, fontKey: 'invented-font', fontResourceHash: '', richTextAvailableFontResources: [],
  }), /not verified/u);
  const uploaded = 'c'.repeat(64);
  const regularCatalog = [{ hash: a, richTextFace: { family: 'A', weight: '400', style: 'normal' } }];
  const seeded = project({ text: 'ABCD', fontSize: 18, color: '#111111', fontResourceHash: a }, {
    text: 'ABCD', fontSize: 18, color: '#1457d9', fontResourceHash: a,
  }, regularCatalog, true);
  assert.equal(seeded.text, 'ABCD');
  assert.ok(seeded.runs.every(run => run.style.resourceId === a && run.style.color === '#1457d9ff'));
  assert.equal(project({ text: 'ABCD', fontResourceHash: a }, { text: 'ABCD', fontResourceHash: a }, regularCatalog), null);
  assert.throws(() => project({ text: 'ABCD', fontResourceHash: a }, { text: 'ABCD', fontResourceHash: a }, [], true), /current font face is not verified/u);
  const seededEight = project({ text: 'ABCD', fontSize: 18, color: '#11223380', fontResourceHash: a }, {
    text: 'ABCD', fontSize: 18, color: '#11223380', fontResourceHash: a,
  }, regularCatalog, true);
  assert.equal(seededEight.defaultCharacterStyle.color, '#11223380');
  assert.throws(() => project({ text: 'ABCD', fontSize: 18, color: 'blue', fontResourceHash: a }, {
    text: 'ABCD', fontSize: 18, color: 'blue', fontResourceHash: a,
  }, regularCatalog, true), /color is not canonical/u);
  const uploadedDocument = project(previous, {
    ...previous, fontKey: '', fontFamily: 'Verified Upload', fontResourceHash: uploaded,
  }, [{ hash: uploaded, richTextFace: { family: 'Verified Upload', weight: '400', style: 'normal' } }]);
  assert.ok(uploadedDocument.runs.every(run => run.style.resourceId === uploaded));
  assert.equal(uploadedDocument.defaultCharacterStyle.family, 'Verified Upload');
  assert.throws(() => project(previous, {
    ...previous, fontKey: '', fontFamily: 'Unverified Upload', fontResourceHash: uploaded,
  }, [{ hash: uploaded, richTextFace: { family: '', weight: '400', style: 'normal' } }]), /not verified/u);
  const inverseDefinition = sourceFunction(shellSource, 'verifiedCreatedTextRichSeed', 'commitLiveAnnotation')
    .replace(/\n\s*async\s*$/u, '\n');
  const inverse = new Function('richFontResourcesFromCatalog', 'FONT_OPTIONS', 'fontKeyWithTraits', 'fontOption',
    'base14RichResources', 'createRichTextDocument', `${inverseDefinition}; return createdTextInverseRichDocument;`)(
    catalog => catalog.flatMap(entry => entry?.hash && entry?.richTextFace?.family ? [{ resourceId: entry.hash, kind: 'embedded', ...entry.richTextFace }] : []),
    [{ id: 'helvetica' }], () => 'helvetica', () => ({ pdf: 'helvetica' }),
    () => [{ resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' }],
    createRichTextDocument,
  );
  assert.strictEqual(inverse(previous), document);
  assert.equal(inverse({}), null);
  const seededInverse = inverse({ text: 'ABCD', fontSize: 18, color: '#11223380', fontResourceHash: a }, regularCatalog, true);
  assert.equal(seededInverse.defaultCharacterStyle.color, '#11223380');
  assert.ok(seededInverse.runs.every(run => run.style.resourceId === a));
  const commit = sourceFunction(shellSource, 'commitLiveAnnotation', 'usePdfiumSessionRuntime');
  assert.match(commit, /TEXT_BLOCK_REPLACE[\s\S]*forwardRichTextDocument[\s\S]*inverseRichTextDocument/u);
  assert.match(commit, /currentNativeObject[\s\S]*complexTextTransactionFontDependencies\(annotation, previous \|\| \{\}, currentNativeObject\)[\s\S]*complexTextTransactionFontDependencies\(previous \|\| \{\}, previous \|\| \{\}, currentNativeObject\)[\s\S]*fontResourceHash: forwardFontDependencies\.fontResourceHash[\s\S]*fontResourceHash: inverseFontDependencies\.fontResourceHash/u);
  assert.doesNotMatch(commit, /Change text frame content or layout and opacity in separate gestures/u);
  assert.match(commit, /if \(reflowTextFrame\)[\s\S]*TEXT_BLOCK_REPLACE[\s\S]*if \(textLike && annotation\.opacity !== previous\?\.opacity\)[\s\S]*OBJECT_SET_PROPERTIES/u);
  assert.match(commit, /committedObject\.complexText === true[\s\S]*richTextDocument: committedObject\.richTextDocument/u);
});

test('standard PDF face traits canonicalize every family and legacy alias in both directions', () => {
  const implementation = sourceFunction(shellSource, 'fontKeyWithTraits', 'pdfFontForTextLike');
  const pdfFaces = {
    helvetica: 'helvetica', helveticaBold: 'helveticaBold', helveticaItalic: 'helveticaItalic',
    helveticaBoldItalic: 'helveticaBoldItalic', times: 'timesRoman', timesBold: 'timesBold',
    timesItalic: 'timesItalic', timesBoldItalic: 'timesBoldItalic', courier: 'courier',
    courierBold: 'courierBold', courierItalic: 'courierItalic', courierBoldItalic: 'courierBoldItalic',
    script: 'timesItalic', impact: 'helveticaBold',
  };
  const canonicalize = new Function('fontOption', `${implementation}; return fontKeyWithTraits;`)(
    key => ({ pdf: pdfFaces[key] || 'helvetica' }),
  );
  for (const family of ['helvetica', 'times', 'courier']) {
    assert.equal(canonicalize(family, '400', 'normal'), family);
    assert.equal(canonicalize(family, '700', 'normal'), `${family}Bold`);
    assert.equal(canonicalize(family, '400', 'italic'), `${family}Italic`);
    assert.equal(canonicalize(family, '700', 'italic'), `${family}BoldItalic`);
  }
  assert.equal(canonicalize('script'), 'timesItalic');
  assert.equal(canonicalize('script', '400', 'normal'), 'times');
  assert.equal(canonicalize('impact'), 'helveticaBold');
  assert.equal(canonicalize('impact', '400', 'normal'), 'helvetica');
  const selectSource = sourceFunction(shellSource, 'textFontSelectValue', 'uploadedFontSelectionPatch');
  const selectValue = new Function(
    'uploadedFontOptionValue', 'isPdfJsInternalFontName', 'sourceFontHasStandardVariants', 'fontKeyWithTraits',
    `${selectSource}; return textFontSelectValue;`,
  )(
    hash => `uploaded-font:${hash}`,
    () => false,
    () => false,
    canonicalize,
  );
  assert.equal(selectValue({ fontKey: 'script' }), 'timesItalic');
  assert.equal(selectValue({ fontKey: 'script', fontWeight: '700', fontStyle: 'italic' }), 'timesBoldItalic');
  assert.equal(selectValue({ fontKey: 'script', fontWeight: '400', fontStyle: 'normal' }), 'times');
  assert.equal(selectValue({ fontKey: 'impact', fontWeight: '400', fontStyle: 'italic' }), 'helveticaItalic');
  assert.equal(selectValue({ fontResourceHash: 'a'.repeat(64), fontKey: 'script' }), `uploaded-font:${'a'.repeat(64)}`);
  assert.equal(selectValue({ sourceFontName: 'ExactOriginal', fontOverride: false }), 'original-pdf-font:ExactOriginal');
  // Umbau U5b3: uploadedFontPreviewStatus and fontFamilyForText, which followed it, moved into text/font-preview.js.
  const previewImplementation = sourceBetween(shellSource, 'function fontPreviewStyleForTextLike(', '\nconst UPLOADED_FONT_OPTION_PREFIX');
  const preview = new Function('fontOption', 'fontKeyWithTraits',
    `${previewImplementation}; return fontPreviewStyleForTextLike;`)(
    key => ({ pdf: pdfFaces[key] || 'helvetica', family: key.startsWith('times') ? 'Times' : 'Helvetica' }),
    canonicalize,
  );
  assert.deepEqual(preview({ fontKey: 'script' }), { fontFamily: 'Times', fontWeight: '400', fontStyle: 'italic' });
  assert.deepEqual(preview({ fontKey: 'script', fontWeight: '400', fontStyle: 'normal' }),
    { fontFamily: 'Times', fontWeight: '400', fontStyle: 'normal' });
  assert.deepEqual(preview({ fontKey: 'impact' }), { fontFamily: 'Helvetica', fontWeight: '700', fontStyle: 'normal' });
  assert.deepEqual(preview({ fontKey: 'impact', fontWeight: '400', fontStyle: 'normal' }),
    { fontFamily: 'Helvetica', fontWeight: '400', fontStyle: 'normal' });
  const selection = sourceFunction(shellSource, 'uploadedFontSelectionPatch', 'uploadedRichWholeFontPatch');
  assert.match(selection, /fontWeight: \/bold\/u\.test\(face\) \? '700' : '400'/u);
  assert.match(selection, /fontStyle: \/italic\|oblique\/u\.test\(face\) \? 'italic' : 'normal'/u);
});

test('rich font catalog projection accepts only exact reusable SHA-256 face descriptors', () => {
  const implementation = sourceFunction(shellSource, 'richFontResourcesFromCatalog', 'textFontSelectValue');
  const project = Function(`${implementation}; return richFontResourcesFromCatalog;`)();
  const hash = 'b'.repeat(64);
  assert.deepEqual(project([{ hash, richTextFace: { family: 'Exact', weight: '700', style: 'italic' } }]), [{
    resourceId: hash, kind: 'embedded', family: 'Exact', weight: '700', style: 'italic',
  }]);
  for (const invalidHash of ['', 'b'.repeat(63), 'B'.repeat(64), 'not-a-sha']) {
    assert.deepEqual(project([{ hash: invalidHash, richTextFace: { family: 'Exact', weight: '700', style: 'italic' } }]), []);
  }
  assert.deepEqual(project([{ hash, richTextFace: { family: '', weight: '700', style: 'italic' } }]), []);
  assert.deepEqual(project([{ hash, richTextFace: { family: 'Exact', weight: 'bold', style: 'italic' } }]), []);
  assert.deepEqual(project([{ hash, richTextFace: { family: 'Exact', weight: '700', style: 'synthetic' } }]), []);
});

test('Base14 face controls ignore PDF.js internal aliases without treating Arial as Helvetica', () => {
  const implementation = sourceFunction(shellSource, 'sourceFontHasStandardVariants', 'canToggleRealFontVariant');
  assert.match(implementation, /!isPdfJsInternalFontName/);
  assert.match(implementation, /helvetica\|times/);
  assert.doesNotMatch(implementation, /arial/iu);
  const selectValue = sourceFunction(shellSource, 'textFontSelectValue', 'uploadedFontSelectionPatch');
  assert.match(selectValue, /original-pdf-font:/);
  const fontSelect = sourceFunction(shellSource, 'FontSelect', 'TextInspectorEditor');
  assert.match(fontSelect, /Embedded frame font/);
  assert.match(fontSelect, /customHashIsCatalogued/);
});

test('legacy style controls treat an explicit standard face and bundled sibling faces as real resources', () => {
  const resources = [
    { resourceId: 'base14:Helvetica', family: 'Helvetica', weight: '400', style: 'normal' },
    { resourceId: 'base14:Helvetica-Bold', family: 'Helvetica', weight: '700', style: 'normal' },
    { resourceId: 'base14:Helvetica-Oblique', family: 'Helvetica', weight: '400', style: 'oblique' },
    { resourceId: 'base14:Times-Italic', family: 'Times', weight: '400', style: 'italic' },
  ];
  const options = [
    { id: 'helvetica', pdf: 'helvetica' }, { id: 'helveticaBold', pdf: 'helveticaBold' },
    { id: 'helveticaItalic', pdf: 'helveticaItalic' }, { id: 'timesItalic', pdf: 'timesItalic' },
  ];
  const canonicalize = (key, weight, style) => {
    const family = key.startsWith('times') ? 'times' : 'helvetica';
    const bold = String(weight) === '700';
    const italic = style === 'italic';
    return `${family}${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}`;
  };
  const implementation = sourceFunction(shellSource, 'base14RichResourceForTextLike', 'bundledLibraryFontForTextLike');
  const resourceFor = new Function(
    'isPdfJsInternalFontName', 'FONT_OPTIONS', 'fontKeyWithTraits', 'sourceFontHasStandardVariants',
    'standardFontFallback', 'fontOption', 'base14RichResources',
    `${implementation}; return base14RichResourceForTextLike;`,
  )(
    () => false,
    options,
    canonicalize,
    value => /Helvetica|Times/u.test(value.sourceFontName || ''),
    () => ({ fontKey: 'timesItalic' }),
    key => options.find(option => option.id === key) || options[0],
    () => resources,
  );
  assert.equal(resourceFor({ sourceFontName: 'SubsetFace', fontOverride: true,
    fontKey: 'helvetica', fontWeight: '700', fontStyle: 'normal' }).resourceId, 'base14:Helvetica-Bold');
  assert.equal(resourceFor({ sourceFontName: 'Times-Roman', fontWeight: '400', fontStyle: 'italic' }).resourceId,
    'base14:Times-Italic');
  assert.equal(resourceFor({ sourceFontName: 'SubsetFace', fontOverride: true,
    fontResourceHash: 'a'.repeat(64), fontKey: 'helvetica' }), null);

  const libraryImplementation = sourceFunction(shellSource, 'bundledLibraryFontForTextLike', 'sourceFontHasStandardVariants');
  const libraryVariant = new Function('normalizedFontFamilyStem', 'BUNDLED_FONT_LIBRARY',
    `${libraryImplementation}; return bundledLibraryStyleFace;`)(
    value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/gu, ''),
    [{ id: 'liberation-sans', family: 'Liberation Sans', faces: [
      { file: 'regular.ttf', weight: '400', style: 'normal' },
      { file: 'bold-italic.ttf', weight: '700', style: 'italic' },
    ] }],
  );
  const hash = 'b'.repeat(64);
  assert.deepEqual(libraryVariant([
    { hash, family: 'Liberation Sans', richTextFace: { family: 'Liberation Sans' } },
  ], { fontResourceHash: hash, fontWeight: '400', fontStyle: 'normal' }, {
    fontWeight: '700', fontStyle: 'italic',
  }), {
    entry: { id: 'liberation-sans', family: 'Liberation Sans', faces: [
      { file: 'regular.ttf', weight: '400', style: 'normal' },
      { file: 'bold-italic.ttf', weight: '700', style: 'italic' },
    ] },
    face: { file: 'bold-italic.ttf', weight: '700', style: 'italic' },
  });
  // Umbau U5b3: isGenericPdfFontFamily moved into text/font-preview.js; fontTraits follows in the shell now.
  assert.match(sourceFunction(shellSource, 'canToggleRealFontVariant', 'fontTraits'),
    /base14RichResourceForTextLike[\s\S]*bundledLibraryStyleFace/u);
  assert.match(sourceFunction(shellSource, 'exactLegacyTextRichSeed', 'legacyTextLibrarySubstitution'),
    /base14RichResourceForTextLike/u);
  assert.match(shellSource,
    /commitLegacyFontStyle[\s\S]*legacyTextLibrarySubstitution\(legacySourceItem, patch\)[\s\S]*fetchLibraryFontFile\(variant\.entry, variant\.face\)/u);
  assert.match(shellSource,
    // Umbau U2b: the seed is the one read view, whose look comes from the bound PDFium descriptor.
    /textObjectView\(\{[\s\S]*descriptor: nativeTextFrameDescriptor[\s\S]*const legacySourceItem = propertyItem;/u);
  assert.match(shellSource, /richTextAutoWidth:true/u);
  assert.match(shellSource, /document\.defaultCharacterStyle\.kind === 'embedded'[\s\S]*fontResourceHash:document\.defaultCharacterStyle\.resourceId/u);
  assert.doesNotMatch(shellSource, /fontResourceHash:document\.defaultCharacterStyle\.resourceId,\s*preserveSourceAppearance/u);
});

test('a color-only source-text edit preserves the original font objects in place', () => {
  const start = shellSource.indexOf('const commitLiveSourceEdit =');
  const end = shellSource.indexOf('const updateTextEdit =', start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = shellSource.slice(start, end) + sourceEditCommandBuilder;
  assert.match(implementation, /semanticNextText !== uiPreviousText \|\| changesFontFamily \|\| changesFontSize \|\| changesTextFrameColor/);
  assert.doesNotMatch(implementation, /GestureKind\.TEXT_COMMIT, GestureKind\.STYLE/);
  assert.match(implementation, /const styleChanged = \(nextEdit\.colorOverride && !changesTextFrameColor\)/);
  assert.match(implementation, /previousFillColor = pdfiumColorToHex/);
  assert.match(implementation, /CommandType\.OBJECT_SET_PROPERTIES/);
  assert.match(
    implementation,
    /needsExactAppearanceInverse = changesFontFamily \|\| changesFontSize \|\|\s*changesTextFrameColor \|\| firstNativeTextFramePromotion/,
  );
});

test('only a transform queued behind a native predecessor rebases a single step', () => {
  const start = shellSource.indexOf('const commitLiveSourceEdit =');
  const end = shellSource.indexOf('const updateTextEdit =', start + 1);
  const implementation = shellSource.slice(start, end) + sourceEditCommandBuilder + liveSourceCoalescer;
  assert.match(
    implementation,
    /coalescedTransformSteps\?\.length > 1 \|\|\s*options\.rebaseCoalescedTransform === true/u,
  );
  assert.match(
    implementation,
    /const coalescedMatrix = options\.coalescedTransformSteps\?\.length\s*\?\s*coalescedTransformMatrix/u,
  );
  assert.match(implementation, /if \(predecessor\) pending\.rebaseOnFreshInspection = true/u);
  assert.match(implementation, /rebaseCoalescedTransform: pending\.rebaseOnFreshInspection/u);
});

test('native text opacity uses exact channel inverses for one object and exact member lists for logical groups', () => {
  const commitStart = shellSource.indexOf('const commitLiveSourceEdit =');
  const commitEnd = shellSource.indexOf('const updateTextEdit =', commitStart + 1);
  const commit = shellSource.slice(commitStart, commitEnd) + sourceEditCommandBuilder;
  assert.match(commit, /else if \(kind === 'text'\)[\s\S]*?nativeTextOpacityPropertyChange\([\s\S]*?CommandType\.OBJECT_SET_PROPERTIES,[\s\S]*?opacityChange\.payload,[\s\S]*?opacityChange\.inversePayload/u);
  assert.match(shellSource, /propertyItem\.textFrame !== true && propertyItem\.nativeTypeName !== 'form' &&\s*<PercentRange\s+aria-label=\{tr\("Opacity"\)\}/u);

  const mutationStart = workerSource.indexOf('const opacityChange = normalizedNativeOpacityEdit(edit);');
  const mutationEnd = workerSource.indexOf("if (typeof edit.active", mutationStart + 1);
  const mutation = workerSource.slice(mutationStart, mutationEnd);
  assert.match(mutation, /memberOpacityChange[\s\S]*?assertNativeTextOpacityMutationTargetCount\(matchedObjects\.length\)[\s\S]*?setGraphicsObjectAlphaChannels/u);
  assert.match(mutation, /if \(match\.typeName === 'image' && !Object\.hasOwn\(edit, 'opacityChannels'\)\)/u);
  assert.match(mutation, /matchedObjects\.length !== 1/u);
  assert.match(mutation, /setGraphicsObjectAlphaChannels\(pdfium, match\.objectHandle, opacityChange\)/u);
  assert.doesNotMatch(mutation, /replaceTopLevelPathObject|setPersistentObjectOpacityMark|SetFillColor/u);
  const update = textEditCommit;
  assert.match(update, /if \(draftOptimisticId\) \{\s*return \(\) => cancelSeededUiDraft\(runtime, setDocs, activeDoc\.id, 'text', sourceId\);\s*\}/u);
});

test('native Text and Path RGB edits preserve alpha forward and restore the complete pre-gesture paint snapshot', () => {
  const commitStart = shellSource.indexOf('const commitLiveSourceEdit =');
  const commitEnd = shellSource.indexOf('const updateTextEdit =', commitStart + 1);
  const commit = shellSource.slice(commitStart, commitEnd) + sourceEditCommandBuilder;
  assert.match(commit, /else if \(kind === 'text'\)[\s\S]*?checkpointToPdfSnapshotResource\(runtime\.engine(?:, \{ retain: true \})?\)[\s\S]*?inverse-color-snapshot[\s\S]*?CommandType\.DOCUMENT_RESTORE_SNAPSHOT[\s\S]*?preserveOpacityChannels: true/u);
  assert.match(commit, /changedObjectPropertyKeys\.some\(key => key === 'fillColor' \|\| key === 'strokeColor'\)[\s\S]*?propertyPayload\.preserveOpacityChannels = true[\s\S]*?checkpointToPdfSnapshotResource\(runtime\.engine(?:, \{ retain: true \})?\)[\s\S]*?inverse-color-snapshot[\s\S]*?CommandType\.DOCUMENT_RESTORE_SNAPSHOT/u);
});

test('Fernwork-created text starts native so later Unicode edits can reshape the same object', () => {
  assert.match(
    shellSource,
    /annotation\.imported !== true \|\|\s*annotation\.fontResourceHash \|\| annotation\.fontResourceHashes\?\.length/,
  );
  assert.match(shellSource, /tool === 'text'[\s\S]*?w: 160,[\s\S]*?textBlock: true,[\s\S]*?textOverflow: 'visible'/);
});

test('text block reflow is a one-way promotion once native frame ownership exists', () => {
  assert.match(shellSource,
    /checked=\{layer\.item\.textBlock === true\}[\s\S]*?disabled=\{layer\.item\.textFrame === true \|\| legacyAutofitInvalid\}/u);
  assert.match(shellSource,
    /previous\.textBlock !== true && currentObject\?\.textBlock !== true/u,
    'plain text promotion must dispatch even when every frame property uses its default');
});

test('complex text exports one visible ToUnicode source without a duplicate hidden carrier', () => {
  const implementation = sourceFunction(workerSource, 'createComplexTextForm', 'pageObjectTypeName');
  assert.doesNotMatch(implementation, /semanticCarrier|FPDFTextObj_SetTextRenderMode/);
  assert.doesNotMatch(implementation, /ActualText/);
  assert.match(implementation, /setTextObjectCharcodes\(pdfium, glyphObject, \[glyph\.cid\]\)/);
});

test('continuation outline validation matches PDFium explicit closing LINETO and rejects forged closure', () => {
  const implementation = sourceFunction(
    workerSource,
    'expectedContinuationPathSegments',
    'verifyRehydratedComplexTextFrame',
  );
  assert.match(implementation, /subpathStart = current/);
  assert.match(implementation, /type: 0, point: subpathStart, close: true/);
  assert.match(implementation, /final\.close = true/);
  const matches = (actual, expected) => actual.length === expected.length && actual.every((segment, index) =>
    segment.type === expected[index].type && segment.close === expected[index].close &&
    segment.point[0] === expected[index].point[0] && segment.point[1] === expected[index].point[1]);
  const expected = [
    { type: 2, close: false, point: [1, 2] },
    { type: 0, close: true, point: [1, 2] },
  ];
  assert.equal(matches(expected, expected), true);
  assert.equal(matches([
    { type: 2, close: false, point: [1, 2] },
    { type: 0, close: true, point: [1, 2] },
  ], expected), true);
  assert.equal(matches([
    expected[0],
    { type: 0, close: true, point: [1.001, 2] },
  ], expected), false);
  assert.equal(matches([
    expected[0],
    { type: 0, close: false, point: [1, 2] },
  ], expected), false);
});

test('complex-frame text validation tolerates only PDFium-inferred surrounding whitespace', () => {
  const implementation = sourceFunction(
    workerSource,
    'verifyRehydratedComplexTextFrame',
    'prepareComplexFrameValidation',
  );
  assert.match(implementation, /actualText === expectedText \|\| \(expectedText\.trim\(\) && actualText\.trim\(\) === expectedText\)/);
  const matches = (actual, expected) => Boolean(
    actual === expected || (expected.trim() && actual.trim() === expected),
  );
  assert.equal(matches('Ω ', 'Ω'), true);
  assert.equal(matches(' ', ' '), true);
  assert.equal(matches('  ', ' '), false);
  assert.equal(matches('', 'Ω'), false);
  assert.equal(matches('forged', 'glyph'), false);
  assert.equal(matches(' glyph X ', 'glyph'), false);
});

test('complex-frame follow-up edits retain the worker-owned block and font size', () => {
  const implementation = sourceFunction(workerSource, 'preflightSessionTransaction', 'writePdfRect');
  assert.match(implementation, /const priorComplexFrame = session\.complexTexts\.get\(command\.targetId\)/);
  assert.match(implementation, /edit\.block \|\| !priorComplexFrame\?\.block[\s\S]*block: \{ \.\.\.priorComplexFrame\.block \}/);
  assert.match(implementation, /priorComplexFrame\?\.appearance\?\.fontSize/);
  assert.match(implementation, /fontSize: Number\(effectiveEdit\.block\?\.fontSize \|\| effectiveEdit\.fontSize \|\| 12\)/);
});

test('visible complex-frame overflow expands native content bounds while preserving the frame anchor', () => {
  const shaper = sourceFunction(workerSource, 'shapeComplexTextBlock', 'loadComplexCidFonts');
  assert.match(shaper, /const contentHeight = Math\.max\(1, lines\.length\) \* lineAdvance \+ fontSize \* 0\.35/);
  assert.match(shaper, /layout\?\.overflow === 'visible' \? contentHeight : 0/);
  const payload = sourceFunction(workerSource, 'shapeComplexFramePayload', 'createContinuationGlyphPath');
  assert.match(payload, /overflow: block\.overflow \|\| 'visible'/);
  const creator = sourceFunction(workerSource, 'createComplexTextForm', 'readPageObjectMarkName');
  assert.match(creator,
    /FPDFPage_New\([\s\S]*Math\.max\(1, shaped\.height, Number\(edit\.block\?\.height \|\| 0\)\)/,
    'Clip keeps the natural shaped-content coordinate plane instead of moving its glyphs into the short frame page.');
  assert.match(creator,
    /FPDFPageObj_CreateNewRect\(0,\s*Math\.max\(0, shaped\.height - frameHeight\),\s*frameWidth, frameHeight\)/,
    'The transparent native bounds path is top-anchored in that natural coordinate plane.');
  assert.match(creator, /const localFrameBottom = Math\.max\(0, shaped\.height - frameHeight\)/,
    'Placement derives from the same local bounds-path bottom so path and glyph world coordinates cannot diverge.');
  assert.match(creator, /const frameAnchorBounds = pdfBoundsForQuad\(transformedPdfQuad/);
  assert.match(creator, /targetFrameBounds\.left - frameAnchorBounds\.left/);
  assert.match(creator, /targetFrameBounds\.bottom - frameAnchorBounds\.bottom/);
  assert.doesNotMatch(creator, /beforeBounds\.left - naturalBounds\.left/);
});

test('complex frame local basis cannot reuse a source object translation', () => {
  const implementation = sourceFunction(workerSource, 'zeroTranslationMatrix', 'readTextObjectCharacterOrigins');
  const basis = new Function(`${implementation}; return zeroTranslationMatrix;`)()({
    a: 0, b: 1, c: -1, d: 0, e: 430.25, f: 711.5,
  });
  assert.deepEqual(basis, { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 });
  const creator = sourceFunction(workerSource, 'createComplexTextForm', 'readPageObjectMarkName');
  assert.match(creator, /const basis = zeroTranslationMatrix\(sourceBasis\)/);
  assert.match(creator, /priorFrameDescriptor\?\.textFrame === true && priorFrameDescriptor\.pageBounds/);
  assert.match(creator, /const requestedFrameBounds = pdfBoundsFromTopLeft\([\s\S]*'targetSource'[\s\S]*readPageDisplayBox\(pdfium, pageHandle\)/u);
  assert.match(creator, /targetFrameBounds\.bottom - frameAnchorBounds\.bottom/u);
  assert.doesNotMatch(creator, /beforeBounds\.bottom - frameAnchorBounds\.bottom/u);
  assert.match(creator, /bounds: beforeBounds \|\| afterBounds/);
});

test('complex conversion atomically replaces every object in the exact logical text run', () => {
  const creator = sourceFunction(workerSource, 'createComplexTextForm', 'readPageObjectMarkName');
  assert.match(creator, /match\.objects\?\.length \? match\.objects : \[match\]/);
  assert.match(creator, /const insertIndex = Math\.min\(\.\.\.sourceObjects\.map/);
  assert.match(creator, /detachedSourceObjects\.push\(\.\.\.replaceObjectsInContentHolder\([\s\S]*sourceObjects, \[formHandle\], insertIndex/);
  assert.match(creator, /for \(const sourceObject of detachedSourceObjects\) pdfium\.FPDFPageObj_Destroy\(sourceObject\.objectHandle\)/);
  assert.doesNotMatch(creator, /FPDFPage_RemoveObject\(pageHandle, match\.objectHandle\)/);

  const replacement = sourceFunction(workerSource, 'replaceObjectsInContentHolder', 'localizeInsertedObjectForNestedHolder');
  assert.match(replacement, /orderedSources = \[\.\.\.sourceObjects\]\.sort\(\(left, right\) => Number\(right\.objectIndex\) - Number\(left\.objectIndex\)\)/);
  assert.match(replacement, /if \(match\.nested\)[\s\S]*insertObjectIntoContentHolder\(pdfium, pageHandle, match, objectHandle, insertIndex \+ offset\)/,
    'A nested replacement inserts first so copy-on-write occurs before source handles are detached.');
  assert.match(replacement, /for \(const sourceObject of orderedSources\)[\s\S]*removeObjectFromContentHolder\(pdfium, pageHandle, sourceObject\)/);
  assert.match(replacement, /for \(const sourceObject of \[\.\.\.detached\]\.sort\([\s\S]*insertObjectIntoContentHolder\(pdfium, pageHandle, match, sourceObject\.objectHandle, sourceObject\.objectIndex\)/,
    'Failure restores every detached child at its original holder index.');
});

test('empty complex frames retain only exact owned Form font resources for fresh reopen', () => {
  assert.match(workerSource, /FrameResourceId', frameResourceId/u);
  assert.match(workerSource, /FontResourceHashes', JSON\.stringify\(resources\.map/u);
  assert.match(workerSource, /markedComplexFrameXObjectNames\(pdfBinaryString\(decoded\), resourceId\)/u);
  assert.match(workerSource, /hasExactMarkedContentResourceId\([\s\S]*'FWTextFrameBounds'[\s\S]*fonts\.entries\(\)\.length !== expectedHashes\.length/u);
  assert.match(workerSource, /canonicalSerialize\(hashes\) !== canonicalSerialize\(expectedHashes\)/u);
  assert.doesNotMatch(workerSource, /FPDFText_SetText\(emptyObject/u);
});

test('native clipboard donor cleanup destroys only detached and uninserted handles', () => {
  const implementation = sourceFunction(workerSource, 'duplicateTopLevelSessionObject', 'duplicateSnapshotTextGroup');
  assert.match(implementation, /let importedObjectDetached = false/);
  assert.match(implementation, /FPDFPage_RemoveObject\(importedPage, importedObject\)[\s\S]*?importedObjectDetached = true/);
  assert.match(implementation, /if \(importedObjectDetached && !insertedIntoTarget && importedObject\)/);
});

test('committed created text overlays and layer rows require one exact native stable binding', () => {
  // Umbau U5b3: coversMostOfPage moved into model/text-frame-geometry.js; the slices end at their next neighbour.
  const binding = sourceFunction(shellSource, 'exactCreatedPageContentBinding', 'createdPageContentBindings');
  assert.match(binding, /annotation\.type !== 'text'/,
    'FreeText signatures must never claim page-content paint');
  assert.match(binding, /annotation\.liveCommitted !== true/);
  assert.match(binding, /annotation\.annotationIndex/);
  assert.match(binding, /object\?\.stableId === annotation\.liveStableId/);
  assert.match(binding, /matches\.length === 1 \? matches\[0\] : null/);

  const annotationObject = sourceFunction(shellSource, 'AnnotationObject', 'signatureImageFromDraw');
  assert.match(annotationObject, /nativeAppearanceBacked = isTextLike && ann\.liveCommitted === true/);
  // A drawn shape keeps its DOM paint after landing until PDFium's committed picture is up (PDF-A15 step 1).
  assert.match(annotationObject, /paintOwner = drawnShape && pictureCoveredRef\.current \? 'canvas'\s*:\s*landHandoff\.held \? 'dom' : annotationPaintOwner\(ann, \{ pageContentBacked: pageContentPainted \}\)/);
  assert.match(annotationObject, /const drawnShape = !ann\.imported && !isTextLike && ann\.type !== 'comment'/,
    'Text-like annotations keep the bound paint owner');
  assert.match(shellSource, /pageContentPainted=\{createdNativePainted\.has\(ann\.id\)\}/,
    'The annotation may hand off DOM ink only after its bound page generation is shown');
  assert.match(annotationObject, /paintOwner === 'canvas' && isTextLike\s*\? null\s*:\s*nativeAppearanceBacked/);
  assert.match(shellSource, /annotationDraftPaintOwner\(ann, \{\s*pageContentBacked: createdNativeBindings\.has\(ann\.id\)/,
    'Selection uses the conservative draft owner while rendering keeps the bound paint owner');
  assert.match(annotationObject, /selected && !importedCustomFreeText/,
    'Suppressing committed glyph paint must retain the real selection handles.');

  const layers = sourceBetween(shellSource, 'function layersWithCreatedPageContentBindings(', '\n// Touch on a page-sized image (a scan)');
  assert.match(layers, /claimedStableIds\.has\(layer\.item\?\.stableId \|\| layer\.item\?\.liveStableId\)/);
  assert.match(layers, /nativeLayerTarget: true/);
  const projectLayers = new Function(`${layers}; return layersWithCreatedPageContentBindings;`)();
  const projected = projectLayers([
    { key: 'ann:created', type: 'annotation', item: { id: 'created' } },
    { key: 'object:native-text-1', type: 'nativeObject', item: { stableId: 'native-text-1' } },
    { key: 'ann:imported', type: 'annotation', item: { id: 'imported', annotationIndex: 0 } },
  ], new Map([['created', { stableId: 'native-text-1', objectIndex: 2, typeName: 'form' }]]));
  assert.equal(projected.length, 2);
  assert.deepEqual(projected[0], {
    key: 'ann:created', type: 'annotation', item: {
      id: 'created', nativeLayerTarget: true, nativeTypeName: 'form',
      liveStableId: 'native-text-1', stableId: 'native-text-1', sourceId: 'native-text-1', objectIndex: 2,
    },
  });
  assert.equal(projected[1].key, 'ann:imported');

  // Umbau U5b3: TextItem moved into ui/text-item.jsx; the page's range ends where it stood, before ImageRegion.
  const pageView = sourceFunction(shellSource, 'PdfPage', 'ImageRegion');
  assert.match(pageView, /!createdNativeStableIds\.has\(object\.stableId\)/,
    'The exact page-content owner must not also register a native Form hit target.');
  assert.match(pageView, /layersWithCreatedPageContentBindings[\s\S]*layer\.type === 'annotation'[\s\S]*type: 'nativeObject'/,
    'Hide-in-editor must address the exact native stable ID rather than an annotation object number.');

  const exactBinding = new Function(`${binding}; return exactCreatedPageContentBinding;`)();
  const object = { stableId: 'native-text-1', nested: false, formPath: [] };
  const annotation = {
    type: 'text', imported: false, liveCommitted: true, liveStableId: object.stableId,
  };
  assert.equal(exactBinding(annotation, [object]), object);
  assert.equal(exactBinding({ ...annotation, annotationIndex: undefined }, [object]), object);
  assert.equal(exactBinding({ ...annotation, annotationIndex: null }, [object]), object);
  assert.equal(exactBinding({ ...annotation, annotationIndex: 0 }, [object]), null);
  const picture = { ...object, typeName: 'image' };
  const inserted = { ...annotation, type: 'image' };
  assert.equal(exactBinding(inserted, [picture]), picture);
  assert.equal(exactBinding({ ...inserted, purpose: 'signature' }, [picture]), picture);
  assert.equal(exactBinding(inserted, [picture, { ...picture }]), null);
  assert.equal(exactBinding(inserted, [{ ...picture, nested: true }]), null);
  assert.equal(exactBinding(inserted, [{ ...picture, typeName: 'text' }]), null);
  assert.equal(exactBinding({ ...annotation, type: 'signature' }, [object]), null);
  assert.equal(exactBinding({ ...annotation, imported: true, sourceSubtype: 'freetext' }, [object]), null);
  assert.equal(exactBinding(annotation, [object, { ...object }]), null);
  assert.equal(exactBinding(annotation, [{ ...object, nested: true }]), null);
  assert.equal(exactBinding(annotation, [{ ...object, formPath: [2] }]), null);
  assert.match(shellSource,
    /effect\.stableId === stableId && effect\.annotationIndex != null &&\s*Number\.isSafeInteger\(Number\(effect\.annotationIndex\)\)/,
    'A page-content effect with annotationIndex:null must not be mislabeled as native annotation zero.');
  assert.match(shellSource,
    /onFocus=\{\(event\) => \{\s*textEditorFocusedRef\.current = true;[\s\S]{0,350}textCommitStartedRef\.current = false;/,
    'A newly focused editor must allow another commit after a previous edit ended.');
});

// Note substitute-face-load-not-marked-busy: the substitute face of a font that cannot write the typed text is loaded and
// committed inside the native queue entry (commitQueuedTextEdit). The shell's font failure end only shows the banner;
// a second load there ran outside the queue, without the text counting as busy, and wrote from the state before it.
test('a font failure that reaches the shell shows the banner and loads no substitute face outside the commit queue', () => {
  const failureEnd = sourceBetween(shellSource, 'showTextFontFailure: (fontFailure', '}), [activeDoc, activePage, commitLiveSourceEdit');
  assert.match(failureEnd, /setFontActionWarning\(question\);/u);
  assert.doesNotMatch(failureEnd, /fetchLibraryFontFile|uploadTextFont|resolveLibraryFontSubstitution/u);
  assert.match(shellSource,
    /const commitQueuedTextEdit = async[\s\S]*resolveLibraryFontSubstitution\(fontFailure\.fontName\)[\s\S]*fetchLibraryFontFile\(substitute\.entry, substituteFace\)[\s\S]*noLibrarySubstitute: true/u);
});
