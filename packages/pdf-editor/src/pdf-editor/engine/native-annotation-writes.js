// @ts-check
// Measurements, shapes, stamps, callouts, replies and XFDF comments as native `annotation.set` payloads (PDF-C1).
//
// The worker writes them into the live PDFium document (pdfium-worker.js applySessionAnnotation, with the direct
// entries of pdfium/patches/annotation-dictionary-entries.patch); one small transaction per change, its Undo the
// inverse command, no whole-file rewrite (parity audit K5). What lands in the file is what the pdf-lib writers wrote:
//
//   distance  -> /Line     /IT /LineDimension     /L [x1 y1 x2 y2]   /Measure, own appearance
//   perimeter -> /PolyLine /IT /PolyLineDimension /Vertices [...]    /Measure, own appearance
//   area      -> /Polygon  /IT /PolygonDimension  /Vertices [...]    /Measure, own appearance
//   polyline / polygon / cloud (/IT /PolygonCloud /BE /RD), stamp (/Name), callout (/FreeText /IT /FreeTextCallout
//   /CL /RD /LE, appearance from PDFium's FreeText generator so its text stays editable), reply (/Text /IRT /RT),
//   review status (/Text /IRT /State /StateModel).
//
// Each builder returns { payload, item? }: the payload for annotation.set (without pageIndex and locators) and the
// editor's model of the result (a measure-layer item without objectNumber; the effect of the commit supplies it).

import { paintedReach } from './foreign-appearance.js';
import { pdfName, pdfNumber, toPdfSyntax } from './pdf-syntax.js';
import { CAPTION_FONTS, DIMENSION_RECORD_KEY, cleanPoints, colorComponents, measurementAppearance, pdfDate, randomId } from './measure-annotations.js';
import { STAMP_NAMES, calloutOnPage, shapeAppearance, stampAppearance } from './markup-annotations.js';
import {
  MEASURE_INTENTS, MEASURE_KINDS, MEASURE_SUBJECTS, MEASURE_SUBTYPES, measureBeyondMessage, measureCaptions, measureContents,
  measureDictValues, measureValue, scaleFromMeasureDict, styledScale,
} from '../model/pdf-measure.js';
import { dimensionStyle } from '../model/dimension.js';
import { drawnTooHeavy } from '../text/letters-outside-standard-faces.js';
import { annotationName } from '../brand.js';

/** The resources every own appearance uses: Helvetica (WinAnsi) and two fill opacities. */
export const OWN_APPEARANCE_RESOURCES = Object.freeze({
  Font: { Helv: { Type: pdfName('Font'), Subtype: pdfName('Type1'), BaseFont: pdfName('Helvetica'), Encoding: pdfName('WinAnsiEncoding') } },
  ExtGState: {
    GSbox: { Type: pdfName('ExtGState'), ca: 0.92 },
    GSfill: { Type: pdfName('ExtGState'), ca: 0.14 },
  },
});
const MARKUP_APPEARANCE_RESOURCES = Object.freeze({
  Font: OWN_APPEARANCE_RESOURCES.Font,
  ExtGState: { GSbox: { Type: pdfName('ExtGState'), ca: 0.92 } },
});

const LINE_ENDINGS = { bar: 'Butt', slash: 'Slash', arrow: 'ClosedArrow', dot: 'Circle', none: 'None' };
/** The resources of a caption in `font`; Helvetica stays, as another program's viewer may look for it. */
function captionResources(font) {
  const face = CAPTION_FONTS[font];
  if (!face || font === 'helvetica') return OWN_APPEARANCE_RESOURCES;
  return { ...OWN_APPEARANCE_RESOURCES, Font: { ...OWN_APPEARANCE_RESOURCES.Font,
    [face.key]: { Type: pdfName('Font'), Subtype: pdfName('Type1'), BaseFont: pdfName(face.baseFont), Encoding: pdfName('WinAnsiEncoding') } } };
}

const lookResources = (resources, look) => (look?.opacity == null ? resources
  : { ...resources, ExtGState: { ...resources.ExtGState, GSlook: { Type: pdfName('ExtGState'), CA: look.opacity, ca: look.opacity } } });

const round = value => Math.round(Number(value) * 1000) / 1000;
const hexColor = rgb => `#${rgb.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}`;

/** Entry values (JS, see pdf-syntax.js) to syntax; null removes the key. */
export function entriesSyntax(entries) {
  const out = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) continue;
    out[key] = value === null ? null : toPdfSyntax(value);
  }
  return out;
}

/** A /Measure dictionary from measureDictValues(): /Type, /Subtype and /F as names (as the pdf-lib writer did). */
export function measureDictPdf(values) {
  const convert = (value, key = '') => {
    if (Array.isArray(value)) return value.map(item => convert(item));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [name, item] of Object.entries(value)) if (item !== undefined) out[name] = convert(item, name);
      return out;
    }
    if (['Type', 'Subtype', 'F'].includes(key) && typeof value === 'string') return pdfName(value);
    return value;
  };
  return convert(values);
}

const boundsOfRect = rect => ({ left: rect[0], bottom: rect[1], right: rect[2], top: rect[3] });

function appearanceOf({ content, rect, texts }, resources) {
  return { rect: rect.map(round), content, resources: toPdfSyntax(resources), ...(texts ? { texts } : {}) };
}

function ownName(kind) {
  return `${annotationName(kind)}${randomId()}`;
}

function validateMeasurement(kind, points) {
  if (!MEASURE_KINDS.includes(kind)) throw new Error(`Unknown measurement type: ${kind}`);
  const needed = kind === 'area' ? 3 : 2;
  if (points.length < needed) {
    throw new Error(kind === 'area' ? 'An area needs at least three points.' : 'A measurement needs two points.');
  }
}

/**
 * A new measurement (`existing` absent) or new geometry for one (`existing`: keeps its /NM, /T, /Subj, /IT,
 * /CreationDate). `rotation` is the page's /Rotate in degrees: the caption reads on screen (BW-MEAS-5).
 * Returns { payload, item }.
 */
export function measurementWrite({ kind, points, scale: pageScale, style = {}, author = '', locale, now = new Date(), existing = null, rotation = 0 }) {
  const clean = cleanPoints(points);
  validateMeasurement(kind, clean);
  if (!pageScale) throw new Error('A measurement needs a scale.');
  if (existing?.beyond) throw new Error(measureBeyondMessage(existing.beyond));
  // What an edit does not name stays as the measurement has it.
  const dimension = dimensionStyle({ ...existing?.dimension, ...style });
  const scale = styledScale(pageScale, dimension);
  const straight = kind === 'distance' || kind === 'chain';
  const offset = straight ? round(style.offset ?? existing?.dimension?.offset ?? 0) || 0 : 0;
  const captions = measureCaptions(kind, clean, scale, locale);
  const contents = measureContents(kind, clean, scale, locale);
  const appearance = measurementAppearance(kind, clean, kind === 'chain' ? captions : captions[0],
    { ...style, ...dimension, offset }, { rotation });
  const rgb = colorComponents(style.color);
  const width = Math.max(0.25, Number(style.width) || 1);
  const name = existing ? existing.name : ownName('measure');
  // Another program's measurement keeps its line style, opacity and ends beside its new number.
  const look = existing?.own === false ? existing.look || {} : null;
  const keepsEnds = look && dimension.ends === existing.dimension?.ends;
  // Its scale is written only when it changes, its text only when the number in it does: a note stays a note.
  const sameScale = Boolean(look) && scale === existing.scale;
  const sameText = Boolean(look) && ((sameScale && JSON.stringify(clean) === JSON.stringify(cleanPoints(existing.points))) ||
    Boolean(existing.contents && !/\d/u.test(existing.contents)));
  if (look?.dash || look?.opacity != null) {
    appearance.content = `${look.opacity != null ? '/GSlook gs ' : ''}${look.dash ? `[${look.dash.map(pdfNumber).join(' ')}] 0 d` : ''}\n${appearance.content}`;
  }
  const geometry = kind === 'distance'
    ? { L: [clean[0].x, clean[0].y, clean[clean.length - 1].x, clean[clean.length - 1].y], Vertices: null }
    : { Vertices: clean.flatMap(point => [point.x, point.y]), L: null };
  const entries = {
    ...(existing ? {} : {
      F: 4,
      IT: pdfName(MEASURE_INTENTS[kind]),
      NM: name,
      Subj: MEASURE_SUBJECTS[kind],
      CreationDate: pdfDate(now),
      ...(author ? { T: String(author) } : {}),
    }),
    ...(kind === 'distance' ? {
      ...(keepsEnds ? {} : { LE: [pdfName(LINE_ENDINGS[dimension.ends]), pdfName(LINE_ENDINGS[dimension.ends])] }), Cap: true,
      CP: pdfName(dimension.textPosition === 'inline' ? 'Inline' : 'Top'),
      // ISO 32000-2 table 178: /L keeps the measured points, the line runs /LL away (positive: clockwise).
      ...(offset ? { LL: -offset, LLE: dimension.overshoot, LLO: dimension.gap } : { LL: null, LLE: null, LLO: null }),
    } : {}),
    [DIMENSION_RECORD_KEY]: JSON.stringify({ ...dimension, ...(straight ? { offset } : {}), ...(kind === 'chain' ? { chain: true } : {}) }),
    C: rgb,
    BS: { Type: pdfName('Border'), W: width, ...(look?.dash ? { S: pdfName('D'), D: look.dash } : { S: pdfName('S') }) },
    CA: look?.opacity ?? 1,
    Contents: sameText ? existing.contents : contents,
    // The same text in rich form would still say the old number; an Undo writes it again.
    ...(look && existing.rich ? { RC: sameText ? existing.rich : null } : {}),
    M: pdfDate(now),
    ...(sameScale ? {} : { Measure: measureDictPdf(measureDictValues(scale)) }),
    ...geometry,
  };
  let storedScale = scale;
  if (!sameScale) try { storedScale = scaleFromMeasureDict(measureDictValues(scale)) || scale; } catch { storedScale = scale; }
  const measured = measureValue(kind, clean, storedScale);
  return {
    payload: {
      subtypeName: MEASURE_SUBTYPES[kind].toLowerCase(),
      bounds: boundsOfRect(appearance.rect),
      entries: entriesSyntax(entries),
      appearance: { ...appearanceOf(appearance, lookResources(captionResources(dimension.font), look)),
        // The worker embeds these letters (caption-font.js); the content is the same either way.
        ...(dimension.font === 'helvetica' && drawnTooHeavy(captions.join(''), 'Helvetica') ? { captionLetters: captions.join('') } : {}) },
    },
    picture: { ...appearance, font: dimension.font },
    item: {
      kind,
      dimension: { ...dimension, offset },
      name,
      own: !look,
      ...(look ? { look, ...(existing.rich ? { rich: existing.rich } : {}) } : {}),
      points: clean,
      scale: storedScale,
      value: measured.value,
      unitLabel: measured.unitLabel,
      ...(kind === 'area' ? { perimeter: measured.perimeter } : {}),
      contents: sameText ? existing.contents : contents,
      author: existing ? existing.author || '' : String(author || ''),
      modified: now.toISOString(),
      color: hexColor(rgb),
      width,
    },
  };
}

// New corners for another program's shape: only its place is written, PDFium draws it from its own entries (line style,
// fill, opacity, ends, cloud edge) in the frame it had around its corners.
function foreignShapeWrite({ kind, points, now, existing, picture }) {
  const hull = list => [Math.min(...list.map(p => p.x)), Math.min(...list.map(p => p.y)), Math.max(...list.map(p => p.x)), Math.max(...list.map(p => p.y))];
  const [old, next] = [hull(existing.points), hull(points)];
  const least = paintedReach(existing);
  const margin = Array.isArray(existing.rect)
    ? Math.max(least, old[0] - existing.rect[0], old[1] - existing.rect[1], existing.rect[2] - old[2], existing.rect[3] - old[3]) : least;
  const rect = [next[0] - margin, next[1] - margin, next[2] + margin, next[3] + margin].map(round);
  return {
    payload: {
      subtypeName: kind === 'polyline' ? 'polyline' : 'polygon',
      bounds: boundsOfRect(rect),
      entries: entriesSyntax({ Vertices: points.flatMap(point => [point.x, point.y]), M: pdfDate(now) }),
    },
    picture: { ...picture, look: existing.look },
    item: { ...existing, points, rect, modified: now.toISOString() },
  };
}

const SHAPE_SUBJECTS = { polyline: 'Polyline', polygon: 'Polygon', cloud: 'Cloud' };

/** A polyline, polygon or cloud, or new corners for one (`existing`). Returns { payload, item }. */
export function shapeWrite({ kind, points, style = {}, author = '', now = new Date(), existing = null }) {
  const clean = cleanPoints(points);
  if (!SHAPE_SUBJECTS[kind]) throw new Error(`Unknown shape: ${kind}`);
  if (clean.length < (kind === 'polyline' ? 2 : 3)) {
    throw new Error(kind === 'polyline' ? 'A polyline needs two points.' : 'A closed shape needs three points.');
  }
  const appearance = shapeAppearance(kind, clean, style);
  if (existing && existing.own === false) return foreignShapeWrite({ kind, points: clean, now, existing, picture: appearance });
  const rgb = colorComponents(style.color);
  const width = Math.max(0.25, Number(style.width) || 1.5);
  const name = existing ? existing.name : ownName('markup');
  const box = [Math.min(...clean.map(p => p.x)), Math.min(...clean.map(p => p.y)), Math.max(...clean.map(p => p.x)), Math.max(...clean.map(p => p.y))];
  const rect = appearance.rect;
  const entries = {
    ...(existing ? {} : {
      F: 4,
      NM: name,
      Subj: SHAPE_SUBJECTS[kind],
      CreationDate: pdfDate(now),
      ...(author ? { T: String(author) } : {}),
      ...(kind === 'cloud' ? { IT: pdfName('PolygonCloud'), BE: { S: pdfName('C'), I: 1 } } : {}),
    }),
    C: rgb,
    BS: { Type: pdfName('Border'), W: width, S: pdfName('S') },
    Vertices: clean.flatMap(point => [point.x, point.y]),
    M: pdfDate(now),
    // /RD: the cloud's arcs lie outside the polygon by about their radius.
    ...(kind === 'cloud' ? { RD: [box[0] - rect[0], box[1] - rect[1], rect[2] - box[2], rect[3] - box[3]].map(value => Math.max(0, round(value))) } : {}),
  };
  return {
    payload: {
      subtypeName: kind === 'polyline' ? 'polyline' : 'polygon',
      bounds: boundsOfRect(rect),
      entries: entriesSyntax(entries),
      appearance: appearanceOf(appearance, MARKUP_APPEARANCE_RESOURCES),
    },
    picture: appearance,
    item: {
      kind,
      name,
      own: true,
      contents: existing ? existing.contents || '' : '',
      author: existing ? existing.author || '' : String(author || ''),
      modified: now.toISOString(),
      color: hexColor(rgb),
      width,
      rect: rect.map(round),
      points: clean,
    },
  };
}

/**
 * A preset stamp centred at `center`, upright on a page with /Rotate `rotation`. For an image stamp pass `imageRect` (its /Rect) and put the appearance in a
 * fragment resource (stampImageFragment in markup-annotations.js); the payload then carries that resource's hash.
 */
export function stampWrite({ center, preset = null, detail = '', author = '', now = new Date(), image = null, imageRect = null, rotation = 0 }) {
  const name = ownName('markup');
  const common = {
    F: 4, NM: name, Subj: 'Stamp', CreationDate: pdfDate(now), M: pdfDate(now), ...(author ? { T: String(author) } : {}),
  };
  if (image) {
    const rect = imageRect.map(round);
    const entries = { ...common, Name: pdfName(STAMP_NAMES.image.slice(1)), ...(image.name ? { Contents: String(image.name) } : {}) };
    return {
      payload: { subtypeName: 'stamp', bounds: boundsOfRect(rect), entries: entriesSyntax(entries) },
      item: { kind: 'stamp', name, own: true, contents: image.name || '', author: String(author || ''), modified: now.toISOString(),
        color: '#e03131', width: 1, rect, stampName: STAMP_NAMES.image.slice(1), points: [] },
    };
  }
  const chosen = preset || { id: 'approved', text: 'APPROVED', color: '#2b8a3e' };
  const stampName = (STAMP_NAMES[chosen.id] || '#Custom').replace(/^#/u, '');
  const appearance = stampAppearance({ label: chosen.text, detail, color: chosen.color, center, rotation });
  const rgb = colorComponents(chosen.color);
  const contents = detail ? `${chosen.text} · ${detail}` : chosen.text;
  const entries = { ...common, Name: pdfName(stampName), C: rgb, Contents: contents };
  return {
    payload: {
      subtypeName: 'stamp',
      bounds: boundsOfRect(appearance.rect),
      entries: entriesSyntax(entries),
      appearance: appearanceOf(appearance, MARKUP_APPEARANCE_RESOURCES),
    },
    item: { kind: 'stamp', name, own: true, contents, author: String(author || ''), modified: now.toISOString(),
      color: hexColor(rgb), width: 1, rect: appearance.rect.map(round), stampName, points: [] },
  };
}

/**
 * A callout: a FreeText with /IT /FreeTextCallout, its leader line in /CL and the text box inset in /RD. PDFium's
 * FreeText generator draws box, text and line (with the /LE arrow), so a later text edit regenerates all three
 * (PDF-C4). Returns { payload } for the worker's FreeText path.
 */
export function calloutWrite({ tip, anchor, value, style = {}, author = '', now = new Date(), rotation = 0 }) {
  if (!String(value || '').trim()) throw new Error('A callout needs text.');
  const geometry = calloutOnPage({ tip, anchor, value, style, rotation });
  const [l, b, r, t] = geometry.rect;
  const border = style.borderColor || '#e03131';
  const entries = {
    F: 4,
    NM: ownName('markup'),
    Subj: 'Callout',
    CreationDate: pdfDate(now),
    M: pdfDate(now),
    IT: pdfName('FreeTextCallout'),
    CL: geometry.callout.flatMap(point => [round(point.x), round(point.y)]),
    LE: pdfName('OpenArrow'),
    // The page's /Rotate it was laid out for: PDFium draws a FreeText upright in user space, the worker turns it (keptTextTurn).
    ...(rotation % 360 ? { FWTurn: ((rotation % 360) + 360) % 360 } : {}),
    RD: [geometry.box[0] - l, geometry.box[1] - b, r - geometry.box[2], t - geometry.box[3]].map(item => Math.max(0, round(item))),
  };
  return {
    payload: {
      subtypeName: 'freetext',
      bounds: boundsOfRect(geometry.rect.map(round)),
      contents: String(value),
      ...(author ? { title: String(author) } : {}),
      fontSize: geometry.fontSize,
      fontColor: style.textColor || '#111111',
      fontFamily: 4,
      backgroundColor: '#ffffff',
      borderColor: border,
      borderWidth: Math.max(0.5, Number(style.borderWidth) || 1),
      entries: entriesSyntax(entries),
    },
  };
}

// Thread entries share the parent's position. NoZoom, NoRotate and NoView, without Print,
// keep viewers such as Poppler from covering the actual note with another icon.
export const REPLY_FLAGS = 8 | 16 | 32;

/** A reply (`value`) or a review status (`state`) to the comment with object number `parentObjectNumber`. */
export function replyWrite({ parentObjectNumber, parentStableId = '', parentRect = null, value = '', state = '', author = '', now = new Date() }) {
  if (!state && !String(value).trim()) throw new Error('A reply needs text.');
  const rect = parentRect || [0, 0, 20, 20];
  const entries = {
    F: REPLY_FLAGS,
    Name: pdfName('Comment'),
    Open: false,
    NM: ownName('reply'),
    C: colorComponents('#facc15'),
    M: pdfDate(now),
    CreationDate: pdfDate(now),
    ...(author ? { T: String(author) } : {}),
    ...(state
      ? { State: state, StateModel: 'Review', Contents: author ? `${state} set by ${author}` : state }
      : { RT: pdfName('R'), Contents: String(value) }),
  };
  return {
    payload: {
      subtypeName: 'text',
      bounds: { left: rect[0], bottom: rect[3] - 20, right: rect[0] + 20, top: rect[3] },
      entries: entriesSyntax(entries),
      inReplyTo: { objectNumber: Number(parentObjectNumber), ...(parentStableId ? { stableId: parentStableId } : {}) },
    },
  };
}

/**
 * The Undo payload of a rewrite of another program's measurement or shape: the previous geometry and entries, but that
 * program's own picture instead of ours. `restore` is { resourceHash, matrix?, rect? }: its /AP /N as read before the
 * rewrite (readAnnotations `appearanceOf`), held as a one-page fragment resource, and its /Rect then (PDFium maps the
 * appearance's box onto /Rect, so our caption's wider box would stretch it). Without one the payload stays as it was.
 */
export function withRestoredAppearance(payload, restore) {
  if (!restore?.resourceHash) return payload;
  const { appearance: _ours, resourceHash: _resource, ...rest } = payload;
  const rect = Array.isArray(restore.rect) && restore.rect.length === 4 && restore.rect.every(Number.isFinite)
    ? boundsOfRect(restore.rect) : null;
  return { ...rest, ...(rect ? { bounds: rect } : {}), resourceHash: restore.resourceHash,
    ...(restore.matrix ? { appearanceMatrix: restore.matrix } : {}) };
}

/**
 * The offset of a pure move of an upright Square, Circle, Line or Ink (same size, same page), else null. Such a move goes
 * as `translate`: /Rect and the points move and the /AP stays, so another program's drawing (a diagonal, a dash, its own
 * fill) survives the move and its Undo; `bounds` would make the worker generate PDFium's plain box. `changed` is true when
 * anything besides the position changes (style, opacity, text, rotation), which still takes the regenerating path.
 * A line or ink also needs its `geometry` before and after (semanticPdfAnnotationGeometry): the same frame can hold a
 * turned line or another arrow tip, and neither is a move.
 */
export function shapeMoveOffset({ subtype, previousBounds, bounds, changed = false, previousGeometry = null, geometry = null, tolerance = 0.01 }) {
  const kind = String(subtype || '').toLowerCase();
  if (changed || !['square', 'circle', 'line', 'ink'].includes(kind)) return null;
  const keys = ['left', 'bottom', 'right', 'top'];
  if (!keys.every(key => Number.isFinite(previousBounds?.[key]) && Number.isFinite(bounds?.[key]))) return null;
  const width = box => box.right - box.left;
  const height = box => box.top - box.bottom;
  if (Math.abs(width(bounds) - width(previousBounds)) > tolerance ||
      Math.abs(height(bounds) - height(previousBounds)) > tolerance) return null;
  const offset = { dx: bounds.left - previousBounds.left, dy: bounds.bottom - previousBounds.bottom };
  if (kind !== 'line' && kind !== 'ink') return offset;
  const points = kind === 'line' ? 'line' : 'inkPoints';
  const [before, after] = [previousGeometry?.[points]?.flat(), geometry?.[points]?.flat()];
  if (!before?.length || before.length !== after?.length || !after.every((value, index) =>
    Math.abs(value - before[index] - (index % 2 ? offset.dy : offset.dx)) <= tolerance)) return null;
  const rest = ({ [points]: _points, ...other }) => JSON.stringify(other);
  return rest(previousGeometry) === rest(geometry) ? offset : null;
}

/**
 * Takes replies off a page (readAnnotations) and nothing else: { commands, inverseCommands }, each { targetId, payload }. A reply goes with its popup;
 * an answer to it that stays then answers the comment above. From the last reply to the first, so Undo puts each one back at its place.
 */
export function replyRemovalPlan(pageRead, objectNumbers) {
  const records = pageRead?.annotations || [], { pageIndex } = pageRead || {}, going = new Set(objectNumbers);
  const byNumber = new Map(records.filter(record => record.objectNumber > 0).map(record => [record.objectNumber, record]));
  const target = record => record.stableId || `reply:${pageIndex}:${record.objectNumber}`;
  const answers = record => ({ objectNumber: record.objectNumber, ...(record.stableId ? { stableId: record.stableId } : {}) });
  const above = record => {
    let parent = byNumber.get(record.inReplyToObjectNumber);
    for (let step = 0; parent && going.has(parent.objectNumber) && step < records.length; step += 1) parent = byNumber.get(parent.inReplyToObjectNumber);
    return parent && !going.has(parent.objectNumber) ? parent : null;
  };
  const commands = [], inverseCommands = [], removed = [];
  for (const record of byNumber.values()) {
    const answered = byNumber.get(record.inReplyToObjectNumber), next = answered && going.has(answered.objectNumber) && !going.has(record.objectNumber) ? above(record) : null;
    if (!next) continue;
    const link = parent => ({ targetId: target(record), payload: { pageIndex, annotationObjectNumber: record.objectNumber, inReplyTo: answers(parent) } });
    commands.push(link(next));
    inverseCommands.unshift(link(answered));
  }
  for (const record of [...byNumber.values()].filter(item => going.has(item.objectNumber)).sort((a, b) => b.index - a.index)) {
    const parts = [record, byNumber.get(record.popupObjectNumber)].filter(Boolean).sort((a, b) => a.index - b.index);
    const items = parts.map(item => ({ objectNumber: item.objectNumber, annotationIndex: item.index - removed.filter(index => index < item.index).length }));
    commands.push({ targetId: target(record), payload: { pageIndex, annotationObjectNumber: record.objectNumber, deleted: true,
      removeObjectNumbers: items.map(item => item.objectNumber) } });
    inverseCommands.unshift({ targetId: target(record), payload: { pageIndex, annotationObjectNumber: record.objectNumber, reattach: items } });
    removed.push(...parts.map(item => item.index));
  }
  return { commands, inverseCommands };
}

/**
 * The removal closure of an annotation in a native page read (readAnnotations): itself, its replies (transitively)
 * and their popups, as { objectNumber, annotationIndex } in index order. Mirrors the worker's annotationRemovalClosure,
 * so a deletion's Undo can put exactly these objects back.
 */
export function annotationRemovalClosure(pageRead, objectNumber) {
  const records = pageRead?.annotations || [];
  const root = records.find(record => record.objectNumber === Number(objectNumber));
  if (!root) return [];
  const members = new Set([root]);
  const numbers = new Set([root.objectNumber]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of records) {
      if (members.has(record) || !numbers.has(record.inReplyToObjectNumber)) continue;
      members.add(record);
      if (record.objectNumber) numbers.add(record.objectNumber);
      changed = true;
    }
  }
  for (const record of [...members]) {
    const popup = records.find(item => item.objectNumber && item.objectNumber === record.popupObjectNumber);
    if (popup) members.add(popup);
  }
  return [...members].filter(record => record.objectNumber > 0)
    .map(record => ({ objectNumber: record.objectNumber, annotationIndex: record.index }))
    .sort((a, b) => a.annotationIndex - b.annotationIndex);
}
