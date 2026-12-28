import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { compactSparsePdfObjectNumbers, pdfObjectNumbersLookSparse } from '../../../../../packages/pdf-editor/src/pdf-editor/model/object-numbering.js';

// Found by the berg:work corpus suite (pdfjs/bug1046314.pdf): a redaction that
// removed every font of a small page left six objects numbered 657–665 in a
// 1 KB export, which qpdf 12 rejects ("unable to find /Root dictionary"), so
// Save failed.

async function sparsePdf() {
  const pdf = await PDFLib.PDFDocument.create();
  // Burn object numbers, then drop the objects, as PDFium's save does.
  const burnt = Array.from({ length: 700 }, () => pdf.context.register(pdf.context.obj({ Burnt: true })));
  const page = pdf.addPage([200, 50]);
  page.drawRectangle({ x: 10, y: 10, width: 100, height: 20 });
  for (const ref of burnt) pdf.context.delete(ref);
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

test('a sparse PDF is renumbered from 1 and keeps its pages', async () => {
  const bytes = await sparsePdf();
  assert.equal(pdfObjectNumbersLookSparse(bytes), true);
  const compacted = await compactSparsePdfObjectNumbers(PDFLib, bytes);
  assert.notEqual(compacted, bytes);
  const reloaded = await PDFLib.PDFDocument.load(compacted);
  assert.equal(reloaded.getPageCount(), 1);
  const highest = Math.max(...reloaded.context.enumerateIndirectObjects().map(([ref]) => ref.objectNumber));
  assert.ok(highest < 20, `highest object number ${highest}`);
  const dir = mkdtempSync(join(tmpdir(), 'fw-objnum-'));
  writeFileSync(join(dir, 'compacted.pdf'), compacted);
  try {
    execFileSync('qpdf', ['--check', join(dir, 'compacted.pdf')], { stdio: 'pipe' });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
});

test('an ordinary PDF is left as it is', async () => {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([200, 50]);
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  assert.equal(pdfObjectNumbersLookSparse(bytes), false);
  assert.equal(await compactSparsePdfObjectNumbers(PDFLib, bytes), bytes);
});
