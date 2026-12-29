import { t as tr } from '../../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
// Session U1d4, finding B: Bold (or any style action) on a row locked because its page's text could not be read said
// "Not all objects of this page are loaded yet: choose "Load more editable objects"" (red, staying). The reason is the
// unread text, so the action says that, with Load again, like pressing the row does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/locked-object-hint.js', import.meta.url), 'utf8').replace(/^export /gmu, '');

function sourceOf(name) {
  const start = shell.indexOf(`function ${name}(`);
  const end = shell.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, `${name} is in the shell`);
  return shell.slice(start, end + 2);
}
const reasonStart = shell.indexOf('const textLinesUnavailableReason =');
const reason = new Function('tr', `${shell.slice(reasonStart, shell.indexOf(';\n', reasonStart) + 1)} return textLinesUnavailableReason;`)(tr);
const LOCKED = reason();
const missingReason = new Function('tr', 'textLinesUnavailableReason',
  `${sourceOf('pageTextLinesFailed')}${sourceOf('textLinesRetryPageIdFor')}${sourceOf('textObjectDataMissingReason')}
  return textObjectDataMissingReason;`)(tr, reason);

// A dense page loaded stepwise (more objects to load) whose text could not be read: its rows are locked for that.
const runtime = { pageInspections: new Map([['p1', { inspectionBatch: { complete: false } }]]) };
const lockedRow = { sourceId: 'p1:txt:4', textRowLocked: true, identityLocked: true, identityLockedReason: LOCKED,
  textLinesRetryPageId: 'p1' };

test('a style action on a row locked for unread text names the unread text, not "Load more editable objects"', () => {
  assert.match(LOCKED, /could not be read, so its lines are locked\. Choose Load again/u);
  assert.equal(missingReason(runtime, 'p1', lockedRow), LOCKED);
});

test('also for the item the Inspector builds for a selected row (no lock flag), from the page state', () => {
  const failed = { pageInspections: new Map([['p1', { inspectionBatch: { complete: false }, revision: 3, pageEpoch: 1 }]]),
    pageTextLinesUnavailable: new Set(['p1:3:1']) };
  assert.equal(missingReason(failed, 'p1', { sourceId: 'p1:txt:4' }), LOCKED);
});

test('other rows keep their reasons', () => {
  assert.match(missingReason(runtime, 'p1', { sourceId: 'p1:txt:5', textRowLocked: true }), /Load more editable objects/u);
  assert.equal(missingReason({ pageInspections: new Map() }, 'p1', { semanticBindingError: 'no match' }), 'no match');
});

// Review U5a, finding 1: only the PDF.js rows are locked for the unread text. An inserted native text or a Fernwork frame
// keeps its own id (pdfjsRowsUntilLineList), is not locked, and on a page loaded stepwise still waits for more objects.
const failedStepwise = { pageInspections: new Map([['p1', { inspectionBatch: { complete: false }, revision: 3, pageEpoch: 1 }]]),
  pageTextLinesUnavailable: new Set(['p1:3:1']) };
const ownIdItems = {
  'an inserted native text': { sourceId: 'p1:txt:native:obj-7', stableId: 'obj-7', liveStableId: 'obj-7',
    nativeLayerTarget: true },
  'a Fernwork frame': { sourceId: 'p1:txt:12', liveStableId: 'frame-3', nativeLayerTarget: true, textFrame: true },
  'the Inspector item of an inserted native text (no edit yet)': { sourceId: 'p1:txt:native:obj-7' },
};

test('an inserted text or a frame on a page whose text could not be read keeps "Load more editable objects"', () => {
  for (const [name, item] of Object.entries(ownIdItems)) {
    assert.match(missingReason(failedStepwise, 'p1', item), /Load more editable objects/u, name);
  }
  assert.equal(missingReason(failedStepwise, 'p1', { sourceId: 'p1:txt:4' }), LOCKED, 'a PDF.js row');
  assert.equal(missingReason(failedStepwise, 'p1', lockedRow), LOCKED, 'a locked row');
});

test('the action shows that reason as the locked-row hint, with Load again', () => {
  const queue = shell.slice(shell.indexOf('const queueTextAction = (kind, args, extra = {}) => {'));
  const refusal = queue.slice(0, queue.indexOf('const refused = enqueueTextAction('));
  // Review U5a, finding 1: with the same rule as the reason (a locked row only, not an inserted text or a frame).
  assert.match(refusal, /const textLinesRetryPageId = textLinesRetryPageIdFor\(pdfiumRuntime, layer\.pageId, layer\.item\);/u);
  assert.match(refusal, /if \(textLinesRetryPageId\) showLockedObjectHint\(textDataMissing, textLinesRetryPageId\);\s*else showToast\(textDataMissing, 'error'\);/u);
});
