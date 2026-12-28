import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { until } from '../../support/turns.mjs';

// The silent font import of the first edit (and the other read-only snapshot
// verifications) share one pdf-lib parse of the committed snapshot, which is
// prepared while the opened document is idle instead of inside the edit.

const workerSource = (await readFile(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8'))
  .replace(/\r\n/g, '\n');

function load(env) {
  const start = workerSource.indexOf('const PDF_LIB_WORKER_PARSE_SPEED');
  const end = workerSource.indexOf('\n// Byte-scoped verification', start);
  assert.ok(start >= 0 && end > start, 'Could not locate the snapshot pdf-lib cache.');
  return new Function(
    'PDFDocument', 'engineSessions', 'fidelityBaselineWorkerIdle', 'lastWorkerRequestFinishedAt',
    'CONTENT_PROBE_WARMUP_QUIET_MS', 'CONTENT_PROBE_WARMUP_DELAY_MS',
    `${workerSource.slice(start, end)}
    return { snapshotPdfLibDocument, releaseStaleSnapshotPdfLibDocument, scheduleSnapshotPdfLibPrewarm };`,
  )(env.PDFDocument, env.engineSessions, () => env.idle, 0, 0, 5);
}

function environment() {
  const loads = [];
  const env = {
    idle: true,
    engineSessions: new Map(),
    loads,
    PDFDocument: {
      async load(bytes, options) {
        loads.push({ bytes, parseSpeed: options.parseSpeed });
        if (bytes.length === 0) throw new Error('empty');
        return { parsedFrom: bytes };
      },
    },
  };
  return env;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('read-only verifications of one snapshot share a single parse', async () => {
  const env = environment();
  const api = load(env);
  const snapshot = new Uint8Array([1, 2, 3]);
  const [first, second] = await Promise.all([api.snapshotPdfLibDocument(snapshot), api.snapshotPdfLibDocument(snapshot)]);
  assert.equal(first, second);
  assert.equal(env.loads.length, 1);
  // A new snapshot (a commit replaces the buffer) is parsed again.
  const next = new Uint8Array([1, 2, 3]);
  assert.equal((await api.snapshotPdfLibDocument(next)).parsedFrom, next);
  assert.equal(env.loads.length, 2);
  // Failures are reported and not cached.
  const broken = new Uint8Array();
  await assert.rejects(api.snapshotPdfLibDocument(broken), /empty/u);
  await assert.rejects(api.snapshotPdfLibDocument(broken), /empty/u);
  assert.equal(env.loads.length, 4);
});

test('the idle prewarm parses an editable session before its first commit only', async () => {
  const env = environment();
  const api = load(env);
  const bytes = new Uint8Array([7]);
  const session = { id: 's', revision: 0, initialRevision: 0, warmFidelityBaselineEnabled: true, committedSnapshotBytes: bytes };
  env.engineSessions.set(session.id, session);
  env.idle = false;
  api.scheduleSnapshotPdfLibPrewarm(session);
  api.scheduleSnapshotPdfLibPrewarm(session);
  await wait(40);
  assert.equal(env.loads.length, 0, 'waits while the worker is busy');
  env.idle = true;
  await until(() => env.loads.length, 'the idle prewarm');
  assert.equal(env.loads.length, 1);
  assert.notEqual(env.loads[0].parseSpeed, Infinity, 'the prewarm yields between slices');
  await api.snapshotPdfLibDocument(bytes);
  assert.equal(env.loads.length, 1, 'the first edit reuses the prewarmed parse');

  const readOnly = { id: 'r', revision: 0, initialRevision: 0, warmFidelityBaselineEnabled: false, committedSnapshotBytes: new Uint8Array([8]) };
  const edited = { id: 'e', revision: 1, initialRevision: 0, warmFidelityBaselineEnabled: true, committedSnapshotBytes: new Uint8Array([9]) };
  env.engineSessions.set(readOnly.id, readOnly);
  env.engineSessions.set(edited.id, edited);
  api.scheduleSnapshotPdfLibPrewarm(readOnly);
  api.scheduleSnapshotPdfLibPrewarm(edited);
  await wait(60);
  assert.equal(env.loads.length, 1);
});

test('a parse no session snapshot refers to any more is released', async () => {
  const env = environment();
  const api = load(env);
  const session = { id: 's', committedSnapshotBytes: new Uint8Array([1]) };
  env.engineSessions.set(session.id, session);
  const first = await api.snapshotPdfLibDocument(session.committedSnapshotBytes);
  api.releaseStaleSnapshotPdfLibDocument();
  assert.equal(await api.snapshotPdfLibDocument(session.committedSnapshotBytes), first);
  session.committedSnapshotBytes = new Uint8Array([2]);
  api.releaseStaleSnapshotPdfLibDocument();
  const previous = env.loads.length;
  await api.snapshotPdfLibDocument(first.parsedFrom);
  assert.equal(env.loads.length, previous + 1);
});
