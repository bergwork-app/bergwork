import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

import { build } from 'esbuild';

const require = createRequire(import.meta.url);
export const pdfLib = require('pdf-lib');

async function firstFile(root, names) {
  for (const name of names) {
    const file = join(root, name);
    try {
      await import('node:fs/promises').then(({ access }) => access(file));
      return file;
    } catch {}
  }
  throw new Error(`Runtime file missing under ${root}: ${names.join(' or ')}`);
}

export async function loadRuntime(runtimePath, wasmBytes) {
  const root = resolve(runtimePath);
  const glue = await firstFile(root, ['pdfium.cjs', 'pdfium.js']);
  const functionMap = await firstFile(root, ['functions.ts']);
  const entry = `
    import createPdfium from ${JSON.stringify(glue)};
    import { functions } from ${JSON.stringify(functionMap)};
    export async function init(overrides = {}) {
      const pdfium = await createPdfium(overrides);
      const api = { pdfium };
      for (const [name, [args, result]] of Object.entries(functions)) {
        const call = pdfium.cwrap(name, result, args);
        api[name] = result === 'boolean' ? (...values) => !!call(...values) : call;
      }
      return api;
    }
  `;
  const bundle = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'acceptance-runtime-entry.mjs' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    createRequire(pathToFileURL(glue)), module, module.exports, glue, dirname(glue),
  );
  const api = await module.exports.init({ wasmBinary: wasmBytes });
  api.PDFiumExt_Init();
  return api;
}

export function allocateBytes(api, bytes) {
  const pointer = api.pdfium.wasmExports.malloc(bytes.byteLength);
  assert.ok(pointer, 'WASM allocation failed');
  api.pdfium.HEAPU8.set(bytes, pointer);
  return pointer;
}

// Exercise the public FPDF_SaveAsCopy API with FPDF_NO_INCREMENTAL (2),
// rather than the EmbedPDF helper, which always passes flag 0.
export function saveAsCopy(api, document, flags = 2) {
  const chunks = [];
  const callback = api.pdfium.addFunction((_, data, size) => {
    chunks.push(api.pdfium.HEAPU8.slice(data, data + size));
    return 1;
  }, 'iiii');
  const writer = api.pdfium.wasmExports.malloc(8);
  assert.ok(writer, 'FPDF_FILEWRITE allocation failed');
  try {
    api.pdfium.setValue(writer, 1, 'i32');
    api.pdfium.setValue(writer + 4, callback, 'i32');
    assert.ok(api.FPDF_SaveAsCopy(document, writer, flags), `FPDF_SaveAsCopy(${flags}) failed`);
  } finally {
    api.pdfium.removeFunction(callback);
    api.pdfium.wasmExports.free(writer);
  }
  return Uint8Array.from(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
}

export function renderPage(api, page, width, height, flags = 1) {
  const bitmap = api.FPDFBitmap_Create(width, height, 1);
  assert.ok(bitmap, 'bitmap allocation failed');
  try {
    api.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    api.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, flags);
    const stride = Number(api.FPDFBitmap_GetStride(bitmap));
    const pointer = Number(api.FPDFBitmap_GetBuffer(bitmap));
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const source = pointer + y * stride + x * 4;
        const target = (y * width + x) * 4;
        rgba[target] = api.pdfium.HEAPU8[source + 2];
        rgba[target + 1] = api.pdfium.HEAPU8[source + 1];
        rgba[target + 2] = api.pdfium.HEAPU8[source];
        rgba[target + 3] = api.pdfium.HEAPU8[source + 3];
      }
    }
    return rgba;
  } finally {
    api.FPDFBitmap_Destroy(bitmap);
  }
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1)
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const body = Buffer.concat([name, data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, trailer]);
}

export async function writePng(file, rgba, width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4)
      .copy(scanlines, y * (width * 4 + 1) + 1);
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await writeFile(file, png);
}

export function sampleRgba(rgba, width, x, y) {
  const offset = (y * width + x) * 4;
  return Array.from(rgba.slice(offset, offset + 4));
}

export function linearSlope(values) {
  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / count;
  let numerator = 0;
  let denominator = 0;
  for (let index = 0; index < count; index += 1) {
    numerator += (index - meanX) * (values[index] - meanY);
    denominator += (index - meanX) ** 2;
  }
  return numerator / denominator;
}

export function pixelDiff(before, after, width, height) {
  assert.equal(before.length, after.length);
  let changed = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      if (before[offset] === after[offset] && before[offset + 1] === after[offset + 1] &&
          before[offset + 2] === after[offset + 2] && before[offset + 3] === after[offset + 3]) continue;
      changed += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { changed, bbox: changed ? { minX, minY, maxX, maxY } : null };
}

export function resolveOutput(base, name) {
  return resolve(base, name);
}
