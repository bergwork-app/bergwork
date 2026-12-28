const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value, { url = false } = {}) {
  const compact = value.replace(/\s+/g, '');
  if (!compact) return new Uint8Array();
  const pattern = url ? /^[A-Za-z0-9_-]*={0,2}$/ : /^[A-Za-z0-9+/]*={0,2}$/;
  if (!pattern.test(compact) || compact.length % 4 === 1) {
    throw new Error(`Invalid Base64${url ? 'URL' : ''} input`);
  }
  const normalized = (url ? compact.replace(/-/g, '+').replace(/_/g, '/') : compact).replace(/=+$/, '');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

export function utf8ToBase64(value) {
  return bytesToBase64(textEncoder.encode(value));
}

export function base64ToUtf8(value) {
  return decodeUtf8(base64ToBytes(value));
}

export function bytesToBase64url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64urlToBytes(value) {
  return base64ToBytes(value, { url: true });
}

export function decodeHex(value) {
  const compact = value.replace(/\s+/g, '');
  if (!compact) return new Uint8Array();
  if (compact.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(compact)) {
    throw new Error('Hex input must contain complete byte pairs (00–ff)');
  }
  return Uint8Array.from(compact.match(/.{2}/g), byte => Number.parseInt(byte, 16));
}

export function decodeBinary(value) {
  if (!value.trim()) return new Uint8Array();
  const groups = value.trim().split(/\s+/);
  if (groups.some(group => !/^[01]{8}$/.test(group))) {
    throw new Error('Binary input must contain 8-bit groups separated by spaces');
  }
  return Uint8Array.from(groups, group => Number.parseInt(group, 2));
}

export function decodeUtf8(bytes) {
  try {
    return textDecoder.decode(bytes);
  } catch {
    // The browser's own message ("Failed to execute 'decode' on 'TextDecoder' …") means nothing to most people.
    throw new Error('The decoded bytes are not UTF-8 text (binary data or another text encoding)');
  }
}

export function decodeJwt(token) {
  const parts = token.trim().split('.');
  if (parts.length !== 3) throw new Error('Invalid JWT format (expected 3 parts)');
  let header;
  let payload;
  try {
    header = JSON.parse(decodeUtf8(base64urlToBytes(parts[0])));
    payload = JSON.parse(decodeUtf8(base64urlToBytes(parts[1])));
  } catch (error) {
    throw new Error(`Invalid JWT JSON: ${error.message}`);
  }
  if (!header || typeof header !== 'object' || Array.isArray(header) ||
      !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('JWT header and payload must be JSON objects');
  }
  return { header, payload, signature: parts[2], signingInput: `${parts[0]}.${parts[1]}` };
}

function parsePublicKey(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      return { format: 'jwk', data: JSON.parse(trimmed) };
    } catch (error) {
      throw new Error(`Invalid JWK: ${error.message}`);
    }
  }
  const match = trimmed.match(/^-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----$/);
  if (!match) throw new Error('Expected a public JWK or PEM SubjectPublicKeyInfo key');
  return { format: 'spki', data: base64ToBytes(match[1]) };
}

function jwtHash(alg) {
  const bits = alg.slice(-3);
  if (!['256', '384', '512'].includes(bits)) throw new Error(`Unsupported JWT algorithm: ${alg}`);
  return `SHA-${bits}`;
}

/** JWS algorithms this verifier supports, grouped by the key family that may verify them. */
export const JWT_ALGORITHMS = Object.freeze([
  'HS256', 'HS384', 'HS512',
  'RS256', 'RS384', 'RS512',
  'PS256', 'PS384', 'PS512',
  'ES256', 'ES384', 'ES512',
]);

const KEY_FAMILY_LABELS = {
  hmac: 'an HMAC shared secret',
  rsa: 'an RSA public key',
  ec: 'an EC public key',
  okp: 'an OKP (Ed25519/X25519) public key',
  asymmetric: 'a PEM public key',
};

// The key family an algorithm needs: HS* -> hmac, RS* and PS* -> rsa, ES* -> ec, EdDSA -> okp.
export function jwtAlgorithmFamily(alg) {
  const value = String(alg || '');
  if (/^HS(256|384|512)$/.test(value)) return 'hmac';
  if (/^(RS|PS)(256|384|512)$/.test(value)) return 'rsa';
  if (/^ES(256|384|512)$/.test(value)) return 'ec';
  if (value === 'EdDSA' || value === 'Ed25519') return 'okp';
  return null;
}

function bytesInclude(haystack, needle) {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

// DER-encoded algorithm OIDs found in SubjectPublicKeyInfo / certificates / PKCS#8.
const OID_RSA = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
const OID_RSA_PSS = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0a];
const OID_EC = [0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01];
const OID_ED25519 = [0x06, 0x03, 0x2b, 0x65, 0x70];
const OID_ED448 = [0x06, 0x03, 0x2b, 0x65, 0x71];

function pemFamily(text) {
  const label = (text.match(/-----BEGIN ([A-Z0-9 ]+)-----/) || [])[1] || '';
  if (/^RSA /.test(label)) return 'rsa';
  if (/^EC /.test(label)) return 'ec';
  const body = text.replace(/-----(BEGIN|END) [A-Z0-9 ]+-----/g, '').replace(/[^A-Za-z0-9+/=]/g, '');
  let der = new Uint8Array();
  try { der = base64ToBytes(body); } catch { /* unreadable PEM body: still not an HMAC secret */ }
  const head = der.subarray(0, 512);
  if (bytesInclude(head, OID_RSA) || bytesInclude(head, OID_RSA_PSS)) return 'rsa';
  if (bytesInclude(head, OID_EC)) return 'ec';
  if (bytesInclude(head, OID_ED25519) || bytesInclude(head, OID_ED448)) return 'okp';
  return 'asymmetric';
}

/**
 * Classify a pasted verification key without trusting the token. A PEM block, an SSH public key,
 * or an RSA/EC/OKP JWK (or JWKS) is an asymmetric key and can never be an HMAC secret.
 * Returns { family: 'hmac'|'rsa'|'ec'|'okp'|'asymmetric', alg: string|null, label }.
 */
export function describeJwtKey(keyValue) {
  const trimmed = String(keyValue ?? '').trim();
  let family = 'hmac';
  let alg = null;
  if (trimmed.startsWith('{')) {
    let jwk;
    try {
      jwk = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`Invalid JWK: ${error.message}`);
    }
    if (Array.isArray(jwk?.keys)) {
      const kinds = new Set(jwk.keys.map(key => String(key?.kty || '').toUpperCase()));
      const only = kinds.size === 1 ? [...kinds][0] : '';
      family = only === 'OCT' ? 'hmac' : only === 'RSA' ? 'rsa' : only === 'EC' ? 'ec' : only === 'OKP' ? 'okp' : 'asymmetric';
    } else {
      const kty = String(jwk?.kty || '').toUpperCase();
      if (!kty) throw new Error('JWK has no "kty" member');
      family = kty === 'OCT' ? 'hmac' : kty === 'RSA' ? 'rsa' : kty === 'EC' ? 'ec' : kty === 'OKP' ? 'okp' : 'asymmetric';
      if (typeof jwk.alg === 'string' && jwk.alg) alg = jwk.alg;
    }
  } else if (/-----BEGIN [A-Z0-9 ]+-----/.test(trimmed)) {
    family = pemFamily(trimmed);
  } else if (/^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-)\S*\s+AAAA/.test(trimmed)) {
    family = trimmed.startsWith('ssh-rsa') ? 'rsa' : trimmed.startsWith('ecdsa') ? 'ec' : 'asymmetric';
  }
  return { family, alg, label: KEY_FAMILY_LABELS[family] };
}

/**
 * Decide which algorithm a key may verify, independent of the token header. Throws a clear
 * rejection when the token's header names an algorithm the key (or the caller) does not allow.
 */
export function checkJwtAlgorithm(headerAlg, keyValue, expectedAlg = '') {
  const alg = String(headerAlg || '');
  const key = describeJwtKey(keyValue);
  const tokenFamily = jwtAlgorithmFamily(alg);
  const expected = String(expectedAlg || '').trim() || key.alg || '';
  if (expected && !JWT_ALGORITHMS.includes(expected) && !jwtAlgorithmFamily(expected)) {
    throw new Error(`Unsupported expected algorithm: ${expected}`);
  }
  if (expected && expected !== alg) {
    throw new Error(`Token claims ${alg || '(no alg)'} but ${expected} is expected → rejected`);
  }
  if (!tokenFamily) throw new Error(`Unsupported JWT algorithm: ${alg || '(missing)'}`);
  const keyFamily = key.family;
  const compatible = keyFamily === tokenFamily || (keyFamily === 'asymmetric' && tokenFamily !== 'hmac');
  if (!compatible) {
    const confusion = tokenFamily === 'hmac' ? ' (algorithm confusion)' : '';
    throw new Error(`Token claims ${alg} but you supplied ${key.label} → rejected${confusion}`);
  }
  return { alg, family: tokenFamily, key };
}

export async function verifyJwtSignature(token, keyValue, secretEncodingOrOptions = 'utf8', maybeOptions = {}) {
  const options = typeof secretEncodingOrOptions === 'object' && secretEncodingOrOptions
    ? secretEncodingOrOptions
    : { ...maybeOptions, secretEncoding: secretEncodingOrOptions };
  const secretEncoding = options.secretEncoding || 'utf8';
  const decoded = decodeJwt(token);
  const alg = String(decoded.header.alg || '');
  if (!decoded.signature) throw new Error('JWT has no signature');
  // The algorithm family comes from the key (and the caller's expectation), never from the
  // untrusted header alone: a public key must never be used as an HMAC secret.
  checkJwtAlgorithm(alg, keyValue, options.expectedAlg);
  const signature = base64urlToBytes(decoded.signature);
  const data = textEncoder.encode(decoded.signingInput);
  const hash = jwtHash(alg);

  if (/^HS(256|384|512)$/.test(alg)) {
    let key;
    const trimmed = keyValue.trim();
    if (trimmed.startsWith('{')) {
      key = await crypto.subtle.importKey('jwk', JSON.parse(trimmed), { name: 'HMAC', hash }, false, ['verify']);
    } else {
      const raw = secretEncoding === 'base64url' ? base64urlToBytes(trimmed)
        : secretEncoding === 'base64' ? base64ToBytes(trimmed)
          : textEncoder.encode(keyValue);
      key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash }, false, ['verify']);
    }
    return crypto.subtle.verify('HMAC', key, signature, data);
  }

  const parsedKey = parsePublicKey(keyValue);
  const importKey = algorithm => crypto.subtle.importKey(
    parsedKey.format,
    parsedKey.data,
    algorithm,
    false,
    ['verify'],
  );

  if (/^RS(256|384|512)$/.test(alg)) {
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash };
    const key = await importKey(algorithm);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data);
  }
  if (/^PS(256|384|512)$/.test(alg)) {
    const algorithm = { name: 'RSA-PSS', hash };
    const key = await importKey(algorithm);
    return crypto.subtle.verify({ name: 'RSA-PSS', saltLength: Number(alg.slice(-3)) / 8 }, key, signature, data);
  }
  if (/^ES(256|384|512)$/.test(alg)) {
    const namedCurve = alg === 'ES256' ? 'P-256' : alg === 'ES384' ? 'P-384' : 'P-521';
    const key = await importKey({ name: 'ECDSA', namedCurve });
    return crypto.subtle.verify({ name: 'ECDSA', hash }, key, signature, data);
  }
  throw new Error(`Unsupported JWT algorithm: ${alg || '(missing)'}`);
}

export async function webCryptoHash(algorithm, data) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest(algorithm, data)));
}

export const CHECKSUM_DIGEST_BYTES = Object.freeze({ MD5: 16, 'SHA-1': 20, 'SHA-256': 32, 'SHA-384': 48, 'SHA-512': 64 });

function checksumAlgorithmName(label) {
  const compact = label.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return Object.keys(CHECKSUM_DIGEST_BYTES).find(name => name.replace('-', '') === compact) || null;
}

/**
 * Reads a pasted checksum: bare hex (spaces allowed) or Base64/Base64URL, and the usual wrappers around it —
 * `sha256sum` lines (`<hex>  file`), BSD lines (`SHA256 (file) = <hex>`), `sha256:<hex>` and SRI `sha256-<base64>`.
 * Returns every reading whose length fits a digest: { algorithm, encoding, hex }. A 64-character hex string is also
 * valid Base64 for a SHA-384 digest, so it yields two readings; the caller compares all of them.
 */
export function parseChecksum(value) {
  let text = String(value ?? '').trim();
  let hinted = null;
  const bsd = text.match(/^([A-Za-z0-9-]+)\s*\(.*\)\s*=\s*(\S+)$/);
  const prefixed = text.match(/^([A-Za-z]+-?\d+)[:-](\S+)$/);
  if (bsd && checksumAlgorithmName(bsd[1])) [hinted, text] = [checksumAlgorithmName(bsd[1]), bsd[2]];
  else if (prefixed && checksumAlgorithmName(prefixed[1])) [hinted, text] = [checksumAlgorithmName(prefixed[1]), prefixed[2]];
  else if (/\s/.test(text) && !/^[0-9a-f\s]+$/i.test(text)) text = text.split(/\s+/)[0].replace(/^\\/, '');
  const compact = text.replace(/\s+/g, '');
  if (!compact) return [];
  const readings = [];
  const add = (encoding, bytes) => {
    for (const [algorithm, size] of Object.entries(CHECKSUM_DIGEST_BYTES)) {
      if (bytes.length === size && (!hinted || hinted === algorithm)) readings.push({ algorithm, encoding, hex: bytesToHex(bytes) });
    }
  };
  if (/^[0-9a-f]+$/i.test(compact) && compact.length % 2 === 0) add('hex', decodeHex(compact));
  for (const url of [false, true]) {
    if (url && !/[-_]/.test(compact)) continue;
    try { add(url ? 'Base64URL' : 'Base64', base64ToBytes(compact, { url })); } catch { /* not this encoding */ }
  }
  return readings;
}

/**
 * Compares a pasted checksum with computed hex digests ({ 'SHA-256': '…', … }). `algorithm` 'auto' takes the
 * algorithm from the checksum's length; a named algorithm only compares that one.
 * Result: { status: 'match' | 'mismatch' | 'unrecognized' | 'wrong-algorithm', matched?, compared, fits }.
 */
export function compareChecksum(value, hashes, algorithm = 'auto') {
  const readings = parseChecksum(value).filter(reading => hashes[reading.algorithm]);
  const fits = [...new Set(readings.map(reading => reading.algorithm))];
  const compared = algorithm === 'auto' ? readings : readings.filter(reading => reading.algorithm === algorithm);
  if (!readings.length) return { status: 'unrecognized', compared: [], fits };
  if (!compared.length) return { status: 'wrong-algorithm', compared: [], fits };
  const matched = compared.find(reading => reading.hex === String(hashes[reading.algorithm]).toLowerCase());
  return matched ? { status: 'match', matched, compared, fits } : { status: 'mismatch', compared, fits };
}

export async function computeHmac(message, key, hash = 'SHA-256') {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(key),
    { name: 'HMAC', hash },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, textEncoder.encode(message)));
}

export async function derivePbkdf2(password, salt, iterations = 600000, hash = 'SHA-256', length = 256) {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) {
    throw new Error('PBKDF2 iterations must be between 1 and 10,000,000');
  }
  if (!Number.isInteger(length) || length < 8 || length > 4096 || length % 8 !== 0) {
    throw new Error('Output length must be a multiple of 8 between 8 and 4096 bits');
  }
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash, salt: textEncoder.encode(salt), iterations },
    key,
    length,
  );
  return new Uint8Array(bits);
}

export async function deriveHkdf(keyMaterial, salt, info, hash = 'SHA-256', length = 256) {
  if (!Number.isInteger(length) || length < 8 || length > 4096 || length % 8 !== 0) {
    throw new Error('Output length must be a multiple of 8 between 8 and 4096 bits');
  }
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(keyMaterial), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash, salt: textEncoder.encode(salt), info: textEncoder.encode(info) },
    key,
    length,
  );
  return new Uint8Array(bits);
}

export const FWENC1_ITERATIONS = 600000;

async function deriveEncryptionKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptText(plaintext, password, options = {}) {
  if (!password) throw new Error('Password is required');
  const iterations = options.iterations ?? FWENC1_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < FWENC1_ITERATIONS || iterations > 10_000_000) {
    throw new Error(`PBKDF2 iterations must be between ${FWENC1_ITERATIONS} and 10,000,000`);
  }
  const salt = options.salt ? new Uint8Array(options.salt) : crypto.getRandomValues(new Uint8Array(16));
  const iv = options.iv ? new Uint8Array(options.iv) : crypto.getRandomValues(new Uint8Array(12));
  if (salt.length !== 16) throw new Error('FWENC1 salt must be 16 bytes');
  if (iv.length !== 12) throw new Error('FWENC1 nonce must be 12 bytes');

  const header = {
    v: 1,
    kdf: 'PBKDF2',
    hash: 'SHA-256',
    iter: iterations,
    salt: bytesToBase64url(salt),
    cipher: 'AES-256-GCM',
    iv: bytesToBase64url(iv),
  };
  const headerPart = bytesToBase64url(textEncoder.encode(JSON.stringify(header)));
  const authenticatedHeader = textEncoder.encode(`FWENC1.${headerPart}`);
  const key = await deriveEncryptionKey(password, salt, iterations);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: authenticatedHeader, tagLength: 128 },
    key,
    textEncoder.encode(plaintext),
  );
  return `FWENC1.${headerPart}.${bytesToBase64url(new Uint8Array(ciphertext))}`;
}

export function parseEncryptedText(value) {
  const parts = value.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'FWENC1') throw new Error('Expected an FWENC1 encrypted text value');
  let header;
  try {
    header = JSON.parse(decodeUtf8(base64urlToBytes(parts[1])));
  } catch (error) {
    throw new Error(`Invalid FWENC1 header: ${error.message}`);
  }
  if (header?.v !== 1 || header.kdf !== 'PBKDF2' || header.hash !== 'SHA-256' ||
      header.cipher !== 'AES-256-GCM' || !Number.isInteger(header.iter) ||
      header.iter < FWENC1_ITERATIONS || header.iter > 10_000_000) {
    throw new Error('Unsupported or unsafe FWENC1 parameters');
  }
  const salt = base64urlToBytes(header.salt);
  const iv = base64urlToBytes(header.iv);
  const ciphertext = base64urlToBytes(parts[2]);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
    throw new Error('Invalid FWENC1 salt, nonce, or ciphertext length');
  }
  return { header, headerPart: parts[1], salt, iv, ciphertext };
}

export async function decryptText(value, password) {
  if (!password) throw new Error('Password is required');
  const parsed = parseEncryptedText(value);
  const key = await deriveEncryptionKey(password, parsed.salt, parsed.header.iter);
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: parsed.iv,
        additionalData: textEncoder.encode(`FWENC1.${parsed.headerPart}`),
        tagLength: 128,
      },
      key,
      parsed.ciphertext,
    );
    return decodeUtf8(new Uint8Array(plaintext));
  } catch {
    throw new Error('Authentication failed: wrong password or modified ciphertext');
  }
}

export function secureRandomInt(upperBound, randomSource = crypto) {
  if (!Number.isSafeInteger(upperBound) || upperBound < 1 || upperBound > 0x100000000) {
    throw new Error('Random range is invalid');
  }
  const limit = Math.floor(0x100000000 / upperBound) * upperBound;
  const value = new Uint32Array(1);
  do {
    randomSource.getRandomValues(value);
  } while (value[0] >= limit);
  return value[0] % upperBound;
}

function secureShuffle(values, randomSource = crypto) {
  for (let index = values.length - 1; index > 0; index--) {
    const swapIndex = secureRandomInt(index + 1, randomSource);
    [values[index], values[swapIndex]] = [values[swapIndex], values[index]];
  }
  return values;
}

export function generatePasswordFromGroups(groups, length, randomSource = crypto) {
  const activeGroups = groups.filter(Boolean);
  if (!activeGroups.length) throw new Error('Select at least one character set');
  if (!Number.isInteger(length) || length < activeGroups.length) {
    throw new Error(`Length must be at least ${activeGroups.length} to include every selected character set`);
  }
  const allCharacters = activeGroups.join('');
  const password = activeGroups.map(group => group[secureRandomInt(group.length, randomSource)]);
  while (password.length < length) {
    password.push(allCharacters[secureRandomInt(allCharacters.length, randomSource)]);
  }
  return secureShuffle(password, randomSource).join('');
}

const PASSPHRASE_LEFT = 'amber ancient apple arctic autumn azure bamboo basic blue bold brisk bright calm cedar cherry citrus clever cloud coral cosmic crisp dawn delta eager early echo ember fancy fern floral forest fresh frost gentle giant golden grand green happy hazel hidden honey ivory jade jolly keen lemon light lucky maple mellow misty modern mossy noble ocean olive orange orbit pearl pine pixel quiet rapid'.split(' ');
const PASSPHRASE_RIGHT = 'anchor badger beacon berry bird bridge brook cabin cactus canyon castle comet coral crane creek crown dawn dream eagle field finch flame forest fox garden glade grove harbor hawk hill island kite lake lantern leaf meadow moon mountain otter owl panda path pebble planet pond rabbit reef ridge robin rock sail shadow shore spark star stone storm summit tiger trail tree valley wave yard'.split(' ');

export const PASSPHRASE_COMBINATIONS = PASSPHRASE_LEFT.length * PASSPHRASE_RIGHT.length;

export function generatePassphrase(wordCount = 5, separator = '-', randomSource = crypto) {
  if (!Number.isInteger(wordCount) || wordCount < 3 || wordCount > 12) {
    throw new Error('Passphrases must contain between 3 and 12 words');
  }
  if ([...separator].length > 3) throw new Error('Separator must be at most 3 characters');
  const words = [];
  for (let index = 0; index < wordCount; index++) {
    const left = PASSPHRASE_LEFT[secureRandomInt(PASSPHRASE_LEFT.length, randomSource)];
    const right = PASSPHRASE_RIGHT[secureRandomInt(PASSPHRASE_RIGHT.length, randomSource)];
    words.push(left + right);
  }
  return words.join(separator);
}

function formatUuid(bytes) {
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function generateUuidV7(timestamp = Date.now(), randomSource = crypto) {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffffffff) {
    throw new Error('UUID v7 timestamp is out of range');
  }
  const bytes = randomSource.getRandomValues(new Uint8Array(16));
  let value = BigInt(timestamp);
  for (let index = 5; index >= 0; index--) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

export function validateUuid(value) {
  const normalized = value.trim().toLowerCase();
  const match = normalized.match(/^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/);
  if (!match) return { valid: false, reason: 'Expected the canonical 8-4-4-4-12 hexadecimal form' };
  // RFC 9562 § 5.9/5.10: the all-zero Nil UUID and the all-one Max UUID are valid special values.
  if (/^[0-]+$/.test(normalized)) return { valid: true, version: 0, variant: 'Nil', label: 'Valid Nil UUID (RFC 9562)' };
  if (/^[f-]+$/.test(normalized)) return { valid: true, version: 15, variant: 'Max', label: 'Valid Max UUID (RFC 9562)' };
  const version = Number.parseInt(match[3][0], 16);
  const variantNibble = Number.parseInt(match[4][0], 16);
  if ((variantNibble & 0x8) !== 0x8 || (variantNibble & 0x4) !== 0) {
    return { valid: false, reason: 'Variant is not RFC 4122 / RFC 9562' };
  }
  if (![1, 3, 4, 5, 7].includes(version)) {
    return { valid: false, reason: `Unsupported UUID version ${version}` };
  }
  return { valid: true, version, variant: 'RFC 4122 / RFC 9562' };
}
