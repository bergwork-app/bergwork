import assert from 'node:assert/strict';
import test from 'node:test';

import {
  pdfBytesMayBeEncrypted,
  pdfProtectionRemovedNotice,
  restrictedPdfPermissionLabels,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-permissions.js';

const latin1 = text => Uint8Array.from(text, char => char.charCodeAt(0));

test('the encryption prefilter finds /Encrypt in a trailer and an xref stream dictionary', () => {
  assert.equal(pdfBytesMayBeEncrypted(latin1('%PDF-1.4\ntrailer\n<< /Root 1 0 R /Encrypt 9 0 R /ID [<a><a>] >>\n%%EOF')), true);
  assert.equal(pdfBytesMayBeEncrypted(latin1('%PDF-1.7\n5 0 obj\n<</Type/XRef/Encrypt 4 0 R/W[1 2 1]>>stream')), true);
  // A longer name that starts with it is only a candidate; qpdf confirms.
  assert.equal(pdfBytesMayBeEncrypted(latin1('/Encryption')), true);
  // At the very end of the buffer as well.
  assert.equal(pdfBytesMayBeEncrypted(latin1('/Encrypt')), true);
});

test('the encryption prefilter ignores files without /Encrypt', () => {
  assert.equal(pdfBytesMayBeEncrypted(latin1('%PDF-1.7\ntrailer\n<< /Root 1 0 R /Size 4 >>\n%%EOF')), false);
  assert.equal(pdfBytesMayBeEncrypted(latin1('/Encryp')), false);
  assert.equal(pdfBytesMayBeEncrypted(latin1('/EncrypT and /Encryp t')), false);
  assert.equal(pdfBytesMayBeEncrypted(null), false);
});

test('restricted permissions are listed in a fixed, readable order', () => {
  assert.deepEqual(restrictedPdfPermissionLabels({
    accessibility: true, extract: false, print: false, modify: true, annotate: false, fillForms: true, assemble: true,
  }), ['printing', 'copying text and images', 'adding comments']);
  assert.deepEqual(restrictedPdfPermissionLabels(null), []);
});

test('the protection notice names the removed restrictions calmly', () => {
  const notice = pdfProtectionRemovedNotice({ kind: 'permissions', permissions: { print: false, extract: false, modify: true } });
  assert.equal(notice.title, 'This PDF had usage restrictions');
  assert.match(notice.text, /restricted printing and copying text and images\./u);
  assert.match(notice.text, /Save writes it without these restrictions/u);
  assert.doesNotMatch(`${notice.title} ${notice.text}`, /error|fail|warning/iu);
});

test('the protection notice covers encryption without restrictions and unlocked passwords', () => {
  assert.equal(pdfProtectionRemovedNotice({ kind: 'permissions', permissions: { print: true } }).title, 'This PDF was encrypted');
  assert.equal(pdfProtectionRemovedNotice({ kind: 'password' }).title, 'Saved copies have no password');
  assert.equal(pdfProtectionRemovedNotice(null), null);
  assert.equal(pdfProtectionRemovedNotice({}), null);
});

test('the protection notice is German where the editor is', async () => {
  const { setLocale } = await import('../../../../../packages/pdf-editor/src/pdf-editor/i18n.js');
  setLocale('de');
  try {
    assert.equal(pdfProtectionRemovedNotice({ kind: 'password' }).title, 'Gespeicherte Kopien haben kein Passwort');
    assert.match(pdfProtectionRemovedNotice({ kind: 'permissions', permissions: { print: false, extract: false } }).text,
      /Eingeschränkt war: Drucken und Kopieren von Text und Bildern\./u);
  } finally { setLocale('en'); }
});
