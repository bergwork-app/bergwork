// @ts-check
// The editor's page markup (measurements, page scales, own shapes and stamps) and comment list from a native page
// read (worker readAnnotations, PDF-C3), in the shapes the pdf-lib readers give (measure-annotations.js
// readMeasureDataFromDocument, markup-annotations.js readMarkupItemsFromDocument, comment-index.js
// readCommentsFromDocument). No whole-file snapshot, no pdf-lib parse; one worker request for the pages asked.
// Also the page's /VP for Set scale (pageScaleEntry), as writePageScale wrote it.

import { PdfName, parsePdfSyntax, pdfName, plainPdf, toPdfSyntax } from './pdf-syntax.js';
import { measureDictPdf } from './native-annotation-writes.js';
import { FOREIGN_LOOK_KEYS, foreignMeasurementParts, lookOfEntries } from './foreign-appearance.js';
import { DIMENSION_RECORD_KEY, parsePdfDate, readDimensionRecord } from './measure-annotations.js';
import { commentTypeLabel } from './comment-index.js';
import { measureBeyond, measureDictValues, measureValue, scaleForPoint, scaleFromMeasureDict, viewportForPoint } from '../model/pdf-measure.js';
import { isOwnAnnotationName, isOwnScaleViewportName, scaleViewportName } from '../brand.js';

export const PDF_SUBTYPE_NAMES = Object.freeze({
  1: 'Text', 2: 'Link', 3: 'FreeText', 4: 'Line', 5: 'Square', 6: 'Circle', 7: 'Polygon', 8: 'PolyLine', 9: 'Highlight',
  10: 'Underline', 11: 'Squiggly', 12: 'StrikeOut', 13: 'Stamp', 14: 'Caret', 15: 'Ink', 16: 'Popup', 17: 'FileAttachment',
  18: 'Sound', 19: 'Movie', 20: 'Widget', 21: 'Screen', 22: 'PrinterMark', 23: 'TrapNet', 24: 'Watermark', 25: '3D',
  26: 'RichMedia', 27: 'XFAWidget', 28: 'Redact',
});

function parse(syntax) {
  if (syntax == null) return undefined;
  try { return parsePdfSyntax(syntax); } catch { return undefined; }
}
const entryText = (entries, key) => { const value = parse(entries?.[key]); return typeof value === 'string' ? value : ''; };
const entryName = (entries, key) => { const value = parse(entries?.[key]); return value instanceof PdfName ? value.name : ''; };
function entryNumbers(entries, key) {
  const value = parse(entries?.[key]);
  return Array.isArray(value) && value.every(item => typeof item === 'number') ? value : null;
}
const hexColor = values => (values?.length === 3
  ? `#${values.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}`
  : '');
function borderWidth(entries, fallback = 1) {
  const border = parse(entries?.BS);
  return border && typeof border === 'object' && typeof border.W === 'number' ? border.W : fallback;
}
function points(values) {
  const out = [];
  for (let index = 0; index + 1 < (values || []).length; index += 2) out.push({ x: values[index], y: values[index + 1] });
  return out;
}

/** The page's viewports from /VP syntax, as readPageViewports gives them. */
export function viewportsFromSyntax(syntax) {
  const list = parse(syntax);
  if (!Array.isArray(list)) return [];
  return list.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const bbox = Array.isArray(value.BBox) && value.BBox.length === 4 && value.BBox.every(Number.isFinite) ? value.BBox : null;
    const measure = plainPdf(value.Measure);
    const subtype = measure?.Subtype || '';
    let scale = null;
    try { scale = scaleFromMeasureDict(measure); } catch { scale = null; }
    const name = typeof value.Name === 'string' ? value.Name : '';
    return bbox ? {
      index, bbox, name, scale,
      ...(subtype && subtype !== 'RL' ? { unsupported: subtype } : {}),
      ...(measureBeyond(measure) ? { beyond: measureBeyond(measure) } : {}),
      ...(isOwnScaleViewportName(name) ? { own: true } : {}),
    } : null;
  }).filter(Boolean);
}

/**
 * The page's new /VP (syntax) with `scale`: with other viewports (several drawings at different scales, as CAD
 * exports have) only the one around `at` changes; otherwise one viewport covers the page (`cropBox`).
 */
export function pageScaleEntry({ viewportsSyntax, cropBox, scale, at = null }) {
  if (!scale) throw new Error('No scale to store.');
  const list = Array.isArray(parse(viewportsSyntax)) ? parse(viewportsSyntax) : null;
  const viewports = viewportsFromSyntax(viewportsSyntax);
  const measure = measureDictPdf(measureDictValues(scale));
  const target = viewportForPoint(viewports, at);
  // Map coordinates stay in the file: the new scale lies over them and wins there.
  if (list && target?.unsupported) {
    return toPdfSyntax([...list, { Type: pdfName('Viewport'), BBox: target.bbox, Name: scaleViewportName(), Measure: measure }]);
  }
  if (list && target) {
    list[target.index] = { ...list[target.index], Measure: measure };
    return toPdfSyntax(list);
  }
  const box = Array.isArray(cropBox) ? cropBox.map(Number)
    : [cropBox?.left, cropBox?.bottom, cropBox?.right, cropBox?.top].map(Number);
  if (!box.every(Number.isFinite)) throw new Error('The page has no box for its scale.');
  const viewport = { Type: pdfName('Viewport'), BBox: box, Name: scaleViewportName(), Measure: measure };
  // Smaller drawings keep their own scales; the page-wide one goes first, so they still win inside their boxes.
  return toPdfSyntax(list && viewports.length ? [viewport, ...list] : [viewport]);
}

function measurementKind(subtype, intent, hasMeasure) {
  if (subtype === 'Line' && (intent === 'LineDimension' || hasMeasure)) return 'distance';
  if (subtype === 'PolyLine' && (intent === 'PolyLineDimension' || hasMeasure)) return 'perimeter';
  if (subtype === 'Polygon' && (intent === 'PolygonDimension' || hasMeasure)) return 'area';
  return '';
}

const foreignEntries = entries => ({ ...Object.fromEntries(FOREIGN_LOOK_KEYS.map(key => [key, plainPdf(parse(entries[key]))])),
  recorded: Boolean(entries[DIMENSION_RECORD_KEY]) });

function measurementFromNative(record, pageIndex, viewports) {
  const entries = record.entries || {};
  const subtype = PDF_SUBTYPE_NAMES[record.subtype] || '';
  const measureRaw = plainPdf(parse(entries.Measure));
  let kind = measurementKind(subtype, entryName(entries, 'IT'), Boolean(entries.Measure));
  if (!kind) return null;
  const number = key => { const value = parse(entries[key]); return typeof value === 'number' ? value : null; };
  const { chain, dimension } = readDimensionRecord(entryText(entries, DIMENSION_RECORD_KEY), { leader: number('LL') || 0, extension: number('LLE'), gap: number('LLO') });
  if (kind === 'perimeter' && chain) kind = 'chain';
  let list = [];
  if (kind === 'distance') {
    const line = entryNumbers(entries, 'L');
    if (line?.length === 4) list = [{ x: line[0], y: line[1] }, { x: line[2], y: line[3] }];
  } else {
    list = points(entryNumbers(entries, 'Vertices'));
  }
  if (list.length < 2) return null;
  let scale = null;
  try { scale = scaleFromMeasureDict(measureRaw); } catch { scale = null; }
  if (!scale) scale = scaleForPoint(viewports, list[0]);
  const measured = measureValue(kind, list, scale);
  const nm = entryText(entries, 'NM');
  return {
    kind, pageIndex, annotationIndex: record.index, objectNumber: record.objectNumber ?? null, generation: 0,
    name: nm, own: isOwnAnnotationName(nm, 'measure'), points: list, scale,
    ...(isOwnAnnotationName(nm, 'measure') ? { dimension }
      : foreignMeasurementParts({ entries: foreignEntries(entries), dimension, viewports, point: list[0], rect: record.rect })),
    value: measured.value, unitLabel: measured.unitLabel,
    ...(kind === 'area' ? { perimeter: measured.perimeter } : {}),
    contents: entryText(entries, 'Contents'), author: entryText(entries, 'T'),
    modified: parsePdfDate(entryText(entries, 'M') || entryText(entries, 'CreationDate')),
    color: hexColor(entryNumbers(entries, 'C')) || '#e03131', width: borderWidth(entries),
  };
}

function markupFromNative(record, pageIndex) {
  const entries = record.entries || {};
  const subtype = PDF_SUBTYPE_NAMES[record.subtype] || '';
  if (!['Polygon', 'PolyLine', 'Stamp'].includes(subtype) || !record.objectNumber) return null;
  const intent = entryName(entries, 'IT');
  if (entries.Measure || /Dimension$/u.test(intent)) return null;
  const nm = entryText(entries, 'NM');
  const rect = Array.isArray(record.rect) ? record.rect : null;
  const base = {
    pageIndex, annotationIndex: record.index, objectNumber: record.objectNumber, name: nm, own: isOwnAnnotationName(nm, 'markup'),
    contents: entryText(entries, 'Contents'), author: entryText(entries, 'T'),
    modified: parsePdfDate(entryText(entries, 'M') || entryText(entries, 'CreationDate')),
    color: hexColor(entryNumbers(entries, 'C')) || '#e03131', width: borderWidth(entries), rect,
  };
  if (subtype === 'Stamp') return rect ? { ...base, kind: 'stamp', stampName: entryName(entries, 'Name'), points: [] } : null;
  const list = points(entryNumbers(entries, 'Vertices'));
  if (list.length < 2) return null;
  const border = plainPdf(parse(entries.BE));
  const cloud = intent === 'PolygonCloud' || border?.S === 'C';
  return { ...base, kind: subtype === 'PolyLine' ? 'polyline' : cloud ? 'cloud' : 'polygon', points: list,
    ...(base.own ? {} : { look: lookOfEntries(foreignEntries(entries)) }) };
}

/** { pages: [{ pageIndex, viewports, items }], markups } of a readAnnotations result (readPageMarkupFromDocument's shape). */
export function pageMarkupDataFromNative(read) {
  const pages = [];
  const markups = [];
  for (const page of read?.pages || []) {
    const viewports = viewportsFromSyntax(page.viewports);
    const items = [];
    for (const record of page.annotations || []) {
      const measurement = measurementFromNative(record, page.pageIndex, viewports);
      if (measurement) { items.push(measurement); continue; }
      const markup = markupFromNative(record, page.pageIndex);
      if (markup) markups.push(markup);
    }
    pages.push({ pageIndex: page.pageIndex, viewports, items });
  }
  return { pages, markups };
}

const SKIPPED = new Set(['Popup', 'Widget', 'Link', 'Sound', 'Movie', 'Screen', 'PrinterMark', 'TrapNet', 'Watermark',
  '3D', 'RichMedia', 'Projection']);

/** The annotations of a readAnnotations result with their texts, as PDF.js names them (model/redaction-search.js): what the session holds now. */
export function annotationTextsFromNative(read) {
  return (read?.pages || []).map(page => ({ pageIndex: page.pageIndex, annotations: (page.annotations || []).map(record => ({
    subtype: PDF_SUBTYPE_NAMES[record.subtype] || '', rect: Array.isArray(record.rect) ? record.rect : [], objectNumber: record.objectNumber ?? null,
    contentsObj: { str: entryText(record.entries, 'Contents') }, titleObj: { str: entryText(record.entries, 'T') },
    // Its formatted text, tags left out.
    richText: entryText(record.entries, 'RC').replace(/<[^>]*>/gu, ' '),
    // An answer to a comment. One of a group (/RT /Group) is something on the page of its own.
    reply: record.objectNumber > 0 && record.inReplyToObjectNumber > 0 && PDF_SUBTYPE_NAMES[record.subtype] === 'Text' && entryName(record.entries || {}, 'RT') !== 'Group',
  })) }));
}

/** The comment list of a readAnnotations result (readCommentsFromDocument's shape). */
export function commentsFromNative(read) {
  const top = [];
  const byObject = new Map();
  const children = [];
  for (const page of read?.pages || []) {
    for (const record of page.annotations || []) {
      const entries = record.entries || {};
      const subtype = PDF_SUBTYPE_NAMES[record.subtype] || '';
      if (!subtype || SKIPPED.has(subtype)) continue;
      const entry = {
        pageIndex: page.pageIndex, annotationIndex: record.index, objectNumber: record.objectNumber ?? null, subtype,
        ...(record.stableId ? { stableId: record.stableId } : {}),
        intent: entryName(entries, 'IT'), contents: entryText(entries, 'Contents'), author: entryText(entries, 'T'),
        subject: entryText(entries, 'Subj'), modified: parsePdfDate(entryText(entries, 'M')),
        created: parsePdfDate(entryText(entries, 'CreationDate')), color: hexColor(entryNumbers(entries, 'C')),
        rect: record.rect || null, name: entryText(entries, 'NM'),
      };
      if (record.inReplyToObjectNumber) {
        const state = parse(entries.State);
        const stateModel = parse(entries.StateModel);
        children.push({ ...entry, parent: record.inReplyToObjectNumber,
          state: state instanceof PdfName ? state.name : typeof state === 'string' ? state : '',
          stateModel: stateModel instanceof PdfName ? stateModel.name : typeof stateModel === 'string' ? stateModel : '',
          replyType: entryName(entries, 'RT') || 'R' });
        continue;
      }
      const border = plainPdf(parse(entries.BE));
      const endings = parse(entries.LE);
      const arrow = Array.isArray(endings) && endings.some(value => value instanceof PdfName && /Arrow/u.test(value.name));
      const comment = { ...entry, type: commentTypeLabel(subtype, entry.intent, { measure: Boolean(entries.Measure), cloud: border?.S === 'C', arrow }),
        replies: [], status: 'None', statusAuthor: '', statusModified: '' };
      top.push(comment);
      if (record.objectNumber) byObject.set(record.objectNumber, comment);
    }
  }
  const statusTime = value => Date.parse(value.modified || value.created || '') || 0;
  for (const child of children) {
    const parent = byObject.get(child.parent);
    if (!parent) continue;
    if (child.state && (!child.stateModel || child.stateModel === 'Review')) {
      if (!parent.statusEntry || statusTime(child) >= statusTime(parent.statusEntry)) {
        parent.statusEntry = child;
        parent.status = child.state;
        parent.statusAuthor = child.author;
        parent.statusModified = child.modified || child.created;
      }
      continue;
    }
    if (child.state) continue;
    parent.replies.push({ author: child.author, contents: child.contents, modified: child.modified || child.created,
      objectNumber: child.objectNumber, stableId: child.stableId, pageIndex: child.pageIndex,
      removable: child.subtype === 'Text' && child.replyType !== 'Group' && child.objectNumber > 0 && child.pageIndex === parent.pageIndex });
  }
  for (const comment of top) {
    delete comment.statusEntry;
    comment.replies.sort((a, b) => (Date.parse(a.modified) || 0) - (Date.parse(b.modified) || 0));
  }
  return top;
}
