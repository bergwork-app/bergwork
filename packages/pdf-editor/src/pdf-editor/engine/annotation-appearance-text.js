import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber,
  PDFObjectCopier, PDFRawStream } from 'pdf-lib';

const VERSION = 'FWAppearanceTextVersion';
const ORIGINAL = 'FWAppearanceTextOriginal';
const CONTENT = 'q /FWAppearanceTextOriginal Do Q';
const IMPORT = 'q /EPDFWRAP Do Q';
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_NATIVE_CHARCODE_BYTES = 1024 * 1024;
const name = PDFName.of;
const fail = message => { throw new Error(`Annotation appearance text: ${message}`); };

/**
 * Encodes text for FPDFText_SetCharcodes without asking PDFium to guess a
 * Unicode mapping. This deliberately supports only the mapping shape whose
 * native character-code semantics are proven: an Identity-H Type0 font with
 * /CIDToGIDMap /Identity and an exact, non-inherited ToUnicode map. In that
 * envelope the verified glyph ID is both the CID and the native charcode.
 *
 * `mappings` is the output of the existing verified PDF-font mapping path:
 * `[unicodeScalar, glyphId]` pairs. The provenance and SHA fields are bounded
 * metadata, not proof by themselves: the caller must independently bind the
 * exact native font encoding, FontFile2 bytes, SHA-256 and mapping before
 * invoking this pure encoder. BBox/layout fit is intentionally not decided
 * here; callers must perform that separate visual preflight.
 */
export function encodeVerifiedIdentityCidText(text, { mappings, provenance, fontProgramSha256, glyphIds } = {}) {
  if (typeof text !== 'string') fail('text must be a string');
  const legacyProof = provenance?.kind === 'verified-unicode-glyph-map-v1' &&
    Number.isSafeInteger(provenance.sourceChecksum) &&
    provenance.sourceChecksum >= 0 && provenance.sourceChecksum <= 0xffffffff;
  const identityPdfProof = provenance?.kind === 'verified-identity-cid-map-v1' &&
    /^[a-f0-9]{64}$/u.test(String(provenance.sourcePdfSha256 || '')) &&
    provenance.fontProgramSha256 === fontProgramSha256 &&
    Number.isSafeInteger(provenance.pageIndex) && provenance.pageIndex >= 0 &&
    provenance.encoding === 'Identity-H' && provenance.cidToGidMap === 'Identity' &&
    Number.isSafeInteger(provenance.matchingFontDictionaries) && provenance.matchingFontDictionaries > 0;
  if (!legacyProof && !identityPdfProof) {
    fail('verified font provenance is required');
  }
  if (typeof fontProgramSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(fontProgramSha256)) {
    fail('exact font program identity is required');
  }
  if (!Array.isArray(mappings) || !mappings.length || mappings.length > 65536) {
    fail('verified mapping list is invalid');
  }
  const byScalar = new Map();
  const usedCharcodes = new Map();
  for (const pair of mappings) {
    const scalar = Array.isArray(pair) ? pair[0] : pair?.unicode;
    const glyphId = Array.isArray(pair) ? pair[1] : pair?.glyphId;
    if (!Number.isSafeInteger(scalar) || scalar < 0 || scalar > 0x10ffff ||
        (scalar >= 0xd800 && scalar <= 0xdfff) ||
        !Number.isSafeInteger(glyphId) || glyphId <= 0 || glyphId > 0xffff) {
      fail('verified mapping contains an invalid scalar or identity CID');
    }
    if ((byScalar.has(scalar) && byScalar.get(scalar) !== glyphId) ||
        (usedCharcodes.has(glyphId) && usedCharcodes.get(glyphId) !== scalar)) {
      fail('verified mapping is ambiguous');
    }
    byScalar.set(scalar, glyphId);
    usedCharcodes.set(glyphId, scalar);
  }
  // UTF-16 code-unit count is an upper bound on Unicode scalar count. Check it
  // before Array.from so an untrusted string cannot allocate the scalar array
  // before the native-charcode resource limit is enforced.
  if (text.length * Uint32Array.BYTES_PER_ELEMENT > MAX_NATIVE_CHARCODE_BYTES) {
    fail('native charcode allocation exceeds the safety limit');
  }
  const scalars = Array.from(text, character => character.codePointAt(0));
  if (!Array.isArray(glyphIds) || glyphIds.length !== scalars.length ||
      glyphIds.some(glyphId => !Number.isSafeInteger(glyphId) || glyphId <= 0 || glyphId > 0xffff)) {
    fail('an exact one-to-one shaped glyph sequence is required');
  }
  const charcodes = new Uint32Array(scalars.length);
  for (let index = 0; index < scalars.length; index += 1) {
    const scalar = scalars[index];
    if (scalar < 0x20 || scalar === 0x7f || (scalar >= 0xd800 && scalar <= 0xdfff)) {
      fail('control characters require a text-layout operation');
    }
    const charcode = byScalar.get(scalar);
    if (!charcode) fail(`font has no verified mapping for U+${scalar.toString(16).toUpperCase()}`);
    if (glyphIds[index] !== charcode) fail('text requires shaping outside the native text-object contract');
    charcodes[index] = charcode;
  }
  return charcodes;
}
const normalized = value => value.replace(/\s+/gu, ' ').trim();
const decoded = stream => {
  if (!(stream instanceof PDFRawStream)) fail('expected stream');
  const bytes = decodePDFRawStream(stream).decode();
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return text;
};
const numbers = (context, value) => {
  const array = context.lookup(value);
  return array instanceof PDFArray ? array.asArray().map(entry => context.lookup(entry)?.asNumber?.() ?? NaN) : null;
};
const sameNumbers = (left, right) => left?.length === right?.length &&
  left.every((value,index)=>Number.isFinite(value) && Math.abs(value-right[index]) < 1e-8);
const assertForm = form => {
  const formType = form instanceof PDFRawStream ? form.dict.lookupMaybe(name('FormType'), PDFNumber)?.asNumber() : null;
  if (!(form instanceof PDFRawStream) || String(form.dict.get(name('Type'))) !== '/XObject' ||
      String(form.dict.get(name('Subtype'))) !== '/Form' || (formType != null && formType !== 1)) fail('invalid Form object');
};
const pageContent = (document, page) => {
  const contents = document.context.lookup(page.node.get(name('Contents')));
  const streams = contents instanceof PDFArray ? contents.asArray().map(value => document.context.lookup(value)) : [contents];
  return streams.map(decoded).join('\n');
};
const resourcesOf = (context, form) => {
  const resources = context.lookup(form.dict.get(name('Resources')));
  if (!(resources instanceof PDFDict)) fail('missing resources');
  return resources;
};
const soleForm = (context, resources, key) => {
  const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
  if (!xobjects || xobjects.entries().length !== 1 || !xobjects.has(name(key))) return null;
  const form = context.lookup(xobjects.get(name(key)));
  return form instanceof PDFRawStream ? form : null;
};
function validatedMarkerPath(document, marker) {
  const markerBounds = numbers(document.context, marker.dict.get(name('BBox')));
  if (!markerBounds?.every(Number.isFinite)) fail('invalid marker bounds');
  const page = document.getPage(0), resources = page.node.Resources();
  const content = normalized(pageContent(document, page));
  let root = null;
  if (content === IMPORT) {
    if (resources.entries().some(([key]) => String(key) !== '/XObject')) fail('unexpected page resources');
    root = soleForm(document.context, resources, 'EPDFWRAP');
  } else {
    // Patched PDFium explicitly emits the PDF default miter limit (`10 M`).
    // Its omission and that exact operator are equivalent; no other value or
    // graphics operator is accepted in this native-export envelope.
    const match = content.match(/^q 1 w 0 J 0 j (?:10 M )?\/([A-Za-z0-9]+) gs q \/([A-Za-z0-9]+) Do Q Q$/u);
    const states = resources.lookupMaybe(name('ExtGState'), PDFDict);
    const state = match && states?.lookupMaybe(name(match[1]), PDFDict);
    if (!match || resources.entries().some(([key]) => !['/XObject','/ExtGState'].includes(String(key))) ||
        states?.entries().length !== 1 || !state ||
        state.entries().some(([key]) => !['/BM','/CA','/ca'].includes(String(key))) ||
        String(state.get(name('BM'))) !== '/Normal' ||
        state.lookupMaybe(name('CA'), PDFNumber)?.asNumber() !== 1 ||
        state.lookupMaybe(name('ca'), PDFNumber)?.asNumber() !== 1) fail('non-canonical native envelope');
    root = soleForm(document.context, resources, match[2]);
  }
  for (let depth = 0; root && root !== marker && depth < 8; depth++) {
    assertForm(root);
    if (!sameNumbers(numbers(document.context, root.dict.get(name('BBox'))), markerBounds)) fail('wrapper bounds changed');
    const wrapperMatrix = root.dict.has(name('Matrix')) ? numbers(document.context, root.dict.get(name('Matrix'))) : null;
    if (normalized(decoded(root)) !== IMPORT || (wrapperMatrix && !sameNumbers(wrapperMatrix,[1,0,0,1,0,0])) || root.dict.has(name('Group')))
      fail('non-canonical wrapper');
    const nested = resourcesOf(document.context, root);
    if (nested.entries().some(([key]) => String(key) !== '/XObject')) fail('unexpected wrapper resources');
    root = soleForm(document.context, nested, 'EPDFWRAP');
  }
  if (root !== marker) fail('marker is not on the canonical paint path');
}
function markerForms(document) {
  const found = [], visited = new Set();
  const visit = (resources, depth = 0) => {
    if (depth > 12 || visited.size > 128) fail('nesting exceeds limits');
    const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
    for (const [, ref] of xobjects?.entries() || []) {
      const form = document.context.lookup(ref);
      if (!(form instanceof PDFRawStream) || visited.has(form)) continue;
      visited.add(form);
      if (form.dict.has(name(VERSION))) found.push(form);
      visit(resourcesOf(document.context, form), depth + 1);
    }
  };
  visit(document.getPage(0).node.Resources());
  return found;
}
function exactOriginal(document, marker) {
  assertForm(marker);
  if (marker.dict.lookupMaybe(name(VERSION), PDFNumber)?.asNumber() !== 1 || normalized(decoded(marker)) !== CONTENT)
    fail('invalid owned marker');
  if (marker.dict.has(name('Matrix')) || marker.dict.has(name('Group'))) fail('unsupported owned state');
  const resources = resourcesOf(document.context, marker);
  if (resources.entries().some(([key]) => String(key) !== '/XObject')) fail('unexpected owned resources');
  const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
  if (!xobjects || xobjects.entries().length !== 1 || !xobjects.has(name(ORIGINAL))) fail('original is missing');
  const original = document.context.lookup(xobjects.get(name(ORIGINAL)));
  assertForm(original);
  if (original.dict.has(name(VERSION)) || original.dict.has(name('Matrix')) || original.dict.has(name('Group')) ||
      !sameNumbers(numbers(document.context, original.dict.get(name('BBox'))),
        numbers(document.context, marker.dict.get(name('BBox'))))) fail('invalid original');
  return original;
}
async function outputPageFromForm(source, form) {
  // Scratch appearance identity must not depend on the current clock second.
  const output = await PDFDocument.create({ updateMetadata: false });
  const bbox = source.context.lookup(form.dict.get(name('BBox')), PDFArray).asArray().map(value => value.asNumber());
  if (bbox.length !== 4 || !bbox.every(Number.isFinite)) fail('invalid bounds');
  const page = output.addPage([bbox[2] - bbox[0], bbox[3] - bbox[1]]);
  page.setMediaBox(bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]);
  page.setCropBox(bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]);
  const copier = PDFObjectCopier.for(source.context, output.context);
  page.node.set(name('Contents'), output.context.register(output.context.flateStream(decoded(form))));
  page.node.set(name('Resources'), copier.copy(resourcesOf(source.context, form)));
  return { output, page, bbox };
}
export async function unwrapAnnotationAppearanceText(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES) fail('invalid input');
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  if (source.getPageCount() !== 1) fail('expected one page');
  const markers = markerForms(source);
  if (markers.length !== 1) fail(markers.length ? 'ambiguous ownership' : 'owned marker missing');
  validatedMarkerPath(source, markers[0]);
  const { output } = await outputPageFromForm(source, exactOriginal(source, markers[0]));
  return new Uint8Array(await output.save({ useObjectStreams: false }));
}
export async function validateAnnotationAppearanceTextFragment(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES) fail('invalid input');
  const source=await PDFDocument.load(bytes,{updateMetadata:false});
  if(source.getPageCount()!==1) fail('expected one page');
  const visited=new Set();
  const visit=resources=>{
    const xobjects=resources.lookupMaybe(name('XObject'),PDFDict);
    for(const [,ref] of xobjects?.entries()||[]){
      const form=source.context.lookup(ref); if(!(form instanceof PDFRawStream)||visited.has(form)) continue;
      visited.add(form); assertForm(form);
      const matrix=form.dict.has(name('Matrix'))?numbers(source.context,form.dict.get(name('Matrix'))):null;
      if(form.dict.has(name('Group'))||(matrix&&!sameNumbers(matrix,[1,0,0,1,0,0]))) fail('unsupported Form state');
      visit(resourcesOf(source.context,form));
    }
  };
  visit(source.getPage(0).node.Resources());
  return true;
}
export async function prepareAnnotationAppearanceText(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES) fail('invalid input');
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  if (source.getPageCount() !== 1 || markerForms(source).length) fail('expected unowned one-page fragment');
  const page = source.getPage(0), { x, y, width, height } = page.getMediaBox();
  if (![x,y,width,height].every(Number.isFinite) || width <= 0 || height <= 0) fail('invalid bounds');
  const crop = page.getCropBox();
  if (page.getRotation().angle !== 0 || page.node.has(name('UserUnit')) ||
      !sameNumbers([crop.x,crop.y,crop.width,crop.height],[x,y,width,height])) fail('unsupported page geometry');
  const output = await PDFDocument.create({ updateMetadata: false }), outputPage = output.addPage([width, height]);
  outputPage.setMediaBox(x, y, width, height); outputPage.setCropBox(x, y, width, height);
  const copier = PDFObjectCopier.for(source.context, output.context);
  const original = output.context.flateStream(pageContent(source, page), {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [x,y,x+width,y+height],
    Resources: copier.copy(page.node.Resources()),
  });
  const marker = output.context.flateStream(CONTENT, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [x,y,x+width,y+height], [VERSION]: 1,
    Resources: { XObject: { [ORIGINAL]: output.context.register(original) } },
  });
  outputPage.node.set(name('Resources'), output.context.obj({ XObject: { EPDFWRAP: output.context.register(marker) } }));
  outputPage.node.set(name('Contents'), output.context.register(output.context.flateStream(IMPORT)));
  return new Uint8Array(await output.save({ useObjectStreams: false }));
}
