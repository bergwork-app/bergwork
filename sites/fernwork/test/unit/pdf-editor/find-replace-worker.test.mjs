import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { textItemsFromInspection } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-items-from-inspection.js';
import { occurrences, replacementGroups, replacementCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/find-replace.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfTransaction } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';

test('replace text on two pages with the inline writer, keep its font, ink and baseline, delete an empty line', async t => {
  const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] });
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  t.after(async () => { await engine.close(); worker.close(); });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageIds = ['first', 'second'];
  for (const text of ['Blue House', 'House']) pdf.addPage([420, 400]).drawText(text, { x: 45, y: 235, color: rgb(0, 0, 1), font, size: 15 });
  await engine.open(await pdf.save(), { pageIds, warmFidelityBaseline: false });
  const commands = [];
  let original;
  for (const [pageIndex, pageId] of pageIds.entries()) {
    const inspection = await engine.inspectPage({ pageIndex, pageId });
    const [item] = textItemsFromInspection({ id: pageId, width: 420, height: 400 }, inspection);
    const object = inspection.objects.find(obj => obj.stableId === item.liveStableId);
    original ||= object;
    const target = { key: pageId, pageIndex, pageId, item, object, sourceId: item.id, text: item.text };
    const [change] = replacementGroups(occurrences(target, 'House'), pageIndex ? '' : 'Building').changes;
    commands.push(replacementCommand(change, pageId));
  }
  await engine.applyTransaction(createPdfTransaction({ sessionId: engine.sessionId, transactionId: 'replace',
    baseRevision: engine.revision, createdAt: 1, commands }));
  const again = worker.open((await engine.checkpoint()).bytes);
  const [changed] = worker.inspect(again).objects;
  assert.equal(changed.text, 'Blue Building');
  assert.deepEqual(changed.fillColor, original.fillColor);
  assert.equal(changed.font.name, original.font.name);
  assert.equal(changed.fontSize, original.fontSize);
  assert.deepEqual(changed.matrix, original.matrix);
  assert.equal(worker.inspect(again, 1).objects.length, 0);
});
