import { t as tr } from '../../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { acceptSourceCommitEntry, sourceCommitEntryState } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/source-commit-entry.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
// Umbau U5a4: updateTextEdit's core is createTextEditUpdater's function in model/text-edit-commit.js.
const textEditCommit = readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-edit-commit.js', import.meta.url), 'utf8');
const handlerSource = kind => (kind === 'Text' ? textEditCommit : shell);
const handlerMarker = kind => (kind === 'Text'
  ? 'return function updateTextEdit(sourceId, edit, options = {}) {'
  : `const update${kind}Edit = useCallback((sourceId, edit, options = {}) => {`);

function balancedBody(source, marker) {
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, `missing ${marker}`);
  const open = source.indexOf('{', markerIndex + marker.length);
  assert.notEqual(open, -1, `missing body for ${marker}`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && --depth === 0) {
      return source.slice(open + 1, index);
    }
  }
  assert.fail(`unterminated body for ${marker}`);
}

function extractedHandlerEntry(kind) {
  const source = handlerSource(kind);
  const marker = handlerMarker(kind);
  const start = source.indexOf(marker);
  assert.notEqual(start, -1);
  const bodyStart = start + marker.length;
  const stop = source.indexOf("    if (layerPresentationFor(", bodyStart);
  assert.ok(stop > bodyStart);
  const prefix = source.slice(bodyStart, stop);
  return new Function(
    'tr', 'activeDoc', kind === 'Text' ? 'livePdfRuntimeRef' : 'inputRuntimeRef', 'sourceForLivePdfiumSession',
    'liveRuntimeSafetyState', 'sourceCommitEntryState', 'acceptSourceCommitEntry',
    'cancelSeededUiDraft', 'setDocs', 'showToast', 'userFacingError',
    `return (sourceId, edit, options = {}) => {${prefix} return '__continued__';};`,
  ).bind(null, tr);
}

test('native source commit entry accepts only the exact ready writable runtime', () => {
  const runtime = { documentId: 'doc-a', kernel: {}, ready: true };
  assert.deepEqual(sourceCommitEntryState({
    nativeRequired: true, documentId: 'doc-a', runtime,
    safety: { mutationBlocked: false },
  }), { allowed: true, nativeRequired: true, exactRuntime: true, reason: '' });

  for (const candidate of [
    null,
    { documentId: 'doc-b', kernel: {}, ready: true },
    { documentId: 'doc-a', kernel: {}, ready: false },
  ]) {
    const result = sourceCommitEntryState({
      nativeRequired: true, documentId: 'doc-a', runtime: candidate,
      safety: { mutationBlocked: false },
    });
    assert.equal(result.allowed, false);
    assert.equal(result.exactRuntime, candidate?.documentId === 'doc-a');
  }
  const blocked = sourceCommitEntryState({
    nativeRequired: true, documentId: 'doc-a', runtime,
    safety: { mutationBlocked: true, reason: 'writer lease unavailable' },
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'writer lease unavailable');
  assert.deepEqual(sourceCommitEntryState({
    nativeRequired: true, documentId: 'doc-a',
    runtime: { documentId: 'doc-a', kernel: {}, ready: false },
    safety: { mutationBlocked: true, opening: true },
  }), {
    allowed: true, nativeRequired: true, exactRuntime: true, queued: true, reason: '',
  });
  assert.deepEqual(sourceCommitEntryState({
    nativeRequired: true, documentId: 'doc-a',
    runtime: { documentId: 'doc-a', kernel: {}, ready: true },
    safety: { mutationBlocked: true, pageStructureBusy: true },
  }), {
    allowed: true, nativeRequired: true, exactRuntime: true, queued: true, reason: '',
  });
  assert.equal(sourceCommitEntryState({ nativeRequired: false }).allowed, true);
});

test('all source handlers gate before UI mutation and cancel only an exact runtime draft', () => {
  const events = [];
  assert.equal(acceptSourceCommitEntry(
    { allowed: false, exactRuntime: true, reason: 'closed' },
    { cancelDraft: () => events.push('cancel'), reportFailure: value => events.push(value) },
  ), false);
  assert.deepEqual(events, ['cancel', 'closed']);
  events.length = 0;
  assert.equal(acceptSourceCommitEntry(
    { allowed: false, exactRuntime: false, reason: 'wrong document' },
    { cancelDraft: () => events.push('cancel'), reportFailure: value => events.push(value) },
  ), false);
  assert.deepEqual(events, ['wrong document']);
  assert.equal(acceptSourceCommitEntry(
    { allowed: true },
    { cancelDraft: () => events.push('cancel'), reportFailure: value => events.push(value) },
  ), true);
  assert.deepEqual(events, ['wrong document']);

  for (const [kind, next] of [
    ['Text', 'commitTextEdit'],
    ['Image', 'updateObjectEdit'],
    ['Object', 'moveSelectionItemsAtomically'],
  ]) {
    const source = handlerSource(kind);
    const start = kind === 'Text' ? source.indexOf(handlerMarker(kind)) : source.indexOf(`const update${kind}Edit = useCallback(`);
    // Review U5b, finding 2: updateTextEdit ends at its own closing brace (the function createTextEditUpdater returns,
    // indented two spaces), not at the end of model/text-edit-commit.js; a missing marker fails.
    const end = kind === 'Text' ? source.indexOf('\n  };\n', start) : source.indexOf(`const ${next}`, start);
    assert.ok(start >= 0 && end > start, `missing update${kind}Edit`);
    const body = source.slice(start, end);
    const gate = body.indexOf('sourceCommitEntryState({');
    const mutation = body.indexOf('const updated = updateDoc(');
    assert.ok(gate >= 0 && mutation > gate, `${kind} must gate before updateDoc`);
    assert.match(body, /acceptSourceCommitEntry\(entry, \{[\s\S]*cancelDraft: \(\) => cancelSeededUiDraft\(runtime, setDocs, activeDoc\.id/);
    assert.match(body, /reportFailure: reason => showToast\(userFacingError\(new Error\(reason\),/);
  }
});

test('actual text image and object handler entries reject unavailable native sessions before continuing', () => {
  const activeDoc = { id: 'doc-a' };
  for (const kind of ['Text', 'Image', 'Object']) {
    const events = [];
    const make = extractedHandlerEntry(kind);
    const run = runtime => make(
      activeDoc,
      { current: runtime },
      () => ({ bytes: new Uint8Array([1]) }),
      value => value.safety || { mutationBlocked: false },
      sourceCommitEntryState,
      acceptSourceCommitEntry,
      (...args) => events.push(['cancel', args[2], args[3], args[4]]),
      'set-docs-token',
      (...args) => events.push(['toast', ...args]),
      error => error.message,
    )('target-1', { x: 1 }, { commitGesture: true });

    assert.equal(run(null), false);
    assert.deepEqual(events, [['toast', 'The PDF editing session changed before this edit could be committed. Try the change again.', 'error']]);
    events.length = 0;
    assert.equal(run({ documentId: 'doc-b', kernel: {}, ready: true }), false);
    assert.deepEqual(events, [['toast', 'The PDF editing session changed before this edit could be committed. Try the change again.', 'error']],
      'a different document runtime must never cancel this document draft');
    events.length = 0;
    assert.equal(run({ documentId: 'doc-a', kernel: {}, ready: false }), false);
    assert.deepEqual(events[0], ['cancel', 'doc-a', kind.toLowerCase(), 'target-1']);
    assert.equal(events[1][0], 'toast');
    events.length = 0;
    assert.equal(run({ documentId: 'doc-a', kernel: {}, ready: true,
      safety: { mutationBlocked: true, reason: 'session blocked' } }), false);
    assert.deepEqual(events, [
      ['cancel', 'doc-a', kind.toLowerCase(), 'target-1'],
      ['toast', 'session blocked', 'error'],
    ]);
    events.length = 0;
    assert.equal(run({ documentId: 'doc-a', kernel: {}, ready: true }), '__continued__');
    assert.deepEqual(events, []);
  }
});

test('actual handler entries preserve legacy and ui-only routes', () => {
  for (const kind of ['Text', 'Image', 'Object']) {
    const make = extractedHandlerEntry(kind);
    const invoke = ({ source, options }) => make(
      { id: 'doc-a' }, { current: null }, () => source,
      () => ({ mutationBlocked: false }), sourceCommitEntryState,
      acceptSourceCommitEntry, () => assert.fail('must not cancel'), {},
      () => assert.fail('must not report'), error => error.message,
    )('target-1', {}, options);
    assert.equal(invoke({ source: null, options: { commitGesture: true } }), '__continued__');
    assert.equal(invoke({ source: {}, options: { commitGesture: false } }), '__continued__');
    assert.equal(invoke({ source: {}, options: { commitGesture: true, uiOnly: true } }), '__continued__');
  }
});

test('legacy and UI-only routes remain non-native and wrong-document kernels do not suppress fallback', () => {
  assert.equal(sourceCommitEntryState({ nativeRequired: false, runtime: {
    documentId: 'other', kernel: {}, ready: true,
  } }).allowed, true);
  assert.match(shell, /if \(livePdfRuntimeRef\.current\?\.kernel &&\s*livePdfRuntimeRef\.current\.documentId === activeDocId\) return;/);
  const imageStart = shell.indexOf('const updateImageEdit = useCallback(');
  const imageEnd = shell.indexOf('const updateObjectEdit', imageStart);
  const image = shell.slice(imageStart, imageEnd);
  assert.match(image, /nativeRequired: options\.uiOnly !== true/);
  assert.match(image, /if \(options\.uiOnly === true\) \{[\s\S]*imagePreferences/);
});

test('plain text editor restores its DOM draft when a synchronous commit is rejected', () => {
  const start = shell.indexOf('function TextInspectorEditor(');
  const end = shell.indexOf('\nfunction ', start + 1);
  const editor = shell.slice(start, end);
  assert.match(editor, /const accepted = onCommit\(next, baseline\);/);
  assert.match(editor, /if \(accepted === false\) \{[\s\S]*draftRef\.current = baseline;[\s\S]*setDraft\(baseline\);[\s\S]*baselineRef\.current = baseline;[\s\S]*return false;/);

  const finishBody = balancedBody(editor, 'const finish = (domValue) =>');
  const values = [];
  const focusedRef = { current: true };
  const draftRef = { current: 'changed' };
  const baselineRef = { current: 'original' };
  const finish = new Function(
    'focusedRef', 'draftRef', 'baselineRef', 'onCommit', 'setDraft',
    `return domValue => {${finishBody}};`,
  )(focusedRef, draftRef, baselineRef, () => false, value => values.push(value));
  assert.equal(finish('changed'), false);
  assert.equal(focusedRef.current, false);
  assert.equal(draftRef.current, 'original');
  assert.equal(baselineRef.current, 'original');
  assert.deepEqual(values, ['original']);

  focusedRef.current = true;
  draftRef.current = 'changed-again';
  const accepted = new Function(
    'focusedRef', 'draftRef', 'baselineRef', 'onCommit', 'setDraft',
    `return domValue => {${finishBody}};`,
  )(focusedRef, draftRef, baselineRef, () => true, value => values.push(value));
  assert.equal(accepted('changed-again'), true);
  assert.equal(baselineRef.current, 'changed-again');
  assert.deepEqual(values, ['original']);
});
