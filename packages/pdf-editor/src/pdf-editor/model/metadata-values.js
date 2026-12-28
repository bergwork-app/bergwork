// @ts-check

/** Return readable PDF metadata text without coercing dictionaries to noise. */
export function pdfMetadataText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map(item => pdfMetadataText(item).trim())
    .filter(Boolean)
    .join(', ');
}

/** Normalize the PDF-lib keyword setter's array contract at the write edge. */
export function pdfMetadataKeywords(value) {
  const text = pdfMetadataText(value);
  return text.split(',').map(part => part.trim()).filter(Boolean);
}

const PDF_METADATA_TEXT_FIELDS = Object.freeze(['title', 'author', 'subject', 'keywords', 'creator', 'producer']);

function pdfMetadataDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : '';
}

/**
 * Read the Info fields of a pdf-lib document one by one. pdf-lib's getters
 * throw on a value that is not a PDF string or date (old writers put dates
 * like "Monday, July 30, 2001 9:48:59 AM" into /CreationDate); such a field
 * reads as empty instead of blanking every other field.
 */
export function readPdfLibMetadata(pdf) {
  const read = getter => {
    try { return getter(); } catch { return undefined; }
  };
  return {
    title: pdfMetadataText(read(() => pdf.getTitle())),
    author: pdfMetadataText(read(() => pdf.getAuthor())),
    subject: pdfMetadataText(read(() => pdf.getSubject())),
    keywords: pdfMetadataText(read(() => pdf.getKeywords())),
    creator: pdfMetadataText(read(() => pdf.getCreator())),
    producer: pdfMetadataText(read(() => pdf.getProducer())),
    creationDate: pdfMetadataDate(read(() => pdf.getCreationDate())),
    modificationDate: pdfMetadataDate(read(() => pdf.getModificationDate())),
  };
}

/**
 * Write the editable Info fields into a pdf-lib document and stamp the
 * modification date. With `original` (the fields as the document had them
 * when it was opened) only the fields that differ from it are written, so a
 * field the editor could not read, or did not touch, keeps its bytes.
 */
export function applyPdfLibMetadata(pdf, metadata = {}, original = null, PDFLib = null) {
  const setters = {
    title: value => pdf.setTitle(value),
    author: value => pdf.setAuthor(value),
    subject: value => pdf.setSubject(value),
    // pdf-lib joins the array with spaces; one entry keeps the commas the user typed (N2: "a, b, c" became "a b c").
    keywords: value => pdf.setKeywords([pdfMetadataKeywords(value).join(', ')]),
    creator: value => pdf.setCreator(value),
    producer: value => pdf.setProducer(value),
  };
  const changed = {};
  for (const key of PDF_METADATA_TEXT_FIELDS) {
    const value = pdfMetadataText(metadata?.[key]);
    if (original && value === pdfMetadataText(original[key])) continue;
    setters[key](value);
    changed[key] = key === 'keywords' ? pdfMetadataKeywords(value).join(', ') : value;
  }
  const now = new Date();
  pdf.setModificationDate(now);
  if (PDFLib && Object.keys(changed).length) rewritePdfLibXmp(pdf, PDFLib, changed, now);
}

// XMP ---------------------------------------------------------------------
// The catalog's /Metadata packet mirrors the Info fields; XMP readers (PDF.js,
// Acrobat, file managers) prefer it, and PDF/A requires both to agree. Only
// the packet properties of the edited fields (and the dates that are already
// there) are rewritten; namespaces, other properties and the packet's padding
// stay as they were.

const XMP_RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XMP_NAMESPACES = Object.freeze({
  dc: 'http://purl.org/dc/elements/1.1/',
  pdf: 'http://ns.adobe.com/pdf/1.3/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
});
/** Info field -> XMP property (PDF/A's Info/XMP correspondence). */
const XMP_FIELDS = Object.freeze({
  title: { ns: 'dc', name: 'title', kind: 'alt' },
  author: { ns: 'dc', name: 'creator', kind: 'seq' },
  subject: { ns: 'dc', name: 'description', kind: 'alt' },
  keywords: { ns: 'pdf', name: 'Keywords', kind: 'text' },
  creator: { ns: 'xmp', name: 'CreatorTool', kind: 'text' },
  producer: { ns: 'pdf', name: 'Producer', kind: 'text' },
});

function xmlEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function regexEscape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function xmpPrefix(xml, uri) {
  const match = new RegExp(`xmlns:([A-Za-z_][\\w.-]*)\\s*=\\s*["']${regexEscape(uri)}["']`).exec(xml);
  return match ? match[1] : null;
}

function xmpDate(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Replace one property's value in an XMP packet. Element form
 * (`<dc:title>…</dc:title>`, also self-closed) and attribute form
 * (`<rdf:Description pdf:Keywords="…">`) are both handled. Returns the new
 * text, or null when the property is not in the packet.
 */
function replaceXmpProperty(xml, qname, rdf, kind, value) {
  const name = regexEscape(qname);
  const body = kind === 'alt'
    ? `<${rdf}:Alt><${rdf}:li xml:lang="x-default">${xmlEscape(value)}</${rdf}:li></${rdf}:Alt>`
    : kind === 'seq'
      ? `<${rdf}:Seq><${rdf}:li>${xmlEscape(value)}</${rdf}:li></${rdf}:Seq>`
      : xmlEscape(value);
  const element = new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>[\\s\\S]*?</${name}\\s*>)`);
  const elementMatch = element.exec(xml);
  if (elementMatch) {
    const attrs = (elementMatch[1] || '').replace(/\s*\/$/, '');
    return xml.slice(0, elementMatch.index) + `<${qname}${attrs}>${body}</${qname}>` + xml.slice(elementMatch.index + elementMatch[0].length);
  }
  if (kind !== 'text') return null;
  const attribute = new RegExp(`(<${regexEscape(rdf)}:Description\\b[^>]*?\\s${name}\\s*=\\s*)("[^"]*"|'[^']*')`);
  const attributeMatch = attribute.exec(xml);
  if (!attributeMatch) return null;
  return xml.slice(0, attributeMatch.index) + attributeMatch[1] + `"${body}"` + xml.slice(attributeMatch.index + attributeMatch[0].length);
}

/**
 * Rewrite the edited fields of an XMP packet (text). `fields` maps Info
 * field names (title, author, subject, keywords, creator, producer) to their
 * new text; `date` updates xmp:ModifyDate/xmp:MetadataDate where present.
 * A missing property is added (non-empty values only) in a new
 * rdf:Description, so Info and XMP agree as PDF/A requires. The packet keeps
 * its byte length when the trailing padding allows it. Returns null when the
 * text is not an RDF packet.
 */
export function rewriteXmpPacket(xml, fields = {}, date = null) {
  const rdf = xmpPrefix(xml, XMP_RDF);
  if (!rdf || !new RegExp(`</${regexEscape(rdf)}:RDF\\s*>`).test(xml)) return null;
  const originalLength = new TextEncoder().encode(xml).length;
  let next = xml;
  const missing = [];
  for (const [field, value] of Object.entries(fields)) {
    const spec = XMP_FIELDS[field];
    if (!spec) continue;
    const prefix = xmpPrefix(next, XMP_NAMESPACES[spec.ns]);
    const replaced = prefix ? replaceXmpProperty(next, `${prefix}:${spec.name}`, rdf, spec.kind, value) : null;
    if (replaced !== null) next = replaced;
    else if (value) missing.push({ spec, value });
  }
  if (date) {
    const prefix = xmpPrefix(next, XMP_NAMESPACES.xmp);
    for (const name of prefix ? ['ModifyDate', 'MetadataDate'] : []) {
      next = replaceXmpProperty(next, `${prefix}:${name}`, rdf, 'text', xmpDate(date)) ?? next;
    }
  }
  if (missing.length) {
    const about = new RegExp(`<${regexEscape(rdf)}:Description\\b[^>]*?\\s${regexEscape(rdf)}:about\\s*=\\s*("[^"]*"|'[^']*')`).exec(next)?.[1] ?? '""';
    const namespaces = [...new Set(missing.map(item => item.spec.ns))]
      .map(ns => ` xmlns:fw${ns}="${XMP_NAMESPACES[ns]}"`).join('');
    const properties = missing.map(({ spec, value }) => {
      const qname = `fw${spec.ns}:${spec.name}`;
      return replaceXmpProperty(`<${qname}></${qname}>`, qname, rdf, spec.kind, value);
    }).join('');
    const description = `<${rdf}:Description ${rdf}:about=${about}${namespaces}>${properties}</${rdf}:Description>\n`;
    const close = new RegExp(`</${regexEscape(rdf)}:RDF\\s*>`).exec(next);
    next = next.slice(0, close.index) + description + next.slice(close.index);
  }
  // Keep the packet's size: take the growth out of (or give the shrink to)
  // the whitespace padding in front of the closing xpacket instruction.
  const trailer = /(\s*)(<\?xpacket\s+end\s*=[^?]*\?>\s*)$/.exec(next);
  if (trailer) {
    const delta = new TextEncoder().encode(next).length - originalLength;
    const padding = trailer[1];
    const keep = Math.max(1, padding.length - delta);
    const nextPadding = keep <= padding.length ? padding.slice(padding.length - keep) : ' '.repeat(keep - padding.length) + padding;
    next = next.slice(0, trailer.index) + nextPadding + trailer[2];
  }
  return next;
}

/** Rewrite the catalog's XMP packet of a pdf-lib document in place (see rewriteXmpPacket). */
export function rewritePdfLibXmp(pdf, PDFLib, fields, date = null) {
  try {
    if (pdf.isEncrypted) return false;
    const key = PDFLib.PDFName.of('Metadata');
    const entry = pdf.catalog.get(key);
    const stream = entry instanceof PDFLib.PDFRef ? pdf.context.lookup(entry) : entry;
    if (!(stream instanceof PDFLib.PDFRawStream)) return false;
    const xml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(PDFLib.decodePDFRawStream(stream).decode());
    const next = rewriteXmpPacket(xml, fields, date);
    if (next === null || next === xml) return false;
    const dict = stream.dict.clone(pdf.context);
    dict.delete(PDFLib.PDFName.of('Filter'));
    dict.delete(PDFLib.PDFName.of('DecodeParms'));
    const replacement = PDFLib.PDFRawStream.of(dict, new TextEncoder().encode(next));
    if (entry instanceof PDFLib.PDFRef) pdf.context.assign(entry, replacement);
    else pdf.catalog.set(key, replacement);
    return true;
  } catch {
    // An unreadable packet (unknown filter, not UTF-8) stays as it was.
    return false;
  }
}
