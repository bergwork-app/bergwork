import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier,
  PDFRawStream, decodePDFRawStream } from 'pdf-lib';

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_BYTES = 16 * 1024 * 1024;
const VERSION = 'FWAppearanceOpacityVersion';
const BASE_VERSION = 'FWAppearanceOpacityBaseVersion';
const OWN_CONTENT = 'q /FWAppearanceAlpha gs /FWAppearanceOriginal Do Q';
const IMPORT_CONTENT = 'q /EPDFWRAP Do Q';
const name = PDFName.of;
const fail = message => { throw new Error(`Annotation appearance opacity: ${message}`); };

export function annotationAppearanceImportBudget({
  usedBytes = 0,
  reservedBytes = 0,
  fragmentBytes = 0,
  preparedBytes = 0,
  maxImportBytes = MAX_BYTES,
  maxSessionBytes = MAX_BYTES,
} = {}) {
  const values = [usedBytes, reservedBytes, fragmentBytes, preparedBytes, maxImportBytes, maxSessionBytes];
  if (!values.every(Number.isSafeInteger) || values.some(value => value < 0)) fail('invalid import budget');
  const importBytes = fragmentBytes + preparedBytes;
  if (!Number.isSafeInteger(importBytes) || importBytes > maxImportBytes ||
      usedBytes + reservedBytes + importBytes > maxSessionBytes) fail('import budget exceeded');
  return Object.freeze({ importBytes, nextReservedBytes: reservedBytes + importBytes });
}

export function isIdentityAnnotationAppearanceMatrix(matrix, tolerance = 1e-6) {
  if (!matrix || !Number.isFinite(tolerance) || tolerance < 0) return false;
  const actual = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(matrix[key]));
  const identity = [1, 0, 0, 1, 0, 0];
  return actual.every((value, index) => Number.isFinite(value) &&
    Math.abs(value - identity[index]) <= tolerance);
}

function decoded(stream, budget) {
  if (!(stream instanceof PDFRawStream)) fail('expected a bounded Form stream');
  const bytes = decodePDFRawStream(stream).decode();
  budget.bytes += bytes.byteLength;
  if (budget.bytes > MAX_DECODED_BYTES) fail('decoded appearance exceeds limits');
  // TextDecoder('latin1') is Windows-1252 in browsers and changes bytes 80-9f.
  // PDF content strings are binary: retain every byte, including font codes.
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return text;
}

const normalized = text => text.replace(/\s+/gu, ' ').trim();
function numbers(context, value) {
  const array = context.lookup(value);
  if (!(array instanceof PDFArray)) return null;
  return array.asArray().map(entry => {
    const number = context.lookup(entry);
    return number instanceof PDFNumber ? number.asNumber() : NaN;
  });
}
const sameNumbers = (actual, expected) => actual?.length === expected.length &&
  actual.every((value, index) => Number.isFinite(value) && Math.abs(value - expected[index]) < 1e-8);
const sameFloatNumbers = (actual, expected) => actual?.length === expected.length &&
  actual.every((value, index) => Number.isFinite(value) && Math.abs(value - expected[index]) < 1e-6);

function pageContent(document, page, budget) {
  const content = document.context.lookup(page.node.get(name('Contents')));
  const streams = content instanceof PDFArray
    ? content.asArray().map(value => document.context.lookup(value)) : [content];
  return streams.map(stream => decoded(stream, budget)).join('\n');
}

function formResources(context, form) {
  const resources = context.lookup(form.dict.get(name('Resources')));
  if (!(resources instanceof PDFDict)) fail('Form resources are missing');
  return resources;
}

function soleForm(context, resources, key) {
  const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
  if (!xobjects || xobjects.entries().length !== 1 || !xobjects.has(name(key))) return null;
  const form = context.lookup(xobjects.get(name(key)));
  return form instanceof PDFRawStream && String(form.dict.get(name('Subtype'))) === '/Form' ? form : null;
}

function plainBounds(context, form, bounds) {
  return sameNumbers(numbers(context, form.dict.get(name('BBox'))), bounds) &&
    (!form.dict.has(name('Matrix')) || sameNumbers(numbers(context, form.dict.get(name('Matrix'))), [1, 0, 0, 1, 0, 0])) &&
    !form.dict.has(name('Group'));
}

function ownedMarkers(context, resources, budget) {
  const visited = new Set();
  const found = [];
  const visit = (current, depth) => {
    if (depth > 16 || visited.size > 256) fail('appearance nesting exceeds limits');
    const xobjects = current?.lookupMaybe(name('XObject'), PDFDict);
    for (const [, value] of xobjects?.entries() || []) {
      const form = context.lookup(value);
      if (!(form instanceof PDFRawStream) || String(form.dict.get(name('Subtype'))) !== '/Form') continue;
      if (visited.has(form)) continue;
      visited.add(form);
      if (form.dict.has(name(VERSION))) found.push(form);
      // Count decoded bytes before following potentially hostile nested Forms.
      decoded(form, budget);
      visit(formResources(context, form), depth + 1);
    }
  };
  visit(resources, 0);
  return found;
}

function existingOriginal(document, page, content, bounds, markers, expectedMatrix = null) {
  if (!markers.length) return null;
  if (markers.length !== 1) fail('ambiguous opacity ownership');
  const context = document.context;
  const ownedBounds = numbers(context, markers[0].dict.get(name('BBox')));
  if (!ownedBounds?.every(Number.isFinite) ||
      Math.abs((ownedBounds[2] - ownedBounds[0]) - bounds[2]) > 1e-6 ||
      Math.abs((ownedBounds[3] - ownedBounds[1]) - bounds[3]) > 1e-6) {
    fail('owned opacity bounds changed');
  }
  const resources = page.node.Resources();
  let root = null;
  if (normalized(content) === IMPORT_CONTENT) {
    root = soleForm(context, resources, 'EPDFWRAP');
  } else {
    // Exact shipped native AP-export envelope. Do not strip arbitrary PDF
    // matrices, clipping, transparency or graphics state to reach a marker.
    const matrixEnvelope = expectedMatrix && normalized(content).match(
      /^q 1 w 0 J 0 j (?:10 M )?\/([A-Za-z0-9]+) gs q 1 0 0 1 (-?[0-9.eE+]+) (-?[0-9.eE+]+) cm \/([A-Za-z0-9]+) Do Q Q$/u,
    );
    const match = matrixEnvelope || normalized(content).match(
      /^q 1 w 0 J 0 j (?:10 M )?\/([A-Za-z0-9]+) gs q \/([A-Za-z0-9]+) Do Q Q$/u,
    );
    const states = resources.lookupMaybe(name('ExtGState'), PDFDict);
    const state = match && states?.lookupMaybe(name(match[1]), PDFDict);
    if (!match || !state || states.entries().length !== 1 ||
        state.entries().some(([key]) => !['/BM', '/CA', '/ca'].includes(String(key))) ||
        String(state.get(name('BM'))) !== '/Normal' ||
        Number(state.lookupMaybe(name('CA'), PDFNumber)?.asNumber()) !== 1 ||
        Number(state.lookupMaybe(name('ca'), PDFNumber)?.asNumber()) !== 1) {
      fail('owned opacity has a non-canonical export envelope');
    }
    if (matrixEnvelope) {
      const expected = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(expectedMatrix[key]));
      root = soleForm(context, resources, match[4]);
      const rootBounds = root instanceof PDFRawStream
        ? numbers(context, root.dict.get(name('BBox'))) : null;
      if (!rootBounds?.every(Number.isFinite) ||
          Math.abs(Number(match[2]) + expected[0] * rootBounds[0] + expected[2] * rootBounds[1] + expected[4]) > 1e-6 ||
          Math.abs(Number(match[3]) + expected[1] * rootBounds[0] + expected[3] * rootBounds[1] + expected[5]) > 1e-6) {
        fail('owned opacity matrix envelope changed');
      }
    } else {
      root = soleForm(context, resources, match[2]);
    }
  }
  for (let depth = 0; root && root !== markers[0] && depth < 4; depth++) {
    const liftedMatrix = depth === 0 && expectedMatrix &&
      sameFloatNumbers(numbers(context, root.dict.get(name('Matrix'))),
        ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(expectedMatrix[key]))) &&
      sameNumbers(numbers(context, root.dict.get(name('BBox'))), ownedBounds) && !root.dict.has(name('Group'));
    if ((!plainBounds(context, root, ownedBounds) && !liftedMatrix) ||
        normalized(decoded(root, { bytes: 0 })) !== IMPORT_CONTENT) fail('owned opacity wrapper was changed');
    const wrapperResources = formResources(context, root);
    if (wrapperResources.entries().some(([key]) => String(key) !== '/XObject')) fail('unexpected wrapper state');
    root = soleForm(context, wrapperResources, 'EPDFWRAP');
  }
  if (!root || root !== markers[0] || !plainBounds(context, root, ownedBounds) ||
      root.dict.lookupMaybe(name(VERSION), PDFNumber)?.asNumber() !== 1 ||
      normalized(decoded(root, { bytes: 0 })) !== OWN_CONTENT) fail('invalid owned opacity layer');
  const ownedResources = formResources(context, root);
  if (ownedResources.entries().some(([key]) => !['/XObject', '/ExtGState'].includes(String(key)))) fail('unexpected owned resources');
  const states = ownedResources.lookupMaybe(name('ExtGState'), PDFDict);
  const alpha = states?.lookupMaybe(name('FWAppearanceAlpha'), PDFDict);
  if (!alpha || String(alpha.get(name('Type'))) !== '/ExtGState' || states.entries().length !== 1 ||
      alpha.entries().some(([key]) => !['/Type', '/CA', '/ca'].includes(String(key)))) fail('invalid owned alpha state');
  const fill = alpha.lookupMaybe(name('ca'), PDFNumber)?.asNumber();
  const stroke = alpha.lookupMaybe(name('CA'), PDFNumber)?.asNumber();
  if (!Number.isFinite(fill) || fill < 0 || fill > 1 || fill !== stroke) fail('invalid owned alpha value');
  const original = soleForm(context, ownedResources, 'FWAppearanceOriginal');
  const baseVersion = original?.dict.lookupMaybe(name(BASE_VERSION), PDFNumber)?.asNumber();
  if (!original || (baseVersion !== 1 && !(expectedMatrix && baseVersion == null)) ||
      !sameNumbers(numbers(context, original.dict.get(name('BBox'))), ownedBounds) || original.dict.has(name('Matrix'))) {
    fail('original appearance is missing');
  }
  const group = original.dict.lookupMaybe(name('Group'), PDFDict);
  if (group && (group.entries().length !== 3 || String(group.get(name('S'))) !== '/Transparency' ||
      String(group.get(name('I'))) !== 'true' || String(group.get(name('K'))) !== 'false')) {
    fail('owned compositing group was changed');
  }
  return { form: original, bounds: ownedBounds };
}

function nativeExportOriginal(document, page, content, bounds, expectedMatrix) {
  if (!expectedMatrix || sameNumbers(
    ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(expectedMatrix[key])),
    [1, 0, 0, 1, 0, 0],
  )) return null;
  const context = document.context;
  const resources = page.node.Resources();
  const match = normalized(content).match(
    /^q 1 w 0 J 0 j (?:10 M )?\/([A-Za-z0-9]+) gs q 1 0 0 1 (-?[0-9.eE+]+) (-?[0-9.eE+]+) cm \/([A-Za-z0-9]+) Do Q Q$/u,
  );
  const states = resources.lookupMaybe(name('ExtGState'), PDFDict);
  const state = match && states?.lookupMaybe(name(match[1]), PDFDict);
  const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
  const form = match && xobjects?.entries().length === 1
    ? context.lookup(xobjects.get(name(match[4]))) : null;
  const matrix = form instanceof PDFRawStream
    ? numbers(context, form.dict.get(name('Matrix'))) : null;
  const formBounds = form instanceof PDFRawStream
    ? numbers(context, form.dict.get(name('BBox'))) : null;
  const expected = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(expectedMatrix[key]));
  const lifted = expected;
  if (!match || !state || states.entries().length !== 1 ||
      state.entries().some(([key]) => !['/BM', '/CA', '/ca'].includes(String(key))) ||
      String(state.get(name('BM'))) !== '/Normal' ||
      Number(state.lookupMaybe(name('CA'), PDFNumber)?.asNumber()) !== 1 ||
      Number(state.lookupMaybe(name('ca'), PDFNumber)?.asNumber()) !== 1 ||
      !(form instanceof PDFRawStream) || String(form.dict.get(name('Subtype'))) !== '/Form' ||
      !sameFloatNumbers(matrix, expected) ||
      !formBounds?.every(Number.isFinite) ||
      Math.abs((formBounds[2] - formBounds[0]) - bounds[2]) > 1e-6 ||
      Math.abs((formBounds[3] - formBounds[1]) - bounds[3]) > 1e-6 ||
      Math.abs(Number(match[2]) - -(expected[0] * formBounds[0] + expected[2] * formBounds[1] + expected[4])) > 1e-6 ||
      Math.abs(Number(match[3]) - -(expected[1] * formBounds[0] + expected[3] * formBounds[1] + expected[5])) > 1e-6) {
    fail('native appearance matrix envelope is not exact');
  }
  // The native exporter moved the AP matrix onto its sole Form and introduced
  // an inverse translation in page content. Lift that matrix back to the
  // annotation: copy only the proven Form and remove exactly its matching
  // matrix. Arbitrary nested matrices are never inspected or changed.
  const copied = PDFObjectCopier.for(context, context).copy(form);
  copied.dict.delete(name('Matrix'));
  return { form: copied, appearanceMatrix: expectedMatrix, bounds: formBounds };
}

/** Prepare ONLY a native-exported appearance fragment, never the live document.
 * Original graphics/font resources remain untouched. Repeated changes replace
 * one owned alpha layer, including after a fresh PDF/native appearance export.
 * The fixed EPDFWRAP envelope is required by the shipped native AP importer.
 */
export async function prepareAnnotationAppearanceOpacity(fragmentBytes, opacity, { expectedMatrix = null } = {}) {
  if (!(fragmentBytes instanceof Uint8Array) || fragmentBytes.byteLength > MAX_BYTES ||
      !Number.isFinite(opacity) || opacity < 0 || opacity > 1) fail('invalid input');
  const source = await PDFDocument.load(fragmentBytes, { updateMetadata: false, ignoreEncryption: false });
  if (source.getPageCount() !== 1) fail('appearance must contain exactly one page');
  const page = source.getPage(0);
  const { x, y, width, height } = page.getMediaBox();
  if (x !== 0 || y !== 0 || ![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400) ||
      page.getRotation().angle !== 0) fail('appearance coordinates are not normalized');
  const bounds = [0, 0, width, height];
  const crop = page.getCropBox();
  if (!sameNumbers([crop.x, crop.y, crop.width, crop.height], bounds)) fail('appearance has a separate crop');
  const budget = { bytes: 0 };
  const content = pageContent(source, page, budget);
  const resources = page.node.Resources();
  if (!(resources instanceof PDFDict)) fail('appearance resources are missing');
  const markers = ownedMarkers(source.context, resources, budget);
  const existing = existingOriginal(source, page, content, bounds, markers, expectedMatrix);
  let original = existing?.form || null;
  const normalizedNative = !existing && expectedMatrix
    ? nativeExportOriginal(source, page, content, bounds, expectedMatrix) : null;
  if (normalizedNative) original = normalizedNative.form;
  const appearanceBounds = existing?.bounds || normalizedNative?.bounds || bounds;
  if (!original) {
    original = source.context.flateStream(content, {
      Type: 'XObject', Subtype: 'Form', BBox: bounds, Resources: resources,
      [BASE_VERSION]: 1,
    });
  }
  const output = await PDFDocument.create();
  const outputPage = output.addPage([width, height]);
  if (!sameNumbers(appearanceBounds, bounds)) {
    outputPage.setMediaBox(
      appearanceBounds[0], appearanceBounds[1],
      appearanceBounds[2] - appearanceBounds[0], appearanceBounds[3] - appearanceBounds[1],
    );
    outputPage.setCropBox(
      appearanceBounds[0], appearanceBounds[1],
      appearanceBounds[2] - appearanceBounds[0], appearanceBounds[3] - appearanceBounds[1],
    );
  }
  const copied = PDFObjectCopier.for(source.context, output.context).copy(original);
  let composite = copied;
  if (copied.dict.lookupMaybe(name(BASE_VERSION), PDFNumber)?.asNumber() !== 1) {
    const preservedRef = output.context.register(copied);
    composite = output.context.flateStream('q /FWAppearanceContent Do Q', {
      Type: 'XObject', Subtype: 'Form', BBox: appearanceBounds, [BASE_VERSION]: 1,
      Resources: { XObject: { FWAppearanceContent: preservedRef } },
    });
  }
  // Only this editor-owned envelope changes compositing mode. At full opacity
  // omit the group so returning to 100% reproduces the original pixels exactly
  // (an unnecessary transparency group can introduce 1-2 LSB rounding). Below
  // 100% compose the complete appearance before applying the requested alpha.
  if (opacity < 1) composite.dict.set(name('Group'), output.context.obj({ S: 'Transparency', I: true, K: false }));
  else composite.dict.delete(name('Group'));
  const originalRef = output.context.register(composite);
  const alpha = output.context.register(output.context.obj({ Type: 'ExtGState', CA: opacity, ca: opacity }));
  const layer = output.context.register(output.context.flateStream(OWN_CONTENT, {
    Type: 'XObject', Subtype: 'Form', BBox: appearanceBounds, [VERSION]: 1,
    Resources: { XObject: { FWAppearanceOriginal: originalRef }, ExtGState: { FWAppearanceAlpha: alpha } },
  }));
  outputPage.node.set(name('Resources'), output.context.obj({ XObject: { EPDFWRAP: layer } }));
  outputPage.node.set(name('Contents'), output.context.register(output.context.flateStream(IMPORT_CONTENT)));
  const bytes = await output.save({ useObjectStreams: false, updateFieldAppearances: false });
  if (bytes.byteLength > MAX_BYTES) fail('prepared appearance exceeds limits');
  return { bytes, width, height, opacity, reusedOriginal: markers.length === 1,
    appearanceMatrix: normalizedNative?.appearanceMatrix || expectedMatrix };
}
