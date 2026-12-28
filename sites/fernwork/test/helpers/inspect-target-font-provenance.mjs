import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { init } from '../../../../packages/pdf-editor/pdfium/runtime/index.js';
import { bundledFontPrograms } from '../../../../packages/pdf-editor/src/pdf-editor/text/bundled-font-programs.js';
import { retainedSubsetGlyphIds, subsetTrueTypeGlyphs } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';

const [pdfPath, expectedText = ''] = process.argv.slice(2);
if (!pdfPath || !expectedText) throw new Error('Usage: node inspect-target-font-provenance.mjs PDF TEXT');
const normalizedExpectedText = expectedText.replace(/\s+/gu, '');

const pdfium = await init({ wasmBinary: readFileSync(new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();
const native = pdfium.pdfium;
const bytes = readFileSync(pdfPath);
const bytesPtr = native.wasmExports.malloc(bytes.length);
native.HEAPU8.set(bytes, bytesPtr);
const documentHandle = pdfium.FPDF_LoadMemDocument(bytesPtr, bytes.length, '');
if (!documentHandle) throw new Error('PDFium could not open the PDF.');

function fontProgram(textObject) {
  const font = pdfium.FPDFTextObj_GetFont(textObject);
  const sizePtr = native.wasmExports.malloc(8);
  try {
    native.setValue(sizePtr, 0, 'i32');
    if (!font || !pdfium.FPDFFont_GetFontData(font, 0, 0, sizePtr)) return null;
    const size = native.getValue(sizePtr, 'i32');
    if (!Number.isSafeInteger(size) || size <= 0 || size > 64 * 1024 * 1024) return null;
    const dataPtr = native.wasmExports.malloc(size);
    try {
      if (!pdfium.FPDFFont_GetFontData(font, dataPtr, size, sizePtr)) return null;
      return native.HEAPU8.slice(dataPtr, dataPtr + size);
    } finally { native.wasmExports.free(dataPtr); }
  } finally { native.wasmExports.free(sizePtr); }
}

function fontHash(textObject) {
  const program = fontProgram(textObject);
  return program ? createHash('sha256').update(program).digest('hex') : '';
}

// Frames written in a font the editor ships embed a glyph-id preserving
// subset of it. fontSourceHash names the full shipped program such a subset
// provably derives from (re-subsetting it reproduces the embedded bytes);
// for any other program it equals fontHash.
const shippedFonts = new Map();
const sourceHashes = new Map();
function glyphCount(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12 || view.getUint32(0) !== 0x00010000) return -1;
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) === 'maxp') return view.getUint16(view.getUint32(record + 8) + 4);
  }
  return -1;
}
function fontSourceHash(textObject) {
  const program = fontProgram(textObject);
  if (!program) return '';
  const hash = createHash('sha256').update(program).digest('hex');
  if (sourceHashes.has(hash)) return sourceHashes.get(hash);
  let source = hash;
  const count = glyphCount(program);
  for (const entry of count > 0 ? bundledFontPrograms() : []) {
    if (!shippedFonts.has(entry.path)) {
      shippedFonts.set(entry.path, new Uint8Array(readFileSync(new URL(`../../tools/vendor/pdf-tools/${entry.path}`, import.meta.url))));
    }
    const full = shippedFonts.get(entry.path);
    if (glyphCount(full) !== count) continue;
    try {
      if (Buffer.from(subsetTrueTypeGlyphs(full, retainedSubsetGlyphIds(program)).bytes).equals(Buffer.from(program))) {
        source = entry.sha256;
        break;
      }
    } catch {}
  }
  sourceHashes.set(hash, source);
  return source;
}

function fontBaseName(textObject) {
  const font = pdfium.FPDFTextObj_GetFont(textObject);
  if (!font || typeof pdfium.FPDFFont_GetBaseFontName !== 'function') return '';
  const size = Number(pdfium.FPDFFont_GetBaseFontName(font, 0, 0) || 0);
  if (!Number.isSafeInteger(size) || size <= 1 || size > 4096) return '';
  const ptr = native.wasmExports.malloc(size + 1);
  try {
    if (!pdfium.FPDFFont_GetBaseFontName(font, ptr, size + 1)) return '';
    return native.UTF8ToString(ptr).replace(/^\//u, '');
  } finally { native.wasmExports.free(ptr); }
}

function restoreTextObjectHyphenMarkers(text, textObject, textPageHandle) {
  if (!text.includes('\u0002') || typeof pdfium.FPDFText_IsHyphen !== 'function' ||
      typeof pdfium.FPDFText_GetTextObject !== 'function') return text;
  const markers = [];
  const count = Number(pdfium.FPDFText_CountChars(textPageHandle) || 0);
  for (let index = 0; index < count; index += 1) {
    if (pdfium.FPDFText_GetTextObject(textPageHandle, index) === textObject &&
        pdfium.FPDFText_GetUnicode(textPageHandle, index) === 2) {
      markers.push(pdfium.FPDFText_IsHyphen(textPageHandle, index) === 1);
    }
  }
  if (markers.length !== text.split('\u0002').length - 1) return text;
  let markerIndex = 0;
  return text.replace(/\u0002/gu, () => markers[markerIndex++] ? '-' : '\u0002');
}

function textOf(textObject, textPageHandle) {
  const size = pdfium.FPDFTextObj_GetText(textObject, textPageHandle, 0, 0);
  if (!Number.isSafeInteger(size) || size < 2 || size > 1024 * 1024) return '';
  const textPtr = native.wasmExports.malloc(size + 2);
  try {
    pdfium.FPDFTextObj_GetText(textObject, textPageHandle, textPtr, size + 2);
    return restoreTextObjectHyphenMarkers(native.UTF16ToString(textPtr), textObject, textPageHandle);
  } finally { native.wasmExports.free(textPtr); }
}

function objectMatrix(objectHandle) {
  const ptr = native.wasmExports.malloc(24);
  try {
    if (!pdfium.FPDFPageObj_GetMatrix(objectHandle, ptr)) throw new Error('Native object matrix is unavailable.');
    return Array.from({ length: 6 }, (_, index) => native.getValue(ptr + index * 4, 'float'));
  } finally { native.wasmExports.free(ptr); }
}
function multiplyMatrix(parent, child) {
  return [parent[0] * child[0] + parent[2] * child[1], parent[1] * child[0] + parent[3] * child[1],
    parent[0] * child[2] + parent[2] * child[3], parent[1] * child[2] + parent[3] * child[3],
    parent[0] * child[4] + parent[2] * child[5] + parent[4],
    parent[1] * child[4] + parent[3] * child[5] + parent[5]];
}

function markName(markHandle) {
  const lengthPtr = native.wasmExports.malloc(4);
  try {
    native.setValue(lengthPtr, 0, 'i32');
    pdfium.FPDFPageObjMark_GetName(markHandle, 0, 0, lengthPtr);
    const byteLength = Number(native.getValue(lengthPtr, 'i32') || 0);
    if (byteLength < 2 || byteLength > 4096) return '';
    const bufferPtr = native.wasmExports.malloc(byteLength);
    try {
      if (!pdfium.FPDFPageObjMark_GetName(markHandle, bufferPtr, byteLength, lengthPtr)) return '';
      return new TextDecoder('utf-16le').decode(
        native.HEAPU8.slice(bufferPtr, bufferPtr + byteLength - 2),
      ).replace(/\0+$/u, '');
    } finally { native.wasmExports.free(bufferPtr); }
  } finally { native.wasmExports.free(lengthPtr); }
}

function markString(markHandle, key) {
  const lengthPtr = native.wasmExports.malloc(4);
  try {
    native.setValue(lengthPtr, 0, 'i32');
    pdfium.FPDFPageObjMark_GetParamStringValue(markHandle, key, 0, 0, lengthPtr);
    const byteLength = Number(native.getValue(lengthPtr, 'i32') || 0);
    if (byteLength < 2 || byteLength > 4096) return '';
    const bufferPtr = native.wasmExports.malloc(byteLength);
    try {
      if (!pdfium.FPDFPageObjMark_GetParamStringValue(markHandle, key, bufferPtr, byteLength, lengthPtr)) return '';
      return new TextDecoder('utf-16le').decode(
        native.HEAPU8.slice(bufferPtr, bufferPtr + byteLength - 2),
      ).replace(/\0+$/u, '');
    } finally { native.wasmExports.free(bufferPtr); }
  } finally { native.wasmExports.free(lengthPtr); }
}

function decorationDetails(pathObject, index, matrix) {
  const count = Number(pdfium.FPDFPageObj_CountMarks(pathObject) || 0);
  let mark = 0;
  for (let markIndex = 0; markIndex < count; markIndex += 1) {
    const candidate = pdfium.FPDFPageObj_GetMark(pathObject, markIndex);
    if (markName(candidate) === 'FWTextDecorationV1') mark = candidate;
  }
  if (!mark) return null;
  const boundsPtr = native.wasmExports.malloc(16);
  const colorPtr = native.wasmExports.malloc(16);
  try {
    if (!pdfium.FPDFPageObj_GetBounds(pathObject, boundsPtr, boundsPtr + 4, boundsPtr + 8, boundsPtr + 12) ||
        !pdfium.FPDFPageObj_GetFillColor(pathObject, colorPtr, colorPtr + 4, colorPtr + 8, colorPtr + 12)) return null;
    const bounds = {
      left: native.getValue(boundsPtr, 'float'), bottom: native.getValue(boundsPtr + 4, 'float'),
      right: native.getValue(boundsPtr + 8, 'float'), top: native.getValue(boundsPtr + 12, 'float'),
    };
    const transform = (x, y) => [matrix[0] * x + matrix[2] * y + matrix[4],
      matrix[1] * x + matrix[3] * y + matrix[5]];
    return {
      index, kind: markString(mark, 'Kind'), matrix, bounds,
      quad: [transform(bounds.left, bounds.bottom), transform(bounds.right, bounds.bottom),
        transform(bounds.right, bounds.top), transform(bounds.left, bounds.top)],
      color: [0, 4, 8, 12].map(offset => native.getValue(colorPtr + offset, 'i32')),
    };
  } finally {
    native.wasmExports.free(colorPtr);
    native.wasmExports.free(boundsPtr);
  }
}

function textDetails(textObject, textPageHandle, index, matrix) {
  const propertiesPtr = native.wasmExports.malloc(20);
  try {
    if (!pdfium.FPDFTextObj_GetFontSize(textObject, propertiesPtr)) throw new Error('Native font size is unavailable.');
    if (!pdfium.FPDFPageObj_GetFillColor(textObject, propertiesPtr + 4, propertiesPtr + 8, propertiesPtr + 12, propertiesPtr + 16)) {
      throw new Error('Native text fill color is unavailable.');
    }
    return { index, text: textOf(textObject, textPageHandle), fontHash: fontHash(textObject),
      fontSourceHash: fontSourceHash(textObject),
      baseFont: fontBaseName(textObject), matrix, origin: [matrix[4], matrix[5]],
      fontSize: native.getValue(propertiesPtr, 'float'),
      color: [4, 8, 12, 16].map(offset => native.getValue(propertiesPtr + offset, 'i32')) };
  } finally { native.wasmExports.free(propertiesPtr); }
}

function collectFrameChildren(objectHandle, textPageHandle, result, decorations,
  depth = 0, parentMatrix = [1, 0, 0, 1, 0, 0]) {
  if (depth > 4) throw new Error('Nested Form depth exceeds provenance limits.');
  const formMatrix = multiplyMatrix(parentMatrix, objectMatrix(objectHandle));
  const count = Number(pdfium.FPDFFormObj_CountObjects(objectHandle) || 0);
  if (count > 8192) throw new Error('Form child count exceeds provenance limits.');
  for (let index = 0; index < count; index += 1) {
    const child = pdfium.FPDFFormObj_GetObject(objectHandle, index);
    const type = pdfium.FPDFPageObj_GetType(child);
    if (type === 1) {
      result.push(textDetails(child, textPageHandle, index,
        multiplyMatrix(formMatrix, objectMatrix(child))));
    } else if (type === 2) {
      const decoration = decorationDetails(child, index,
        multiplyMatrix(formMatrix, objectMatrix(child)));
      if (decoration) decorations.push(decoration);
    } else if (type === 5) {
      collectFrameChildren(child, textPageHandle, result, decorations, depth + 1, formMatrix);
    }
  }
}

const matches = [];
const topLevelTexts = [];
try {
  const pageCount = pdfium.FPDF_GetPageCount(documentHandle);
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    const pageHandle = pdfium.FPDF_LoadPage(documentHandle, pageIndex);
    const textPageHandle = pdfium.FPDFText_LoadPage(pageHandle);
    try {
      const objectCount = Number(pdfium.FPDFPage_CountObjects(pageHandle) || 0);
      for (let objectIndex = 0; objectIndex < objectCount; objectIndex += 1) {
        const objectHandle = pdfium.FPDFPage_GetObject(pageHandle, objectIndex);
        const objectType = pdfium.FPDFPageObj_GetType(objectHandle);
        if (objectType === 1) {
          topLevelTexts.push({ pageIndex, objectIndex,
            ...textDetails(objectHandle, textPageHandle, objectIndex, objectMatrix(objectHandle)) });
          continue;
        }
        if (objectType !== 5) continue;
        const children = [];
        const decorations = [];
        collectFrameChildren(objectHandle, textPageHandle, children, decorations);
        const text = children.map(child => child.text).join('');
        if (text.replace(/\s+/gu, '') !== normalizedExpectedText) continue;
        const boundsPtr = native.wasmExports.malloc(16);
        let bounds = null;
        try {
          if (pdfium.FPDFPageObj_GetBounds(objectHandle, boundsPtr, boundsPtr + 4, boundsPtr + 8, boundsPtr + 12)) {
            bounds = {
              left: native.getValue(boundsPtr, 'float'),
              bottom: native.getValue(boundsPtr + 4, 'float'),
              right: native.getValue(boundsPtr + 8, 'float'),
              top: native.getValue(boundsPtr + 12, 'float'),
            };
          }
        } finally { native.wasmExports.free(boundsPtr); }
        matches.push({
          pageIndex,
          objectIndex,
          text,
          bounds,
          children,
          decorations,
          fontHashes: [...new Set(children.filter(child => child.text).map(child => child.fontHash))],
          fontSourceHashes: [...new Set(children.filter(child => child.text).map(child => child.fontSourceHash))],
        });
      }
    } finally {
      if (textPageHandle) pdfium.FPDFText_ClosePage(textPageHandle);
      pdfium.FPDF_ClosePage(pageHandle);
    }
  }
  console.log(JSON.stringify({ expectedText, matches, topLevelTexts }, null, 2));
} finally {
  pdfium.FPDF_CloseDocument(documentHandle);
  native.wasmExports.free(bytesPtr);
}
