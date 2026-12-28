import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { pdfBytesHaveIntactSignature } from '../../../../../packages/pdf-editor/src/pdf-editor/model/signature-byte-range.js';

// A one-page PDF with a signature dictionary whose /ByteRange excludes exactly
// its /Contents hex string and covers the file up to %%EOF.
function signedLookingPdf() {
  const hex = '0'.repeat(64);
  const placeholder = '[0000000000 0000000000 0000000000 0000000000]';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${placeholder} /Contents <${hex}> >>`,
  ];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const holeStart = body.indexOf(`<${hex}>`);
  const holeEnd = holeStart + hex.length + 2;
  const range = `[0 ${holeStart} ${holeEnd} ${body.length - holeEnd}]`;
  // Same length as the placeholder, so no offset moves.
  const fixed = body.replace(placeholder, range.padEnd(placeholder.length, ' '));
  assert.equal(fixed.length, body.length);
  return new TextEncoder().encode(fixed);
}

test('a signature whose byte range still matches the bytes is intact', () => {
  assert.equal(pdfBytesHaveIntactSignature(signedLookingPdf()), true);
});

test('bytes rewritten from scratch keep the old numbers but not a matching range', async () => {
  const signed = signedLookingPdf();
  const pdf = await PDFDocument.load(signed, { updateMetadata: false });
  const rewritten = await pdf.save({ useObjectStreams: false });
  assert.match(new TextDecoder('latin1').decode(rewritten), /\/ByteRange/);
  assert.equal(pdfBytesHaveIntactSignature(rewritten), false);
  // An appended incremental update keeps the earlier signed revision intact.
  const appended = new Uint8Array([...signed, ...new TextEncoder().encode('% later revision\n')]);
  assert.equal(pdfBytesHaveIntactSignature(appended), true);
  assert.equal(pdfBytesHaveIntactSignature(new Uint8Array()), false);
});

const IRS_F1040 = process.env.FERNWORK_IRS_F1040_PDF || fileURLToPath(new URL('../../fixtures/external-irs-f1040-2025.pdf', import.meta.url));
test('the IRS 1040 usage-rights signature is intact in the source', {
  skip: !existsSync(IRS_F1040) && `File missing (external PDF): ${IRS_F1040}`,
}, () => {
  const source = readFileSync(IRS_F1040);
  assert.equal(pdfBytesHaveIntactSignature(new Uint8Array(source)), true);
});
