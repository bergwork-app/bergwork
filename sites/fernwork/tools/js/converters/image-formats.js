export const IMAGE_OUTPUT_FORMATS = [
  { mime: 'image/jpeg', ext: 'jpg', label: 'JPG', encoder: 'canvas' },
  { mime: 'image/png', ext: 'png', label: 'PNG', encoder: 'canvas' },
  { mime: 'image/webp', ext: 'webp', label: 'WebP', encoder: 'canvas' },
  { mime: 'image/avif', ext: 'avif', label: 'AVIF', encoder: 'avif' },
  { mime: 'image/gif', ext: 'gif', label: 'GIF', encoder: 'gif' },
  { mime: 'image/bmp', ext: 'bmp', label: 'BMP', encoder: 'bmp' },
  { mime: 'image/tiff', ext: 'tiff', label: 'TIFF', encoder: 'tiff' },
  { mime: 'image/jxl', ext: 'jxl', label: 'JPEG XL', encoder: 'jxl' },
  { mime: 'image/x-icon', ext: 'ico', label: 'ICO', encoder: 'ico' },
];

const FORMAT_BY_MIME = new Map(IMAGE_OUTPUT_FORMATS.map((format) => [format.mime, format]));

export function normalizeImageOutput(format) {
  const key = String(format || '').toLowerCase();
  if (key === 'jpg' || key === 'jpeg') return 'image/jpeg';
  if (key === 'avif') return 'image/avif';
  if (key === 'gif') return 'image/gif';
  if (key === 'bmp') return 'image/bmp';
  if (key === 'tif' || key === 'tiff') return 'image/tiff';
  if (key === 'jxl') return 'image/jxl';
  if (key === 'ico') return 'image/x-icon';
  const mime = key.startsWith('image/') ? key : `image/${key}`;
  return FORMAT_BY_MIME.has(mime) ? mime : '';
}

export function imageOutputExtension(mime) {
  return FORMAT_BY_MIME.get(mime)?.ext || 'bin';
}

export function imageOutputOptions(selected = '') {
  return IMAGE_OUTPUT_FORMATS.map((format) => (
    `<option value="${format.mime}"${format.mime === selected ? ' selected' : ''}>${format.label}</option>`
  )).join('');
}

export function detectImageBytes(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, i) => b[i] === value)) return 'image/png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length >= 2 && ascii(b, 0, 2) === 'BM') return 'image/bmp';
  if (b.length >= 12 && ascii(b, 4, 4) === 'ftyp' && ['avif', 'avis'].includes(ascii(b, 8, 4))) return 'image/avif';
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a))) return 'image/tiff';
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0x0a) return 'image/jxl';
  if (b.length >= 12 && [0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a].every((value, i) => b[i] === value)) return 'image/jxl';
  return '';
}

export async function assertImageBlobFormat(blob, expectedMime) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const actualMime = detectImageBytes(bytes);
  if (actualMime !== expectedMime) {
    const actual = actualMime ? actualMime.replace('image/', '').toUpperCase() : 'unknown data';
    const expected = expectedMime.replace('image/', '').toUpperCase();
    throw new Error(`Encoder returned ${actual}, expected ${expected}`);
  }
  return actualMime;
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
