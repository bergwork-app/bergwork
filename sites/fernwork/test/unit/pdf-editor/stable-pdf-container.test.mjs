import assert from 'node:assert/strict';
import test from 'node:test';
import { stablePdfContainer } from '../../helpers/stable-pdf-container.mjs';

const pdf = (permanent = 'abcd', instance = '1234', stream = 'same page') =>
  Buffer.from(`%PDF-1.7\n1 0 obj\nstream\n${stream}\nendstream\nendobj\ntrailer << /Size 2 /ID [<${permanent}><${instance}>] >>\nstartxref\n72\n%%EOF\n`, 'latin1');

test('native repeated-save comparison ignores only the final volatile instance ID', () => {
  const baseline = stablePdfContainer(pdf());
  assert.deepEqual(stablePdfContainer(pdf('abcd', '5678')), baseline);
  assert.notDeepEqual(stablePdfContainer(pdf('dcba', '1234')), baseline);
  assert.notDeepEqual(stablePdfContainer(pdf('abcd', '1234', 'different page')), baseline);
});

test('ID-like text in a content stream and unknown serialization remain fully byte-sensitive', () => {
  const a = pdf('abcd', '1234', '/ID [<abcd><1234>]');
  const b = pdf('abcd', '1234', '/ID [<abcd><5678>]');
  assert.notDeepEqual(stablePdfContainer(a), stablePdfContainer(b));
  const unknown = Buffer.from('%PDF-1.7\n/ID [<abcd><1234>]', 'latin1');
  assert.deepEqual(stablePdfContainer(unknown), unknown);
  const binary = Buffer.from([0, 255, 128, 27]);
  assert.deepEqual(stablePdfContainer(binary), binary);
});

const xrefStreamPdf = (permanent = 'abcd', instance = '1234', stream = 'same page') => {
  const head = `%PDF-1.7\n1 0 obj\n<< /Length 9 >>\nstream\n${stream}\nendstream\nendobj\n`;
  const xref = `2 0 obj\n<< /Type /XRef /Size 3 /W [ 1 3 1 ] /ID [<${permanent}><${instance}>] >>\nstream\nxx\nendstream\nendobj\n`;
  return Buffer.from(`${head}${xref}startxref\n${Buffer.byteLength(head, 'latin1')}\n%%EOF\n`, 'latin1');
};

test('repacked exports ignore only the instance ID of the final cross-reference stream', () => {
  const baseline = stablePdfContainer(xrefStreamPdf());
  assert.deepEqual(stablePdfContainer(xrefStreamPdf('abcd', '5678')), baseline);
  assert.notDeepEqual(stablePdfContainer(xrefStreamPdf('dcba', '1234')), baseline);
  assert.notDeepEqual(stablePdfContainer(xrefStreamPdf('abcd', '1234', 'different')), baseline);
  // An ID-like dictionary that is not the final XRef stream stays byte-sensitive.
  const a = xrefStreamPdf('abcd', '1234', '/ID [<abcd><1234>]');
  const b = xrefStreamPdf('abcd', '1234', '/ID [<abcd><5678>]');
  assert.notDeepEqual(stablePdfContainer(a), stablePdfContainer(b));
});
