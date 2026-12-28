import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  annotationAppearanceImportBudget,
  isIdentityAnnotationAppearanceMatrix,
  prepareAnnotationAppearanceOpacity as prepare,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/annotation-appearance-opacity.js';

const name = PDFName.of;
const originalContent = Uint8Array.from([...'q ('].map(value => value.charCodeAt(0)).concat([0x80, 0x81, 0x9f, 0xff], [...') Tj Q'].map(value => value.charCodeAt(0))));
async function fixture({ pages = 1, crop = false } = {}) {
  const document = await PDFDocument.create();
  for (let index = 0; index < pages; index++) {
    const page = document.addPage([240, 60]);
    page.node.set(name('Resources'), document.context.obj({}));
    page.node.set(name('Contents'), document.context.register(document.context.flateStream(originalContent)));
    if (crop) page.setCropBox(1, 1, 200, 40);
  }
  return document.save({ useObjectStreams: false });
}

async function nativeMatrixEnvelope(matrix = [0.8, 0.15, -0.1, 0.9, 12, 6], origin = [0, 0], group = null,
  explicitDefaultMiter = false) {
  const document = await PDFDocument.create();
  const page = document.addPage([240, 60]);
  const form = document.context.register(document.context.flateStream(originalContent, {
    Type: 'XObject', Subtype: 'Form', FormType: 1,
    BBox: [origin[0], origin[1], origin[0] + 240, origin[1] + 60], Matrix: matrix,
    Resources: {}, ...(group ? { Group: group } : {}),
  }));
  const state = document.context.register(document.context.obj({ BM: 'Normal', CA: 1, ca: 1 }));
  page.node.set(name('Resources'), document.context.obj({
    ExtGState: { FXE1: state }, XObject: { FXX1: form },
  }));
  page.node.set(name('Contents'), document.context.register(document.context.flateStream(
    `q 1 w 0 J 0 j ${explicitDefaultMiter ? '10 M ' : ''}/FXE1 gs q 1 0 0 1 ${-(matrix[0] * origin[0] + matrix[2] * origin[1] + matrix[4])} ${-(matrix[1] * origin[0] + matrix[3] * origin[1] + matrix[5])} cm /FXX1 Do Q Q`,
  )));
  return document.save({ useObjectStreams: false });
}

async function inspect(bytes) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = document.context;
  const forms = context.enumerateIndirectObjects().map(([, value]) => value)
    .filter(value => value instanceof PDFRawStream && String(value.dict.get(name('Subtype'))) === '/Form');
  const layers = forms.filter(value => value.dict.has(name('FWAppearanceOpacityVersion')));
  assert.equal(layers.length, 1);
  const resources = layers[0].dict.lookup(name('Resources'), PDFDict);
  const alpha = resources.lookup(name('ExtGState'), PDFDict).lookup(name('FWAppearanceAlpha'), PDFDict);
  const original = resources.lookup(name('XObject'), PDFDict).lookup(name('FWAppearanceOriginal'), PDFRawStream);
  return { document, forms, layers, alpha, original };
}

function preservedAppearance(document, ownedBase) {
  const resources = ownedBase.dict.lookup(name('Resources'), PDFDict);
  const nested = resources.lookupMaybe(name('XObject'), PDFDict);
  return nested?.has(name('FWAppearanceContent'))
    ? nested.lookup(name('FWAppearanceContent'), PDFRawStream)
    : ownedBase;
}

test('opacity wraps the original binary appearance without changing its content', async () => {
  const result = await prepare(await fixture(), 0.5);
  const state = await inspect(result.bytes);
  assert.equal(result.reusedOriginal, false);
  assert.deepEqual(decodePDFRawStream(state.original).decode(), originalContent);
  assert.equal(state.alpha.lookup(name('ca'), PDFNumber).asNumber(), 0.5);
  assert.equal(state.alpha.lookup(name('CA'), PDFNumber).asNumber(), 0.5);
  assert.equal(state.original.dict.lookup(name('Group'), PDFDict).get(name('S')).toString(), '/Transparency');
});

test('repeated opacity updates including zero to one retain one original and bounded wrappers', async () => {
  let bytes = await fixture();
  for (const opacity of [0.5, 0.25, 0, 1, 0.75, 0, 1]) {
    const result = await prepare(bytes, opacity);
    const state = await inspect(result.bytes);
    assert.equal(state.forms.length, 2);
    assert.deepEqual(decodePDFRawStream(state.original).decode(), originalContent);
    assert.equal(state.alpha.lookup(name('ca'), PDFNumber).asNumber(), opacity);
    assert.ok(result.bytes.length < 2200);
    bytes = result.bytes;
  }
});

test('changed owned content is rejected instead of multiplying opacity on another layer', async () => {
  const state = await inspect((await prepare(await fixture(), 0.5)).bytes);
  const xobjects = state.document.getPage(0).node.Resources().lookup(name('XObject'), PDFDict);
  const altered = state.document.context.flateStream('q 2 0 0 2 0 0 cm /FWAppearanceOriginal Do Q');
  for (const [key, value] of state.layers[0].dict.entries()) {
    if (!['/Length', '/Filter', '/DecodeParms'].includes(String(key))) altered.dict.set(key, value);
  }
  xobjects.set(name('EPDFWRAP'), state.document.context.register(altered));
  await assert.rejects(prepare(await state.document.save({ useObjectStreams: false }), 1), /invalid owned opacity layer/);
});

test('invalid input is rejected before any native mutation', async () => {
  for (const opacity of [-1, 1.01, NaN, Infinity]) await assert.rejects(prepare(await fixture(), opacity), /invalid input/);
  await assert.rejects(prepare(await fixture({ pages: 2 }), 0.5), /exactly one page/);
  await assert.rejects(prepare(await fixture({ crop: true }), 0.5), /separate crop/);
});

test('session import budget is cumulative across forward inverse and repeated changes', () => {
  assert.deepEqual(annotationAppearanceImportBudget({
    usedBytes: 400,
    reservedBytes: 100,
    fragmentBytes: 200,
    preparedBytes: 300,
    maxImportBytes: 600,
    maxSessionBytes: 1_000,
  }), { importBytes: 500, nextReservedBytes: 600 });
  assert.throws(() => annotationAppearanceImportBudget({
    usedBytes: 401,
    reservedBytes: 100,
    fragmentBytes: 200,
    preparedBytes: 300,
    maxImportBytes: 600,
    maxSessionBytes: 1_000,
  }), /import budget exceeded/);
  assert.throws(() => annotationAppearanceImportBudget({
    usedBytes: 0,
    reservedBytes: 0,
    fragmentBytes: 400,
    preparedBytes: 300,
    maxImportBytes: 600,
    maxSessionBytes: 2_000,
  }), /import budget exceeded/);
});

test('opacity import is provisionally limited to a proven identity AP matrix', () => {
  assert.equal(isIdentityAnnotationAppearanceMatrix({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), true);
  assert.equal(isIdentityAnnotationAppearanceMatrix({ a: 1 + 5e-7, b: 0, c: 0, d: 1, e: 0, f: 0 }), true);
  assert.equal(isIdentityAnnotationAppearanceMatrix({ a: 0.8, b: 0.15, c: -0.1, d: 0.9, e: 12, f: 6 }), false);
  assert.equal(isIdentityAnnotationAppearanceMatrix(null), false);
  assert.equal(isIdentityAnnotationAppearanceMatrix({ a: 1, b: 0, c: 0, d: 1, e: NaN, f: 0 }), false);
});

test('exact native export envelope lifts only its matching AP matrix', async () => {
  const expectedMatrix = { a: 0.8, b: 0.15, c: -0.1, d: 0.9, e: 12, f: 6 };
  const result = await prepare(await nativeMatrixEnvelope(), 0.5, { expectedMatrix });
  const state = await inspect(result.bytes);
  assert.deepEqual(decodePDFRawStream(preservedAppearance(state.document, state.original)).decode(), originalContent);
  assert.equal(state.original.dict.has(name('Matrix')), false);
  const explicitDefault = await prepare(
    await nativeMatrixEnvelope(undefined, [0, 0], null, true), 0.5, { expectedMatrix },
  );
  const explicitDefaultState = await inspect(explicitDefault.bytes);
  assert.deepEqual(decodePDFRawStream(preservedAppearance(
    explicitDefaultState.document, explicitDefaultState.original,
  )).decode(), originalContent);
  await assert.rejects(
    prepare(await nativeMatrixEnvelope(), 0.5, {
      expectedMatrix: { ...expectedMatrix, e: 11 },
    }),
    /matrix envelope is not exact/,
  );
  const nonzero = await prepare(await nativeMatrixEnvelope(undefined, [10, 20]), 0.5, { expectedMatrix });
  assert.deepEqual(nonzero.appearanceMatrix, expectedMatrix);
  const extra = await PDFDocument.load(await nativeMatrixEnvelope(), { updateMetadata: false });
  extra.getPage(0).node.Resources().lookup(name('XObject'), PDFDict)
    .set(name('Other'), extra.context.register(extra.context.flateStream('q Q', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: {},
    })));
  await assert.rejects(
    prepare(await extra.save({ useObjectStreams: false }), 0.5, { expectedMatrix }),
    /matrix envelope is not exact/,
  );
});

test('editor compositing never replaces the original Form transparency group', async () => {
  const expectedMatrix = { a: 0.8, b: 0.15, c: -0.1, d: 0.9, e: 12, f: 6 };
  const originalGroup = { S: 'Transparency', I: false, K: true };
  for (const opacity of [0.5, 1]) {
    const result = await prepare(await nativeMatrixEnvelope(undefined, [0, 0], originalGroup), opacity, { expectedMatrix });
    const state = await inspect(result.bytes);
    const preserved = preservedAppearance(state.document, state.original);
    const group = preserved.dict.lookup(name('Group'), PDFDict);
    assert.equal(String(group.get(name('S'))), '/Transparency');
    assert.equal(String(group.get(name('I'))), 'false');
    assert.equal(String(group.get(name('K'))), 'true');
    if (opacity < 1) assert.ok(state.original.dict.has(name('Group')));
    else assert.equal(state.original.dict.has(name('Group')), false);
  }
});
