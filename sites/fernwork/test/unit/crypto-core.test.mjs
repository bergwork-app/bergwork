import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bytesToHex,
  base64ToUtf8,
  compareChecksum,
  parseChecksum,
  computeHmac,
  decodeBinary,
  decodeHex,
  decodeJwt,
  decodeUtf8,
  decryptText,
  deriveHkdf,
  derivePbkdf2,
  encryptText,
  generatePassphrase,
  generatePasswordFromGroups,
  generateUuidV7,
  PASSPHRASE_COMBINATIONS,
  utf8ToBase64,
  validateUuid,
  verifyJwtSignature,
  describeJwtKey,
} from '../../tools/js/crypto-core.js';
import { constants, createHash, createHmac, generateKeyPairSync, hkdfSync, pbkdf2Sync, sign, webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;

test('Base64 round-trips UTF-8 text', () => {
  const text = 'Jörg 🔐 漢字';
  assert.equal(base64ToUtf8(utf8ToBase64(text)), text);
  assert.equal(base64ToUtf8(utf8ToBase64('')), '');
});

test('empty encoded values round-trip as empty byte sequences', () => {
  assert.deepEqual(decodeHex(''), new Uint8Array());
  assert.deepEqual(decodeBinary(''), new Uint8Array());
});

test('strict hex and binary decoders reject malformed bytes', () => {
  assert.throws(() => decodeHex('gg 0g ff'), /complete byte pairs/);
  assert.throws(() => decodeHex('0'), /complete byte pairs/);
  assert.throws(() => decodeBinary('2 111111112 01000001'), /8-bit groups/);
});

test('JWT decoding preserves UTF-8 claims and identifies empty signatures', () => {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const decoded = decodeJwt(`${part({ alg: 'none' })}.${part({ name: 'Jörg 🔐' })}.`);
  assert.equal(decoded.payload.name, 'Jörg 🔐');
  assert.equal(decoded.header.alg, 'none');
  assert.equal(decoded.signature, '');
});

test('JWT decoding rejects malformed JSON and non-object claims', () => {
  assert.throws(() => decodeJwt('broken.token'), /expected 3 parts/);
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.throws(() => decodeJwt(`${part({ alg: 'HS256' })}.${part(['no'])}.x`), /JSON objects/);
});

function signedToken(alg, signer) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg, typ: 'JWT' })}.${part({ sub: '123', name: 'Jörg 🔐' })}`;
  return `${input}.${signer(Buffer.from(input)).toString('base64url')}`;
}

test('JWT verification supports HS256, HS384 and HS512', async () => {
  for (const bits of [256, 384, 512]) {
    const alg = `HS${bits}`;
    const token = signedToken(alg, data => createHmac(`sha${bits}`, 'secret').update(data).digest());
    assert.equal(await verifyJwtSignature(token, 'secret'), true);
    assert.equal(await verifyJwtSignature(token, 'wrong'), false);
  }
});

test('JWT verification supports RSA PKCS1 PEM and RSA-PSS JWK keys', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const rsToken = signedToken('RS384', data => sign('sha384', data, privateKey));
  assert.equal(await verifyJwtSignature(rsToken, pem), true);

  const psToken = signedToken('PS512', data => sign('sha512', data, {
    key: privateKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 64,
  }));
  assert.equal(await verifyJwtSignature(psToken, JSON.stringify(publicKey.export({ format: 'jwk' }))), true);
});

test('JWT verification supports ECDSA PEM keys', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const token = signedToken('ES256', data => sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }));
  const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  assert.equal(await verifyJwtSignature(token, pem), true);
});

test('JWT verification rejects an HS256 token forged with the issuer RSA public key (algorithm confusion)', async () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const jwk = JSON.stringify(publicKey.export({ format: 'jwk' }));
  for (const secret of [pem, pem.trim()]) {
    const forged = signedToken('HS256', data => createHmac('sha256', secret).update(data).digest());
    await assert.rejects(verifyJwtSignature(forged, pem), /claims HS256 but you supplied an RSA public key.*algorithm confusion/);
  }
  const forgedJwk = signedToken('HS256', data => createHmac('sha256', jwk).update(data).digest());
  await assert.rejects(verifyJwtSignature(forgedJwk, jwk), /algorithm confusion/);
  const forgedJwkAsSecret = signedToken('HS256', data => createHmac('sha256', JSON.parse(jwk).n).update(data).digest());
  await assert.rejects(verifyJwtSignature(forgedJwkAsSecret, jwk), /algorithm confusion/);
});

test('JWT verification derives the algorithm family from the key, never from the token header', async () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey;
  const ed = generateKeyPairSync('ed25519').publicKey;
  const rsaPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'pem', type: 'spki' }).toString();
  assert.equal(describeJwtKey(rsaPem).family, 'rsa');
  assert.equal(describeJwtKey(ec.export({ format: 'pem', type: 'spki' }).toString()).family, 'ec');
  assert.equal(describeJwtKey(ed.export({ format: 'pem', type: 'spki' }).toString()).family, 'okp');
  assert.equal(describeJwtKey(JSON.stringify(ec.export({ format: 'jwk' }))).family, 'ec');
  assert.equal(describeJwtKey(JSON.stringify(ed.export({ format: 'jwk' }))).family, 'okp');
  assert.equal(describeJwtKey('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----').family, 'asymmetric');
  assert.equal(describeJwtKey('plain shared secret').family, 'hmac');
  assert.equal(describeJwtKey('{"kty":"oct","k":"c2VjcmV0"}').family, 'hmac');

  for (const key of [ec.export({ format: 'pem', type: 'spki' }).toString(), JSON.stringify(ed.export({ format: 'jwk' }))]) {
    const forged = signedToken('HS512', data => createHmac('sha512', key).update(data).digest());
    await assert.rejects(verifyJwtSignature(forged, key), /rejected \(algorithm confusion\)/);
  }
  // An RS token cannot be checked with an EC key either.
  const rsToken = signedToken('RS256', () => Buffer.alloc(256));
  await assert.rejects(verifyJwtSignature(rsToken, ec.export({ format: 'pem', type: 'spki' }).toString()), /claims RS256 but you supplied an EC public key/);
});

test('JWT verification enforces the expected algorithm (explicit or from the JWK alg)', async () => {
  const hs512 = signedToken('HS512', data => createHmac('sha512', 'secret').update(data).digest());
  assert.equal(await verifyJwtSignature(hs512, 'secret', { expectedAlg: 'HS512' }), true);
  await assert.rejects(verifyJwtSignature(hs512, 'secret', { expectedAlg: 'HS256' }), /claims HS512 but HS256 is expected/);
  await assert.rejects(verifyJwtSignature(hs512, 'secret', 'utf8', { expectedAlg: 'RS256' }), /HS512 but RS256 is expected/);
  const jwk = JSON.stringify({ kty: 'oct', k: Buffer.from('secret').toString('base64url'), alg: 'HS256' });
  await assert.rejects(verifyJwtSignature(hs512, jwk), /claims HS512 but HS256 is expected/);
  const hs256 = signedToken('HS256', data => createHmac('sha256', 'secret').update(data).digest());
  assert.equal(await verifyJwtSignature(hs256, jwk), true);
});

test('HMAC matches Node crypto for Unicode input', async () => {
  const message = 'Fernwork 🔐';
  const key = 'secret-key';
  const actual = bytesToHex(await computeHmac(message, key, 'SHA-512'));
  const expected = createHmac('sha512', key).update(message).digest('hex');
  assert.equal(actual, expected);
});

test('PBKDF2 and HKDF match Node crypto', async () => {
  const pbkdf2 = bytesToHex(await derivePbkdf2('password', 'salt', 1000, 'SHA-256', 256));
  assert.equal(pbkdf2, pbkdf2Sync('password', 'salt', 1000, 32, 'sha256').toString('hex'));

  const hkdf = bytesToHex(await deriveHkdf('key material', 'salt', 'context', 'SHA-256', 256));
  const expected = Buffer.from(hkdfSync('sha256', 'key material', 'salt', 'context', 32)).toString('hex');
  assert.equal(hkdf, expected);
});

test('password generation guarantees every selected character group', () => {
  const groups = ['ABC', 'abc', '012', '!@#'];
  for (let index = 0; index < 100; index++) {
    const password = generatePasswordFromGroups(groups, 16);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[a-z]/);
    assert.match(password, /\d/);
    assert.match(password, /[!@#]/);
  }
  assert.throws(() => generatePasswordFromGroups(groups, 3), /at least 4/);
});

test('passphrases use five independently generated compound words', () => {
  assert.equal(PASSPHRASE_COMBINATIONS, 4096);
  const passphrase = generatePassphrase(5, '-');
  assert.match(passphrase, /^[a-z]+(?:-[a-z]+){4}$/);
  assert.equal(passphrase.split('-').length, 5);
});

test('FWENC1 matches the fixed interoperability vector and detects tampering', async () => {
  const vector = JSON.parse(readFileSync(new URL('../fixtures/crypto/fwenc1-vector.json', import.meta.url), 'utf8'));
  const encrypted = await encryptText(vector.plaintext, vector.password, {
    salt: Buffer.from(vector.salt_hex, 'hex'),
    iv: Buffer.from(vector.iv_hex, 'hex'),
  });
  assert.equal(encrypted, vector.value);
  assert.equal(await decryptText(vector.value, vector.password), vector.plaintext);
  await assert.rejects(() => decryptText(vector.value, 'wrong'), /Authentication failed/);
  const replacement = vector.value.endsWith('A') ? 'B' : 'A';
  await assert.rejects(() => decryptText(vector.value.slice(0, -1) + replacement, vector.password), /Authentication failed/);
});

test('UUID v7 embeds the Unix millisecond timestamp and validates', () => {
  const timestamp = 1767225600123;
  const uuid = generateUuidV7(timestamp);
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(Number.parseInt(uuid.replace(/-/g, '').slice(0, 12), 16), timestamp);
  assert.deepEqual(validateUuid(uuid), { valid: true, version: 7, variant: 'RFC 4122 / RFC 9562' });
  assert.equal(validateUuid('not-a-uuid').valid, false);
});

test('checksum verification takes the algorithm from the pasted checksum (w13 hash verify)', () => {
  const data = Buffer.from('abc');
  const hashes = Object.fromEntries([['MD5', 'md5'], ['SHA-1', 'sha1'], ['SHA-256', 'sha256'], ['SHA-384', 'sha384'], ['SHA-512', 'sha512']]
    .map(([name, node]) => [name, createHash(node).update(data).digest('hex')]));
  const base64 = name => Buffer.from(hashes[name], 'hex').toString('base64');
  const cases = [
    [hashes.MD5, 'MD5', 'hex'],
    [hashes['SHA-1'].toUpperCase(), 'SHA-1', 'hex'],
    [hashes['SHA-256'], 'SHA-256', 'hex'],
    [hashes['SHA-256'].match(/.{8}/g).join(' '), 'SHA-256', 'hex'],
    [hashes['SHA-384'], 'SHA-384', 'hex'],
    [hashes['SHA-512'], 'SHA-512', 'hex'],
    [base64('SHA-256'), 'SHA-256', 'Base64'],
    [base64('SHA-384'), 'SHA-384', 'Base64'],
    [base64('SHA-512').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), 'SHA-512', 'Base64URL'],
    [`${hashes['SHA-256']}  ubuntu.iso`, 'SHA-256', 'hex'],
    [`SHA256 (ubuntu.iso) = ${hashes['SHA-256']}`, 'SHA-256', 'hex'],
    [`sha256:${hashes['SHA-256']}`, 'SHA-256', 'hex'],
    [`sha384-${base64('SHA-384')}`, 'SHA-384', 'Base64'],
  ];
  for (const [value, algorithm, encoding] of cases) {
    const result = compareChecksum(value, hashes);
    assert.equal(result.status, 'match', value);
    assert.deepEqual([result.matched.algorithm, result.matched.encoding], [algorithm, encoding], value);
  }

  const wrong = compareChecksum(hashes['SHA-256'].replace(/.$/, c => (c === '0' ? '1' : '0')), hashes);
  assert.equal(wrong.status, 'mismatch');
  // 64 hex characters also decode as Base64 to 48 bytes: both readings are compared and named.
  assert.deepEqual(wrong.compared.map(r => `${r.algorithm}/${r.encoding}`), ['SHA-256/hex', 'SHA-384/Base64']);
  assert.equal(compareChecksum('abc123', hashes).status, 'unrecognized');
  assert.equal(compareChecksum('not a checksum at all', hashes).status, 'unrecognized');
  assert.equal(compareChecksum(`md5:${hashes['SHA-256']}`, hashes).status, 'unrecognized');
  assert.equal(compareChecksum(hashes['SHA-256'], hashes, 'SHA-256').status, 'match');
  const forced = compareChecksum(hashes['SHA-256'], hashes, 'MD5');
  assert.equal(forced.status, 'wrong-algorithm');
  assert.deepEqual(forced.fits, ['SHA-256', 'SHA-384']);
  assert.deepEqual(parseChecksum(''), []);
});

test('decoding non-UTF-8 bytes says so instead of the TextDecoder message (w13 encode/decode)', () => {
  assert.throws(() => base64ToUtf8('//79'), /not UTF-8 text/);
  assert.throws(() => decodeUtf8(new Uint8Array([0xff])), /not UTF-8 text/);
});

test('the Nil and Max UUIDs are valid special values (w13 uuid)', () => {
  assert.equal(validateUuid('00000000-0000-0000-0000-000000000000').valid, true);
  assert.equal(validateUuid('00000000-0000-0000-0000-000000000000').label, 'Valid Nil UUID (RFC 9562)');
  assert.equal(validateUuid('FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF').label, 'Valid Max UUID (RFC 9562)');
  assert.equal(validateUuid('00000000-0000-0000-0000-000000000001').valid, false);
});
