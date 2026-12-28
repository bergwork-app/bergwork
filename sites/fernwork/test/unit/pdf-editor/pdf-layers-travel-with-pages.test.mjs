// A layer (optional content) that is switched off stays off on every page that is copied, inserted, merged or exported.
// A copied layer that stands in no list of the document counts as visible: hidden content of a plan showed and printed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { api, withDocument, withPage, renderPage, saveAsCopy, pdfLib } from '../../native-pdfium/native-todo-helpers.mjs';
import { bytesMayHaveLayers, carryLayers, mergedBytesWithLayers } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/optional-content.js';

const { PDFDocument, PDFDict, PDFName, PDFRef, PDFString } = pdfLib;
const N = PDFName.of;
const require = createRequire(new URL('../../../../../packages/pdf-editor/package.json', import.meta.url));
const { createPdfToolkit } = await import(pathToFileURL(require.resolve('pdfstudio')));
const load = bytes => PDFDocument.load(bytes, { updateMetadata: false });

// Two pages with a red and a magenta mark on a hidden layer (content, form), green on a membership of it, blue on a
// visible layer, black on none. In the layer panel "hidden" is a child of "unused", which no page uses: it does not come
// along, and its children move up.
async function layered({ prefix = 'A', baseOff = false } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const layer = title => context.register(context.obj({ Type: 'OCG', Name: PDFString.of(`${prefix} ${title}`) }));
  const [hidden, shown, unused] = ['hidden', 'shown', 'unused'].map(layer);
  const membership = context.register(context.obj({ Type: 'OCMD', OCGs: [hidden], P: 'AllOn' }));
  const form = context.register(context.stream('1 0 1 rg 0 0 40 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 40], OC: hidden }));
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([200, 200]);
    page.node.set(N('Resources'), context.obj({ XObject: { Fm: form }, Properties: { H: hidden, S: shown, M: membership } }));
    page.node.set(N('Contents'), context.register(context.stream('/OC /H BDC 1 0 0 rg 10 10 50 50 re f EMC /OC /S BDC 0 0 1 rg 80 10 50 50 re f EMC '
      + '/OC /M BDC 0 1 0 rg 10 80 50 50 re f EMC q 1 0 0 1 80 80 cm /Fm Do Q 0 g 150 150 20 20 re f')));
  }
  pdf.catalog.set(N('OCProperties'), context.obj({ OCGs: [hidden, shown, unused], D: {
    ...(baseOff ? { BaseState: 'OFF', ON: [shown] } : { OFF: [hidden] }),
    Order: [PDFString.of(prefix), unused, [hidden, [shown]]], Locked: [hidden], RBGroups: [[hidden, shown, unused]],
    AS: [{ Event: 'Print', Category: ['Print'], OCGs: [hidden, unused] }] } }));
  return pdf.save({ useObjectStreams: false });
}
async function plain(pages = 1) {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) pdf.addPage([200, 200]);
  return pdf.save({ useObjectStreams: false });
}

const MARKS = { red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], magenta: [1, 0, 1] };
/** The colours each page shows. */
const shows = bytes => withDocument(Uint8Array.from(bytes), async document => {
  const pages = [];
  for (let index = 0; index < api.FPDF_GetPageCount(document); index += 1) {
    const pixels = await withPage(document, index, page => renderPage(api, page, 200, 200));
    pages.push(Object.keys(MARKS).filter(mark => {
      for (let at = 0; at < pixels.length; at += 4) if (MARKS[mark].every((on, c) => (on ? pixels[at + c] > 200 : pixels[at + c] < 60))) return true;
      return false;
    }).join(' '));
  }
  return pages;
});
/** Layers in the file, and the lists of its default configuration by layer name. */
async function lists(bytes) {
  const pdf = await load(bytes);
  const { context } = pdf;
  const title = ref => context.lookup(ref).lookup(N('Name')).decodeText();
  const layers = context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFDict && object.get(N('Type')) === N('OCG'));
  const names = value => (value instanceof PDFRef && context.lookup(value) instanceof PDFDict ? title(value)
    : context.lookup(value)?.asArray?.().map(names) ?? context.lookup(value).decodeText());
  const properties = pdf.catalog.lookup(N('OCProperties'));
  const state = properties.lookup(N('D'));
  const list = (dict, key) => dict.lookup(N(key))?.asArray().map(names) ?? [];
  return { objects: layers.length, layers: list(properties, 'OCGs'), off: list(state, 'OFF'), on: list(state, 'ON'), order: list(state, 'Order'),
    locked: list(state, 'Locked'), radio: list(state, 'RBGroups'),
    print: state.lookup(N('AS'))?.asArray().map(rule => list(context.lookup(rule), 'OCGs')) ?? [] };
}

// Page 1 of `source` (or of the document itself) as a new page at `at`.
const importPage = (target, source, at) => withDocument(target, async document => {
  const index = api.pdfium.wasmExports.malloc(4);
  api.pdfium.setValue(index, 0, 'i32');
  try {
    const run = from => assert.ok(api.FPDF_ImportPagesByIndex(document, from, index, 1, at));
    if (source) await withDocument(source, async from => run(from)); else run(document);
    return saveAsCopy(api, document);
  } finally { api.pdfium.wasmExports.free(index); }
});

test('a page copied within its document uses the layers that are there', async () => {
  const source = await layered();
  const before = await lists(source);
  assert.deepEqual(await shows(source), ['blue', 'blue']);
  const copied = await importPage(source, null, 1);
  assert.deepEqual(await shows(copied), ['blue', 'blue', 'blue']);
  assert.deepEqual(await lists(copied), before, 'no layer more, the lists unchanged');
  // Switching a layer works on the original and the copy.
  const pdf = await load(copied);
  pdf.catalog.lookup(N('OCProperties')).lookup(N('D')).delete(N('OFF'));
  const on = 'red green blue magenta';
  assert.deepEqual(await shows(await pdf.save()), [on, on, on]);
});

for (const [title, target, count] of [
  ['without layers', () => plain(), 1],
  ['with layers of its own', () => layered({ prefix: 'B' }), 2],
  ['whose layers are off unless listed', () => layered({ prefix: 'B', baseOff: true }), 2],
]) {
  for (const baseOff of [false, true]) {
    test(`a page inserted into a document ${title} brings its layers and their state${baseOff ? ' (off by default)' : ''}`, async () => {
      const into = await target();
      const own = count > 1 ? await lists(into) : { layers: [], off: [], locked: [], radio: [], print: [], order: [] };
      const result = await importPage(into, await layered({ baseOff }), count);
      assert.deepEqual(await shows(result), [...(await shows(into)), 'blue']);
      const after = await lists(result);
      assert.deepEqual(after.layers, [...own.layers, 'A hidden', 'A shown'], 'every layer the page uses is listed');
      assert.deepEqual(after.off, [...own.off, 'A hidden']);
      assert.deepEqual(after.locked, [...own.locked, 'A hidden']);
      assert.deepEqual(after.radio, [...own.radio, ['A hidden', 'A shown']]);
      assert.deepEqual(after.print, [...own.print, ['A hidden']]);
      assert.deepEqual(after.order, [...own.order, 'A', 'A hidden', ['A shown']]);
    });
  }
}

test('merged files keep the layers of every part', async () => {
  const toolkit = await createPdfToolkit();
  const parts = [await layered(), await plain(), await layered({ prefix: 'B', baseOff: true })];
  const merged = Uint8Array.from(await toolkit.merge(parts));
  assert.match((await shows(merged))[0], /red/, 'qpdf alone loses the lists: when this fails, the extra pass can go');
  const result = await mergedBytesWithLayers(pdfLib, merged, parts, load);
  assert.deepEqual(await shows(result), ['blue', 'blue', '', 'blue', 'blue']);
  const after = await lists(result);
  assert.deepEqual(after.layers, ['A hidden', 'A shown', 'B hidden', 'B shown']);
  assert.deepEqual(after.off, ['A hidden', 'B hidden']);
  assert.deepEqual(after.order, ['A', 'A hidden', ['A shown'], 'B', 'B hidden', ['B shown']]);
});

test('merged files without layers are returned as they are', async () => {
  const toolkit = await createPdfToolkit();
  const parts = [await plain(), await plain(2)];
  const merged = Uint8Array.from(await toolkit.merge(parts));
  assert.equal(await mergedBytesWithLayers(pdfLib, merged, parts, () => assert.fail('nothing to read')), merged);
  assert.equal(bytesMayHaveLayers(await layered()), true);
});

test('a split-off page keeps its hidden layer hidden', async () => {
  const toolkit = await createPdfToolkit();
  assert.deepEqual(await shows(await toolkit.extractPages(await layered(), { pages: '2-2' })), ['blue']);
});

test('pages copied one by one by pdf-lib share their layers again', async () => {
  const source = await load(await layered());
  const out = await PDFDocument.create();
  const pages = [];
  for (const index of [0, 1, 0]) {
    const [page] = await out.copyPages(source, [index]);
    out.addPage(page);
    pages.push({ source, sourcePage: source.getPage(index), page });
  }
  assert.equal(carryLayers(pdfLib, out, pages), 2);
  const bytes = await out.save({ useObjectStreams: false });
  assert.deepEqual(await shows(bytes), ['blue', 'blue', 'blue']);
  assert.deepEqual((await lists(bytes)).layers, ['A hidden', 'A shown']);
});
