// A text box with a bold word in the standard fonts, pasted into another document: the page had it, but it was not known as the box that was
// pasted. It came back as a foreign Form of single letters under another Stable ID, and the browser drew its own text over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] });
test.after(() => worker.close());
const TEXT = 'Meet in the yard', engines = [];
test.afterEach(async () => { for (const engine of engines.splice(0)) await engine.close(); });
async function open(bytes) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  engines.push(engine);
  await engine.open(bytes, { pageIds: ['page'], warmFidelityBaseline: false });
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: `copy-${engines.length}`, checkpointEvery: 0 });
  const run = (type, targetId, payload) => kernel.execute({ label: type, commands: [createPdfCommand({ commandId: `${type}-${targetId}`, type, targetId, payload })],
    inverseCommands: [createPdfCommand({ commandId: `back-${type}-${targetId}`, type: 'object.delete', targetId, payload: {} })] });
  /** Every text box of the page: its Stable ID, and the text of each look. */
  const read = async () => (await engine.inspectPage({ pageId: 'page', pageIndex: 0 })).objects.filter(object => !object.nested).map(object => [object.stableId,
    (object.richTextDocument?.runs || []).map(run => `${object.text.slice(run.start, run.end)}|${run.style.weight}|${run.style.fontSize}|${run.style.color}`)]);
  return { engine, kernel, run, read };
}
const blank = async () => { const doc = await PDFDocument.create(); doc.addPage([420, 400]); return doc.save(); };
const LOOK = ['Meet|700|30|#cc0000ff', ' in the yard|400|18|#111111ff'];
const BLOCK = { width: 230, height: 40, fontSize: 18, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
/** Writes the box as the editor does: its first word bold, red and large. */
async function write(document, targetId, text, x, y) {
  const face = weight => ({ resourceId: weight === '700' ? 'base14:Helvetica-Bold' : 'base14:Helvetica', family: 'Helvetica', weight, style: 'normal' });
  const plain = { ...face('400'), fontSize: 18, color: '#111111ff' };
  await document.run('text-block.replace', targetId, { pageIndex: 0, textFrame: true, text, fontSize: 18, targetSourceX: x, targetSourceY: y, targetSourceW: 230, targetSourceH: 40, block: BLOCK,
    richTextDocument: { version: 1, text, fontResources: [{ ...face('400'), kind: 'base14' }, { ...face('700'), kind: 'base14' }], defaultCharacterStyle: plain,
      runs: [{ start: 0, end: 4, style: { ...face('700'), fontSize: 30, color: '#cc0000ff' } }, { start: 4, end: text.length, style: plain }] } });
}
/** A document with the box "first", and what the clipboard takes of it. */
async function source() {
  const document = await open(await blank());
  await document.run('object.insert', 'first', { pageIndex: 0, bounds: { left: 100, right: 330, bottom: 260, top: 300 }, kind: 'text', text: TEXT, fontName: 'Helvetica', fontSize: 18,
    fillColor: { r: 17, g: 17, b: 17, a: 255 }, textBlock: true, block: BLOCK });
  await write(document, 'first', TEXT, 100, 100);
  assert.deepEqual(await document.read(), [['first', LOOK]]);
  const { hash, bytes, bindings, pageIds } = await document.engine.checkpoint();
  return { document, clip: { hash, kind: 'pdf-snapshot', bytes, bindings, pageIds } };
}
async function paste(document, clip, targetId, by) {
  await document.kernel.registerResource(clip);
  await document.run('object.paste', targetId, { pageIndex: 0, resourceHash: clip.hash, sourceStableId: 'first', sourceText: TEXT, transform: [1, 0, 0, 1, by, -by] });
}

test('pasted into another document it is the box that was pasted, also after saving and opening', async () => {
  const { clip } = await source(), other = await open(await blank());
  await paste(other, clip, 'copy', 20);
  assert.deepEqual(await other.read(), [['copy', LOOK]]);
  const again = await open((await other.engine.checkpoint()).bytes);
  assert.deepEqual((await again.read()).map(([, look]) => look), [LOOK]);
});

test('pasted twice into its own document, the first one deleted: each copy stands for itself', async () => {
  const { document, clip } = await source();
  await paste(document, clip, 'copy', 20);
  await paste(document, clip, 'second', 90);
  assert.deepEqual(await document.read(), [['first', LOOK], ['copy', LOOK], ['second', LOOK]]);
  await document.run('object.delete', 'first', { pageIndex: 0 });
  assert.deepEqual(await document.read(), [['copy', LOOK], ['second', LOOK]]);
});

test('written on, the copy and the first one keep their own number', async () => {
  const { document, clip } = await source();
  await paste(document, clip, 'copy', 90);
  await write(document, 'copy', `${TEXT} at six`, 190, 190);
  const longer = [LOOK[0], ' in the yard at six|400|18|#111111ff'];
  assert.deepEqual(await document.read(), [['first', LOOK], ['copy', longer]]);
  await write(document, 'first', `${TEXT} at six`, 100, 100);
  assert.deepEqual(await document.read(), [['first', longer], ['copy', longer]]);
});
