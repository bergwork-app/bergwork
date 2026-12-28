// The actual PDF worker in Node for native annotation writes (annotation.set, page.set-entry): open a session on
// bytes, apply transactions, save. Shared by the native-annotation, comment and XFDF unit tests.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

export async function nativeAnnotationWorker(t) {
  const workerUrl = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({
    stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, saveDocument, renderCommittedTextPicture, inspectSessionPage, readSessionAnnotations, extractCommentAnnotations, putSessionResource, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
  });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    instance.exports.fidelityBaselineYieldChannel?.port1.close();
    instance.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  const runtime = instance.exports;
  const pdfium = await runtime.init({ wasmBinary: await readFile(new URL('../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
  pdfium.PDFiumExt_Init();
  let sequence = 0;
  const sessions = [];
  t.after(() => { for (const session of sessions) runtime.closeEngineSession(pdfium, session); });
  return {
    runtime,
    pdfium,
    open(bytes, id = `native-${sessions.length + 1}`) {
      const session = runtime.openEngineSession(pdfium, { payload: { bytes, requestedSessionId: id, warmFidelityBaseline: false } });
      sessions.push(session);
      return session;
    },
    async apply(session, commands) {
      sequence += 1;
      return runtime.applySessionTransaction(pdfium, session, {
        transactionId: `tx-${sequence}`, revision: session.revision,
        payload: { commands: commands.map((command, index) => ({ commandId: `c-${sequence}-${index}`, type: 'annotation.set', ...command })) },
      });
    },
    async putFragment(session, bytes) {
      const hash = createHash('sha256').update(bytes).digest('hex');
      await runtime.putSessionResource(pdfium, session, { hash, kind: 'pdf-snapshot', bytes });
      return hash;
    },
    save: session => runtime.saveDocument(pdfium, session.documentHandle),
    read: (session, payload = {}) => runtime.readSessionAnnotations(pdfium, session, payload),
  };
}

/** annotation.set inserting `payload` on page `pageIndex` under the target `targetId`. */
export const annotationSet = (targetId, payload, pageIndex = 0) => ({ targetId, payload: { pageIndex, ...payload } });
export const effectOf = (result, targetId) => result.effects.find(effect => effect.stableId === targetId);
