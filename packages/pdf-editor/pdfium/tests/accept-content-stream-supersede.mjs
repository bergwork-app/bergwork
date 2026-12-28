import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  allocateBytes,
  linearSlope,
  loadRuntime,
  pdfLib,
  pixelDiff,
  renderPage,
  saveAsCopy,
  sha256,
  writePng,
} from './pdfium-acceptance-helpers.mjs';

const {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
} = pdfLib;

const baselineRuntime = resolve(process.argv[2]);
const candidateRuntime = resolve(process.argv[3]);
const output = resolve(process.argv[4] || 'tmp/pdfs/content-stream-supersede');
await mkdir(output, { recursive: true });

function largeContent() {
  const operators = new Array(100_000);
  for (let index = 0; index < operators.length; index += 1) {
    const x = index % 480;
    const y = Math.floor(index / 480) % 480;
    operators[index] = `${x} ${y} m ${x + 1} ${y + 1} l`;
  }
  return `q 0.82 G 0.2 w\n${operators.join('\n')}\nS Q\n1 0 0 rg 100 100 20 20 re f\n`;
}

async function makeFixture(pageCount = 1) {
  const pdf = await PDFDocument.create();
  const pages = Array.from({ length: pageCount }, () => pdf.addPage([500, 500]));
  const stream = pdf.context.register(pdf.context.flateStream(largeContent()));
  for (const page of pages) {
    page.node.set(PDFName.of('Resources'), pdf.context.obj({}));
    page.node.set(PDFName.of('Contents'), stream);
  }
  return pdf.save({ useObjectStreams: false, addDefaultPage: false });
}

function refKey(ref) {
  return `${ref.objectNumber} ${ref.generationNumber} R`;
}

function inspectObjects(bytes) {
  return PDFDocument.load(bytes, { updateMetadata: false }).then(pdf => {
    const enumerated = pdf.context.enumerateIndirectObjects();
    const byRef = new Map(enumerated.map(([ref, object]) => [refKey(ref), object]));
    const reachable = new Set();
    const seenDirect = new Set();
    const visit = object => {
      if (!object) return;
      if (object instanceof PDFRef) {
        const key = refKey(object);
        if (reachable.has(key)) return;
        reachable.add(key);
        visit(byRef.get(key));
        return;
      }
      if (seenDirect.has(object)) return;
      seenDirect.add(object);
      if (object instanceof PDFRawStream || object instanceof PDFStream) {
        visit(object.dict);
      } else if (object instanceof PDFDict) {
        for (const [, value] of object.entries()) visit(value);
      } else if (object instanceof PDFArray) {
        for (let index = 0; index < object.size(); index += 1) visit(object.get(index));
      }
    };
    for (const value of Object.values(pdf.context.trailerInfo)) visit(value);

    const streams = enumerated
      .filter(([, object]) => object instanceof PDFRawStream || object instanceof PDFStream)
      .map(([ref]) => refKey(ref));
    const unreachableStreams = streams.filter(key => !reachable.has(key));
    const page = pdf.getPages()[0];
    const contents = page.node.get(PDFName.of('Contents'));
    const contentObjects = contents instanceof PDFArray
      ? Array.from({ length: contents.size() }, (_, index) => contents.get(index))
      : [contents];
    const reachableContentsStreams = contentObjects.filter(object => {
      const resolved = object instanceof PDFRef ? byRef.get(refKey(object)) : object;
      return resolved instanceof PDFRawStream || resolved instanceof PDFStream;
    });
    return {
      indirectObjects: enumerated.length,
      streams: streams.length,
      reachableObjects: reachable.size,
      unreachableStreams,
      reachableContentsStreams: reachableContentsStreams.length,
    };
  });
}

async function runTwenty(label, runtime, wasmBytes, fixture) {
  const api = await loadRuntime(runtime, wasmBytes);
  const input = allocateBytes(api, fixture);
  const document = api.FPDF_LoadMemDocument(input, fixture.byteLength, '');
  assert.ok(document, `${label}: document load failed`);
  const page = api.FPDF_LoadPage(document, 0);
  assert.ok(page, `${label}: page load failed`);
  let finalBytes;
  try {
    const objectCount = Number(api.FPDFPage_CountObjects(page));
    assert.ok(objectCount >= 2, `${label}: expected large path plus rectangle`);
    const rectangle = api.FPDFPage_GetObject(page, objectCount - 1);
    assert.ok(rectangle, `${label}: rectangle object missing`);
    const beforePixels = renderPage(api, page, 500, 500, 0);
    await writePng(resolve(output, `${label}-before.png`), beforePixels, 500, 500);
    const iterations = [];
    for (let iteration = 1; iteration <= 20; iteration += 1) {
      api.FPDFPageObj_Transform(rectangle, 1, 0, 0, 1, 2, 0);
      assert.ok(api.FPDFPage_GenerateContent(page), `${label}: generation ${iteration} failed`);
      const started = performance.now();
      const bytes = saveAsCopy(api, document, 2);
      const milliseconds = performance.now() - started;
      iterations.push({ iteration, bytes: bytes.byteLength, milliseconds });
      finalBytes = bytes;
    }
    const afterPixels = renderPage(api, page, 500, 500, 0);
    await writePng(resolve(output, `${label}-after.png`), afterPixels, 500, 500);
    const rasterDiff = pixelDiff(beforePixels, afterPixels, 500, 500);
    assert.ok(rasterDiff.changed > 0, `${label}: moved rectangle produced no pixel difference`);
    assert.ok(rasterDiff.bbox.minX >= 98 && rasterDiff.bbox.maxX <= 162 &&
      rasterDiff.bbox.minY >= 378 && rasterDiff.bbox.maxY <= 402,
    `${label}: pixels changed outside the old/new rectangle union: ${JSON.stringify(rasterDiff)}`);
    await writeFile(resolve(output, `${label}-final.pdf`), finalBytes);
    return {
      label,
      objectCount,
      iterations,
      sizeSlopeBytesPerIteration: linearSlope(iterations.map(item => item.bytes)),
      timeSlopeMsPerIteration: linearSlope(iterations.slice(1).map(item => item.milliseconds)),
      firstFiveMeanMs: iterations.slice(0, 5).reduce((sum, item) => sum + item.milliseconds, 0) / 5,
      lastFiveMeanMs: iterations.slice(-5).reduce((sum, item) => sum + item.milliseconds, 0) / 5,
      beforeRasterSha256: sha256(beforePixels),
      afterRasterSha256: sha256(afterPixels),
      rasterDiff,
      finalBytes,
    };
  } finally {
    api.FPDF_ClosePage(page);
    api.FPDF_CloseDocument(document);
    api.pdfium.wasmExports.free(input);
    api.FPDF_DestroyLibrary?.();
  }
}

async function sharedStreamCheck(runtime, wasmBytes, fixture) {
  const api = await loadRuntime(runtime, wasmBytes);
  const input = allocateBytes(api, fixture);
  const document = api.FPDF_LoadMemDocument(input, fixture.byteLength, '');
  assert.ok(document, 'shared fixture load failed');
  const firstPage = api.FPDF_LoadPage(document, 0);
  const secondPage = api.FPDF_LoadPage(document, 1);
  assert.ok(firstPage && secondPage, 'shared fixture pages did not load');
  const secondBefore = renderPage(api, secondPage, 500, 500, 0);
  let saved;
  try {
    const objectCount = Number(api.FPDFPage_CountObjects(firstPage));
    const rectangle = api.FPDFPage_GetObject(firstPage, objectCount - 1);
    api.FPDFPageObj_Transform(rectangle, 1, 0, 0, 1, 25, 0);
    assert.ok(api.FPDFPage_GenerateContent(firstPage), 'shared fixture generation failed');
    saved = saveAsCopy(api, document, 2);
  } finally {
    api.FPDF_ClosePage(secondPage);
    api.FPDF_ClosePage(firstPage);
    api.FPDF_CloseDocument(document);
    api.pdfium.wasmExports.free(input);
  }

  const reopenedInput = allocateBytes(api, saved);
  const reopened = api.FPDF_LoadMemDocument(reopenedInput, saved.byteLength, '');
  assert.ok(reopened, 'shared fixture reopen failed');
  const reopenedSecond = api.FPDF_LoadPage(reopened, 1);
  assert.ok(reopenedSecond, 'shared fixture page 2 reopen failed');
  try {
    const secondAfter = renderPage(api, reopenedSecond, 500, 500, 0);
    assert.deepEqual(secondAfter, secondBefore, 'page 2 changed after editing shared page 1 stream');
    await writePng(resolve(output, 'candidate-shared-page2.png'), secondAfter, 500, 500);
    await writeFile(resolve(output, 'candidate-shared-final.pdf'), saved);
    const parsed = await PDFDocument.load(saved, { updateMetadata: false });
    const [page1, page2] = parsed.getPages();
    const firstContents = page1.node.get(PDFName.of('Contents'));
    const secondContents = page2.node.get(PDFName.of('Contents'));
    assert.ok(firstContents instanceof PDFRef && secondContents instanceof PDFRef,
      'shared fixture pages should retain indirect content streams');
    assert.notEqual(refKey(firstContents), refKey(secondContents),
      'edited page still aliases page 2 content stream');
    return {
      bytes: saved.byteLength,
      page2RasterSha256: sha256(secondAfter),
      page1Contents: refKey(firstContents),
      page2Contents: refKey(secondContents),
    };
  } finally {
    api.FPDF_ClosePage(reopenedSecond);
    api.FPDF_CloseDocument(reopened);
    api.pdfium.wasmExports.free(reopenedInput);
    api.FPDF_DestroyLibrary?.();
  }
}

const fixture = await makeFixture(1);
const sharedFixture = await makeFixture(2);
await writeFile(resolve(output, 'large-content-source.pdf'), fixture);
await writeFile(resolve(output, 'shared-content-source.pdf'), sharedFixture);
const initialObjects = await inspectObjects(fixture);
const baseline = await runTwenty(
  'baseline', baselineRuntime, await readFile(resolve(baselineRuntime, 'pdfium.wasm')), fixture,
);
const candidate = await runTwenty(
  'candidate', candidateRuntime, await readFile(resolve(candidateRuntime, 'pdfium.wasm')), fixture,
);
const baselineObjects = await inspectObjects(baseline.finalBytes);
const candidateObjects = await inspectObjects(candidate.finalBytes);
const shared = await sharedStreamCheck(
  candidateRuntime, await readFile(resolve(candidateRuntime, 'pdfium.wasm')), sharedFixture,
);

const firstCandidateSize = candidate.iterations[0].bytes;
for (const item of candidate.iterations) {
  assert.ok(Math.abs(item.bytes - firstCandidateSize) / firstCandidateSize <= 0.02,
    `candidate iteration ${item.iteration} differs by more than 2%`);
}
assert.equal(candidateObjects.reachableContentsStreams, initialObjects.reachableContentsStreams);
assert.equal(candidateObjects.unreachableStreams.length, 0, 'candidate retains unreachable streams');
assert.ok(baselineObjects.unreachableStreams.length >= 19,
  'baseline did not demonstrate one orphaned stream per repeated generation');
assert.ok(baseline.sizeSlopeBytesPerIteration > 0, 'baseline size did not grow');
assert.ok(Math.abs(candidate.sizeSlopeBytesPerIteration) < Math.max(1, baseline.sizeSlopeBytesPerIteration * 0.02),
  'candidate size still has a growth trend');

const serializable = result => ({ ...result, finalBytes: undefined });
const report = {
  fixture: {
    bytes: fixture.byteLength,
    sha256: sha256(fixture),
    pathOperators: 200_000,
    initialObjects,
  },
  baseline: { ...serializable(baseline), objects: baselineObjects },
  candidate: { ...serializable(candidate), objects: candidateObjects },
  shared,
};
await writeFile(resolve(output, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
