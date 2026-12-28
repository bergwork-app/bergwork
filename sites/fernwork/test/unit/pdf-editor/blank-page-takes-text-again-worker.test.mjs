// A blank page, a text box, the text box deleted, a new one: refused as "This transparent page cannot be safely edited" (0.1.2 as well,
// found 2026-12-26 by cutting and pasting a text box).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

for (const notes of [false, true]) test(`a blank page${notes ? ' with a comment and a form field' : ''} takes a text box again after the first one was deleted, and Undo and Redo of both`, async t => {
  const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] });
  t.after(() => worker.close());
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([400, 300]);
  if (notes) {
    // Annotations are no content of the page: it is still a blank one.
    doc.getForm().createTextField('name').addToPage(sheet, { x: 20, y: 20, width: 120, height: 20 });
    sheet.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 250, 320, 270], Contents: PDFString.of('Please check') })));
  }
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  await engine.open(await doc.save(), { pageIds: ['page'], warmFidelityBaseline: false });
  t.after(() => engine.close());
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'blank', checkpointEvery: 0 });
  let count = 0;
  const command = (type, targetId, payload = {}) => createPdfCommand({ commandId: `command-${count += 1}`, type, targetId, payload });
  const box = text => ({ pageIndex: 0, kind: 'text', text, fontName: 'Helvetica', fontSize: 18, fillColor: [17, 17, 17, 255], textBlock: true,
    bounds: { left: 100, right: 200, bottom: 150, top: 176 },
    block: { width: 100, height: 26, fontSize: 18, align: 'left', verticalAlign: 'top', lineHeight: 1.2, overflow: 'visible' } });
  const texts = async () => (await engine.inspectPage({ pageId: 'page', pageIndex: 0 })).objects.map(object => object.text).filter(Boolean);
  await kernel.execute({ label: 'first', commands: [command('object.insert', 'first', box('First'))], inverseCommands: [command('object.delete', 'first')] });
  assert.deepEqual(await texts(), ['First']);
  await kernel.execute({ label: 'delete', commands: [command('object.delete', 'first')], inverseCommands: [command('object.insert', 'first', box('First'))] });
  assert.deepEqual(await texts(), []);
  await kernel.execute({ label: 'second', commands: [command('object.insert', 'second', box('Second'))], inverseCommands: [command('object.delete', 'second')] });
  assert.deepEqual(await texts(), ['Second']);
  await kernel.undo();
  await kernel.undo();
  assert.deepEqual(await texts(), ['First']);
  await kernel.redo();
  await kernel.redo();
  assert.deepEqual(await texts(), ['Second']);
  if (!notes) return;
  const saved = await PDFDocument.load((await engine.checkpoint()).bytes);
  assert.equal(saved.getForm().getTextField('name').acroField.getWidgets().length, 1, 'the form field stays');
  const kinds = saved.getPage(0).node.Annots().asArray().map(ref => saved.context.lookup(ref));
  assert.deepEqual(kinds.map(annotation => String(annotation.get(PDFName.of('Subtype')))).sort(), ['/Text', '/Widget']);
  assert.equal(kinds.find(annotation => String(annotation.get(PDFName.of('Subtype'))) === '/Text').lookup(PDFName.of('Contents')).decodeText(), 'Please check');
});
