// Corpus finding F2: duplicating a page that was imported from another PDF
// (and inspected, as the editor does after the import) corrupted the PDFium
// WASM heap: the next save trapped with "memory access out of bounds", later
// calls failed with "function signature mismatch". The fixtures are shared
// with test/unit/pdf-editor/page-topology-recovery.test.mjs; run this file
// directly for a quick check against a worker source tree:
//   node test/helpers/pdf-import-duplicate-probe.mjs
// It prints one JSON line: { ok: true, ... } or { ok: false, error }.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

async function loadWorker() {
  const url = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  let source = await readFile(url, 'utf8');
  const runtime = process.env.PDFIUM_CANDIDATE_RUNTIME && resolve(process.env.PDFIUM_CANDIDATE_RUNTIME);
  if (runtime) source = source.replace("'../../pdfium/runtime/index.js'", JSON.stringify(`${runtime}/index.js`));
  // Diagnostic-only: exercise the original direct import path without changing
  // product sources or their recovery policy.
  if (process.env.PDFIUM_DIAGNOSTIC_DISABLE_IMPORT_REOPEN === '1') {
    source = source.replace('function reloadSessionDocumentAfterImport(pdfium, session, bytes) {',
      'function reloadSessionDocumentAfterImport(pdfium, session, bytes) { return;');
  }
  const bundle = await build({ stdin: { contents: `${source}\nexport { init, executeEngineSessionRequest, fidelityBaselineYieldChannel };`, resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)({ addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  const api = instance.exports;
  if (process.env.PDFIUM_DIAGNOSTIC_NATIVE_STACKS === '1') Error.stackTraceLimit = 40;
  api.pdfium = await api.init({ ...(process.env.PDFIUM_DIAGNOSTIC_NATIVE_STACKS === '1' ? { onAbort: reason => console.error('[native-abort]', reason, new Error('native abort').stack) } : {}), wasmBinary: await readFile(runtime ? `${runtime}/pdfium.wasm` : new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  api.pdfium.PDFiumExt_Init();
  return api;
}

// Hand-written: one page, inherited MediaBox, a Times-Roman text line.
export function minimalTarget() {
  const content = 'BT /F1 20 Tf 10 20 Td (History fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 50] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 50] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding 6 0 R >>',
    '<< /Type /Encoding /BaseEncoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

// A page with a highlight and its popup (cross-referenced /Popup and /Parent).
export async function donorWithPopup() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  page.drawText('Donor page with a highlight', { x: 40, y: 200, size: 16, font });
  const context = pdf.context;
  const highlight = context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [40, 195, 260, 215],
    QuadPoints: [40, 215, 260, 215, 40, 195, 260, 195], C: [1, 1, 0], P: page.ref, Contents: PDFString.of('note') });
  const highlightRef = context.register(highlight);
  const popupRef = context.register(context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [260, 200, 380, 280],
    Parent: highlightRef, P: page.ref }));
  highlight.set(PDFName.of('Popup'), popupRef);
  page.node.set(PDFName.of('Annots'), context.obj([highlightRef, popupRef]));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

async function probe() {
  const api = await loadWorker();
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) {
      if (process.env.PDFIUM_DIAGNOSTIC_NATIVE_STACKS === '1') console.error('[request]', request.type, (request.payload?.commands || []).map(c => c.type).join(','));
      return (await api.executeEngineSessionRequest(api.pdfium, request)).response;
    },
    close() {},
  } });
  try {
    await engine.open(process.env.PDFIUM_IMPORT_TARGET ? new Uint8Array(await readFile(process.env.PDFIUM_IMPORT_TARGET)) : minimalTarget(), { password: process.env.PDFIUM_IMPORT_TARGET_PASSWORD || '', pageIds: ['target'], warmFidelityBaseline: false });
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
    let pageIds = ['target'];
    let counter = 0;
    const topology = async (type, targetId, payload) => {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const before = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds], bytes: checkpoint.bytes,
        bindingsSidecar: checkpoint.bindingsSidecar, bindingsCount: checkpoint.bindingsCount,
        engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(before);
      const prefix = `${type}-${++counter}`;
      const result = await kernel.execute({ label: type,
        commands: [createPdfCommand({ commandId: prefix, type, targetId, payload: { ...payload, rollbackResourceHash: before.hash } })],
        inverseCommands: [createPdfCommand({ commandId: `${prefix}:restore`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: 'doc', payload: { resourceHash: before.hash, pageIds: [...before.pageIds] } })] });
      pageIds = [...result.pageIds];
    };
    await engine.inspectPage({ pageId: 'target', pageIndex: 0 });
    const donor = await donorWithPopup();
    const hash = createHash('sha256').update(donor).digest('hex');
    await kernel.registerResource({ hash, kind: 'pdf-snapshot', bytes: donor, bindings: [] });
    await topology(CommandType.PAGE_IMPORT, 'doc', { pageIndex: 1, resourceHash: hash, sourcePageIndices: [0], pageIds: ['imported'] });
    // The editor inspects the imported (dirty) page right after the commit.
    await engine.inspectPage({ pageId: 'imported', pageIndex: 1 });
    await topology(CommandType.PAGE_DUPLICATE, 'imported', { pageIndex: 2, newPageId: 'copy' });
    for (let pageIndex = 0; pageIndex < pageIds.length; pageIndex += 1) {
      await engine.inspectPage({ pageId: pageIds[pageIndex], pageIndex });
    }
    const saved = await PDFDocument.load((await engine.checkpoint()).bytes);
    return { ok: true, pageIds, pageCount: saved.getPageCount(), copyAnnotations: saved.getPage(2).node.Annots()?.size() ?? 0 };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    api.fidelityBaselineYieldChannel?.port1.close();
    api.fidelityBaselineYieldChannel?.port2.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.stdout.write(`${JSON.stringify(await probe())}\n`);
}
