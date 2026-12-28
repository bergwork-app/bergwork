import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { patchPdfjsApi, patchPdfjsWorker, PDFJS_WORKER_PATCHES } from '../../../../../packages/pdf-editor/scripts/pdfjs-worker-patches.mjs';

const require = createRequire(new URL('../../../../../packages/pdf-editor/package.json', import.meta.url));
const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'));
const pdfjsVersion = JSON.parse(readFileSync(join(pdfjsDir, 'package.json'), 'utf8')).version;
const workerSource = () => readFileSync(join(pdfjsDir, 'build/pdf.worker.min.mjs'), 'utf8');
const fixture = () => Buffer.from(readFileSync(new URL('../../fixtures/pdf-symbolic-truetype.pdf.base64', import.meta.url), 'utf8'), 'base64');

async function textWith(worker, bytes = fixture(), options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pdfjs-patch-'));
  try {
    writeFileSync(join(dir, 'pdf.worker.min.mjs'), worker);
    const api = readFileSync(join(pdfjsDir, 'build/pdf.min.mjs'), 'utf8');
    writeFileSync(join(dir, 'pdf.min.mjs'), patchPdfjsApi(api, pdfjsVersion));
    // Node runs PDF.js's worker in this process and keeps the first one it loaded.
    delete globalThis.pdfjsWorker;
    const pdfjs = await import(pathToFileURL(join(dir, 'pdf.min.mjs')).href);
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(dir, 'pdf.worker.min.mjs')).href;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
    const content = await (await doc.getPage(1)).getTextContent(options);
    await doc.destroy();
    return content.items.map(item => item.str).join('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('every PDF.js worker patch fits the installed pdfjs-dist exactly once', () => {
  const patched = patchPdfjsWorker(workerSource(), pdfjsVersion);
  for (const patch of PDFJS_WORKER_PATCHES) {
    for (const { replace } of patch.edits) assert.ok(patched.includes(replace), `${patch.id}: ${replace.slice(0, 60)}`);
  }
  assert.throws(() => patchPdfjsWorker(workerSource(), '0.0.0'), /written for pdfjs-dist/u);
  assert.throws(() => patchPdfjsWorker('function isWinNameRecord(e){', pdfjsVersion), /expected exactly one/u);
});

test('Flate images decode without an implicit or explicit reader release and retain the PDF.js fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfjs-flate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'worker.mjs');
  // Exercise the real decoder, including its private software fallback.
  writeFileSync(file, patchPdfjsWorker(workerSource(), pdfjsVersion) + '\nexport { FlateStream, Stream };');
  const { FlateStream, Stream } = await import(pathToFileURL(file).href);
  const pixels = Uint8Array.from({ length: 65537 }, (_, i) => i % 251);
  const compressed = new Uint8Array(deflateSync(pixels));
  const iterate = t.mock.method(ReadableStream.prototype, Symbol.asyncIterator);
  const release = t.mock.method(ReadableStreamDefaultReader.prototype, 'releaseLock');
  const image = new FlateStream(new Stream(compressed));
  const fallback = t.mock.method(image, 'getBytes');
  assert.deepEqual(await image.getImageData(pixels.length), pixels);
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(iterate.mock.callCount(), 0, 'for await releases the reader implicitly in WebKit');
  assert.equal(release.mock.callCount(), 0);

  // The native decoder rejects a bad Adler-32 checksum. PDF.js can still recover the pixels.
  compressed[compressed.length - 1] ^= 1;
  const damaged = new FlateStream(new Stream(compressed));
  const recover = t.mock.method(damaged, 'getBytes');
  assert.deepEqual(await damaged.getImageData(pixels.length), pixels);
  assert.equal(recover.mock.callCount(), 1);
});

test('the built PDF.js worker carries the patches', () => {
  const built = readFileSync(new URL('../../../tools/vendor/pdf-runtime/pdf.worker.min.mjs', import.meta.url), 'utf8');
  assert.ok(built.includes('function fwWindowsLatinCodePage('));
  assert.ok(built.includes('fwFlateReader.read()'));
});

// PDF-F43: Ghostscript's symbolic TrueType subset (Windows code page in OS/2, Mac and Windows names, no /Encoding,
// no /ToUnicode) reads as WinAnsi, as PDFium's truetype-windows-code-page patch reads it.
test('a symbolic TrueType that declares code page 1252 reads as WinAnsi (PDF-F43)', async () => {
  const before = await textWith(workerSource());
  assert.match(before, /Verwaltungsgeb‰ude/u, 'unpatched PDF.js reads Mac Roman');
  const after = await textWith(patchPdfjsWorker(workerSource(), pdfjsVersion));
  assert.match(after, /Neubau Verwaltungsgebäude/u);
  assert.match(after, /Ahornstraße 7\+9/u);
});

test('reading a whole crossing run is opt-in and does not change ordinary extraction (PDF-A12)', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([180, 180]).drawText('RIGHT EDGE CONTINUED', { font, size: 20, x: 100, y: 50 });
  const bytes = await doc.save();
  const worker = patchPdfjsWorker(workerSource(), pdfjsVersion);
  assert.doesNotMatch(await textWith(worker, bytes), /CONTINUED/u);
  assert.equal(await textWith(worker, bytes, { wholeRuns: true }), 'RIGHT EDGE CONTINUED');
});
