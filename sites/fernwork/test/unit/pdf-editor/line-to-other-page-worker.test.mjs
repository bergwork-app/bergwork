import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts, degrees, drawObject } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { addPageTransferCommands, translatedPdfObjectMatrix } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';

let worker;
test.before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] }); });
test.after(() => worker?.close());

const from = { id: 'from', sourceIndex: 0 };
const to = { id: 'to', sourceIndex: 1 };
let sequence = 0;
const command = (type, targetId, payload) => createPdfCommand({ commandId: `step-${++sequence}`, type, targetId, payload });

// The PDF paints Beta first. The editor sees one line and gives the drag the matrix of Alpha.
async function fixture({ space = false, rotated = false, two = false, nested = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  const destination = pdf.addPage([400, 300]);
  if (rotated) destination.setRotation(degrees(90));
  const pieces = [['Beta', 102, 200], ...(space ? [[' ', 96, 200]] : []), ['Alpha', 45, 200]];
  if (two) pieces.push(['Two', 110, 110], ['One', 68, 110]);
  const resources = pdf.context.obj({ Font: { F1: font.ref } });
  const content = pieces.map(([text, x, y]) => `BT /F1 20 Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
  if (nested) {
    const form = pdf.context.stream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 300], Resources: resources });
    page.pushOperators(drawObject(page.node.newXObject('Holder', pdf.context.register(form))));
  } else {
    page.node.set(PDFName.of('Resources'), resources);
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(content)));
  }
  return pdf.save({ useObjectStreams: false });
}

async function open(t, bytes) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; },
    close() {},
  } });
  await engine.open(bytes, { pageIds: [from.id, to.id], warmFidelityBaseline: false });
  t.after(() => engine.close());
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const { textLines } = await engine.inspectPage({ pageId: from.id, pageIndex: 0 });
  const lines = [];
  for (const line of textLines) {
    const { descriptor } = await engine.bindSemanticText({ pageId: from.id, pageIndex: 0,
      memberStableIds: line.members.map(member => member.stableId), carrierStableId: line.stableId });
    lines.push({ line, descriptor });
  }
  return { engine, kernel, lines };
}

// Read the physical pieces of a fresh document, without the live bindings or the line's cached text and bounds.
async function saved(engine) {
  const session = worker.open((await engine.export()).bytes);
  try {
    return [0, 1].map(index => worker.inspect(session, index).objects.filter(object => object.typeName === 'text').map(({ text, matrix }) =>
      [text.trim(), Math.round(matrix.e), Math.round(matrix.f)]));
  } finally {
    worker.closeSessions();
  }
}

async function snapshot(engine, kernel) {
  const checkpoint = await engine.checkpoint({ retainAsResource: true });
  const { hash, pageIds, bytes, bindingsSidecar, bindingsCount, sessionId } = checkpoint;
  await kernel.registerResource({ hash, kind: 'pdf-snapshot', pageIds, bytes, bindingsSidecar, bindingsCount,
    engineResidentSessionId: sessionId });
  return command(CommandType.DOCUMENT_RESTORE_SNAPSHOT, 'doc', { resourceHash: hash, pageIds });
}

async function checkHistory(engine, kernel, before, after) {
  assert.deepEqual(await saved(engine), after);
  for (let round = 0; round < 3; round += 1) {
    await kernel.undo();
    assert.deepEqual(await saved(engine), before);
    await kernel.redo();
    assert.deepEqual(await saved(engine), after);
  }
}

for (const [name, options] of [
  ['one line', {}], ['a separate space object', { space: true }], ['two lines on a turned page', { rotated: true, two: true }],
]) {
  test(`drop on another page when paint order differs from reading order: ${name}`, async t => {
    const { engine, kernel, lines } = await open(t, await fixture(options));
    const before = await saved(engine);
    assert.deepEqual(lines.map(({ line }) => line.text), options.two ? ['Alpha Beta', 'One Two'] : ['Alpha Beta']);
    const commands = [], inverseCommands = [];
    for (const { line, descriptor } of lines) {
      assert.equal(line.members.length, 2);
      const locator = { semanticText: true, sourceText: line.text, semanticSourceId: line.stableId };
      const matrix = translatedPdfObjectMatrix(descriptor, descriptor.bounds,
        { left: descriptor.bounds.left - 30, bottom: descriptor.bounds.bottom - 40 });
      addPageTransferCommands((type, payload, undo, undoType) => {
        commands.push(command(type, line.stableId, payload));
        inverseCommands.unshift(command(undoType, line.stableId, undo));
      }, { currentObject: descriptor, matrix, previous: {}, sourcePage: from, page: to,
        liveBeforeSemanticLocator: locator, liveAfterSemanticLocator: locator });
    }
    // A selection drop uses a single document snapshot for Undo.
    await kernel.execute({ label: 'drop', commands, inverseCommands: options.two ? [await snapshot(engine, kernel)] : inverseCommands });
    const moved = before[0].filter(([text]) => text).map(([text, x, y]) => [text, x - 30, y - 40]);
    await checkHistory(engine, kernel, before, [before[0].filter(([text]) => !text), moved]);
    const movedPage = await engine.inspectPage({ pageId: to.id, pageIndex: 1 });
    for (const { line, descriptor } of lines) {
      const current = movedPage.textLines.find(item => item.stableId === line.stableId);
      assert.equal(current.text, line.text);
      assert.deepEqual(current.members.map(member => member.stableId), line.members.map(member => member.stableId));
      const bound = await engine.inspectBinding(line.stableId);
      assert.equal(bound.descriptor.matrix.e, descriptor.matrix.e - 30);
      assert.equal(bound.descriptor.logicalObjectCount, 2);
    }
  });
}

for (const kind of ['paste', 'duplicate', 'duplicate in a Form']) {
  test(`${kind} keeps the carrier for the next drag`, async t => {
    const paste = kind === 'paste';
    const { engine, kernel, lines: [{ line }] } = await open(t, await fixture({ nested: kind === 'duplicate in a Form' }));
    const before = await saved(engine);
    const undo = await snapshot(engine, kernel);
    const edit = paste
      ? command(CommandType.OBJECT_PASTE, 'copy', { pageIndex: 1, sourceStableId: line.stableId, sourceText: line.text,
        resourceHash: undo.payload.resourceHash, transform: [1, 0, 0, 1, -30, -40] })
      : command(CommandType.OBJECT_DUPLICATE, line.stableId, { pageIndex: 0, newStableId: 'copy', dx: -30, dy: -40 });
    await kernel.execute({ label: 'copy', commands: [edit], inverseCommands: [undo] });
    const copy = [['Beta', 72, 160], ['Alpha', 15, 160]];
    await checkHistory(engine, kernel, before, paste ? [before[0], copy] : [[...before[0], ...copy], []]);
    const { descriptor } = await engine.inspectBinding('copy');
    assert.equal(descriptor.logicalObjectCount, 2);
    assert.equal(descriptor.matrix.e, 15);
  });
}
