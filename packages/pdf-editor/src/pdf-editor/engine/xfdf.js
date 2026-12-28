// XFDF (ISO 19444-1, Adobe XFDF 3.0) export and import of annotations.
//
// Export (pdf-lib, read-only) writes every markup annotation with its geometry, colours, author, dates, replies
// (inreplyto) and review states, measurements with their <measure>. Import turns the annotations of an XFDF file into
// native annotation.set payloads (xfdfAnnotationWrites; the worker writes them into the live document in one
// transaction, PDF-C1), skipping names that are already there; each gets an appearance, so it shows in every viewer;
// replies attach to their parents by name.

import {
  colorComponents, hex, measurementAppearance, n, name, numbers, pageAnnots, pdfDate, plainPdfValue, randomId, text,
} from './measure-annotations.js';
import { shapeAppearance, stampAppearance, wrapText } from './markup-annotations.js';
import { OWN_APPEARANCE_RESOURCES, REPLY_FLAGS, entriesSyntax } from './native-annotation-writes.js';
import { pdfName, toPdfSyntax } from './pdf-syntax.js';
import { annotationName } from '../brand.js';

// ---------------------------------------------------------------------------------------------------------------
// Minimal XML (enough for XFDF: elements, attributes, text, CDATA, entities; no DTDs)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = value => String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, code) => {
  if (code[0] === '#') {
    const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(point) ? String.fromCodePoint(point) : match;
  }
  return ENTITIES[code.toLowerCase()] ?? match;
});
const escapeXml = value => String(value ?? '').replace(/[&<>"]/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
  // Characters XML 1.0 cannot carry.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '');

/** Parse XML into { name, attributes, children, text }. Throws on malformed input. */
export function parseXml(source) {
  const xml = String(source).replace(/^\uFEFF/u, '');
  const root = { name: '#document', attributes: {}, children: [], text: '' };
  const stack = [root];
  let index = 0;
  const top = () => stack[stack.length - 1];
  while (index < xml.length) {
    const lt = xml.indexOf('<', index);
    if (lt < 0) { top().text += decodeEntities(xml.slice(index)); break; }
    if (lt > index) top().text += decodeEntities(xml.slice(index, lt));
    if (xml.startsWith('<!--', lt)) { const end = xml.indexOf('-->', lt + 4); if (end < 0) throw new Error('Unclosed XML comment.'); index = end + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { const end = xml.indexOf(']]>', lt + 9); if (end < 0) throw new Error('Unclosed CDATA.'); top().text += xml.slice(lt + 9, end); index = end + 3; continue; }
    if (xml.startsWith('<?', lt)) { const end = xml.indexOf('?>', lt + 2); if (end < 0) throw new Error('Unclosed XML declaration.'); index = end + 2; continue; }
    if (xml.startsWith('<!', lt)) { const end = xml.indexOf('>', lt + 2); if (end < 0) throw new Error('Unclosed XML declaration.'); index = end + 1; continue; }
    // The tag ends at the first '>' outside a quoted attribute value.
    let close = -1;
    for (let cursor = lt + 1, quote = ''; cursor < xml.length; cursor += 1) {
      const char = xml[cursor];
      if (quote) { if (char === quote) quote = ''; continue; }
      if (char === '"' || char === "'") quote = char;
      else if (char === '>') { close = cursor; break; }
    }
    if (close < 0) throw new Error('Unclosed XML tag.');
    let tag = xml.slice(lt + 1, close);
    if (tag.startsWith('/')) {
      const closing = tag.slice(1).trim().replace(/^.*:/u, '');
      const node = stack.pop();
      if (!node || node === root || node.name !== closing) throw new Error(`Unexpected </${closing}>.`);
      index = close + 1;
      continue;
    }
    const selfClosing = tag.endsWith('/');
    if (selfClosing) tag = tag.slice(0, -1);
    const nameMatch = /^\s*([^\s/>]+)/u.exec(tag);
    if (!nameMatch) throw new Error('XML tag without a name.');
    const node = { name: nameMatch[1].replace(/^.*:/u, ''), attributes: {}, children: [], text: '' };
    for (const match of tag.slice(nameMatch[0].length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/gu)) {
      node.attributes[match[1].replace(/^xml:/u, 'xml:')] = decodeEntities(match[3] ?? match[4] ?? '');
    }
    top().children.push(node);
    if (!selfClosing) stack.push(node);
    index = close + 1;
  }
  if (stack.length !== 1) throw new Error(`Unclosed <${top().name}>.`);
  return root;
}

const child = (node, tag) => node?.children?.find(item => item.name === tag) || null;
const allText = node => (node ? node.text + node.children.map(allText).join('') : '');

// ---------------------------------------------------------------------------------------------------------------
// Export

const ELEMENT_FOR_SUBTYPE = {
  Text: 'text', FreeText: 'freetext', Line: 'line', Square: 'square', Circle: 'circle', Polygon: 'polygon',
  PolyLine: 'polyline', Highlight: 'highlight', Underline: 'underline', Squiggly: 'squiggly', StrikeOut: 'strikeout',
  Stamp: 'stamp', Caret: 'caret', Ink: 'ink', FileAttachment: 'fileattachment', Sound: 'sound', Redact: 'redact',
};
const FLAG_NAMES = [[1, 'invisible'], [2, 'hidden'], [4, 'print'], [8, 'nozoom'], [16, 'norotate'], [32, 'noview'],
  [64, 'readonly'], [128, 'locked'], [256, 'togglenoview'], [512, 'lockedcontents']];
const hexColor = values => (values?.length === 3
  ? `#${values.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}` : '');
const pointsAttr = values => {
  const out = [];
  for (let index = 0; index + 1 < values.length; index += 2) out.push(`${n(values[index])},${n(values[index + 1])}`);
  return out.join(';');
};

function measureXml(PDFLib, context, dict) {
  const measure = plainPdfValue(PDFLib, context, dict.get(PDFLib.PDFName.of('Measure')));
  if (!measure || measure.Subtype && measure.Subtype !== 'RL') return '';
  const format = (tag, entry) => (entry ? `<${tag} d="${escapeXml(entry.D ?? 100)}" c="${escapeXml(entry.C ?? 1)}" u="${escapeXml(entry.U ?? '')}" f="${escapeXml(entry.F ?? 'D')}"/>` : '');
  return `<measure rateValue="${escapeXml(measure.R || '')}">${format('axis', measure.X?.[0])}${format('distance', measure.D?.[0])}${format('area', measure.A?.[0])}</measure>`;
}

/** XFDF text of every markup annotation in the document. `fileName` goes into <f href>. */
export function exportXfdfFromDocument(PDFLib, document, { fileName = '' } = {}) {
  const parts = [];
  const nameOf = new Map();
  const context = document.context;
  // Names first, so replies can point to them.
  document.getPages().forEach(page => {
    for (const item of pageAnnots(PDFLib, page)?.asArray() || []) {
      if (!(item instanceof PDFLib.PDFRef)) continue;
      const dict = context.lookup(item);
      if (!(dict instanceof PDFLib.PDFDict)) continue;
      let nm = text(PDFLib, dict, 'NM');
      if (!nm) nm = `${annotationName('xfdf')}${item.objectNumber}-${item.generationNumber}`;
      nameOf.set(`${item.objectNumber} ${item.generationNumber}`, nm);
    }
  });
  document.getPages().forEach((page, pageIndex) => {
    for (const item of pageAnnots(PDFLib, page)?.asArray() || []) {
      const dict = context.lookup(item);
      if (!(dict instanceof PDFLib.PDFDict)) continue;
      const subtype = name(PDFLib, dict, 'Subtype');
      const tag = ELEMENT_FOR_SUBTYPE[subtype];
      if (!tag) continue;
      const attrs = { page: pageIndex };
      const rect = numbers(PDFLib, dict, 'Rect');
      if (rect) attrs.rect = rect.map(n).join(',');
      const nm = item instanceof PDFLib.PDFRef ? nameOf.get(`${item.objectNumber} ${item.generationNumber}`) : text(PDFLib, dict, 'NM');
      if (nm) attrs.name = nm;
      const flagValue = context.lookup(dict.get(PDFLib.PDFName.of('F')));
      const flags = flagValue instanceof PDFLib.PDFNumber ? flagValue.asNumber() : 0;
      if (flags) attrs.flags = FLAG_NAMES.filter(([bit]) => flags & bit).map(([, label]) => label).join(',');
      for (const [key, attr] of [['T', 'title'], ['Subj', 'subject'], ['M', 'date'], ['CreationDate', 'creationdate']]) {
        const value = text(PDFLib, dict, key);
        if (value) attrs[attr] = value;
      }
      const color = hexColor(numbers(PDFLib, dict, 'C'));
      if (color) attrs.color = color;
      const interior = hexColor(numbers(PDFLib, dict, 'IC'));
      if (interior) attrs['interior-color'] = interior;
      const opacity = context.lookup(dict.get(PDFLib.PDFName.of('CA')));
      if (opacity instanceof PDFLib.PDFNumber && opacity.asNumber() !== 1) attrs.opacity = opacity.asNumber();
      const border = dict.lookup(PDFLib.PDFName.of('BS'));
      const width = border instanceof PDFLib.PDFDict ? context.lookup(border.get(PDFLib.PDFName.of('W'))) : null;
      if (width instanceof PDFLib.PDFNumber) attrs.width = width.asNumber();
      const effect = dict.lookup(PDFLib.PDFName.of('BE'));
      if (effect instanceof PDFLib.PDFDict && name(PDFLib, effect, 'S') === 'C') {
        attrs.style = 'cloudy';
        const intensity = context.lookup(effect.get(PDFLib.PDFName.of('I')));
        attrs.intensity = intensity instanceof PDFLib.PDFNumber ? intensity.asNumber() : 1;
      }
      const intent = name(PDFLib, dict, 'IT');
      if (intent) attrs.intent = intent;
      const irt = dict.get(PDFLib.PDFName.of('IRT'));
      if (irt instanceof PDFLib.PDFRef && nameOf.has(`${irt.objectNumber} ${irt.generationNumber}`)) {
        attrs.inreplyto = nameOf.get(`${irt.objectNumber} ${irt.generationNumber}`);
        attrs.replyType = name(PDFLib, dict, 'RT') === 'Group' ? 'group' : 'reply';
      }
      const state = text(PDFLib, dict, 'State');
      if (state) { attrs.state = state; attrs.statemodel = text(PDFLib, dict, 'StateModel') || 'Review'; }
      const fringe = numbers(PDFLib, dict, 'RD');
      if (fringe) attrs.fringe = fringe.map(n).join(',');
      let body = '';
      if (subtype === 'Text' || subtype === 'Stamp') {
        const icon = name(PDFLib, dict, 'Name');
        if (icon) attrs.icon = icon;
      }
      if (subtype === 'Line') {
        const line = numbers(PDFLib, dict, 'L');
        if (line) { attrs.start = `${n(line[0])},${n(line[1])}`; attrs.end = `${n(line[2])},${n(line[3])}`; }
        const endings = dict.lookup(PDFLib.PDFName.of('LE'));
        if (endings instanceof PDFLib.PDFArray) {
          const [head, tail] = endings.asArray().map(value => (value instanceof PDFLib.PDFName ? value.decodeText() : 'None'));
          attrs.head = head; attrs.tail = tail;
        }
        if (dict.lookup(PDFLib.PDFName.of('Cap')) === PDFLib.PDFBool.True) attrs.caption = 'yes';
      }
      if (subtype === 'Polygon' || subtype === 'PolyLine') {
        body += `<vertices>${pointsAttr(numbers(PDFLib, dict, 'Vertices') || [])}</vertices>`;
      }
      if (subtype === 'Ink') {
        const list = dict.lookup(PDFLib.PDFName.of('InkList'));
        const gestures = list instanceof PDFLib.PDFArray ? list.asArray().map(stroke => {
          const values = context.lookup(stroke);
          return values instanceof PDFLib.PDFArray ? values.asArray().map(value => context.lookup(value)).map(value => (value instanceof PDFLib.PDFNumber ? value.asNumber() : 0)) : [];
        }) : [];
        body += `<inklist>${gestures.map(values => `<gesture>${pointsAttr(values)}</gesture>`).join('')}</inklist>`;
      }
      if (['Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Redact'].includes(subtype)) {
        const quads = numbers(PDFLib, dict, 'QuadPoints');
        if (quads) attrs.coords = quads.map(n).join(',');
      }
      if (subtype === 'FreeText') {
        const callout = numbers(PDFLib, dict, 'CL');
        if (callout) attrs.callout = callout.map(n).join(',');
        const head = name(PDFLib, dict, 'LE');
        if (head) attrs.head = head;
        const da = text(PDFLib, dict, 'DA');
        if (da) body += `<defaultappearance>${escapeXml(da)}</defaultappearance>`;
      }
      body += measureXml(PDFLib, context, dict);
      const contents = text(PDFLib, dict, 'Contents');
      if (contents) body = `<contents>${escapeXml(contents)}</contents>${body}`;
      const attrText = Object.entries(attrs).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
      parts.push(`<${tag}${attrText}>${body}</${tag}>`);
    }
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n<annots>\n${parts.join('\n')}\n</annots>\n${fileName ? `<f href="${escapeXml(fileName)}"/>\n` : ''}</xfdf>\n`;
}

export async function exportXfdf(PDFLib, bytes, options = {}) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  return exportXfdfFromDocument(PDFLib, document, options);
}

// ---------------------------------------------------------------------------------------------------------------
// Import

const SUBTYPE_FOR_ELEMENT = Object.fromEntries(Object.entries(ELEMENT_FOR_SUBTYPE).map(([subtype, tag]) => [tag, subtype]));
const numberList = value => String(value || '').split(/[\s,;]+/u).filter(Boolean).map(Number).filter(Number.isFinite);
const pointList = value => {
  const values = numberList(value);
  const points = [];
  for (let index = 0; index + 1 < values.length; index += 2) points.push({ x: values[index], y: values[index + 1] });
  return points;
};
const colorFromHex = value => (/^#?[0-9a-f]{6}$/iu.test(String(value || '')) ? colorComponents(String(value).replace(/^#?/u, '#')) : null);

function flagsFrom(value) {
  if (!value) return 4;
  return String(value).split(/[\s,]+/u).reduce((sum, label) => sum | (FLAG_NAMES.find(([, name2]) => name2 === label.toLowerCase())?.[0] || 0), 0);
}

function ellipseOps(rect, inset) {
  const [l, b, r, t] = [rect[0] + inset, rect[1] + inset, rect[2] - inset, rect[3] - inset];
  const cx = (l + r) / 2, cy = (b + t) / 2, rx = (r - l) / 2, ry = (t - b) / 2, k = 0.5522847498;
  return `${n(cx + rx)} ${n(cy)} m ${n(cx + rx)} ${n(cy + ry * k)} ${n(cx + rx * k)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c ` +
    `${n(cx - rx * k)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * k)} ${n(cx - rx)} ${n(cy)} c ` +
    `${n(cx - rx)} ${n(cy - ry * k)} ${n(cx - rx * k)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c ` +
    `${n(cx + rx * k)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * k)} ${n(cx + rx)} ${n(cy)} c h`;
}

/** An appearance { content, rect, resources? } for an imported annotation, or null to let the viewer draw it. */
function importedAppearance(subtype, node, dict, { rect, color, interior, width, contents, fontSize = 10, rotation = 0 }) {
  const rgb = color || [0.88, 0.19, 0.19];
  const stroke = `${rgb.map(n).join(' ')} RG ${n(width)} w 1 J 1 j`;
  const fill = interior ? `${interior.map(n).join(' ')} rg` : '';
  if (!rect) return null;
  if (subtype === 'Square') {
    const inset = width / 2;
    return { content: `${stroke} ${fill} ${n(rect[0] + inset)} ${n(rect[1] + inset)} ${n(rect[2] - rect[0] - width)} ${n(rect[3] - rect[1] - width)} re ${interior ? 'B' : 'S'}`, rect };
  }
  if (subtype === 'Circle') return { content: `${stroke} ${fill} ${ellipseOps(rect, width / 2)} ${interior ? 'B' : 'S'}`, rect };
  if (subtype === 'Ink') {
    const gestures = (child(node, 'inklist')?.children || []).map(gesture => pointList(allText(gesture)));
    const path = gestures.filter(points => points.length).map(points => points.map((point, index) => `${n(point.x)} ${n(point.y)} ${index ? 'l' : 'm'}`).join(' ')).join(' ');
    return path ? { content: `${stroke} ${path} S`, rect } : null;
  }
  if (['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].includes(subtype)) {
    const quads = numberList(node.attributes.coords);
    const ops = [];
    for (let index = 0; index + 7 < quads.length; index += 8) {
      const [x1, y1, x2, y2, x3, y3, x4, y4] = quads.slice(index, index + 8);
      if (subtype === 'Highlight') ops.push(`${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l ${n(x4)} ${n(y4)} l ${n(x3)} ${n(y3)} l h f`);
      else {
        const height = Math.abs(y1 - y3);
        const y = subtype === 'StrikeOut' ? (y1 + y3) / 2 : Math.min(y3, y4) + height * 0.08;
        ops.push(`${n(Math.min(x1, x3))} ${n(y)} m ${n(Math.max(x2, x4))} ${n(y)} l S`);
      }
    }
    if (!ops.length) return null;
    return subtype === 'Highlight'
      ? { content: `/GSm gs ${rgb.map(n).join(' ')} rg ${ops.join(' ')}`, rect, resources: { ExtGState: { GSm: { Type: 'ExtGState', BM: 'Multiply', ca: 1 } } } }
      : { content: `${rgb.map(n).join(' ')} RG ${n(Math.max(0.5, width))} w ${ops.join(' ')}`, rect };
  }
  if (subtype === 'Line') {
    const start = pointList(node.attributes.start)[0], end = pointList(node.attributes.end)[0];
    if (!start || !end) return null;
    if (child(node, 'measure')) {
      const appearance = measurementAppearance('distance', [start, end], contents || '', { color: hexFromRgb(rgb), width }, { rotation });
      return { content: appearance.content, rect: appearance.rect, resources: 'measure' };
    }
    return { content: `${stroke} ${n(start.x)} ${n(start.y)} m ${n(end.x)} ${n(end.y)} l S`, rect };
  }
  if (subtype === 'Polygon' || subtype === 'PolyLine') {
    const points = pointList(allText(child(node, 'vertices')));
    if (points.length < 2) return null;
    if (child(node, 'measure')) {
      const appearance = measurementAppearance(subtype === 'Polygon' ? 'area' : 'perimeter', points, contents || '', { color: hexFromRgb(rgb), width }, { rotation });
      return { content: appearance.content, rect: appearance.rect, resources: 'measure' };
    }
    const kind = subtype === 'PolyLine' ? 'polyline' : node.attributes.style === 'cloudy' ? 'cloud' : 'polygon';
    const appearance = shapeAppearance(kind, points, { color: hexFromRgb(rgb), width });
    return { content: appearance.content, rect: appearance.rect };
  }
  if (subtype === 'Stamp') {
    const label = String(node.attributes.icon || 'Stamp').replace(/^#/u, '').replace(/([a-z])([A-Z])/gu, '$1 $2').toUpperCase();
    const center = { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 };
    const probe = stampAppearance({ label, color: hexFromRgb(rgb), center });
    const scale = Math.min((rect[2] - rect[0]) / (probe.rect[2] - probe.rect[0]), (rect[3] - rect[1]) / (probe.rect[3] - probe.rect[1]), 4);
    const appearance = stampAppearance({ label, color: hexFromRgb(rgb), center, scale: scale > 0 ? scale : 1 });
    return { ...appearance, rect };
  }
  if (subtype === 'FreeText') {
    const fringe = numberList(node.attributes.fringe);
    const box = fringe.length === 4 ? [rect[0] + fringe[0], rect[1] + fringe[1], rect[2] - fringe[2], rect[3] - fringe[3]] : rect;
    const lines = wrapText(contents, Math.max(10, box[2] - box[0] - 6), fontSize);
    const ops = [];
    const callout = pointList(node.attributes.callout);
    if (callout.length >= 2) ops.push(`${stroke} ${callout.map((point, index) => `${n(point.x)} ${n(point.y)} ${index ? 'l' : 'm'}`).join(' ')} S`);
    if (color && node.attributes.intent !== 'FreeTextTypeWriter') ops.push(`${stroke} 1 1 1 rg ${n(box[0])} ${n(box[1])} ${n(box[2] - box[0])} ${n(box[3] - box[1])} re B`);
    ops.push('0 0 0 rg BT', `/Helv ${n(fontSize)} Tf`);
    lines.forEach((line, index) => ops.push(`1 0 0 1 ${n(box[0] + 3)} ${n(box[3] - 3 - fontSize * (index + 0.85) * 1.2 + fontSize * 0.2)} Tm ${hex(line)} Tj`));
    ops.push('ET');
    return { content: ops.join('\n'), rect };
  }
  return null; // Text (note) and others: viewers draw their standard icons
}

const hexOf = rgb => `#${rgb.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}`;

function hexFromRgb(rgb) {
  return `#${rgb.map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`;
}

function measureFromXml(node) {
  const measure = child(node, 'measure');
  if (!measure) return null;
  const format = tag => {
    const entry = child(measure, tag);
    if (!entry) return null;
    return { Type: pdfName('NumberFormat'), C: Number(entry.attributes.c) || 1, D: Number(entry.attributes.d) || 100,
      F: pdfName(entry.attributes.f || 'D'), U: entry.attributes.u || '' };
  };
  const dict = { Type: pdfName('Measure'), Subtype: pdfName('RL'), R: measure.attributes.rateValue || '' };
  for (const [tag, key] of [['axis', 'X'], ['distance', 'D'], ['area', 'A']]) {
    const entry = format(tag);
    if (entry) dict[key] = [entry];
  }
  return dict.X ? dict : null;
}

const NATIVE_SUBTYPES = {
  Text: 'text', FreeText: 'freetext', Line: 'line', Square: 'square', Circle: 'circle', Polygon: 'polygon',
  PolyLine: 'polyline', Highlight: 'highlight', Underline: 'underline', Squiggly: 'squiggly', StrikeOut: 'strikeout',
  Stamp: 'stamp', Caret: 'caret', Ink: 'ink', Redact: 'redact',
};
const HIGHLIGHT_RESOURCES = { ExtGState: { GSm: { Type: pdfName('ExtGState'), BM: pdfName('Multiply'), ca: 1 } } };

/**
 * The annotations of an XFDF document as native annotation.set payloads, in an order where every reply follows its
 * parent: { writes: [{ pageIndex, payload }], skipped }. Names already in the document (`existingNames`: name ->
 * page index) are skipped; a reply links (/IRT) to its parent by name on the same page; each annotation gets an
 * appearance, so it shows in every viewer (a FreeText gets PDFium's own, so its text stays editable).
 */
// `rotationOf(pageIndex)`: the page's /Rotate in degrees, so measurement captions read on screen (BW-MEAS-5).
export function xfdfAnnotationWrites(xfdfText, { existingNames = new Map(), pageCount = 0, now = new Date(), rotationOf = () => 0 } = {}) {
  const root = parseXml(xfdfText);
  const xfdf = child(root, 'xfdf');
  const annots = child(xfdf, 'annots');
  if (!xfdf || !annots) throw new Error('This file is not XFDF (no <xfdf><annots>).');
  const names = existingNames instanceof Map ? new Map(existingNames) : new Map([...(existingNames || [])].map(name => [name, -1]));
  const writes = [];
  let skipped = 0;
  for (const node of annots.children) {
    const subtype = SUBTYPE_FOR_ELEMENT[node.name];
    const pageIndex = Number(node.attributes.page);
    if (!subtype || !NATIVE_SUBTYPES[subtype] || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) { skipped += 1; continue; }
    const given = node.attributes.name || '';
    if (given && names.has(given)) { skipped += 1; continue; }
    const nm = given || `${annotationName('xfdf')}${randomId()}`;
    names.set(nm, pageIndex);
    const rect = numberList(node.attributes.rect);
    const flags = node.attributes.flags ? flagsFrom(node.attributes.flags) : null;
    const entries = { F: flags, NM: nm };
    if (node.attributes.title) entries.T = node.attributes.title;
    if (node.attributes.subject) entries.Subj = node.attributes.subject;
    entries.M = /^D:/u.test(node.attributes.date || '') ? node.attributes.date : pdfDate(now);
    if (/^D:/u.test(node.attributes.creationdate || '')) entries.CreationDate = node.attributes.creationdate;
    const contents = allText(child(node, 'contents'));
    if (contents) entries.Contents = contents;
    const color = colorFromHex(node.attributes.color);
    const interior = colorFromHex(node.attributes['interior-color']);
    if (color && subtype !== 'FreeText') entries.C = color;
    if (interior) entries.IC = interior;
    if (node.attributes.opacity) entries.CA = Number(node.attributes.opacity) || 1;
    const width = Number(node.attributes.width);
    const strokeWidth = Number.isFinite(width) && width >= 0 ? width : 1;
    if (Number.isFinite(width)) entries.BS = { Type: pdfName('Border'), W: width, S: pdfName('S') };
    if (node.attributes.intent) entries.IT = pdfName(node.attributes.intent);
    if (node.attributes.style === 'cloudy') entries.BE = { S: pdfName('C'), I: Number(node.attributes.intensity) || 1 };
    if (node.attributes.fringe) entries.RD = numberList(node.attributes.fringe);
    if (node.attributes.icon) entries.Name = pdfName(node.attributes.icon);
    if (node.attributes.state) {
      entries.State = node.attributes.state;
      entries.StateModel = node.attributes.statemodel || 'Review';
    }
    if (subtype === 'Line') {
      const start = pointList(node.attributes.start)[0], end = pointList(node.attributes.end)[0];
      if (start && end) entries.L = [start.x, start.y, end.x, end.y];
      if (node.attributes.head || node.attributes.tail) entries.LE = [pdfName(node.attributes.head || 'None'), pdfName(node.attributes.tail || 'None')];
      if (node.attributes.caption === 'yes') entries.Cap = true;
    }
    if (subtype === 'Polygon' || subtype === 'PolyLine') {
      entries.Vertices = pointList(allText(child(node, 'vertices'))).flatMap(point => [point.x, point.y]);
    }
    if (subtype === 'Ink') {
      entries.InkList = (child(node, 'inklist')?.children || []).map(gesture => pointList(allText(gesture)).flatMap(point => [point.x, point.y]));
    }
    if (node.attributes.coords) entries.QuadPoints = numberList(node.attributes.coords);
    const measure = measureFromXml(node);
    if (measure) entries.Measure = measure;
    const fontSize = Number(/([\d.]+)\s+Tf/u.exec(allText(child(node, 'defaultappearance')))?.[1]) || 10;
    const payload = { subtypeName: NATIVE_SUBTYPES[subtype] };
    if (subtype === 'FreeText') {
      if (node.attributes.callout) entries.CL = numberList(node.attributes.callout);
      if (node.attributes.head) entries.LE = pdfName(node.attributes.head);
      const textColor = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/u.exec(allText(child(node, 'defaultappearance')));
      const typewriter = node.attributes.intent === 'FreeTextTypeWriter';
      Object.assign(payload, {
        contents: contents || '',
        ...(node.attributes.title ? { title: node.attributes.title } : {}),
        fontSize,
        fontFamily: 4,
        fontColor: textColor ? hexOf(textColor.slice(1, 4).map(Number)) : '#000000',
        backgroundColor: color && !typewriter ? '#ffffff' : 'transparent',
        borderColor: color && !typewriter ? hexOf(color) : 'transparent',
        borderWidth: color && !typewriter ? strokeWidth : 0,
      });
      delete entries.Contents;
      delete entries.T;
    } else {
      const appearance = node.attributes.inreplyto ? null
        : importedAppearance(subtype, node, null, { rect: rect.length === 4 ? rect : null, color, interior, width: strokeWidth, contents, fontSize,
          rotation: rotationOf(pageIndex) });
      if (appearance) {
        payload.appearance = { rect: appearance.rect, content: appearance.content, ...(appearance.texts ? { texts: appearance.texts } : {}),
          resources: toPdfSyntax(appearance.resources && appearance.resources !== 'measure' ? HIGHLIGHT_RESOURCES : OWN_APPEARANCE_RESOURCES) };
      }
      const box = appearance?.rect || (rect.length === 4 ? rect : null);
      if (box) payload.bounds = { left: box[0], bottom: box[1], right: box[2], top: box[3] };
    }
    if (subtype === 'FreeText' && rect.length === 4) payload.bounds = { left: rect[0], bottom: rect[1], right: rect[2], top: rect[3] };
    if (!payload.bounds) { skipped += 1; names.delete(nm); continue; }
    const parent = node.attributes.inreplyto || '';
    writes.push({ pageIndex, payload, entries, parent, reply: Boolean(parent), replyType: node.attributes.replyType });
  }
  // Parents first, so a reply finds its parent on the page; a reply whose parent is not there stays a note.
  const ordered = [...writes.filter(write => !write.reply), ...writes.filter(write => write.reply)];
  return {
    skipped,
    writes: ordered.map(write => {
      const parentPage = write.parent ? names.get(write.parent) : undefined;
      const linked = write.parent && (parentPage === write.pageIndex || parentPage === -1);
      const entries = { ...write.entries };
      // Preserve explicit flags. An orphan or a group member remains visible on the page.
      const threadNote = linked && write.payload.subtypeName === 'text' && write.replyType !== 'group';
      entries.F ??= threadNote ? REPLY_FLAGS : write.reply ? 28 : 4;
      if (linked && !entries.State) entries.RT = pdfName(write.replyType === 'group' ? 'Group' : 'R');
      return {
        pageIndex: write.pageIndex,
        payload: { ...write.payload, entries: entriesSyntax(entries), ...(linked ? { inReplyTo: { name: write.parent } } : {}) },
      };
    }),
  };
}
