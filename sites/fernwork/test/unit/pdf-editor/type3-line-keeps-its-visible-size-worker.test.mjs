// A Type 3 font has a matrix of its own: pdfjs/issue6605.pdf paints 9 pt letters at `58 Tf`. The bar said 58, and typing one letter the
// font lacks put the whole line in another font at 58 pt, off the page and into the saved file (click test, 2026-12-26). Measured
// here is what is painted, not what a number says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';

const root = new URL('../../../../../', import.meta.url);
const worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest', 'initializeComplexTextShaper'] });
test.after(() => worker.close());
await worker.api.initializeComplexTextShaper(() => import(new URL('node_modules/harfbuzzjs/dist/index.mjs', root).href));
const sans = new Uint8Array(readFileSync(new URL('packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', root)));
const hash = createHash('sha256').update(sans).digest('hex');

const LETTERS = 'Rhenust', TEXT = 'Rhenus', SIZE = 58, SCALE = 0.155; // 58 Tf, painted as 9 pt
/** One line in a Type 3 font whose letters are bars as high as Helvetica's; `named` gives it a /ToUnicode, TeX's have none. */
async function plan(named) {
  const doc = await PDFDocument.create(), { context } = doc, page = doc.addPage([400, 200]);
  const procs = context.obj({}), widths = [], codes = [...LETTERS].map(letter => letter.charCodeAt(0));
  const first = Math.min(...codes), last = Math.max(...codes), differences = [first];
  for (let code = first; code <= last; code += 1) {
    const letter = String.fromCharCode(code), there = LETTERS.includes(letter), high = /[Rh]/u.test(letter) ? 718 : letter === 't' ? 669 : 523;
    differences.push(PDFName.of(there ? letter : '.notdef'));
    widths.push(there ? 600 : 0);
    if (there) procs.set(PDFName.of(letter), context.register(context.stream(`600 0 40 0 560 ${high} d1 40 0 520 ${high} re f`)));
  }
  const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /A def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange
${codes.length} beginbfchar\n${codes.map(code => `<${code.toString(16)}> <00${code.toString(16)}>`).join('\n')}\nendbfchar endcmap end end`;
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 600, 750], FontMatrix: [SCALE / 1000, 0, 0, SCALE / 1000, 0, 0],
    CharProcs: procs, Encoding: { Type: 'Encoding', Differences: differences }, FirstChar: first, LastChar: last, Widths: widths, Resources: {},
    ...(named ? { ToUnicode: context.register(context.stream(map)) } : {}) }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of('Contents'), context.register(context.stream(`BT /F1 ${SIZE} Tf 1 0 0 1 60 100 Tm (${TEXT}) Tj ET`)));
  return doc.save({ useObjectStreams: false });
}
/** The ink of page 1 in points: how high it is, how wide, and the gap before the last letter. */
function ink(bytes) {
  const { pdfium } = worker, wasm = pdfium.pdfium, zoom = 4, width = 400 * zoom, height = 200 * zoom;
  const ptr = wasm.wasmExports.malloc(bytes.length);
  wasm.HEAPU8.set(bytes, ptr);
  const doc = pdfium.FPDF_LoadMemDocument(ptr, bytes.length, ''), page = pdfium.FPDF_LoadPage(doc, 0);
  const bitmap = pdfium.FPDFBitmap_Create(width, height, 0);
  pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
  pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
  const buffer = pdfium.FPDFBitmap_GetBuffer(bitmap), stride = pdfium.FPDFBitmap_GetStride(bitmap);
  const rows = new Set(), columns = new Set();
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (wasm.HEAPU8[buffer + y * stride + x * 4] < 128) { rows.add(y); columns.add(x); }
  pdfium.FPDFBitmap_Destroy(bitmap); pdfium.FPDF_ClosePage(page); pdfium.FPDF_CloseDocument(doc); wasm.wasmExports.free(ptr);
  const across = [...columns].sort((a, b) => a - b), gaps = across.slice(1).map((x, index) => (x - across[index]) / zoom);
  return { height: rows.size ? (Math.max(...rows) - Math.min(...rows) + 1) / zoom : 0, right: across.at(-1) / zoom, widest: Math.max(...gaps) };
}

async function typed(bytes, edit) {
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; }, close() {} } });
  try {
    await engine.open(bytes, { pageIds: ['page'], warmFidelityBaseline: false });
    const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'type3', checkpointEvery: 0 });
    await kernel.registerResource({ hash, kind: 'font', format: 'ttf', family: 'Liberation Sans', bytes: sans });
    const page = await engine.inspectPage({ pageId: 'page', pageIndex: 0 }), line = page.textLines[0], { fontSize } = page.objects[0];
    const payload = { pageIndex: 0, sourceText: line.text, semanticText: true, fontSize, ...edit(fontSize, line.text) };
    await kernel.execute({ label: 'type', commands: [createPdfCommand({ commandId: 'type', type: 'text.replace', targetId: line.stableId, payload })],
      inverseCommands: [createPdfCommand({ commandId: 'back', type: 'text.replace', targetId: line.stableId, payload: { pageIndex: 0, text: line.text } })] });
    return { fontSize, after: ink((await engine.checkpoint()).bytes) };
  } finally { await engine.close(); }
}
const whole = (_size, text) => ({ text: `${text} ß`, fontOverride: true, fontResourceHash: hash, fontResourceHashes: [hash] });
const single = (_size, text) => ({ text: `${text} ß`, fontSupplement: { hashes: [hash] } });

for (const named of [true, false]) {
  const kind = named ? 'with a letter table' : 'without one, as TeX writes it';
  test(`the size told is the size seen; the whole line in another font stays as high (${kind})`, async () => {
    const bytes = await plan(named), before = ink(bytes);
    assert.ok(before.height > 6 && before.height < 7, `painted ${before.height} pt high`);
    const { fontSize, after } = await typed(bytes, whole);
    assert.ok(Math.abs(fontSize - SIZE * SCALE) < 0.6, `told ${fontSize}`);
    assert.ok(Math.abs(after.height - before.height) < 1.2, `${before.height} pt became ${after.height} pt`);
  });
  test(`one letter from another font stands behind the last one, with the gap typed (${kind})`, async () => {
    const bytes = await plan(named), before = ink(bytes), { after } = await typed(bytes, single);
    assert.ok(Math.abs(after.height - before.height) < 1.2, `${before.height} pt became ${after.height} pt`);
    assert.ok(after.right > before.right + 5 && after.right < before.right + 14, `the line ended at ${before.right}, now at ${after.right}`);
    assert.ok(after.widest > before.widest + 1, `no gap wider than ${before.widest} pt`);
  });
}

test('a new size chosen for such a line is the size seen', async () => {
  const bytes = await plan(true), before = ink(bytes);
  const { after } = await typed(bytes, (size, text) => ({ text, fontSize: size * 2, fontSizeOverride: true }));
  assert.ok(Math.abs(after.height / before.height - 2) < 0.12, `${before.height} pt became ${after.height} pt`);
});
