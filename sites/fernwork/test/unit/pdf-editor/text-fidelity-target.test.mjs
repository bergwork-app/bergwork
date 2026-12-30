import test from 'node:test';
import assert from 'node:assert/strict';
import { previewReadyInPage, matchProbedLine, summarizeTextFidelity } from '../../../../../packages/pdf-editor/scripts/text-fidelity-target.mjs';

const item = { key: 'text:a:txt:native:pdf-object-001', page: 0, source: 'Notes', text: 'Notes',
  x: 54, y: 121, w: 60, h: 12, sheetWidth: 612 };
const reopened = { ...item, key: 'text:b:txt:native:pdf-object-002', x: 108, y: 242, w: 120, h: 24, sheetWidth: 1224 };

test('a fresh PDF session has new page and native object ids, even at the same zoom', () => {
  const next = { ...item, key: reopened.key };
  assert.equal(matchProbedLine(item, [next]), next.key);
});

test('match the same label at a different zoom without confusing its neighbours or another page', () => {
  assert.equal(matchProbedLine(item, [{ ...reopened, key: 'above', y: 215 },
    { ...reopened, key: 'other', page: 1 }, reopened]), reopened.key);
});

test('never accept ambiguous ink, a changed draft or the wrong source', () => {
  assert.equal(matchProbedLine(item, [reopened, { ...reopened, key: 'duplicate' }]), null);
  assert.equal(matchProbedLine(item, [{ ...reopened, text: 'Notes ed' }]), null);
  assert.equal(matchProbedLine(item, [{ ...reopened, source: 'Other' }]), null);
});

test('a missing pre-edit or a failed probe cannot give a green fidelity run', () => {
  const ok = { status: 'ok', kinds: {}, stages: { commit: { prefixDiff: 0 } } };
  const failed = { status: 'fail', kinds: { Box: 2 } };
  const missing = { status: 'missing', detail: 'text gone after the pre-edit' };
  const error = { status: 'error', detail: 'probe failed' };
  const summary = summarizeTextFidelity([ok, failed, missing, error]);
  assert.deepEqual(summary.measured, [ok, failed]);
  assert.deepEqual(summary.errors, [missing, error]);
  assert.deepEqual(summary.withKinds, [failed]);
  assert.equal(summarizeTextFidelity([ok]).exitCode, 0);
  for (const cases of [[], [ok, missing], [ok, error], [ok, failed], Array(6).fill(missing)]) {
    assert.equal(summarizeTextFidelity(cases).exitCode, 1);
  }
});

test('an aborted second opening cannot count as a successful commit comparison', () => {
  for (const stages of [{}, { commit: { skipped: true } }]) {
    const incomplete = { status: 'ok', kinds: {}, stages };
    const summary = summarizeTextFidelity([incomplete]);
    assert.equal(summary.exitCode, 1);
    assert.deepEqual(summary.measured, []);
    assert.deepEqual(summary.errors, [incomplete]);
  }
});

test('a previous fallback or an earlier drawing of the same word cannot acknowledge the next edit', () => {
  const field = { value: 'Notes', dataset: { textEditRenderer: 'pdfium' } };
  const log = [{ supported: false }, { text: 'Notes', supported: true, paintedAt: 12 }];
  const ready = new Function('document', 'window', 'return (' + previewReadyInPage.toString() + ')')(
    { querySelector: () => field }, { __fernworkTextEditPreviewLog: log });
  const from = log.length;
  assert.equal(ready(from), false);
  log.push({ text: 'Notes!', supported: true, paintedAt: 13 });
  assert.equal(ready(from), false);
  log.push({ text: 'Notes', supported: true });
  assert.equal(ready(from), false);
  log.at(-1).paintedAt = 14;
  assert.equal(ready(from), true);
  field.dataset.textEditRenderer = 'dom';
  field.dataset.textEditPending = 'true';
  assert.equal(ready(log.length), false);
  delete field.dataset.textEditPending;
  assert.equal(ready(log.length), true);
});
