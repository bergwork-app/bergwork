// The actual PDF worker in Node for page inspections: open a session on bytes and inspect pages, without the browser.
// Shared by the U1a line tests (inspection-text-lines-*.test.mjs) and the inspection timing script.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

export async function inspectionWorker({ workerPath = null, extraExports = [], onPost = null } = {}) {
  const workerUrl = workerPath
    ? new URL(`file://${workerPath}`)
    : new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const names = ['init', 'openEngineSession', 'closeEngineSession', 'applySessionTransaction', 'inspectSessionPage',
    'saveDocument', 'fidelityBaselineYieldChannel', ...extraExports];
  const bundle = await build({
    stdin: { contents: `${source}\nexport { ${names.join(', ')} };`, resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage: message => onPost?.(message) }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  const api = instance.exports;
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const sessions = [];
  let sequence = 0;
  return {
    api,
    pdfium,
    open(bytes) {
      sequence += 1;
      const session = api.openEngineSession(pdfium, { payload: {
        bytes, requestedSessionId: `inspection-${sequence}`, warmFidelityBaseline: false,
      } });
      sessions.push(session);
      return session;
    },
    inspect(session, pageIndex = 0) {
      return api.inspectSessionPage(pdfium, session, { pageIndex });
    },
    closeSessions() {
      for (const session of sessions.splice(0)) api.closeEngineSession(pdfium, session);
    },
    close() {
      for (const session of sessions.splice(0)) api.closeEngineSession(pdfium, session);
      api.fidelityBaselineYieldChannel?.port1.close();
      api.fidelityBaselineYieldChannel?.port2.close();
    },
  };
}
