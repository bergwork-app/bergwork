import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { createEngineRequest, EngineRequestType } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

// XC-6: a whole page inspection goes back behind an edit that waits for it (at most twice), so the edit does not wait
// for a dense page. The worker counted that on the request, which createEngineRequest freezes: the requeue threw
// "Cannot add property inspectionRequeues, object is not extensible" and the inspection failed. On dense plan A a
// Delete on the map while its first inspection ran left the map uninspected; the click on its text after the Undo
// then waited for two whole inspections (4.6-6.2 s, kartenklick 30.11.).

const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);

async function workerExports() {
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { takeInspectionRequeue, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  return instance.exports;
}

test('a whole inspection behind a waiting edit is requeued twice on a frozen request, then runs through', async t => {
  const api = await workerExports();
  t.after(() => {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  });
  const request = createEngineRequest({ requestId: 'inspect-map', type: EngineRequestType.INSPECT_PAGE,
    sessionId: 'session', revision: 1, payload: { pageId: 'map', pageIndex: 1 } });
  assert.ok(Object.isFrozen(request), 'requests are frozen');
  assert.equal(api.takeInspectionRequeue(request), true);
  assert.equal(api.takeInspectionRequeue(request), true);
  assert.equal(api.takeInspectionRequeue(request), false, 'the third time it runs through');
  const other = createEngineRequest({ requestId: 'inspect-map-2', type: EngineRequestType.INSPECT_PAGE,
    sessionId: 'session', revision: 2, payload: { pageId: 'map', pageIndex: 1 } });
  assert.equal(api.takeInspectionRequeue(other), true, 'each request counts its own');
});

test('source: the worker writes nothing onto a request', async () => {
  const source = await readFile(workerUrl, 'utf8');
  assert.doesNotMatch(source, /\brequest\.[A-Za-z_]+\s*(\+\+|[-+*]?=[^=])/u);
});

test('source: a press waiting for a line list nobody asks for any more asks for the page again', async () => {
  const shell = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const start = shell.indexOf('const waitForPageObjects = (waiting) => {');
  const loop = shell.slice(start, shell.indexOf('return true;\n  };', start));
  assert.ok(start > 0 && loop.length > 0);
  assert.match(loop, /if \(linesComing && !pdfiumRuntime\.pageInspections\.has\(page\.id\) &&\n\s+!pdfiumRuntime\.pageInspectionPromises\?\.has\(`\$\{page\.id\}:initial`\) &&/u);
  assert.match(loop, /void pdfiumRuntime\.ensurePageInspection\(page, pageIndex\)\.catch\(\(\) => \{\}\);/u);
});

test('source: an Undo notes a press or an Escape until its late focus of what came back is decided', async () => {
  const shell = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const start = shell.indexOf('let pressedSinceStep = false;');
  const block = shell.slice(start, shell.indexOf("globalThis.__fernworkDebugLog?.write?.('debug', 'pdf.history-focus'", start));
  assert.ok(start > 0 && block.length > 0);
  assert.doesNotMatch(block, /queued\.then\(stopNoting, stopNoting\)/u, 'not at the step\'s answer: the focus comes two frames later');
  assert.match(block, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \{\n\s+stopNoting\(\);/u);
});
