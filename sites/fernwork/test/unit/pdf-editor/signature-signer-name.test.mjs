// The visible line of a certificate signature shows the signer's name as it is: "Müller" came out as "M?ller".
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';

const tools = ['qpdf', 'pdftotext'].every(tool => !spawnSync(tool, ['--version']).error);
test('umlauts, Polish, Greek and Cyrillic names; signed a second time too', { skip: !tools && 'poppler or qpdf missing' }, async t => {
  globalThis.PDFLib = PDFLib;
  const { createSelfSignedSigningCredential, inspectPdfSignatures, signPdfWithCertificate } = await import('../../../../../packages/pdf-editor/src/pdf-digital-signature.js');
  const original = globalThis.fetch;
  globalThis.fetch = async url => new Response(readFileSync(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${String(url).split('/').pop()}`, import.meta.url)));
  const work = mkdtempSync(join(tmpdir(), 'signer-'));
  t.after(() => { globalThis.fetch = original; rmSync(work, { recursive: true, force: true }); });
  const page = await PDFLib.PDFDocument.create();
  page.addPage([595, 300]);
  let bytes = new Uint8Array(await page.save({ useObjectStreams: false }));
  for (const [index, commonName] of ['Jürgen Müller', 'Łukasz Dvořák', 'Жук Ωμέγα'].entries()) {
    const signed = await signPdfWithCertificate(bytes, { kind: 'pkcs12', password: 'test-only-1234', data: createSelfSignedSigningCredential({ commonName, password: 'test-only-1234' }).pkcs12 }, { widgetX: 20, widgetY: 20 + index * 80, widgetWidth: 260 });
    bytes = signed.bytes || signed;
    writeFileSync(join(work, 'signed.pdf'), bytes);
    execFileSync('qpdf', ['--flatten-annotations=all', join(work, 'signed.pdf'), join(work, 'flat.pdf')]);
    const text = execFileSync('pdftotext', ['-layout', join(work, 'flat.pdf'), '-'], { encoding: 'utf8' });
    assert.ok(text.includes(`by ${commonName}`), text);
    // A second signature was an empty box: its font was not in the file.
    assert.equal(text.split('Certificate signed - trust not checked').length - 1, index + 1, text);
    const { signatures } = await inspectPdfSignatures(bytes);
    assert.equal(signatures.length, index + 1);
    assert.ok(signatures.every(signature => signature.integrity === 'valid'), JSON.stringify(signatures.map(item => item.message)));
  }
});

// Our own check called these valid while pdfsig and openssl did not: the signer's certificate was named wrongly for every
// name in UTF-8 ("Müller" in a bought certificate). Independent programs decide here, for each signature of the file.
const programs = ['pdfsig', 'openssl'].every(tool => !spawnSync(tool, ['--help']).error);
test('pdfsig and openssl call every signature valid, the first one after the second and third too', { skip: !programs && 'pdfsig or openssl missing' }, async t => {
  globalThis.PDFLib = PDFLib;
  const { createSelfSignedSigningCredential, inspectPdfSignatures, signPdfWithCertificate } = await import('../../../../../packages/pdf-editor/src/pdf-digital-signature.js');
  const original = globalThis.fetch;
  globalThis.fetch = async url => new Response(readFileSync(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${String(url).split('/').pop()}`, import.meta.url)));
  const work = mkdtempSync(join(tmpdir(), 'signer-valid-'));
  t.after(() => { globalThis.fetch = original; rmSync(work, { recursive: true, force: true }); });
  const at = name => join(work, name);
  const openssl = (...args) => spawnSync('openssl', args, { encoding: 'utf8' });
  // A certificate as an authority issues it: names in UTF-8, an issuer of its own, two names in one set.
  const issued = (name, subject) => {
    if (!existsSync(at('ca.crt'))) {
      openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('ca.key'), '-out', at('ca.crt'), '-days', '900', '-utf8', '-subj', '/C=DE/O=Prüfstelle Köln/CN=Aussteller Größe');
    }
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', at(`${name}.key`), '-out', at(`${name}.csr`), '-utf8', '-multivalue-rdn', '-subj', subject);
    openssl('x509', '-req', '-in', at(`${name}.csr`), '-CA', at('ca.crt'), '-CAkey', at('ca.key'), '-CAcreateserial', '-days', '700', '-out', at(`${name}.crt`));
    return { kind: 'pem', privateKeyPem: readFileSync(at(`${name}.key`), 'utf8'), certificatePem: readFileSync(at(`${name}.crt`), 'utf8') };
  };
  const own = commonName => ({ kind: 'pkcs12', password: 'test-only-1234', data: createSelfSignedSigningCredential({ commonName, password: 'test-only-1234' }).pkcs12 });
  const document = await PDFLib.PDFDocument.create();
  document.addPage([595, 420]);
  let bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const credentials = [issued('a', '/C=DE/O=Büro Süd/CN=Jürgen Müller'), own('Jürgen Müller'), own('Łukasz Dvořák'), issued('b', '/C=PL/O=Test+CN=Łukasz')];
  for (const [index, credential] of credentials.entries()) {
    const before = bytes;
    bytes = (await signPdfWithCertificate(bytes, credential, { widgetX: 20, widgetY: 10 + index * 80 })).bytes;
    if (index) assert.ok(Buffer.from(bytes.subarray(0, before.length)).equals(Buffer.from(before)), 'a further signature only appends');
    writeFileSync(at('signed.pdf'), bytes);
    const verdicts = [...spawnSync('pdfsig', ['-nocert', at('signed.pdf')], { encoding: 'utf8' }).stdout.matchAll(/Signature Validation: (.*)/gu)].map(match => match[1]);
    assert.deepEqual(verdicts, Array(index + 1).fill('Signature is Valid.'), `pdfsig after signature ${index + 1}`);
    const text = Buffer.from(bytes).toString('latin1');
    const ranges = [...text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/gu)].map(match => match.slice(1).map(Number));
    assert.equal(ranges.length, index + 1);
    for (const [start, length, second, rest] of ranges) {
      const der = Buffer.from(text.slice(start + length + 1, second - 1), 'hex');
      writeFileSync(at('signature.der'), der.subarray(0, der.readUInt16BE(2) + 4));
      writeFileSync(at('content.bin'), Buffer.concat([bytes.subarray(start, start + length), bytes.subarray(second, second + rest)]));
      const verdict = openssl('cms', '-verify', '-binary', '-inform', 'DER', '-in', at('signature.der'), '-content', at('content.bin'), '-noverify', '-out', '/dev/null');
      assert.equal(verdict.status, 0, `openssl after signature ${index + 1}: ${verdict.stderr}`);
    }
    assert.ok((await inspectPdfSignatures(bytes)).signatures.every(signature => signature.integrity === 'valid'), 'our own check agrees');
  }
  // One changed byte in what the first signature covers: everybody says no.
  const changed = Uint8Array.from(bytes);
  changed[Buffer.from(bytes).indexOf('/MediaBox') + 1] ^= 1;
  assert.ok(!(await inspectPdfSignatures(changed).catch(() => ({ signatures: [] }))).signatures.some(signature => signature.integrity === 'valid'));
});
