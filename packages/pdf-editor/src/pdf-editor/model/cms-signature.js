// Checks the CMS container of a PDF signature with the browser's own cryptography (WebCrypto). A wrong "valid" is the worst
// answer a signature check can give: "valid" is said only when the certificate the signature names was found, the signed
// bytes and the signature fit it, and every issuer up to a self-signed one is in the file and really signed the next
// certificate. Anything else says what was not checked. Whether a root is to be trusted is not judged here.
//
// status: 'valid' | 'issuer-missing' | 'certificate-expired' | 'invalid' | 'unchecked'
//   issuer-missing       bytes and signature fit, but an issuer is not in the file (many programs leave the root out)
//   certificate-expired  bytes and signature fit, but a certificate was not valid at the time of signing
//   unchecked            a form or method of signature this check does not know; nothing is said about the file

const latin1 = new TextDecoder('latin1');

class NotChecked extends Error {}
class Broken extends Error {}

// ---------------------------------------------------------------------------------------------------------------- DER

/** One element: { tag (first byte), start, end (whole element), from, to (content) } of `bytes`; BER lengths too. */
function element(bytes, start = 0, limit = bytes.length) {
  if (start + 2 > limit) throw new Broken('The signature container is cut off.');
  const tag = bytes[start];
  if ((tag & 0x1f) === 0x1f) throw new Broken('The signature container has an unknown element.');
  let from = start + 2, length = bytes[start + 1];
  if (length === 0x80) { // indefinite: up to the end mark
    let at = from;
    while (bytes[at] !== 0 || bytes[at + 1] !== 0) at = element(bytes, at, limit).end;
    return { bytes, tag, start, from, to: at, end: at + 2 };
  }
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count > 4 || from + count > limit) throw new Broken('The signature container has a wrong length.');
    length = 0;
    for (let index = 0; index < count; index += 1) length = length * 256 + bytes[from + index];
    from += count;
  }
  if (from + length > limit) throw new Broken('The signature container is cut off.');
  return { bytes, tag, start, from, to: from + length, end: from + length };
}
function children(node) {
  const out = [];
  for (let at = node.from; at < node.to;) { const child = element(node.bytes, at, node.to); out.push(child); at = child.end; }
  return out;
}
const whole = node => node.bytes.subarray(node.start, node.end);
const content = node => node.bytes.subarray(node.from, node.to);
const same = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
/** The bytes of an OCTET STRING, also when it is written in pieces (BER). */
function octets(node) {
  if (!(node.tag & 0x20)) return content(node);
  const parts = children(node).map(octets), out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => { out.set(part, at); return at + part.length; }, 0);
  return out;
}
function oid(node) {
  if (node?.tag !== 0x06) throw new Broken('The signature container is damaged.');
  const parts = [];
  let value = 0;
  for (const byte of content(node)) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) { parts.push(value); value = 0; }
  }
  const first = Math.min(2, Math.floor(parts[0] / 40));
  return [first, parts[0] - first * 40, ...parts.slice(1)].join('.');
}
const integerBytes = node => { const bytes = content(node); let at = 0; while (at < bytes.length - 1 && bytes[at] === 0) at += 1; return bytes.subarray(at); };
function time(node) {
  const text = latin1.decode(content(node));
  const match = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?(Z|[+-]\d{4})?$/u.exec(text);
  if (!match) return null;
  const year = match[1].length === 4 ? Number(match[1]) : Number(match[1]) + (Number(match[1]) < 50 ? 2000 : 1900);
  const zone = match[7] && match[7] !== 'Z' ? (match[7][0] === '-' ? 1 : -1) * (Number(match[7].slice(1, 3)) * 60 + Number(match[7].slice(3))) * 60_000 : 0;
  return new Date(Date.UTC(year, match[2] - 1, match[3], match[4], match[5], match[6] || 0) + zone);
}

// -------------------------------------------------------------------------------------------------------- Certificates

function text(node) {
  const bytes = content(node);
  if (node.tag === 0x0c) return new TextDecoder().decode(bytes);
  if (node.tag === 0x1e) return new TextDecoder('utf-16be').decode(bytes);
  return latin1.decode(bytes);
}
const nameParts = name => children(name).map(set => children(set).map(entry => { const [type, value] = children(entry); return [oid(type), text(value)]; }));
/** A name for comparison: letter case, spaces and the kind of text string aside (RFC 5280, 7.1). */
const comparable = name => nameParts(name).map(set => set.map(([type, value]) => `${type}=${value.trim().replace(/\s+/gu, ' ').toLowerCase()}`).sort().join('+')).join(',');
const sameName = (a, b) => same(whole(a), whole(b)) || comparable(a) === comparable(b);

function readCertificate(node) {
  const [tbs, algorithm, signature] = children(node);
  const fields = children(tbs);
  if (fields[0].tag === 0xa0) fields.shift(); // version
  const [serial, , issuer, validity, subject, key] = fields;
  const [notBefore, notAfter] = children(validity).map(time);
  const extensions = new Map();
  const list = fields.find(field => field.tag === 0xa3);
  if (list) for (const extension of children(children(list)[0])) {
    const parts = children(extension);
    extensions.set(oid(parts[0]), element(octets(parts.at(-1))));
  }
  const keyId = extensions.get('2.5.29.14'), constraints = extensions.get('2.5.29.19');
  const subjectName = nameParts(subject).flat();
  const named = type => subjectName.find(([kind]) => kind === type)?.[1];
  return {
    node, tbs, algorithm, signature: content(signature).subarray(1), serial, issuer, subject, key: whole(key), notBefore, notAfter,
    commonName: named('2.5.4.3') || subjectName.map(([, value]) => value).join(', ') || 'Unknown signer',
    keyId: keyId ? content(keyId) : null,
    // Without the extension (old or self-made certificates) nothing is said about being an issuer.
    mayIssue: constraints ? children(constraints)[0]?.tag === 0x01 && content(children(constraints)[0])[0] !== 0 : null,
  };
}

// ---------------------------------------------------------------------------------------------------------- Signatures

const HASHES = { '1.3.14.3.2.26': 'SHA-1', '2.16.840.1.101.3.4.2.1': 'SHA-256', '2.16.840.1.101.3.4.2.2': 'SHA-384', '2.16.840.1.101.3.4.2.3': 'SHA-512' };
const RSA = { '1.2.840.113549.1.1.5': 'SHA-1', '1.3.14.3.2.29': 'SHA-1', '1.2.840.113549.1.1.11': 'SHA-256', '1.2.840.113549.1.1.12': 'SHA-384', '1.2.840.113549.1.1.13': 'SHA-512' };
const ECDSA = { '1.2.840.10045.4.1': 'SHA-1', '1.2.840.10045.4.3.2': 'SHA-256', '1.2.840.10045.4.3.3': 'SHA-384', '1.2.840.10045.4.3.4': 'SHA-512' };
const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32], '1.3.132.0.34': ['P-384', 48], '1.3.132.0.35': ['P-521', 66] };

const digest = async (hash, bytes) => new Uint8Array(await crypto.subtle.digest(hash, bytes));
function hashOf(algorithm) {
  const name = HASHES[oid(children(algorithm)[0])];
  if (!name) throw new NotChecked('It uses a hash method that is not checked here.');
  return name;
}

/** Whether `signature` over `data` was made with the key of `certificate`. `hash`: the one named beside a plain RSA key. */
async function signedBy(certificate, algorithm, signature, data, hash = '') {
  const [kind, parameters] = children(algorithm), method = oid(kind);
  const keyAlgorithm = children(children(element(certificate.key))[0]), keyKind = oid(keyAlgorithm[0]);
  let importAs, verifyAs, value = signature;
  if (method === '1.2.840.113549.1.1.10') { // RSASSA-PSS
    let pssHash = 'SHA-1', saltLength = 20;
    for (const field of parameters ? children(parameters) : []) {
      if (field.tag === 0xa0) pssHash = hashOf(children(field)[0]);
      if (field.tag === 0xa1 && hashOf(children(children(field)[0])[1]) !== pssHash) throw new NotChecked('It uses an RSA-PSS form that is not checked here.');
      if (field.tag === 0xa2) saltLength = [...content(children(field)[0])].reduce((sum, byte) => sum * 256 + byte, 0);
    }
    importAs = { name: 'RSA-PSS', hash: pssHash };
    verifyAs = { name: 'RSA-PSS', saltLength };
  } else if (method === '1.2.840.113549.1.1.1' || RSA[method]) {
    if (!RSA[method] && !hash) throw new NotChecked('It names no hash method.');
    importAs = { name: 'RSASSA-PKCS1-v1_5', hash: RSA[method] || hash };
    verifyAs = { name: 'RSASSA-PKCS1-v1_5' };
  } else if (ECDSA[method] || method === '1.2.840.10045.2.1') {
    const curve = keyKind === '1.2.840.10045.2.1' && keyAlgorithm[1]?.tag === 0x06 ? CURVES[oid(keyAlgorithm[1])] : null;
    if (!curve) throw new NotChecked('It uses an elliptic curve that is not checked here.');
    const [r, s] = children(element(signature)).map(integerBytes);
    if (r.length > curve[1] || s.length > curve[1]) return false;
    value = new Uint8Array(curve[1] * 2);
    value.set(r, curve[1] - r.length);
    value.set(s, curve[1] * 2 - s.length);
    importAs = { name: 'ECDSA', namedCurve: curve[0] };
    verifyAs = { name: 'ECDSA', hash: ECDSA[method] || hash };
  } else {
    throw new NotChecked('It uses a signature method that is not checked here.');
  }
  if ((importAs.name === 'ECDSA') !== (keyKind === '1.2.840.10045.2.1')) return false;
  let key;
  try {
    key = await crypto.subtle.importKey('spki', certificate.key, importAs, false, ['verify']);
  } catch {
    throw new NotChecked('The key of its certificate cannot be read here.');
  }
  return crypto.subtle.verify(verifyAs, key, value, data);
}

/** The way from `signer` up: every issuer from `certificates`, each step proved by its signature. */
async function certificateChain(signer, certificates) {
  const chain = [signer];
  for (let current = signer; chain.length < 12;) {
    if (sameName(current.issuer, current.subject)) {
      if (!await signedBy(current, current.algorithm, current.signature, whole(current.tbs))) throw new Broken(`The certificate “${current.commonName}” is not the one that was issued.`);
      return { chain, complete: true };
    }
    const issuers = certificates.filter(candidate => !chain.includes(candidate) && sameName(candidate.subject, current.issuer));
    if (!issuers.length) return { chain, complete: false };
    let next = null;
    for (const candidate of issuers) {
      if (candidate.mayIssue !== false && await signedBy(candidate, current.algorithm, current.signature, whole(current.tbs))) { next = candidate; break; }
    }
    if (!next) throw new Broken(`The certificate “${current.commonName}” was not issued by the issuer it names.`);
    chain.push(next);
    current = next;
  }
  return { chain, complete: false };
}

const sentence = date => date.toISOString().slice(0, 10);

/** The container at the start of /Contents, without the zeros that fill up its place. */
export function cmsContainer(contents) {
  if (contents[0] !== 0x30) throw new Error('The CMS signature container is malformed.');
  try {
    return contents.slice(0, element(contents).end);
  } catch {
    throw new Error('The CMS signature container is truncated.');
  }
}

/**
 * Checks `cms` (the bytes of /Contents) over `signed` (the bytes of /ByteRange). `moreCertificates`: DER certificates the
 * PDF keeps elsewhere (/DSS); `time`: when it was signed by the signature's own entry (/M), if the container does not say.
 * @returns {Promise<{ status: string, message: string, commonName: string, signingTime: Date|null, issuers: string[] }>}
 */
export async function verifyCmsSignature(cms, signed, { moreCertificates = [], time: statedTime = null } = {}) {
  const result = { status: 'invalid', message: '', commonName: 'Unknown signer', signingTime: null, issuers: [] };
  try {
    const [type, wrapped] = children(element(cms));
    if (oid(type) !== '1.2.840.113549.1.7.2') throw new NotChecked('It is not a CMS signature.');
    const fields = children(children(wrapped)[0]);
    const [, , encapsulated] = fields;
    const certificates = [];
    for (const node of fields.filter(field => field.tag === 0xa0).flatMap(children)) {
      if (node.tag === 0x30) certificates.push(readCertificate(node));
    }
    const carried = certificates.length;
    for (const bytes of moreCertificates) {
      try { certificates.push(readCertificate(element(bytes))); } catch { /* not a certificate */ }
    }
    const signers = children(fields.at(-1));
    if (fields.at(-1).tag !== 0x31 || !signers.length) throw new Broken('The signature has no signer.');
    if (signers.length > 1) throw new NotChecked('It has several signers in one signature.');
    const parts = children(signers[0]);
    const [, signerId, digestAlgorithm] = parts;

    const attributes = parts[3].tag === 0xa0 ? parts[3] : null;
    const [signatureAlgorithm, signature] = parts.slice(attributes ? 4 : 3);
    const hash = hashOf(digestAlgorithm);
    const [contentType, eContent] = children(encapsulated);
    const inside = eContent ? octets(children(eContent)[0]) : null;
    const kind = oid(contentType);
    // What the container signs, and that it is about this file's bytes.
    let covered = signed;
    if (kind === '1.2.840.113549.1.9.16.1.4') { // a time stamp: its own text names the hash of the file's bytes
      if (!inside) throw new Broken('The time stamp is empty.');
      const info = children(element(inside)), [imprintAlgorithm, imprint] = children(info[2]);
      if (!same(content(imprint), await digest(hashOf(imprintAlgorithm), signed))) throw new Broken('The file was changed after it was time-stamped.');
      result.signingTime = time(info[4]);
      covered = inside;
    } else if (kind !== '1.2.840.113549.1.7.1') {
      throw new NotChecked('It signs something other than the file.');
    } else if (inside?.length) { // adbe.pkcs7.sha1: the container holds the SHA-1 hash of the file's bytes
      if (!same(inside, await digest('SHA-1', signed))) throw new Broken('The file was changed after it was signed.');
      covered = inside;
    }
    let toVerify = covered;
    if (attributes) {
      const values = new Map(children(attributes).map(attribute => { const [name, set] = children(attribute); return [oid(name), children(set)]; }));
      const messageDigest = values.get('1.2.840.113549.1.9.4')?.[0], signedType = values.get('1.2.840.113549.1.9.3')?.[0];
      if (!messageDigest || !signedType || oid(signedType) !== kind) throw new Broken('The signature does not say what it signs.');
      if (!same(octets(messageDigest), await digest(hash, covered))) throw new Broken('The file was changed after it was signed.');
      const stated = values.get('1.2.840.113549.1.9.5')?.[0];
      if (stated && !result.signingTime) result.signingTime = time(stated);
      toVerify = Uint8Array.from(whole(attributes));
      toVerify[0] = 0x31; // signed as a SET
    }
    // The certificate the signature names, not any that happens to fit.
    let signer = null;
    if (signerId.tag === 0x30) {
      const [issuer, serial] = children(signerId);
      signer = certificates.find(item => same(content(item.serial), content(serial)) && sameName(item.issuer, issuer));
    } else if (signerId.tag === 0x80) {
      signer = certificates.find(item => item.keyId && same(item.keyId, content(signerId)));
    }
    if (!signer) {
      // Made with a certificate that is here but named wrongly: other programs do not find it either. Else it is just not here.
      for (const item of certificates.slice(0, carried)) {
        if (await signedBy(item, signatureAlgorithm, octets(signature), toVerify, hash).catch(() => false)) {
          result.commonName = item.commonName;
          throw new Broken('The signature names another certificate than the one it was made with.');
        }
      }
      throw new NotChecked('The certificate it names is not in the file.');
    }
    result.commonName = signer.commonName;
    if (!await signedBy(signer, signatureAlgorithm, octets(signature), toVerify, hash)) throw new Broken('The signature does not fit the certificate it names.');

    const { chain, complete } = await certificateChain(signer, certificates);
    result.issuers = chain.slice(1).map(item => item.commonName);
    result.signingTime ||= statedTime;
    const at = result.signingTime || new Date();
    const outside = chain.find(item => (item.notBefore && at < item.notBefore) || (item.notAfter && at > item.notAfter));
    if (outside) {
      return { ...result, status: 'certificate-expired', message: `Unchanged since it was signed, but the certificate of “${outside.commonName}” was not valid at that time ` +
        `(${sentence(outside.notBefore)} to ${sentence(outside.notAfter)}).` };
    }
    if (!complete) {
      return { ...result, status: 'issuer-missing', message: 'Unchanged since it was signed. The issuer of the certificate is not in the file, so who issued it was not checked.' };
    }
    return { ...result, status: 'valid', message: chain.length > 1
      ? 'Unchanged since it was signed; the certificate and its issuers were checked.'
      : 'Unchanged since it was signed. The signer made the certificate; nobody else confirms the name.' };
  } catch (error) {
    if (error instanceof NotChecked) return { ...result, status: 'unchecked', message: `This signature was not checked. ${error.message}` };
    return { ...result, status: 'invalid', message: error instanceof Broken ? error.message : 'The signature container is damaged.' };
  }
}

/** What the editor says about a checked signature, in a few words. */
export const SIGNATURE_VERDICTS = Object.freeze({
  valid: 'Valid',
  'issuer-missing': 'Unchanged, issuer not checked',
  'certificate-expired': 'Unchanged, certificate was not valid',
  invalid: 'Invalid',
  unchecked: 'Not checked',
});
