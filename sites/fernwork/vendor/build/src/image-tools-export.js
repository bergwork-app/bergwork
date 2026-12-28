export function isLossyMime(mime) {
  return mime === 'image/jpeg' || mime === 'image/webp' || mime === 'image/avif';
}

export function savingsPercent(before, after) {
  if (!before || !Number.isFinite(after)) return 0;
  return Math.round((1 - after / before) * 100);
}

export function canPreserveOriginal(doc, mime) {
  const original = doc?.versions?.[0];
  return Boolean(
    original?.blob &&
    doc.versions.length === 1 &&
    (!doc.elements || doc.elements.length === 0) &&
    (doc.imageOpacity ?? 100) === 100 &&
    original.blob.type === mime
  );
}

// Shared with the image converter.
export { encodeForTarget } from '../../../tools/js/image-resize-core.js';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
// Text, EXIF and time chunks carry metadata only; colour chunks (iCCP, sRGB, gAMA, cHRM) stay so pixels look the same.
const PNG_METADATA_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

/**
 * The PNG's own bytes without its metadata chunks, or null when the data is not a well-formed PNG. Lets an
 * unchanged PNG be saved without metadata and without a re-encode (browser PNG encoders often make it larger).
 */
export function stripPngMetadata(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 8 || PNG_SIGNATURE.some((value, index) => data[index] !== value)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const keep = [data.subarray(0, 8)];
  let offset = 8;
  let sawEnd = false;
  while (offset + 12 <= data.length) {
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > data.length) return null;
    const type = String.fromCharCode(data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7]);
    if (!PNG_METADATA_CHUNKS.has(type)) keep.push(data.subarray(offset, end));
    offset = end;
    if (type === 'IEND') { sawEnd = true; break; }
  }
  if (!sawEnd) return null;
  const out = new Uint8Array(keep.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of keep) { out.set(part, at); at += part.length; }
  return out;
}

/**
 * The JPEG's own bytes without its EXIF/XMP (APP1), IPTC (APP13) and comment segments, or null when the data is not a
 * well-formed JPEG or its EXIF turns the picture (dropping the orientation would show it turned; such files are
 * re-encoded upright instead). JFIF, ICC (APP2) and Adobe (APP14) segments stay, so colours look the same.
 */
export function stripJpegMetadata(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  const keep = [data.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1];
    if (marker === 0xda) { keep.push(data.subarray(offset)); break; } // start of scan: the rest is image data
    const size = (data[offset + 2] << 8) | data[offset + 3];
    const end = offset + 2 + size;
    if (size < 2 || end > data.length) return null;
    const segment = data.subarray(offset, end);
    if (marker === 0xe1 && exifOrientation(segment) > 1) return null;
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) keep.push(segment);
    offset = end;
  }
  if (keep.length < 2) return null;
  const out = new Uint8Array(keep.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of keep) { out.set(part, at); at += part.length; }
  return out;
}

function exifOrientation(segment) {
  if (segment.length < 22 || String.fromCharCode(...segment.subarray(4, 10)) !== 'Exif\0\0') return 0;
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
  const tiff = 10;
  const order = view.getUint16(tiff, false);
  if (order !== 0x4949 && order !== 0x4d4d) return 0;
  const little = order === 0x4949;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > segment.length) return 0;
  const count = view.getUint16(ifd, little);
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > segment.length) return 0;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
  }
  return 0;
}
