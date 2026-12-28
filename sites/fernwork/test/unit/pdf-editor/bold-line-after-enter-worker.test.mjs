// A line that got a second one with Enter, saved and opened again, made bold as a whole: the longer line broke, and its last word went to a
// line of its own (browser run 2026-12-27).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] });
test.after(() => worker.close());
/** Opens the file, writes its text with `change` and gives the text as it stands then, and the file. */
async function written(bytes, change) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  try {
    await engine.open(bytes, { pageIds: ['page'], warmFidelityBaseline: false });
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'bold', checkpointEvery: 0 });
    const read = async () => (await engine.inspectPage({ pageId: 'page', pageIndex: 0 })).objects.find(object => object.text?.includes('Team'));
    const object = await read(), { bounds } = object, payload = change(object);
    await kernel.execute({ label: 'write', commands: [createPdfCommand({ commandId: 'write', type: 'text-block.replace', targetId: object.stableId, payload: {
      pageIndex: 0, textFrame: true, sourceText: object.text, fontSize: 14, targetSourceX: bounds.left, targetSourceY: 400 - bounds.top,
      targetSourceW: payload.block.width, targetSourceH: bounds.top - bounds.bottom, ...payload } })],
    inverseCommands: [createPdfCommand({ commandId: 'back', type: 'object.delete', targetId: object.stableId, payload: {} })] });
    return { text: await read(), file: (await engine.checkpoint()).bytes };
  } finally { await engine.close(); }
}

for (const narrower of [0, 20]) test(narrower ? 'a frame made narrower meanwhile wraps as before' : 'each line stays one line in bold', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([420, 400]).drawText('Ihr Team', { x: 60, y: 300, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  const block = { fontSize: 14, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
  const two = await written(await doc.save(), ({ bounds }) => ({ text: 'Ihr Team\nDer Vorstand', block: { ...block, width: bounds.right - bounds.left, height: 13 } }));
  const bold = await written(two.file, object => ({ text: object.text, fontKey: 'helveticaBold', fontWeight: '700', fontStyle: 'normal', fontOverride: true,
    block: { ...object.block, width: object.block.width - narrower } }));
  const lines = Math.round((bold.text.block.contentHeight - two.text.block.contentHeight) / (14 * 1.2));
  assert.equal(lines, narrower ? 1 : 0, 'lines more than before');
});
