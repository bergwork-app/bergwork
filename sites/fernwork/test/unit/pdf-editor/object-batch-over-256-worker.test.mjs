// bulk-action-over-256-objects-rejected: Delete, a move or a style change of more than 256 selected objects is one
// transaction of one command per object (one Undo for the gesture). The worker refused every transaction over its
// 256-command ceiling, so Ctrl+A and Delete on a dense plan did nothing but show an error. A bounded object batch now
// passes: one command type (delete, transform, set-properties), distinct top-level targets bound on one page, at most
// maxObjectsPerPage of them. Everything else over the ceiling is still refused and leaves the document as it was.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function runtime(t) {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, executeEngineSessionRequest, saveDocument, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const api = instance.exports;
  const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

/** `pages` pages of 842 × 595 with `count` short stroked paths each, like the hatching of a plan. */
async function hatchedPdf(count, pages = 1) {
  const pdf = await PDFDocument.create();
  for (let p = 0; p < pages; p += 1) {
    const page = pdf.addPage([842, 595]);
    const ops = [];
    for (let i = 0; i < count; i += 1) {
      const x = 20 + (i % 400) * 2;
      const y = 30 + Math.floor(i / 400) * 4;
      ops.push(`${x} ${y} m ${x + 1.5} ${y + 3} l S`);
    }
    const contents = pdf.context.register(pdf.context.flateStream(`q 0.2 0.4 0.2 RG 0.3 w\n${ops.join('\n')}\nQ\n`));
    page.node.set(PDFName.of('Contents'), pdf.context.obj([contents]));
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let counter = 0;
const request = (session, type, payload = {}, extra = {}) => ({ protocolVersion: 1, requestId: `batch-${++counter}`, type,
  sessionId: session.id, revision: session.revision, transactionId: null, payload, ...extra });
/** The worker's answer; a refused request throws there (the message loop answers it as an error response). */
async function run(api, pdfium, session, type, payload, extra) {
  try {
    const { response } = await api.executeEngineSessionRequest(pdfium, request(session, type, payload, extra));
    return response;
  } catch (error) {
    return { ok: false, error: { code: error.code, message: error.message } };
  }
}
const inspectPaths = async (api, pdfium, session, pageIndex = 0) =>
  (await run(api, pdfium, session, 'inspectPage', { pageIndex })).result.objects.filter(object => object.typeName === 'path');
const open = (api, pdfium, bytes, name, pageIds = ['p0']) => api.openEngineSession(pdfium, { payload: { bytes, pageIds,
  requestedSessionId: name, warmFidelityBaseline: false } });

const KINDS = {
  delete: { type: 'object.delete', payload: () => ({}) },
  move: { type: 'object.transform',
    payload: object => ({ matrix: [object.matrix.a, object.matrix.b, object.matrix.c, object.matrix.d, object.matrix.e + 5, object.matrix.f + 7] }) },
  style: { type: 'object.set-properties', payload: () => ({ strokeColor: [200, 0, 0, 255], strokeWidth: 1.25 }) },
};
const commandsFor = (kind, objects, prefix) => objects.map((object, index) => ({ commandId: `${prefix}-${index}`,
  type: KINDS[kind].type, targetId: object.stableId,
  payload: { pageId: 'p0', pageIndex: 0, semanticSourceId: `p0:object:${object.objectId}`, ...KINDS[kind].payload(object) } }));

/** What the exported document shows: the paths of page 1 by the centre of their box (stroke colour and width with them). */
async function exported(api, pdfium, session, name) {
  const bytes = api.saveDocument(pdfium, session.documentHandle);
  const reopened = open(api, pdfium, bytes, name);
  try {
    return (await inspectPaths(api, pdfium, reopened)).map(object => ({
      at: [Math.round((object.bounds.left + object.bounds.right) * 2) / 4, Math.round((object.bounds.bottom + object.bounds.top) * 2) / 4],
      stroke: JSON.stringify(object.strokeColor), width: object.strokeWidth,
    })).sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  } finally { api.closeEngineSession(pdfium, reopened); }
}

for (const kind of Object.keys(KINDS)) {
  test(`${kind} of 300 paths on one page is one transaction; export, Undo (snapshot) and Redo match`, { timeout: 300_000 }, async t => {
    const { api, pdfium } = await runtime(t);
    const session = open(api, pdfium, await hatchedPdf(300), `batch-${kind}`);
    try {
      const objects = await inspectPaths(api, pdfium, session);
      assert.equal(objects.length, 300);
      const original = await exported(api, pdfium, session, `batch-${kind}-original`);
      const checkpoint = await run(api, pdfium, session, 'checkpoint', { retainAsResource: true });
      const hash = checkpoint.result.hash;
      const commands = commandsFor(kind, objects, kind);

      const forward = await run(api, pdfium, session, 'applyTransaction', { commands }, { transactionId: `${kind}-forward` });
      assert.equal(forward.ok, true, JSON.stringify(forward.error));
      assert.equal(forward.result.committedRevision, 1);
      assert.equal(forward.result.effects.length, 300);
      const after = await exported(api, pdfium, session, `batch-${kind}-after`);
      if (kind === 'delete') assert.equal(after.length, 0);
      else {
        assert.equal(after.length, 300);
        if (kind === 'move') {
          assert.deepEqual(after.map(item => item.at), original.map(item => [item.at[0] + 5, item.at[1] + 7]));
          assert.deepEqual(after.map(item => item.stroke), original.map(item => item.stroke));
        } else {
          assert.deepEqual(after.map(item => item.at), original.map(item => item.at));
          assert.ok(after.every(item => item.stroke !== original[0].stroke && item.width === 1.25), JSON.stringify(after[0]));
          assert.equal(new Set(after.map(item => item.stroke)).size, 1);
        }
      }
      // The session's own objects say the same (every binding was refreshed, none lost).
      const live = await inspectPaths(api, pdfium, session);
      assert.equal(live.length, kind === 'delete' ? 0 : 300);
      if (kind !== 'delete') assert.deepEqual(new Set(live.map(object => object.stableId)), new Set(objects.map(object => object.stableId)));

      const undo = await run(api, pdfium, session, 'applyTransaction', {
        commands: [{ commandId: `${kind}-undo`, type: 'document.restore-snapshot', targetId: 'document', payload: { resourceHash: hash } }],
        resourceHashes: [hash] }, { transactionId: `${kind}-undo` });
      assert.equal(undo.ok, true, JSON.stringify(undo.error));
      assert.deepEqual(await exported(api, pdfium, session, `batch-${kind}-undone`), original);

      // Redo sends the same commands again (the snapshot brought the bindings back).
      const redo = await run(api, pdfium, session, 'applyTransaction',
        { commands: commandsFor(kind, await inspectPaths(api, pdfium, session), `${kind}-redo`) }, { transactionId: `${kind}-redo` });
      assert.equal(redo.ok, true, JSON.stringify(redo.error));
      assert.deepEqual(await exported(api, pdfium, session, `batch-${kind}-redone`), after);
    } finally { api.closeEngineSession(pdfium, session); }
  });
}

test('over the ceiling, mixed, duplicate, two-page, nested and oversized object batches are refused unchanged', { timeout: 300_000 }, async t => {
  const { api, pdfium } = await runtime(t);
  const session = open(api, pdfium, await hatchedPdf(300, 2), 'batch-reject', ['p0', 'p1']);
  try {
    const first = await inspectPaths(api, pdfium, session, 0);
    const second = await inspectPaths(api, pdfium, session, 1);
    const baseline = api.saveDocument(pdfium, session.documentHandle);
    const deletes = objects => commandsFor('delete', objects, 'reject').map(command => ({ ...command, payload: {} }));
    const cases = {
      'two pages': deletes([...first.slice(0, 200), ...second.slice(0, 100)]),
      'one target twice': deletes([...first.slice(0, 200), ...first.slice(0, 100)]),
      mixed: [...deletes(first.slice(0, 150)),
        ...commandsFor('move', first.slice(150), 'mixed').map(command => ({ ...command, payload: { matrix: command.payload.matrix } }))],
      'a nested payload': deletes(first).map((command, index) => index === 3 ? { ...command, payload: { nested: true } } : command),
      'another page named in the payload': deletes(second).map(command => ({ ...command, payload: { pageIndex: 0 } })),
      'an unbound target': deletes(first).map((command, index) => index === 0 ? { ...command, targetId: 'no-such-object' } : command),
      'an unsupported type': first.map((object, index) => ({ commandId: `reorder-${index}`,
        type: 'object.reorder', targetId: object.stableId, payload: { destinationIndex: 0 } })),
    };
    for (const [name, commands] of Object.entries(cases)) {
      assert.ok(commands.length > 256, name);
      const response = await run(api, pdfium, session, 'applyTransaction', { commands }, { transactionId: `reject-${name}` });
      assert.equal(response.ok, false, name);
      assert.match(response.error.message, /Transaction command limit exceeded/u, name);
      assert.equal(session.revision, 0, name);
      assert.deepEqual(api.saveDocument(pdfium, session.documentHandle), baseline, name);
    }
    // More than the page may hold is refused, and a stricter ceiling a caller installs has no exception.
    const all = await hatchedPdf(300);
    for (const [name, limits] of Object.entries({ 'over maxObjectsPerPage': { maxObjectsPerPage: 299 },
      'a stricter ceiling': { maxCommandsPerTransaction: 255 } })) {
      const strict = open(api, pdfium, all, `batch-strict-${name}`);
      try {
        const objects = await inspectPaths(api, pdfium, strict);
        Object.assign(strict.limits, limits);
        const strictBaseline = api.saveDocument(pdfium, strict.documentHandle);
        const response = await run(api, pdfium, strict, 'applyTransaction', { commands: deletes(objects) }, { transactionId: `strict-${name}` });
        assert.equal(response.ok, false, name);
        assert.match(response.error.message, /Transaction command limit exceeded/u, name);
        assert.deepEqual(api.saveDocument(pdfium, strict.documentHandle), strictBaseline, name);
      } finally { api.closeEngineSession(pdfium, strict); }
    }
  } finally { api.closeEngineSession(pdfium, session); }
});
