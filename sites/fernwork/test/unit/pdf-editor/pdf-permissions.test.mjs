import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { createPdfToolkit } from 'pdfstudio';
import {
  DEFAULT_PDF_RESTRICT_FLAGS, restrictPdfPermissionArgs,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-permissions.js';

async function onePagePdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]).drawText('permissions', { x: 20, y: 100, size: 12 });
  return pdf.save();
}

// ISO 32000 table 22: the permission bits (1-based) that the panel controls.
const PERMISSION_BITS = { print: 3, modify: 4, copy: 5, annotate: 6, fillForms: 9, accessibility: 10, assemble: 11, printHigh: 12 };

async function encryptedPermissionBits(toolkit, source, flags) {
  const bytes = await toolkit.raw([source], [
    '--encrypt', '--user-password=open', '--owner-password=owner', '--bits=256',
    ...restrictPdfPermissionArgs(flags), '--', '$in0', '$out',
  ]);
  // The encryption dictionary is never inside an object stream.
  const text = Buffer.from(bytes).toString('latin1');
  const start = text.indexOf('/Filter /Standard');
  const encryptDictionary = start < 0 ? '' : text.slice(text.lastIndexOf(' obj', start), text.indexOf('endobj', start));
  const p = Number(encryptDictionary.match(/\/P\s+(-?\d+)/u)?.[1]);
  assert.ok(Number.isInteger(p), 'the encryption dictionary has a /P value');
  return Object.fromEntries(Object.entries(PERMISSION_BITS).map(([name, bit]) => [name, Boolean(p & (1 << (bit - 1)))]));
}

test('nothing is restricted by default', () => {
  assert.deepEqual({ ...DEFAULT_PDF_RESTRICT_FLAGS }, {
    noPrint: false, noEdit: false, noCopy: false, noAnnotate: false,
  });
});

test('every Security checkbox clears only its own permission bits', async () => {
  const toolkit = await createPdfToolkit();
  const source = await onePagePdf();
  const allowed = Object.fromEntries(Object.keys(PERMISSION_BITS).map(name => [name, true]));
  const bits = flags => encryptedPermissionBits(toolkit, source, flags);
  assert.deepEqual(await bits(DEFAULT_PDF_RESTRICT_FLAGS), allowed);
  assert.deepEqual(await bits({ noPrint: true }), { ...allowed, print: false, printHigh: false });
  assert.deepEqual(await bits({ noEdit: true }), { ...allowed, modify: false, assemble: false });
  assert.deepEqual(await bits({ noCopy: true }), { ...allowed, copy: false });
  assert.deepEqual(await bits({ noAnnotate: true }), { ...allowed, annotate: false });
  // Regression: "Restrict copy" plus the old print/edit defaults also cleared
  // the annotation bit although "Restrict annotations" was unchecked.
  assert.deepEqual(await bits({ noPrint: true, noEdit: true, noCopy: true }),
    { ...allowed, print: false, printHigh: false, modify: false, assemble: false, copy: false });
});


test('passwords containing qpdf placeholder text reach qpdf unchanged', async () => {
  const toolkit = await createPdfToolkit();
  const source = await onePagePdf();
  const password = 'pa$out-$in0-x';
  // The export path uses transform(), which appends the staged paths itself
  // instead of rewriting "$out"/"$in<n>" inside arguments like raw() does.
  const encrypted = await toolkit.transform(source, [
    '--encrypt', `--user-password=${password}`, `--owner-password=${password}`, '--bits=256',
    ...restrictPdfPermissionArgs({}), '--',
  ]);
  assert.equal(await toolkit.isEncrypted(encrypted), true);
  const unlocked = await toolkit.unlock(encrypted, { password });
  // pdf-lib refuses encrypted input, so a plain load proves the password matched.
  assert.equal((await PDFDocument.load(unlocked)).getPageCount(), 1);
});
