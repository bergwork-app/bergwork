import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  allocateBytes,
  loadRuntime,
  pdfLib,
  renderPage,
  sampleRgba,
  saveAsCopy,
  sha256,
  writePng,
} from './pdfium-acceptance-helpers.mjs';

const {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
} = pdfLib;

const baselineRuntime = resolve(process.argv[2]);
const candidateRuntime = resolve(process.argv[3]);
const output = resolve(process.argv[4] || 'tmp/pdfs/annot-appearance-import');
await mkdir(output, { recursive: true });

async function opacityFragment() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([158, 99]);
  const gs0 = pdf.context.obj({ Type: 'ExtGState', ca: 0.5, CA: 0.5 });
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ ExtGState: { GS0: gs0 } }));
  const stream = pdf.context.register(pdf.context.flateStream(
    '/GS0 gs 0.94 0.14 0.24 rg 3.5 3.5 151 92 re f\n',
  ));
  page.node.set(PDFName.of('Contents'), stream);
  return pdf.save({ useObjectStreams: false, addDefaultPage: false });
}

async function wrappedFragment() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([158, 99]);
  const inner = pdf.context.register(pdf.context.flateStream(
    '0.12 0.55 0.82 rg 0 0 158 99 re f\n',
    { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 158, 99], Resources: {} },
  ));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { EPDFWRAP: inner } }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(
    pdf.context.flateStream('q /EPDFWRAP Do Q\n'),
  ));
  return pdf.save({ useObjectStreams: false, addDefaultPage: false });
}

async function freeTextFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const appearance = pdf.context.register(pdf.context.flateStream(
    'q 0.15 0.65 0.30 rg 0 0 180 60 re f 1 1 1 RG 3 w 2 2 176 56 re S Q\n',
    { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 180, 60], Resources: {} },
  ));
  const annotation = pdf.context.register(pdf.context.obj({
    Type: 'Annot',
    Subtype: 'FreeText',
    Rect: [40, 40, 220, 100],
    F: 4,
    Contents: PDFString.of('Fernwork round trip'),
    DA: PDFString.of('/Helv 12 Tf 0 g'),
    AP: { N: appearance },
  }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([annotation]));
  return pdf.save({ useObjectStreams: false, addDefaultPage: false });
}

function setAnnotationRect(api, annotation) {
  const rect = api.pdfium.wasmExports.malloc(16);
  assert.ok(rect);
  try {
    for (const [offset, value] of [[0, 20], [4, 119], [8, 178], [12, 20]])
      api.pdfium.setValue(rect + offset, value, 'float');
    assert.ok(api.FPDFAnnot_SetRect(annotation, rect), 'annotation rect failed');
  } finally {
    api.pdfium.wasmExports.free(rect);
  }
}

async function importFragment(label, runtime, wasmBytes, fragment) {
  const api = await loadRuntime(runtime, wasmBytes);
  const fragmentPointer = allocateBytes(api, fragment);
  const source = api.FPDF_LoadMemDocument(fragmentPointer, fragment.byteLength, '');
  assert.ok(source, `${label}: fragment load failed`);
  const destination = api.FPDF_CreateNewDocument();
  assert.ok(destination, `${label}: destination create failed`);
  const page = api.FPDFPage_New(destination, 0, 300, 200);
  assert.ok(page, `${label}: page create failed`);
  const annotation = api.FPDFPage_CreateAnnot(page, 4);
  assert.ok(annotation, `${label}: Square annotation create failed`);
  try {
    setAnnotationRect(api, annotation);
    assert.ok(api.EPDFAnnot_SetAppearanceFromPage(annotation, source, 0),
      `${label}: appearance import failed`);
    const rgba = renderPage(api, page, 300, 200, 1);
    const bytes = saveAsCopy(api, destination, 2);
    await writePng(resolve(output, `${label}.png`), rgba, 300, 200);
    await writeFile(resolve(output, `${label}.pdf`), bytes);
    return { rgba, bytes, rasterSha256: sha256(rgba), sample: sampleRgba(rgba, 300, 100, 130) };
  } finally {
    api.FPDFPage_CloseAnnot(annotation);
    api.FPDF_ClosePage(page);
    api.FPDF_CloseDocument(destination);
    api.FPDF_CloseDocument(source);
    api.pdfium.wasmExports.free(fragmentPointer);
    api.FPDF_DestroyLibrary?.();
  }
}

function lookup(pdf, object, type) {
  return object instanceof PDFRef ? pdf.context.lookup(object, type) : object;
}

async function inspectAppearance(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = pdf.getPages()[0];
  const annots = lookup(pdf, page.node.get(PDFName.of('Annots')), PDFArray);
  const annotation = lookup(pdf, annots.get(0), PDFDict);
  const ap = lookup(pdf, annotation.get(PDFName.of('AP')), PDFDict);
  const outer = lookup(pdf, ap.get(PDFName.of('N')), PDFRawStream);
  const outerContent = Buffer.from(decodePDFRawStream(outer).decode()).toString('latin1');
  const outerResources = lookup(pdf, outer.dict.get(PDFName.of('Resources')), PDFDict);
  const xobjects = lookup(pdf, outerResources.get(PDFName.of('XObject')), PDFDict);
  const child = lookup(pdf, xobjects.get(PDFName.of('EPDFWRAP')), PDFRawStream);
  const childContent = Buffer.from(decodePDFRawStream(child).decode()).toString('latin1');
  const childResources = lookup(pdf, child.dict.get(PDFName.of('Resources')), PDFDict);
  const extGState = lookup(pdf, childResources.get(PDFName.of('ExtGState')), PDFDict);
  const gs0 = lookup(pdf, extGState.get(PDFName.of('GS0')), PDFDict);
  assert.match(outerContent, /^q\s+\/EPDFWRAP\s+Do\s+Q\s*$/u);
  assert.match(childContent, /\/GS0\s+gs/u);
  assert.ok(gs0, 'GS0 does not resolve in the child form resource dictionary');
  return {
    outerContent,
    childContent,
    resolutionChain: ['/AP/N/Resources/XObject/EPDFWRAP', '/EPDFWRAP/Resources/ExtGState/GS0'],
    ca: gs0.get(PDFName.of('ca')).asNumber(),
    CA: gs0.get(PDFName.of('CA')).asNumber(),
  };
}

async function freeTextRoundTrip(runtime, wasmBytes, fixture) {
  const api = await loadRuntime(runtime, wasmBytes);
  const pointer = allocateBytes(api, fixture);
  const document = api.FPDF_LoadMemDocument(pointer, fixture.byteLength, '');
  assert.ok(document, 'FreeText fixture load failed');
  const page = api.FPDF_LoadPage(document, 0);
  const annotation = api.FPDFPage_GetAnnot(page, 0);
  assert.ok(page && annotation, 'FreeText annotation missing');
  let exported = 0;
  try {
    assert.equal(Number(api.FPDFAnnot_GetSubtype(annotation)), 3, 'annotation is not FreeText');
    const before = renderPage(api, page, 300, 200, 1);
    exported = api.EPDFAnnot_ExportAppearanceAsDocument(annotation);
    assert.ok(exported, 'FreeText appearance export failed');
    assert.ok(api.EPDFAnnot_SetAppearanceFromPage(annotation, exported, 0),
      'FreeText appearance re-import failed');
    const after = renderPage(api, page, 300, 200, 1);
    assert.deepEqual(after, before, 'FreeText pixels changed across export/import');
    const bytes = saveAsCopy(api, document, 2);
    await writePng(resolve(output, 'candidate-freetext-roundtrip.png'), after, 300, 200);
    await writeFile(resolve(output, 'candidate-freetext-roundtrip.pdf'), bytes);
    return { pixelIdentical: true, rasterSha256: sha256(after), bytes: bytes.byteLength };
  } finally {
    if (exported) api.FPDF_CloseDocument(exported);
    api.FPDFPage_CloseAnnot(annotation);
    api.FPDF_ClosePage(page);
    api.FPDF_CloseDocument(document);
    api.pdfium.wasmExports.free(pointer);
    api.FPDF_DestroyLibrary?.();
  }
}

const opacity = await opacityFragment();
const wrapped = await wrappedFragment();
const freeText = await freeTextFixture();
await writeFile(resolve(output, 'opacity-fragment.pdf'), opacity);
await writeFile(resolve(output, 'wrapped-fragment.pdf'), wrapped);
await writeFile(resolve(output, 'freetext-source.pdf'), freeText);

const baselineWasm = await readFile(resolve(baselineRuntime, 'pdfium.wasm'));
const candidateWasm = await readFile(resolve(candidateRuntime, 'pdfium.wasm'));
const opacityCandidate = await importFragment('candidate-opacity', candidateRuntime, candidateWasm, opacity);
const appearance = await inspectAppearance(opacityCandidate.bytes);
const expected = [247, 145, 157];
for (let channel = 0; channel < 3; channel += 1)
  assert.ok(Math.abs(opacityCandidate.sample[channel] - expected[channel]) <= 7,
    `opacity sample channel ${channel} was ${opacityCandidate.sample[channel]}`);

const wrappedBaseline = await importFragment('baseline-wrapped', baselineRuntime, baselineWasm, wrapped);
const wrappedCandidate = await importFragment('candidate-wrapped', candidateRuntime, candidateWasm, wrapped);
assert.deepEqual(wrappedCandidate.rgba, wrappedBaseline.rgba,
  'existing EPDFWRAP fragment changed compared with baseline');
const freeTextResult = await freeTextRoundTrip(candidateRuntime, candidateWasm, freeText);

const report = {
  opacity: {
    sampleCoordinate: [100, 130],
    sampleRgba: opacityCandidate.sample,
    expectedRgbApproximately: expected,
    rasterSha256: opacityCandidate.rasterSha256,
    pdfBytes: opacityCandidate.bytes.byteLength,
    appearance,
  },
  existingWrappedFragment: {
    pixelIdenticalToBaseline: true,
    baselineRasterSha256: wrappedBaseline.rasterSha256,
    candidateRasterSha256: wrappedCandidate.rasterSha256,
  },
  freeTextRoundTrip: freeTextResult,
  wrapperNesting: 'One additional child Form layer is introduced on each export/import round trip; pixels remain stable.',
};
await writeFile(resolve(output, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
