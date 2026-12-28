// What a PDF carries besides its pages: attached files and document properties. Redacting a page does not touch them
// (an electronic invoice holds the whole invoice once more as XML), so saving a redacted document asks about them and
// Find and redact searches them.
import { deleteUnreachableObjects } from './redacted-form-fields.js';
import { textContainsQuery } from './redaction-geometry.js';

const PROPERTY_LABELS = { title: 'Title', author: 'Author', subject: 'Subject', keywords: 'Keywords' };
// Info entries and XMP properties that say how the file was made, not what it is about.
const TECHNICAL_INFO = new Set(['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Trapped']);
const TECHNICAL_XMP = new Set(['creatortool', 'producer', 'createdate', 'modifydate', 'metadatadate', 'format', 'trapped', 'pdfversion', 'date']);
// Whole groups of them: XML's own attributes, ids and history, the PDF/A and PDF/UA marks, the frame of an electronic invoice.
const TECHNICAL_PREFIX = /^(xmlns|xml|rdf|x|xmpMM|stEvt|stRef|pdfaid|pdfuaid|pdfxid|pdfa[A-Z]\w*|fx|zf)$/u;
// XMP's names of the four properties above: they count once, from the document's own values.
const STANDARD_XMP = { title: 'title', creator: 'author', description: 'subject', subject: 'keywords', keywords: 'keywords' };

function reader(PDFLib, pdf) {
  const { PDFArray, PDFDict, PDFRef, PDFStream } = PDFLib;
  const name = key => PDFLib.PDFName.of(key);
  const lookup = value => (value instanceof PDFRef ? pdf.context.lookup(value) : value);
  const get = (dict, key) => lookup(dict.get(name(key)));
  const text = value => {
    const found = lookup(value);
    try { return typeof found?.decodeText === 'function' ? found.decodeText() : ''; } catch { return ''; }
  };
  const isDict = value => value instanceof PDFDict;
  const isArray = value => value instanceof PDFArray;
  /** Every dictionary the document still refers to, with its reference (null for one written in place). */
  const dictionaries = () => {
    const found = [], seen = new Set(), { trailerInfo } = pdf.context;
    const stack = [[trailerInfo.Root, null], [trailerInfo.Info, null]];
    while (stack.length) {
      const [value, ref] = stack.pop();
      if (value instanceof PDFRef) {
        const key = value.toString();
        if (!seen.has(key)) { seen.add(key); stack.push([pdf.context.lookup(value), value]); }
      } else if (isArray(value)) {
        for (let index = 0; index < value.size(); index += 1) stack.push([value.get(index), null]);
      } else {
        const dict = value instanceof PDFStream ? value.dict : value;
        if (!isDict(dict)) continue;
        found.push({ dict, ref });
        for (const [, child] of dict.entries()) stack.push([child, null]);
      }
    }
    return found;
  };
  return { name, lookup, get, text, isDict, isArray, dictionaries };
}

function streamBytes(PDFLib, stream) {
  try {
    return stream instanceof PDFLib.PDFRawStream ? PDFLib.decodePDFRawStream(stream).decode() : stream.getContents();
  } catch {
    return null; // A filter pdf-lib does not know.
  }
}

function fileKey(fileName, bytes) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += 1) hash = Math.imul(hash ^ bytes[index], 0x01000193);
  return `${fileName}:${bytes.length}:${(hash >>> 0).toString(16)}`;
}

/** The attached files: the document's own, those of a paperclip comment, and files embedded in any other place. */
export function attachmentsOfPdf(PDFLib, pdf) {
  const { name, get, text, isDict, dictionaries } = reader(PDFLib, pdf);
  const files = new Map();
  for (const { dict, ref } of dictionaries()) {
    const embedded = get(dict, 'EF');
    if (!isDict(embedded)) continue;
    const stream = ['UF', 'F', 'Unix', 'Mac', 'DOS'].map(key => get(embedded, key)).find(value => value instanceof PDFLib.PDFStream);
    if (!stream) continue;
    const bytes = streamBytes(PDFLib, stream);
    const fileName = text(dict.get(name('UF'))) || text(dict.get(name('F'))) || 'Unnamed file';
    const key = fileKey(fileName, bytes || stream.getContents());
    const file = files.get(key) || { key, name: fileName, bytes, specs: [] };
    file.specs.push({ dict, ref });
    files.set(key, file);
  }
  return [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Takes attached files out, with their content: `keys` from attachmentsOfPdf, or 'all'. Returns how many went. A paperclip
 * comment goes with its file.
 */
export function removeAttachmentsFromPdf(PDFLib, pdf, keys) {
  const { name, lookup, get, isDict, isArray, dictionaries } = reader(PDFLib, pdf);
  const files = attachmentsOfPdf(PDFLib, pdf);
  const leaving = files.filter(file => keys === 'all' || keys.includes(file.key));
  if (!leaving.length) return 0;
  const specs = new Set(leaving.flatMap(file => file.specs.map(spec => spec.dict)));
  const isLeaving = value => specs.has(lookup(value));
  const all = dictionaries();
  const clips = new Set(all.filter(({ dict }) => String(get(dict, 'Subtype')) === '/FileAttachment' && isLeaving(dict.get(name('FS'))))
    .map(({ dict }) => dict));
  const leavesPage = value => {
    const annotation = lookup(value);
    return clips.has(annotation) || (isDict(annotation) && String(get(annotation, 'Subtype')) === '/Popup' && clips.has(get(annotation, 'Parent')));
  };
  const prune = (array, leaves) => {
    for (let index = array.size() - 1; index >= 0; index -= 1) if (leaves(array.get(index))) array.remove(index);
  };
  for (const { dict } of all) {
    const related = get(dict, 'AF');
    if (isArray(related)) {
      prune(related, isLeaving);
      if (!related.size()) dict.delete(name('AF'));
    } else if (isLeaving(related)) dict.delete(name('AF'));
    const annotations = get(dict, 'Annots');
    if (isArray(annotations) && clips.size) prune(annotations, leavesPage);
  }
  const names = get(pdf.catalog, 'Names');
  if (isDict(names) && isDict(get(names, 'EmbeddedFiles'))) {
    const kept = [], seen = new Set();
    const collect = node => {
      const dict = lookup(node);
      if (!isDict(dict) || seen.has(dict)) return;
      seen.add(dict);
      const pairs = get(dict, 'Names'), kids = get(dict, 'Kids');
      if (isArray(pairs)) for (let index = 0; index + 1 < pairs.size(); index += 2) if (!isLeaving(pairs.get(index + 1))) kept.push(pairs.get(index), pairs.get(index + 1));
      if (isArray(kids)) for (let index = 0; index < kids.size(); index += 1) collect(kids.get(index));
    };
    collect(names.get(name('EmbeddedFiles')));
    if (kept.length) names.set(name('EmbeddedFiles'), pdf.context.obj({ Names: kept }));
    else names.delete(name('EmbeddedFiles'));
  }
  // A portfolio without its files would open as an empty list instead of its page.
  if (leaving.length === files.length) pdf.catalog.delete(name('Collection'));
  // Whatever else still points at one of them (a tag, a media annotation) finds an empty entry.
  for (const { dict } of leaving.flatMap(file => file.specs)) for (const [key] of [...dict.entries()]) dict.delete(key);
  for (const clip of clips) for (const [key] of [...clip.entries()]) clip.delete(key);
  deleteUnreachableObjects(PDFLib, pdf);
  return leaving.length;
}

const xmlText = value => value.replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(parseInt(hex, 16) || 32))
  .replace(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code) || 32))
  .replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&amp;/gu, '&');

/** The properties of an XMP packet that tell something about the content, by their local name (in lower case). */
export function xmpPropertyNames(packet) {
  const found = new Set(), open = [];
  const add = (property, value) => {
    const [prefix, local = prefix] = property.split(':');
    if (!TECHNICAL_PREFIX.test(prefix) && xmlText(value).trim() && !TECHNICAL_XMP.has(local.toLowerCase())) found.add(local.toLowerCase());
  };
  for (const [, closing, tag, attributes = '', selfClosing, content] of
    String(packet || '').matchAll(/<(\/?)([\w.-]+:[\w.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>([^<]*)/gu)) {
    if (closing) {
      if (open[open.length - 1] === tag) open.pop();
      continue;
    }
    for (const [, key, quoted] of attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/gu)) {
      add(key, quoted.slice(1, -1));
    }
    if (selfClosing) continue;
    open.push(tag);
    const property = [...open].reverse().find(item => !/^(rdf|x):/u.test(item));
    if (property) add(property, content);
  }
  return [...found];
}

/** What a PDF carries: { attachments, info: [{ key, label, value }], xmp: [property names] }. */
export function readCarriedContent(PDFLib, pdf) {
  const { get, text, isDict, lookup } = reader(PDFLib, pdf);
  const properties = [];
  const info = lookup(pdf.context.trailerInfo.Info);
  if (isDict(info)) {
    for (const [key, value] of info.entries()) {
      const label = key.decodeText();
      if (!TECHNICAL_INFO.has(label) && text(value).trim()) properties.push({ key: `info:${label}`, label, value: text(value).trim() });
    }
  }
  const packet = get(pdf.catalog, 'Metadata');
  const bytes = packet instanceof PDFLib.PDFStream ? streamBytes(PDFLib, packet) : null;
  return { attachments: attachmentsOfPdf(PDFLib, pdf).map(({ key, name, bytes: content }) => ({ key, name, bytes: content })), info: properties,
    xmp: xmpPropertyNames(bytes ? new TextDecoder().decode(bytes) : '') };
}

/** The attached files of these PDFs that go along; `removed`: 'all' or the keys already left out. */
export function carriedAttachments(read, removed) {
  if (removed === 'all') return [];
  const files = new Map(read.flatMap(item => item.attachments).map(file => [file.key, file]));
  for (const key of removed || []) files.delete(key);
  return [...files.values()];
}

/** The document properties a saved file still tells: [{ key, label, value }]. `metadata`: the document's current values. */
export function carriedProperties(read, metadata = {}, originalMetadata = null) {
  const properties = [...Object.entries(PROPERTY_LABELS)
    .map(([key, label]) => ({ key, label, value: String(metadata?.[key] || '').trim() })).filter(item => item.value),
  ...read.flatMap(item => item.info)];
  const shown = new Set(properties.map(item => item.key));
  const others = [...new Set(read.flatMap(item => item.xmp))].filter(item => {
    const key = STANDARD_XMP[item];
    // A value emptied here is emptied in the packet too; one only the packet has stays in the file.
    return !key || (!shown.has(key) && !String(originalMetadata?.[key] || '').trim());
  });
  if (others.length) properties.push({ key: 'xmp', label: 'XMP metadata', value: others.join(', ') });
  return properties;
}

/** The data file of an electronic invoice (ZUGFeRD, Factur-X, XRechnung, Order-X). */
export const isInvoiceData = file => /^(factur-?x|zugferd|xrechnung|order-?x|cii|ubl).*\.xml$/iu.test(file.name);

/** The text of an attached file, or null when it is not a text file and cannot be searched here. */
export function attachmentText(file) {
  const bytes = file?.bytes;
  if (!bytes) return null;
  let text = '';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    const start = String.fromCharCode(...bytes.subarray(0, 5));
    if (/^(%PDF-|PK|\{\\rtf)/u.test(start) || bytes.includes(0)) return null;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  }
  return /^\s*</u.test(text) ? `${xmlText(text.replace(/<[^>]*>/gu, ' '))} ${text}` : text;
}

/** "1.234,50" as a data file writes it: "1234.50". */
function plainNumber(query) {
  const digits = String(query).trim().replace(/[\s€$£']/gu, '');
  const [, whole, decimals] = /^(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/u.exec(digits) || [];
  return whole ? `${whole.replace(/[.,]/gu, '')}${decimals ? `.${decimals}` : ''}` : '';
}

/** Which attached files hold the query, which cannot be searched and which do not show it. */
export function searchAttachments(files, query, options = {}) {
  const number = plainNumber(query);
  const result = { found: [], unsearchable: [], without: [] };
  for (const file of files) {
    const text = attachmentText(file);
    const holds = text !== null && (textContainsQuery(text, query, options) || (number && textContainsQuery(text, number, { wholeWord: true })));
    result[text === null ? 'unsearchable' : holds ? 'found' : 'without'].push({ key: file.key, name: file.name });
  }
  return result;
}
