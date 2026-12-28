import test from 'node:test';
import assert from 'node:assert/strict';

import { PdfDraftWriterLease } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/writer-lease.js';
import {
  TextScriptClass,
  classifyTextScript,
  resolveTextCommitPolicy,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/font-policy.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

const inertTimers = {
  setInterval: () => 1,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
};

test('fallback writer lease allows one writer and supports explicit handoff', async () => {
  const storage = memoryStorage();
  let now = 1_000;
  const first = new PdfDraftWriterLease({
    documentKey: 'draft-a',
    ownerId: 'tab-a',
    storage,
    locks: null,
    timers: inertTimers,
    now: () => now,
  });
  const second = new PdfDraftWriterLease({
    documentKey: 'draft-a',
    ownerId: 'tab-b',
    storage,
    locks: null,
    timers: inertTimers,
    now: () => now,
  });
  assert.equal(await first.acquire(), true);
  assert.equal(await second.acquire(), false);
  assert.throws(() => second.assertWritable(), /another tab/i);
  await first.release();
  assert.equal(await second.acquire(), true);
  second.assertWritable();
  now += 20_000;
  await second.release();
});

test('script and font policy blocks silent complex-script corruption', () => {
  assert.equal(classifyTextScript('Fernwork PDF'), TextScriptClass.LATIN);
  assert.equal(classifyTextScript('PDF 编辑'), TextScriptClass.MIXED);
  assert.equal(
    resolveTextCommitPolicy({ text: '编辑', shapingAvailable: false }).fontPolicy,
    'blocked-missing-shaper',
  );
  assert.equal(classifyTextScript('مرحبا'), TextScriptClass.COMPLEX);
  assert.equal(classifyTextScript('English العربية'), TextScriptClass.MIXED);
  const blocked = resolveTextCommitPolicy({ text: 'مرحبا', shapingAvailable: false });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.fontPolicy, 'blocked-missing-shaper');
  const shaped = resolveTextCommitPolicy({
    text: 'مرحبا',
    shapingAvailable: true,
    sourceFontAvailable: true,
  });
  assert.equal(shaped.allowed, true);
  assert.equal(shaped.fontPolicy, 'source-font-reuse');
  const warned = resolveTextCommitPolicy({ text: 'Plain Latin' });
  assert.equal(warned.allowed, true);
  assert.match(warned.warning, /exact font/i);
  const strict = resolveTextCommitPolicy({ text: 'Plain Latin', strictFontFidelity: true });
  assert.equal(strict.allowed, false);
  assert.equal(strict.fontPolicy, 'blocked-font-substitution');
});
