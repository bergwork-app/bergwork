// What the editor says about a signature, against pdfsig (Poppler) for the same file. The editor called a signature valid
// that every other program called invalid (a certificate name in UTF-8, encoded twice), because it took any certificate whose
// key fitted. "Valid" now needs the named certificate, unchanged bytes and every issuer proved by its signature.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';

globalThis.PDFLib = PDFLib;
const { inspectPdfSignatures, signPdfWithCertificate } = await import('../../../../../packages/pdf-editor/src/pdf-digital-signature.js');
const missing = ['pdfsig', 'openssl'].filter(tool => spawnSync(tool, ['--help']).error);
const options = { skip: missing.length > 0 && `${missing.join(', ')} missing` };
const work = mkdtempSync(join(tmpdir(), 'signature-check-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
const at = name => join(work, name);
const openssl = (...args) => {
  const run = spawnSync('openssl', args, { cwd: work });
  assert.equal(run.status, 0, `openssl ${args.join(' ')}\n${run.stderr}`);
  return run.stdout;
};

const KEYS = { rsa: ['-newkey', 'rsa:2048'], p256: ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256'], p384: ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-384'],
  brainpool: ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:brainpoolP256r1'] };
/** A certificate `name` for `subject`, issued by `issuer` (another certificate's name) or by itself. */
function certificate(name, subject, { issuer = '', ca = false, key = 'rsa', from = '', to = '', serial = '' } = {}) {
  openssl('req', ...KEYS[key], '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-utf8', '-multivalue-rdn', '-subj', subject);
  writeFileSync(at(`${name}.ext`), `basicConstraints=critical,CA:${ca ? 'TRUE' : 'FALSE'}\nkeyUsage=critical,${ca ? 'keyCertSign,cRLSign' : 'digitalSignature,nonRepudiation'}\nsubjectKeyIdentifier=hash\n`);
  // openssl's x509 takes dates only from 3.4 on; `ca` always did.
  if (from) {
    writeFileSync(at('ca.cnf'), `[ca]\ndefault_ca=d\n[d]\ndatabase=${at('index.txt')}\nnew_certs_dir=${work}\nserial=${at('ca.srl2')}\ndefault_md=sha256\npolicy=p\nunique_subject=no\n[p]\nCN=supplied\nO=optional\n`);
    writeFileSync(at('index.txt'), '');
    writeFileSync(at('ca.srl2'), '4711');
    openssl('ca', '-batch', '-notext', '-config', 'ca.cnf', '-in', `${name}.csr`, '-extfile', `${name}.ext`, '-out', `${name}.crt`, '-startdate', from, '-enddate', to, '-utf8',
      ...(issuer ? ['-cert', `${issuer}.crt`, '-keyfile', `${issuer}.key`] : ['-selfsign', '-keyfile', `${name}.key`]));
    return;
  }
  openssl('x509', '-req', '-in', `${name}.csr`, '-extfile', `${name}.ext`, '-out', `${name}.crt`, '-sha256',
    ...(issuer ? ['-CA', `${issuer}.crt`, '-CAkey', `${issuer}.key`] : ['-signkey', `${name}.key`]), ...(serial ? ['-set_serial', serial] : issuer ? ['-CAcreateserial'] : []),
    '-days', '900');
}
const pem = name => readFileSync(at(`${name}.crt`), 'utf8');
const der = name => openssl('x509', '-in', `${name}.crt`, '-outform', 'DER');

/** A PDF signed by openssl with `signer`; `also`: further certificates in the container; `edit(cms)` may damage it. */
async function signedByOpenssl(signer, { also = [], args = [], edit = cms => cms, reserve = 12000 } = {}) {
  const document = await PDFLib.PDFDocument.create();
  document.addPage([300, 200]);
  const field = document.context.register(document.context.obj({ FT: 'Sig', T: PDFLib.PDFString.of('Unterschrift'), Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 0, 0], F: 4,
    V: document.context.register(document.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 1111111111, 2222222222, 3333333333],
      Contents: PDFLib.PDFHexString.of('0'.repeat(reserve * 2)) })) }));
  document.catalog.set(PDFLib.PDFName.of('AcroForm'), document.context.obj({ SigFlags: 3, Fields: [field] }));
  document.getPages()[0].node.set(PDFLib.PDFName.of('Annots'), document.context.obj([field]));
  let text = Buffer.from(await document.save({ useObjectStreams: false })).toString('latin1');
  const start = text.indexOf(`<${'0'.repeat(200)}`), end = text.indexOf('>', start) + 1;
  const old = /\[ 0 1111111111 2222222222 3333333333 \]|\[0 1111111111 2222222222 3333333333\]/u.exec(text)[0];
  text = text.replace(old, `[0 ${start} ${end} ${text.length - end}]`.padEnd(old.length));
  writeFileSync(at('content.bin'), Buffer.from(text.slice(0, start) + text.slice(end), 'latin1'));
  writeFileSync(at('also.pem'), also.map(pem).join('\n'));
  openssl('cms', '-sign', '-binary', '-in', 'content.bin', '-signer', `${signer}.crt`, '-inkey', `${signer}.key`, '-outform', 'DER', '-out', 'signature.der', '-md', 'sha256',
    ...(also.length ? ['-certfile', 'also.pem'] : []), ...args);
  const cms = edit(readFileSync(at('signature.der')));
  return Buffer.from(`${text.slice(0, start + 1)}${cms.toString('hex').padEnd(reserve * 2, '0')}${text.slice(end - 1)}`, 'latin1');
}
/** { ours, pdfsig } for one file: our status, and whether pdfsig calls it valid (null: it finds no signature). */
async function verdicts(bytes) {
  writeFileSync(at('file.pdf'), bytes);
  const found = /Signature Validation: (.*)/u.exec(spawnSync('pdfsig', ['-nocert', at('file.pdf')], { encoding: 'utf8' }).stdout)?.[1] || null;
  const inspection = await inspectPdfSignatures(new Uint8Array(bytes)).catch(error => ({ signatures: [{ status: 'invalid', message: error.message, issuers: [] }] }));
  const [signature] = inspection.signatures;
  return { ours: signature?.status ?? null, signature, pdfsig: found && found === 'Signature is Valid.' };
}
const replaceBytes = (bytes, from, to) => {
  const out = Buffer.from(bytes), place = out.lastIndexOf(from); // the signer info stands behind the certificates
  assert.ok(place >= 0 && from.length === to.length);
  to.copy(out, place);
  return out;
};

test('valid, of every kind: what pdfsig calls valid', options, async t => {
  certificate('root', '/C=DE/O=Prüfstelle Köln/OU=Wurzel/CN=Wurzel Größe', { ca: true });
  certificate('middle', '/C=DE/O=Prüfstelle Köln/OU=Zwischen/CN=Zwischenstelle Süd', { ca: true, issuer: 'root' });
  const long = 'Dr.-Ing. Maximiliane Schönefelder-Großkopf von und zu Übersee XY'; // 64 characters, the longest a certificate takes
  assert.equal([...long].length, 64);
  const cases = {
    'a long name': [`/CN=${long}`, {}],
    'several name parts': ['/C=DE/ST=Baden-Württemberg/L=Tübingen/O=Büro Süd GmbH/OU=Planung/OU=Straßenbau/CN=Jürgen Müller', {}],
    'an e-mail in the name': ['/C=DE/CN=Jürgen Müller/emailAddress=jm@example.org', {}],
    'two parts in one set': ['/C=PL/O=Test+CN=Łukasz', {}],
    'ECDSA P-256': ['/CN=Ülo', { key: 'p256' }],
    'ECDSA P-384': ['/CN=Ülo', { key: 'p384' }, ['-md', 'sha384']],
    'RSA SHA-512': ['/CN=Ülo', {}, ['-md', 'sha512']],
    'RSA-PSS': ['/CN=Ülo', {}, ['-keyopt', 'rsa_padding_mode:pss']],
    'no signed attributes': ['/CN=Ülo', {}, ['-noattr']],
  };
  let count = 0;
  for (const [what, [subject, how, args = []]] of Object.entries(cases)) await t.test(what, async () => {
    const name = `leaf${count += 1}`;
    certificate(name, subject, { ...how, issuer: 'middle' });
    const full = await verdicts(await signedByOpenssl(name, { also: ['middle', 'root'], args }));
    assert.deepEqual([full.ours, full.pdfsig], ['valid', true], full.signature?.message);
    assert.deepEqual(full.signature.issuers, ['Zwischenstelle Süd', 'Wurzel Größe']);
    const alone = await verdicts(await signedByOpenssl(name, { args }));
    assert.deepEqual([alone.ours, alone.pdfsig], ['issuer-missing', true], 'without its issuers it is not called valid');
    const half = await verdicts(await signedByOpenssl(name, { args, also: ['middle'] }));
    assert.deepEqual([half.ours, half.signature.issuers], ['issuer-missing', ['Zwischenstelle Süd']]);
  });
  await t.test('named by key identifier: pdfsig does not know that form, openssl calls it valid', async () => {
    certificate('keyid', '/CN=Ülo', { issuer: 'middle' });
    const result = await verdicts(await signedByOpenssl('keyid', { also: ['middle', 'root'], args: ['-keyid'] }));
    openssl('cms', '-verify', '-binary', '-inform', 'DER', '-in', 'signature.der', '-content', 'content.bin', '-CAfile', 'root.crt', '-purpose', 'any', '-out', 'verified.bin');
    assert.deepEqual([result.ours, result.pdfsig], ['valid', false]);
  });
  await t.test('a curve WebCrypto lacks is not called invalid, nor valid', async () => {
    certificate('brain', '/CN=Ülo', { issuer: 'middle', key: 'brainpool' });
    assert.equal((await verdicts(await signedByOpenssl('brain', { also: ['middle', 'root'] }))).ours, 'unchecked');
  });
});

test('damaged on purpose: never valid', options, async t => {
  certificate('ca', '/O=Amt/CN=Aussteller A', { ca: true });
  certificate('signer', '/CN=Berta', { issuer: 'ca' });
  const good = await signedByOpenssl('signer', { also: ['ca'] });
  assert.equal((await verdicts(good)).ours, 'valid');
  const refused = async (bytes, what, { pdfsig = false } = {}) => {
    const result = await verdicts(bytes);
    assert.equal(result.ours, 'invalid', `${what}: ${result.signature?.message}`);
    if (pdfsig !== undefined) assert.equal(Boolean(result.pdfsig), pdfsig, `${what}: pdfsig`);
  };
  await t.test('the signature names another issuer', async () => {
    await refused(await signedByOpenssl('signer', { also: ['ca'], edit: cms => replaceBytes(cms, Buffer.from('Aussteller A'), Buffer.from('Aussteller B')) }), 'issuer');
  });
  await t.test('an issuer of the same name that did not issue it', async () => {
    certificate('false-ca', '/O=Amt/CN=Aussteller A', { ca: true });
    // pdfsig -nocert does not look at issuers.
    await refused(await signedByOpenssl('signer', { also: ['false-ca'] }), 'false issuer', { pdfsig: true });
  });
  await t.test('issued by a certificate that may not issue', async () => {
    certificate('plain', '/O=Amt/CN=Kein Aussteller', { issuer: 'ca' });
    certificate('below', '/CN=Carla', { issuer: 'plain' });
    await refused(await signedByOpenssl('below', { also: ['plain', 'ca'] }), 'no issuer', { pdfsig: true });
  });
  await t.test('another certificate with the same issuer and number', async () => {
    certificate('one', '/CN=Dora', { issuer: 'ca', serial: '77' });
    certificate('two', '/CN=Emil', { issuer: 'ca', serial: '77' });
    const [one, two] = [der('one'), der('two')];
    if (one.length === two.length) await refused(await signedByOpenssl('one', { also: ['ca'], edit: cms => replaceBytes(cms, one, two) }), 'swapped');
  });
  await t.test('changed bytes: before, behind and in the signature', async () => {
    for (const [what, find] of [['page size', '/MediaBox [ 0 0 3'], ['end of the file', 'startxref']]) {
      const place = good.lastIndexOf(find);
      const changed = Buffer.from(good);
      changed[place + find.length - 1] ^= 1;
      if (place >= 0) await refused(changed, what, { pdfsig: undefined });
    }
    await refused(await signedByOpenssl('signer', { also: ['ca'], edit: cms => { const out = Buffer.from(cms); out[out.length - 5] ^= 1; return out; } }), 'signature value');
  });
  await t.test('a file cut off', async () => {
    for (const keep of [good.length - 40, Math.floor(good.length * 0.9), Math.floor(good.length / 2)]) {
      const { ours } = await verdicts(good.subarray(0, keep));
      assert.ok(ours === null || ours === 'invalid', `${keep} of ${good.length} bytes: ${ours}`);
    }
    await refused(await signedByOpenssl('signer', { also: ['ca'], edit: cms => cms.subarray(0, cms.length - 60) }), 'container cut off');
  });
  await t.test('an expired certificate, one not valid yet, an expired issuer', async () => {
    certificate('expired', '/CN=Frida', { issuer: 'ca', from: '20200101000000Z', to: '20210101000000Z' });
    certificate('future', '/CN=Gustav', { issuer: 'ca', from: '20900101000000Z', to: '20910101000000Z' });
    certificate('old-ca', '/O=Amt/CN=Altes Amt', { ca: true, from: '20100101000000Z', to: '20150101000000Z' });
    certificate('under-old', '/CN=Hanna', { issuer: 'old-ca' });
    for (const [name, issuer] of [['expired', 'ca'], ['future', 'ca'], ['under-old', 'old-ca']]) {
      const { ours, signature } = await verdicts(await signedByOpenssl(name, { also: [issuer] }));
      assert.equal(ours, 'certificate-expired', name);
      assert.match(signature.message, /was not valid at that time/u);
    }
  });
  await t.test('something added behind the signature is said', async () => {
    const { signature } = await verdicts(Buffer.concat([good, Buffer.from('\n% later\n')]));
    assert.equal(signature.coverage, 'signed-revision');
  });
});

test('signed here with such certificates: pdfsig agrees; ECDSA is refused with a reason', options, async t => {
  certificate('here-root', '/O=Prüfstelle/CN=Wurzel Ö', { ca: true });
  certificate('here-middle', '/O=Prüfstelle/CN=Zwischen Ö', { ca: true, issuer: 'here-root' });
  certificate('here', '/C=DE/O=Büro Süd/OU=Planung/CN=Dr.-Ing. Maximiliane Schönefelder-Großkopf von und zu Übersee XY/emailAddress=m@example.org', { issuer: 'here-middle' });
  const document = await PDFLib.PDFDocument.create();
  document.addPage([595, 300]);
  const source = new Uint8Array(await document.save({ useObjectStreams: false }));
  const credential = (key, ...certificates) => ({ kind: 'pem', privateKeyPem: readFileSync(at(`${key}.key`), 'utf8'), certificatePem: certificates.map(pem).join('\n') });
  await t.test('with an intermediate and a root', async () => {
    const { bytes } = await signPdfWithCertificate(source, credential('here', 'here', 'here-middle', 'here-root'));
    const result = await verdicts(Buffer.from(bytes));
    assert.deepEqual([result.ours, result.pdfsig, result.signature.issuers], ['valid', true, ['Zwischen Ö', 'Wurzel Ö']]);
  });
  await t.test('alone', async () => {
    const result = await verdicts(Buffer.from((await signPdfWithCertificate(source, credential('here', 'here'))).bytes));
    assert.deepEqual([result.ours, result.pdfsig], ['issuer-missing', true]);
  });
  await t.test('ECDSA', async () => {
    certificate('ec', '/CN=Ülo', { issuer: 'here-middle', key: 'p256' });
    await assert.rejects(signPdfWithCertificate(source, credential('ec', 'ec')), /elliptic curves/u);
    openssl('pkcs8', '-topk8', '-in', 'ec.key', '-out', 'ec8.pem', '-passout', 'pass:abcd');
    await assert.rejects(signPdfWithCertificate(source, { kind: 'pem', password: 'abcd', privateKeyPem: readFileSync(at('ec8.pem'), 'utf8'), certificatePem: pem('ec') }), /elliptic curves/u);
    openssl('pkcs12', '-export', '-legacy', '-inkey', 'ec.key', '-in', 'ec.crt', '-passout', 'pass:abcd', '-out', 'ec.p12');
    await assert.rejects(signPdfWithCertificate(source, { kind: 'pkcs12', password: 'abcd', data: new Uint8Array(readFileSync(at('ec.p12'))) }), /elliptic curves/u);
  });
});

test('usage rights of an official form are no signature of the document', async () => {
  const document = await PDFLib.PDFDocument.create();
  document.addPage([300, 200]);
  const rights = document.context.register(document.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 10, 20, 10],
    Contents: PDFLib.PDFHexString.of('3080'), Reference: [{ Type: 'SigRef', TransformMethod: 'UR3' }] }));
  document.catalog.set(PDFLib.PDFName.of('Perms'), document.context.obj({ UR3: rights }));
  assert.deepEqual(await inspectPdfSignatures(new Uint8Array(await document.save({ useObjectStreams: false }))), { hasSignatures: false, allIntegrityValid: false, signatures: [] });
});
