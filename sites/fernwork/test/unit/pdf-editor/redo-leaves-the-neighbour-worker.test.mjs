// A line of several pieces ("Erster Name¹" and beside it ", Zweiter Name²") is changed, undone, clicked and done again.
// Selecting a line tells the worker which pieces it has. After a change the list of lines put the two into one: the click
// after the Undo then stood for both, and the Redo deleted, moved or coloured the neighbour as well without a word, or it
// was refused when it was about the text (The_Names_of_Tomatoes_in_Chinese_Dialects.pdf, ", Mengbing Xiang2"). The
// neighbour stays as it is, in the editor's lines and in the saved file. Real worker and history, no browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

let api;
before(async () => {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const bundle = await build({ stdin: { contents: `${await readFile(url, 'utf8')}\nexport { init, initializeComplexTextShaper, executeEngineSessionRequest, fidelityBaselineYieldChannel };`,
    resolveDir: dirname(filename), sourcefile: filename },
  bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'] });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), instance, instance.exports, filename, dirname(filename));
  api = instance.exports;
  await api.initializeComplexTextShaper(() => import('harfbuzzjs'));
  api.pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
  api.pdfium.PDFiumExt_Init();
});
after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });

const HEIGHT = 300, NEIGHBOUR = 'Erster Name1', LINE = ', Zweiter Name2', COLOUR = { r: 200, g: 0, b: 0, a: 255 };

/** Two names with raised numbers on one line, each piece an object of its own; a comma has no height in common with the raised 1. */
async function fixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([500, HEIGHT]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
  let x = 60;
  const pieces = [['Erster Name', 14, 0], ['1', 8, 3.5], [', ', 14, 0], ['Zweiter Name', 14, 0], ['2', 8, 3.5]].map(([text, size, raised]) => {
    const drawn = `BT /F1 ${size} Tf ${x} ${200 + raised} Td (${text}) Tj ET`;
    x += font.widthOfTextAtSize(text, size);
    return drawn;
  });
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(pieces.join('\n'))));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

let counter = 0;
const open = [];
test.afterEach(async () => { for (const engine of open.splice(0)) await engine.close(); });
const command = (type, targetId, payload) => createPdfCommand({ commandId: `c${counter += 1}`, type, targetId, payload });
async function openSession(bytes) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await api.executeEngineSessionRequest(api.pdfium, request)).response; }, close() {},
  } });
  const { pageIds: [pageId] } = await engine.open(bytes, { warmFidelityBaseline: false });
  open.push(engine);
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const inspect = () => engine.inspectPage({ pageId, pageIndex: 0 });
  return {
    engine, kernel, inspect,
    /** A click on the line that has this object: the worker learns the line's pieces. */
    async click(stableId) {
      const { textLines } = await inspect();
      const line = textLines.find(item => stableId ? item.members.some(member => member.stableId === stableId) : item.text === LINE);
      const bound = await engine.bindSemanticText({ pageId, pageIndex: 0, memberStableIds: line.members.map(member => member.stableId), carrierStableId: line.stableId });
      return { line, object: bound.descriptor };
    },
    /** One Undo step that brings the document back as it was, like the editor's. */
    async run(edit) {
      const checkpoint = await engine.checkpoint({ retainAsResource: true });
      const resource = { hash: checkpoint.hash, kind: 'pdf-snapshot', pageIds: [...checkpoint.pageIds], bytes: checkpoint.bytes,
        bindingsSidecar: checkpoint.bindingsSidecar, bindingsCount: checkpoint.bindingsCount, engineResidentSessionId: checkpoint.sessionId };
      await kernel.registerResource(resource);
      await kernel.execute({ label: 'edit', commands: [edit], inverseCommands: [
        command(CommandType.DOCUMENT_RESTORE_SNAPSHOT, 'doc', { resourceHash: resource.hash, pageIds: [...resource.pageIds] })] });
    },
  };
}

/** Every piece in the file: text, place and colour, left to right. */
async function pieces(bytes) {
  const { inspect } = await openSession(new Uint8Array(bytes));
  return (await inspect()).objects.filter(object => object.typeName === 'text')
    .map(({ text, matrix, fillColor }) => ({ text: text.trim(), x: Math.round(matrix.e), y: Math.round(matrix.f * 10) / 10, red: fillColor.r }))
    .sort((a, b) => a.x - b.x);
}

const EDITS = {
  'deleting it': ({ stableId }) => command(CommandType.OBJECT_DELETE, stableId, { pageIndex: 0 }),
  'moving it': ({ stableId, matrix: m }) => command(CommandType.OBJECT_TRANSFORM, stableId, { pageIndex: 0, matrix: [m.a, m.b, m.c, m.d, m.e + 40, m.f - 60] }),
  'colouring it': ({ stableId }) => command(CommandType.OBJECT_SET_PROPERTIES, stableId, { pageIndex: 0, fillColor: COLOUR }),
  'more text': ({ stableId, bounds }) => command(CommandType.TEXT_REPLACE, stableId, { pageIndex: 0, text: `${LINE} neu`, sourceText: LINE, semanticText: true,
    fontOverride: false, allowNaturalWidth: true, sourceX: bounds.left, sourceY: HEIGHT - bounds.top, sourceW: bounds.right - bounds.left, sourceH: bounds.top - bounds.bottom }),
};

for (const [name, edit] of Object.entries(EDITS)) test(`${name}, Undo, a click on the line, Redo: the text beside it stays as it is`, async () => {
  const bytes = await fixture();
  const session = await openSession(bytes);
  // The lines of the editor are compared at the end: what happens to the file weighs more and is told first.
  const merged = [];
  const state = async what => {
    const lines = (await session.inspect()).textLines.map(line => line.text);
    if (!lines.includes(NEIGHBOUR)) merged.push(`${what}: ${JSON.stringify(lines)}`);
    const file = await pieces((await session.engine.checkpoint()).bytes);
    assert.deepEqual(file.slice(0, 2), start.slice(0, 2), `${what}: the neighbour in the file`);
    return file;
  };
  const start = await pieces(bytes);
  assert.deepEqual(start.map(piece => piece.text), ['Erster Name', '1', ',', 'Zweiter Name', '2']);
  const { line, object } = await session.click();
  assert.equal(line.members.length, 3);
  assert.deepEqual(await state('selected'), start);

  await session.run(edit({ ...object, stableId: line.stableId }));
  const done = await state('done');
  assert.notDeepEqual(done, start, 'the line has changed');
  await session.kernel.undo();
  assert.deepEqual(await state('undone'), start, 'everything is back');
  await session.click(line.stableId);
  await session.kernel.redo();
  assert.deepEqual(await state('done again'), done, 'as it was before the Undo');
  assert.deepEqual(merged, [], 'the neighbour is a line of its own in the editor');
});
