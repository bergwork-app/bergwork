let avifModulePromise = null;

const AVIF_DEFAULTS = {
  quality: 50,
  qualityAlpha: -1,
  denoiseLevel: 0,
  tileColsLog2: 0,
  tileRowsLog2: 0,
  speed: 6,
  subsample: 1,
  chromaDeltaQ: false,
  sharpness: 0,
  tune: 0,
  enableSharpYUV: false,
  bitDepth: 8,
  lossless: false,
};

// AVIF and JPEG XL encoders take seconds to tens of seconds for a photo: on a page they run in
// image-encode-worker.js (the page stays responsive and `signal` stops them at once); inside that worker, here.
const ON_PAGE = typeof window !== 'undefined';
let encodeWorker = null;
let encodeSeq = 0;

function abortError() {
  return new DOMException('The conversion was cancelled.', 'AbortError');
}

function encodeOffPage(format, imageData, quality, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  if (!encodeWorker) encodeWorker = new Worker(new URL('./image-encode-worker.js', import.meta.url), { type: 'module', name: 'image-encode' });
  const worker = encodeWorker;
  const id = ++encodeSeq;
  const pixels = imageData.data.slice();
  return new Promise((resolve, reject) => {
    const done = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onMessage = (event) => {
      if (event.data.id !== id) return;
      done();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(new Blob([event.data.bytes], { type: format === 'avif' ? 'image/avif' : 'image/jxl' }));
    };
    const onError = (event) => {
      done();
      if (encodeWorker === worker) encodeWorker = null;
      worker.terminate();
      reject(new Error(event?.message || `${format.toUpperCase()} encoding failed`));
    };
    // Stopping the encoder means stopping its worker; the next encode starts a new one.
    const onAbort = () => {
      done();
      if (encodeWorker === worker) encodeWorker = null;
      worker.terminate();
      reject(abortError());
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.postMessage({ id, format, width: imageData.width, height: imageData.height, data: pixels.buffer, quality }, [pixels.buffer]);
  });
}

export async function encodeAvif(imageData, quality = 0.85, { signal } = {}) {
  if (ON_PAGE) return encodeOffPage('avif', imageData, quality, signal);
  if (!avifModulePromise) {
    avifModulePromise = import('../../vendor/jsquash-avif-2.1.1/avif_enc.js')
      .then(({ default: createModule }) => createModule({ noInitialRun: true }));
  }
  const module = await avifModulePromise;
  const percentage = Math.max(1, Math.min(100, Math.round(quality * 100)));
  const output = module.encode(
    new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength),
    imageData.width,
    imageData.height,
    { ...AVIF_DEFAULTS, quality: percentage, qualityAlpha: percentage },
  );
  if (!output?.byteLength) throw new Error('AVIF encoding failed');
  return new Blob([output], { type: 'image/avif' });
}

let jxlDecoderPromise = null;
let jxlEncoderPromise = null;

export async function decodeJxl(buffer) {
  if (!jxlDecoderPromise) {
    jxlDecoderPromise = import('../../vendor/jsquash-jxl-1.3.0/jxl_dec.js')
      .then(({ default: createModule }) => createModule({ noInitialRun: true }));
  }
  const module = await jxlDecoderPromise;
  const image = module.decode(buffer);
  if (!image) throw new Error('JPEG XL decoding failed');
  return image;
}

export async function encodeJxl(imageData, quality = 0.85, { signal } = {}) {
  if (ON_PAGE) return encodeOffPage('jxl', imageData, quality, signal);
  if (!jxlEncoderPromise) {
    jxlEncoderPromise = import('../../vendor/jsquash-jxl-1.3.0/jxl_enc.js')
      .then(({ default: createModule }) => createModule({ noInitialRun: true }));
  }
  const module = await jxlEncoderPromise;
  const output = module.encode(imageData.data, imageData.width, imageData.height, {
    effort: 7,
    quality: Math.round(quality * 100),
    progressive: false,
    epf: -1,
    lossyPalette: false,
    decodingSpeedTier: 0,
    photonNoiseIso: 0,
    lossyModular: false,
    lossless: false,
  });
  if (!output?.byteLength) throw new Error('JPEG XL encoding failed');
  return new Blob([output], { type: 'image/jxl' });
}

export function encodeBmpPixels(imageData) {
  const { data, width, height } = imageData;
  const stride = Math.ceil(width * 3 / 4) * 4;
  const pixelBytes = stride * height;
  const bytes = new Uint8Array(54 + pixelBytes);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, pixelBytes, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);

  for (let y = 0; y < height; y++) {
    const sourceY = height - y - 1;
    for (let x = 0; x < width; x++) {
      const source = (sourceY * width + x) * 4;
      const target = 54 + y * stride + x * 3;
      bytes[target] = data[source + 2];
      bytes[target + 1] = data[source + 1];
      bytes[target + 2] = data[source];
    }
  }
  return bytes;
}

export function encodeBmp(imageData) {
  return new Blob([encodeBmpPixels(imageData)], { type: 'image/bmp' });
}

function gifPalette() {
  const palette = new Uint8Array(256 * 3);
  for (let index = 0; index < 256; index++) {
    palette[index * 3] = Math.round(((index >> 5) & 7) * 255 / 7);
    palette[index * 3 + 1] = Math.round(((index >> 2) & 7) * 255 / 7);
    palette[index * 3 + 2] = (index & 3) * 85;
  }
  return palette;
}

function packNineBitCodes(codes) {
  const output = [];
  let pending = 0;
  let pendingBits = 0;
  for (const code of codes) {
    pending |= code << pendingBits;
    pendingBits += 9;
    while (pendingBits >= 8) {
      output.push(pending & 0xff);
      pending >>>= 8;
      pendingBits -= 8;
    }
  }
  if (pendingBits) output.push(pending & 0xff);
  return new Uint8Array(output);
}

export function encodeGifPixels(imageData) {
  const { data, width, height } = imageData;
  if (width > 0xffff || height > 0xffff) throw new Error('GIF dimensions exceed 65,535 pixels');
  const codes = [];
  const clearCode = 256;
  const endCode = 257;
  const chunkSize = 200;
  for (let offset = 0; offset < width * height; offset += chunkSize) {
    codes.push(clearCode);
    const end = Math.min(width * height, offset + chunkSize);
    for (let pixel = offset; pixel < end; pixel++) {
      const source = pixel * 4;
      codes.push(
        ((data[source] >> 5) << 5)
        | ((data[source + 1] >> 5) << 2)
        | (data[source + 2] >> 6),
      );
    }
  }
  codes.push(endCode);
  const compressed = packNineBitCodes(codes);
  const blockCount = Math.ceil(compressed.length / 255);
  const bytes = new Uint8Array(13 + 768 + 10 + 1 + compressed.length + blockCount + 1 + 1);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('GIF89a'), 0);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  bytes[10] = 0xf7;
  bytes.set(gifPalette(), 13);
  let cursor = 13 + 768;
  bytes[cursor++] = 0x2c;
  view.setUint16(cursor, 0, true); cursor += 2;
  view.setUint16(cursor, 0, true); cursor += 2;
  view.setUint16(cursor, width, true); cursor += 2;
  view.setUint16(cursor, height, true); cursor += 2;
  bytes[cursor++] = 0;
  bytes[cursor++] = 8;
  for (let offset = 0; offset < compressed.length; offset += 255) {
    const size = Math.min(255, compressed.length - offset);
    bytes[cursor++] = size;
    bytes.set(compressed.subarray(offset, offset + size), cursor);
    cursor += size;
  }
  bytes[cursor++] = 0;
  bytes[cursor] = 0x3b;
  return bytes;
}

export function encodeGif(imageData) {
  return new Blob([encodeGifPixels(imageData)], { type: 'image/gif' });
}

export function copyJpegMetadata(sourceBytes, encodedBytes) {
  const source = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
  const encoded = encodedBytes instanceof Uint8Array ? encodedBytes : new Uint8Array(encodedBytes);
  if (!isJpeg(source) || !isJpeg(encoded)) return encoded;
  const segments = jpegMetadataSegments(source);
  if (!segments.length) return encoded;
  const length = 2 + segments.reduce((sum, segment) => sum + segment.length, 0) + encoded.length - 2;
  const output = new Uint8Array(length);
  output.set(encoded.subarray(0, 2), 0);
  let cursor = 2;
  for (const segment of segments) {
    output.set(segment, cursor);
    cursor += segment.length;
  }
  output.set(encoded.subarray(2), cursor);
  return output;
}

function isJpeg(bytes) {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function jpegMetadataSegments(bytes) {
  const result = [];
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const size = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (size < 2 || offset + 2 + size > bytes.length) break;
    if (marker === 0xe1 || marker === 0xe2) {
      const segment = bytes.slice(offset, offset + 2 + size);
      normalizeExifOrientation(segment);
      result.push(segment);
    }
    offset += 2 + size;
  }
  return result;
}

function normalizeExifOrientation(segment) {
  if (segment.length < 22 || String.fromCharCode(...segment.subarray(4, 10)) !== 'Exif\0\0') return;
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
  const tiff = 10;
  const littleEndian = view.getUint16(tiff, false) === 0x4949;
  if (!littleEndian && view.getUint16(tiff, false) !== 0x4d4d) return;
  const ifd = tiff + view.getUint32(tiff + 4, littleEndian);
  if (ifd + 2 > segment.length) return;
  const count = view.getUint16(ifd, littleEndian);
  for (let index = 0; index < count; index++) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > segment.length) return;
    if (view.getUint16(entry, littleEndian) === 0x0112 && view.getUint16(entry + 2, littleEndian) === 3) {
      view.setUint16(entry + 8, 1, littleEndian);
      return;
    }
  }
}
