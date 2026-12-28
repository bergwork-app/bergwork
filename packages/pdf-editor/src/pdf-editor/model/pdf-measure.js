// Measuring with a drawing scale (distance, perimeter, area), as PDF measurement annotations.
//
// Pure geometry and number handling, no PDF objects: the PDF side lives in engine/measure-annotations.js.
// Points are PDF user space (pt, y up). A scale says how many real-world units one pt on the page stands for,
// which is exactly the conversion factor C of the first /X number format of a PDF /Measure dictionary
// (ISO 32000-2, 12.10.2). Values: distance = pt · factor, area = pt² · areaFactor.

import { product } from '../brand.js';

export const MEASURE_KINDS = Object.freeze(['distance', 'chain', 'perimeter', 'area']);

export const MEASURE_UNITS = Object.freeze({
  mm: { id: 'mm', label: 'mm', meters: 0.001, precision: 0, area: 'mm²', pdfArea: 'sq mm' },
  cm: { id: 'cm', label: 'cm', meters: 0.01, precision: 1, area: 'cm²', pdfArea: 'sq cm' },
  m: { id: 'm', label: 'm', meters: 1, precision: 2, area: 'm²', pdfArea: 'sq m' },
  km: { id: 'km', label: 'km', meters: 1000, precision: 3, area: 'km²', pdfArea: 'sq km' },
  in: { id: 'in', label: 'in', meters: 0.0254, precision: 2, area: 'in²', pdfArea: 'sq in' },
  ft: { id: 'ft', label: 'ft', meters: 0.3048, precision: 2, area: 'ft²', pdfArea: 'sq ft' },
});
export const MEASURE_UNIT_IDS = Object.freeze(['m', 'cm', 'mm', 'km', 'ft', 'in']);

// One pt on paper, in metres (1/72 in).
export const PT_IN_METERS = 0.0254 / 72;

export const MEASURE_LABELS = Object.freeze({ distance: 'Distance', chain: 'Dimension chain', perimeter: 'Perimeter', area: 'Area' });
export const MEASURE_SUBJECTS = Object.freeze({
  distance: 'Distance Measurement', chain: 'Dimension Chain', perimeter: 'Perimeter Measurement', area: 'Area Measurement',
});
export const MEASURE_INTENTS = Object.freeze({
  distance: 'LineDimension', chain: 'PolyLineDimension', perimeter: 'PolyLineDimension', area: 'PolygonDimension',
});
export const MEASURE_SUBTYPES = Object.freeze({ distance: 'Line', chain: 'PolyLine', perimeter: 'PolyLine', area: 'Polygon' });

const finite = value => Number.isFinite(Number(value));

/** Map a unit label written by any program ("m", "Meter", "sq m", "m²", "ft", "'") to one of ours, or ''. */
export function normalizeUnitId(label = '') {
  const text = String(label || '').trim().toLowerCase()
    .replace(/^sq\.?\s*/u, '').replace(/[²2]$/u, '').replace(/\s+/gu, ' ').trim();
  if (['m', 'meter', 'metre', 'meters', 'metres', 'mtr'].includes(text)) return 'm';
  if (['cm', 'centimeter', 'centimetre', 'centimeters'].includes(text)) return 'cm';
  if (['mm', 'millimeter', 'millimetre', 'millimeters'].includes(text)) return 'mm';
  if (['km', 'kilometer', 'kilometre'].includes(text)) return 'km';
  if (['in', 'inch', 'inches', '"'].includes(text)) return 'in';
  if (['ft', 'foot', 'feet', "'"].includes(text)) return 'ft';
  return '';
}

/** Paper scale 1:ratio in a unit: one pt on paper stands for ratio pt in reality. */
export function scaleFromRatio(ratio, unitId = 'm') {
  const unit = MEASURE_UNITS[unitId] || MEASURE_UNITS.m;
  const value = Number(ratio);
  if (!(value > 0) || !Number.isFinite(value)) throw new Error('The scale ratio must be a positive number.');
  const factor = value * PT_IN_METERS / unit.meters;
  return makeScale({ unit: unit.id, factor, source: 'ratio' });
}

/** Two clicked points (pt apart) and the real length between them. */
export function scaleFromCalibration(lengthPt, realLength, unitId = 'm') {
  const pt = Number(lengthPt);
  const real = Number(realLength);
  if (!(pt > 0.5)) throw new Error('Pick two points that are further apart.');
  if (!(real > 0) || !Number.isFinite(real)) throw new Error('Enter the real length as a positive number.');
  const unit = MEASURE_UNITS[unitId] || MEASURE_UNITS.m;
  return makeScale({ unit: unit.id, factor: real / pt, source: 'calibrated' });
}

/** The scale when the page has none: 1:1, in millimetres on paper. */
export function defaultScale() {
  return makeScale({ unit: 'mm', factor: PT_IN_METERS / MEASURE_UNITS.mm.meters, source: 'default' });
}

/**
 * Normalised scale: { unit, unitLabel, areaLabel, factor, areaFactor, ratio, label, precision, source }.
 * `ratio` is the paper ratio (1:ratio) when the unit is a length unit; `label` is what /R says.
 */
export function makeScale({ unit = 'm', unitLabel = '', areaLabel = '', factor, areaFactor, label = '', precision,
  source = 'pdf' } = {}) {
  const value = Number(factor);
  if (!(value > 0) || !Number.isFinite(value)) throw new Error('A scale needs a positive conversion factor.');
  const known = MEASURE_UNITS[normalizeUnitId(unit) || unit] || null;
  const area = Number(areaFactor);
  const ratio = known ? value * known.meters / PT_IN_METERS : null;
  return Object.freeze({
    unit: known ? known.id : String(unitLabel || unit || ''),
    unitLabel: unitLabel || (known ? known.label : String(unit || '')),
    areaLabel: areaLabel || (known ? known.area : `${unitLabel || unit}²`),
    factor: value,
    areaFactor: area > 0 && Number.isFinite(area) ? area : value * value,
    ratio,
    label: label || (ratio ? ratioLabel(ratio) : ''),
    precision: Number.isInteger(precision) && precision >= 0 && precision <= 6 ? precision : (known ? known.precision : 2),
    source,
  });
}

/** "1:500", "1:333.3", "2:1" for scales larger than life. */
export function ratioLabel(ratio) {
  const value = Number(ratio);
  if (!(value > 0)) return '';
  if (value < 1) {
    const up = 1 / value;
    return `${roundForLabel(up)}:1`;
  }
  return `1:${roundForLabel(value)}`;
}

function roundForLabel(value) {
  // Snap to a whole number when it is within 0.2 %, as calibrations by hand land close to the printed ratio.
  const whole = Math.round(value);
  if (whole > 0 && Math.abs(value - whole) / value < 0.002) return String(whole);
  return String(Number(value.toPrecision(4)));
}

/** Read a /Measure dictionary that was converted to plain values (see engine/measure-annotations.js). */
export function scaleFromMeasureDict(measure) {
  if (!measure || String(measure.Subtype || 'RL') !== 'RL') return null;
  const x = Array.isArray(measure.X) ? measure.X : [];
  const d = Array.isArray(measure.D) && measure.D.length ? measure.D : null;
  const a = Array.isArray(measure.A) && measure.A.length ? measure.A : null;
  const x0 = x[0];
  if (!x0 || !(Number(x0.C) > 0)) return null;
  // Chained number formats (ft, then in) convert further; the first entry is the one shown.
  const xFactor = Number(x0.C);
  const dFactor = d && Number(d[0].C) > 0 ? Number(d[0].C) : 1;
  const unitText = String((d ? d[0].U : '') || x0.U || '');
  const unit = normalizeUnitId(unitText) || unitText;
  const aFactor = a && Number(a[0].C) > 0 ? Number(a[0].C) : 1;
  const areaText = a ? String(a[0].U || '') : '';
  const known = MEASURE_UNITS[unit];
  const areaUnit = normalizeUnitId(areaText);
  const precisionFrom = format => {
    const denominator = Number(format?.D);
    return String(format?.F || 'D') === 'D' && denominator >= 1 ? Math.round(Math.log10(denominator)) : undefined;
  };
  return makeScale({
    unit,
    unitLabel: known ? known.label : unitText,
    areaLabel: areaUnit && MEASURE_UNITS[areaUnit] ? MEASURE_UNITS[areaUnit].area : (areaText || ''),
    factor: xFactor * dFactor,
    areaFactor: xFactor * xFactor * aFactor,
    label: String(measure.R || ''),
    precision: precisionFrom(d ? d[0] : x0),
    source: 'pdf',
  });
}

/**
 * Why Fernwork cannot work out another program's /Measure (plain values), '' when it can: 'axes' (a scale of its own for
 * the heights, as every longitudinal section has), 'units' (feet and inches, fractions), 'geo' (coordinates). Such a
 * measurement keeps its text and entries; a number of ours would be wrong.
 */
export function measureBeyond(measure) {
  if (!measure) return '';
  if (String(measure.Subtype || 'RL') !== 'RL') return 'geo';
  const first = list => (Array.isArray(list) ? list[0] : null);
  const [x, y] = [Number(first(measure.X)?.C), Number(first(measure.Y)?.C)];
  if (x > 0 && y > 0 && Math.abs(y / x - 1) > 1e-6) return 'axes';
  if (measure.CYX != null && Math.abs(Number(measure.CYX) - 1) > 1e-6) return 'axes';
  const formats = [measure.X, measure.D].filter(Array.isArray);
  return formats.some(list => list.length > 1 || !['D', undefined].includes(list[0]?.F)) ? 'units' : '';
}

const BEYOND_TEXT = {
  axes: name => `This part of the plan has a scale of its own for heights, which ${name} cannot measure with yet.`,
  units: name => `This measurement uses feet and inches or fractions, which ${name} cannot write yet.`,
  geo: name => `This measurement uses map coordinates, which ${name} cannot measure with.`,
};
/** What the user reads when a change would need such a number; `instead`: what works. */
export function measureBeyondMessage(beyond, instead = 'Nothing was changed. You can move it as a whole.') {
  return `${(BEYOND_TEXT[beyond] || BEYOND_TEXT.geo)(product().name)} ${instead}`;
}

/** Plain values for a /Measure dictionary of this scale (Subtype RL). */
export function measureDictValues(scale) {
  const unit = MEASURE_UNITS[scale.unit];
  const denominator = 10 ** Math.max(0, Math.min(6, scale.precision ?? 2));
  const numberFormat = (label, conversion) => ({ Type: 'NumberFormat', U: label, C: conversion, D: denominator, F: 'D', SS: '' });
  const areaLabel = unit ? unit.pdfArea : `sq ${scale.unitLabel}`;
  return {
    Type: 'Measure',
    Subtype: 'RL',
    R: scale.label || (scale.ratio ? ratioLabel(scale.ratio) : ''),
    X: [numberFormat(unit ? unit.label : scale.unitLabel, scale.factor)],
    Y: [numberFormat(unit ? unit.label : scale.unitLabel, scale.factor)],
    D: [numberFormat(unit ? unit.label : scale.unitLabel, 1)],
    A: [numberFormat(areaLabel, scale.areaFactor / (scale.factor * scale.factor))],
    T: [numberFormat('°', 1)],
    O: [{ Type: 'NumberFormat', U: '', C: 1 }],
  };
}

export function distance(a, b) {
  return Math.hypot(Number(b.x) - Number(a.x), Number(b.y) - Number(a.y));
}

export function polylineLength(points = [], closed = false) {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) total += distance(points[index - 1], points[index]);
  if (closed && points.length > 2) total += distance(points[points.length - 1], points[0]);
  return total;
}

/** Shoelace area, always positive. */
export function polygonArea(points = []) {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    sum += Number(a.x) * Number(b.y) - Number(b.x) * Number(a.y);
  }
  return Math.abs(sum) / 2;
}

/** Area centroid; the vertex average for degenerate polygons. */
export function polygonCentroid(points = []) {
  const average = {
    x: points.reduce((sum, point) => sum + Number(point.x), 0) / Math.max(1, points.length),
    y: points.reduce((sum, point) => sum + Number(point.y), 0) / Math.max(1, points.length),
  };
  if (points.length < 3) return average;
  let cross = 0, cx = 0, cy = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    const f = a.x * b.y - b.x * a.y;
    cross += f;
    cx += (a.x + b.x) * f;
    cy += (a.y + b.y) * f;
  }
  if (Math.abs(cross) < 1e-9) return average;
  return { x: cx / (3 * cross), y: cy / (3 * cross) };
}

/** Raw value of a measurement in pt (distance, perimeter) or pt² (area). */
export function measureRawValue(kind, points = []) {
  if (kind === 'distance' || kind === 'chain') return points.length >= 2 ? distance(points[0], points[points.length - 1]) : 0;
  if (kind === 'perimeter') return polylineLength(points, false);
  if (kind === 'area') return polygonArea(points);
  return 0;
}

/** { value, unitLabel, perimeter? } in real-world units. */
export function measureValue(kind, points, scale) {
  const raw = measureRawValue(kind, points);
  if (kind === 'area') {
    return { value: raw * scale.areaFactor, unitLabel: scale.areaLabel,
      perimeter: polylineLength(points, true) * scale.factor };
  }
  return { value: raw * scale.factor, unitLabel: scale.unitLabel };
}

export function formatNumber(value, precision = 2, locale = undefined) {
  const digits = Math.max(0, Math.min(6, Number.isInteger(precision) ? precision : 2));
  try {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch {
    return Number(value).toFixed(digits);
  }
}

/** The caption written into the annotation and shown at the pointer: "12.35 m", "48.20 m²". */
export function formatMeasure(kind, points, scale, locale = undefined) {
  const { value, unitLabel } = measureValue(kind, points, scale);
  return `${formatNumber(value, scale.precision, locale)} ${unitLabel}`.trim();
}

/** The sections of a dimension chain in pt, along its measuring direction. */
export function chainSections(points = []) {
  if (points.length < 2) return [];
  const a = points[0], b = points[points.length - 1];
  const length = distance(a, b) || 1;
  const along = points.map(point => ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length);
  return along.slice(1).map((value, index) => Math.abs(value - along[index]));
}

/** What a measurement's captions read: one per section of a chain, else its value. */
export function measureCaptions(kind, points, scale, locale = undefined) {
  if (kind !== 'chain') return [formatMeasure(kind, points, scale, locale)];
  return chainSections(points).map(section => `${formatNumber(section * scale.factor, scale.precision, locale)} ${scale.unitLabel}`.trim());
}

/** Contents of the annotation: the value, for an area also the perimeter, and the scale. */
export function measureContents(kind, points, scale, locale = undefined) {
  const measured = measureValue(kind, points, scale);
  const main = `${formatNumber(measured.value, scale.precision, locale)} ${measured.unitLabel}`.trim();
  const sections = kind === 'chain' && points.length > 2
    ? `${chainSections(points).map(section => formatNumber(section * scale.factor, scale.precision, locale)).join(' + ')} = ` : '';
  const perimeter = kind === 'area'
    ? ` · perimeter ${formatNumber(measured.perimeter, scale.precision, locale)} ${scale.unitLabel}` : '';
  return `${sections}${main}${perimeter}${scale.label ? ` (${scale.label})` : ''}`;
}

/** Constrain `point` to the nearest multiple of 45° around `anchor` (Shift while drawing). */
export function constrainTo45(anchor, point) {
  const dx = Number(point.x) - Number(anchor.x);
  const dy = Number(point.y) - Number(anchor.y);
  const length = Math.hypot(dx, dy);
  if (!length) return { x: anchor.x, y: anchor.y };
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  // Project onto the snapped direction, so the pointer's distance along it is kept.
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  return { x: anchor.x + Math.cos(angle) * along, y: anchor.y + Math.sin(angle) * along };
}

/** The nearest candidate within `threshold` (same space as the points), or null. */
export function nearestPoint(point, candidates = [], threshold = 6) {
  let best = null;
  let bestDistance = threshold;
  for (const candidate of candidates) {
    if (!candidate || !finite(candidate.x) || !finite(candidate.y)) continue;
    const d = Math.hypot(candidate.x - point.x, candidate.y - point.y);
    if (d <= bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * Corner and end points of PDF path objects from a page inspection (object.path.sampledSegments with the
 * object's pageMatrix), in PDF user space. Bézier control points are skipped; only segment ends count.
 */
export function pathVerticesFromObjects(objects = [], limit = 20000) {
  const points = [];
  for (const object of objects) {
    if (String(object?.typeName || '').toLowerCase() !== 'path') continue;
    const segments = object?.path?.sampledSegments;
    if (!Array.isArray(segments) || !segments.length) continue;
    const m = object.pageMatrix || object.matrix || { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const a = Number(m.a ?? 1), b = Number(m.b ?? 0), c = Number(m.c ?? 0), d = Number(m.d ?? 1);
    const e = Number(m.e ?? 0), f = Number(m.f ?? 0);
    let bezierRun = 0;
    for (const segment of segments) {
      const point = segment?.point;
      if (!point || !finite(point.x) || !finite(point.y)) continue;
      // FPDF_SEGMENT_LINETO 0, BEZIERTO 1, MOVETO 2: a Bézier is three BEZIERTO entries, the last is its end.
      if (Number(segment.type) === 1) {
        bezierRun += 1;
        if (bezierRun % 3 !== 0) continue;
      } else {
        bezierRun = 0;
      }
      points.push({ x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f });
      if (points.length >= limit) return points;
    }
  }
  return points;
}

/** The viewport (from the page's /VP) that holds `point`: the last one in the array that contains it. */
export function viewportForPoint(viewports = [], point) {
  for (let index = viewports.length - 1; index >= 0; index -= 1) {
    const viewport = viewports[index];
    const box = viewport?.bbox;
    if (!box || !point) continue;
    const left = Math.min(box[0], box[2]), right = Math.max(box[0], box[2]);
    const bottom = Math.min(box[1], box[3]), top = Math.max(box[1], box[3]);
    if (point.x >= left - 0.01 && point.x <= right + 0.01 && point.y >= bottom - 0.01 && point.y <= top + 0.01) {
      return viewport;
    }
  }
  return null;
}

/** The scale for a new measurement at `point`: the page viewport's, else the fallback. */
export function scaleForPoint(viewports = [], point, fallback = null) {
  const viewport = viewportForPoint(viewports, point);
  return viewport?.scale || fallback || defaultScale();
}

/**
 * The point that stands for "the page's scale" (the options bar shows it, Set scale writes it): the centre of the
 * largest viewport. A CAD file's own page-wide viewport and a page-wide one written later both cover it, and the
 * one that wins there (the last) is the one measurements use, so the bar and the measurements agree.
 */
export function pageScalePoint(viewports = []) {
  let best = null;
  let bestArea = -1;
  for (const viewport of viewports) {
    const box = viewport?.bbox;
    if (!Array.isArray(box) || box.length !== 4) continue;
    const area = Math.abs((box[2] - box[0]) * (box[3] - box[1]));
    if (area > bestArea) { best = box; bestArea = area; }
  }
  return best ? { x: (best[0] + best[2]) / 2, y: (best[1] + best[3]) / 2 } : null;
}

/**
 * The viewports once `scale` is written (engine/native-page-markup.js pageScaleEntry), worked out without the PDF: what the
 * page measures with from the moment a scale is entered. The engine may be busy for seconds with a file just opened.
 */
export function viewportsWithScale(viewports = [], scale, at = pageScalePoint(viewports)) {
  const target = viewportForPoint(viewports, at);
  if (!target) return [{ index: 0, bbox: [-1e6, -1e6, 1e6, 1e6], name: '', scale }, ...viewports];
  // Map coordinates stay; the new scale lies over them.
  if (target.unsupported) return [...viewports, { index: viewports.length, bbox: target.bbox, name: '', scale }];
  return viewports.map(viewport => (viewport === target ? { index: target.index, bbox: target.bbox, name: target.name, scale } : viewport));
}

/** The scale the page measures with at its scale point (see pageScalePoint), or null without viewports. */
export function pageScale(viewports = []) {
  const point = pageScalePoint(viewports);
  return point ? viewportForPoint(viewports, point)?.scale || null : null;
}

/** Whether the page measures with different scales at different places (a CAD sheet with several drawings on it). */
export function severalScales(viewports = []) {
  const inside = (box, other) => Math.min(box[0], box[2]) >= Math.min(other[0], other[2]) - 0.01 && Math.max(box[0], box[2]) <= Math.max(other[0], other[2]) + 0.01 &&
    Math.min(box[1], box[3]) >= Math.min(other[1], other[3]) - 0.01 && Math.max(box[1], box[3]) <= Math.max(other[1], other[3]) + 0.01;
  // One that lies wholly under a later one measures nowhere.
  const used = viewports.filter((viewport, index) => viewport?.bbox && viewport.scale &&
    !viewports.slice(index + 1).some(later => later?.bbox && later.scale && inside(viewport.bbox, later.bbox)));
  return used.some(({ scale }) => !sameFactor(metresPerPt(scale), metresPerPt(used[0].scale)));
}

/**
 * The drawing "Set scale" is for: { at, scale, several }. `touched` is where the measurement chosen or drawn last begins: its
 * drawing. Without one it is the page's scale (pageScalePoint), and `several` says that other drawings on it have their own.
 */
export function scaleTarget(viewports = [], touched = null) {
  const at = touched || pageScalePoint(viewports);
  return { at, scale: viewportForPoint(viewports, at)?.scale || null, several: severalScales(viewports), chosen: Boolean(touched) };
}

// ---------------------------------------------------------------------------------------------------------------
// Calibration (PDF-A20): measuring a known distance gives a correction factor that the editor keeps per page and
// multiplies onto every measurement. It never changes the PDF: the drawing's scale (1:500) is the plan's property and
// lives in its /VP; the factor corrects for a print, a scan or a slightly off export.

/**
 * A calibration from two picked points `lengthPt` apart whose real distance is `realLength` `unitId`, against the
 * scale the page measures with there (`base`; the 1:1 default when the page has none).
 * Returns { factor, unit }: factor 1 means the scale was right.
 */
export function calibrationFromMeasurement(lengthPt, realLength, unitId = 'm', base = null) {
  const pt = Number(lengthPt);
  const real = Number(realLength);
  if (!(pt > 0.5)) throw new Error('Pick two points that are further apart.');
  if (!(real > 0) || !Number.isFinite(real)) throw new Error('Enter the real length as a positive number.');
  const scale = base || defaultScale();
  const entered = MEASURE_UNITS[unitId] ? unitId : 'm';
  const baseUnit = MEASURE_UNITS[scale.unit];
  // The real length in the base scale's unit; a unit we do not know (a CAD label) is taken as the entered one.
  const realInBase = baseUnit ? real * MEASURE_UNITS[entered].meters / baseUnit.meters : real;
  const factor = realInBase / (pt * scale.factor);
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error('The calibration could not be computed.');
  return Object.freeze({ factor, unit: entered });
}

/** Whether `calibration` changes anything (a factor that is not 1 within rounding). */
export function isCalibrated(calibration) {
  const factor = Number(calibration?.factor);
  return factor > 0 && Number.isFinite(factor) && Math.abs(factor - 1) > 1e-9;
}

/**
 * The scale a measurement uses: `base` times the page's calibration factor. Without a scale in the PDF (`base` is the
 * 1:1 default in mm) the calibration also brings its unit, so a plan calibrated in metres measures in metres.
 * The result carries `baseLabel` and `calibrationFactor` for the captions.
 */
export function calibratedScale(base, calibration) {
  const scale = base || defaultScale();
  if (!isCalibrated(calibration)) return scale;
  const factor = Number(calibration.factor);
  const from = MEASURE_UNITS[scale.unit];
  const to = scale.source === 'default' && MEASURE_UNITS[calibration.unit] ? MEASURE_UNITS[calibration.unit] : null;
  const convert = from && to ? from.meters / to.meters : 1;
  const calibrated = makeScale({
    unit: to ? to.id : scale.unit,
    unitLabel: to ? '' : scale.unitLabel,
    areaLabel: to ? '' : scale.areaLabel,
    factor: scale.factor * factor * convert,
    areaFactor: scale.areaFactor * factor * factor * convert * convert,
    ...(to ? {} : { precision: scale.precision }),
    source: 'calibrated',
  });
  return Object.freeze({ ...calibrated, baseLabel: scale.source === 'default' ? '' : scale.label, calibrationFactor: factor });
}

/** `scale` shown in a measurement's own unit and decimals (its style); without them the scale itself. */
export function styledScale(scale, { unit = '', precision = null } = {}) {
  const from = MEASURE_UNITS[scale?.unit], to = MEASURE_UNITS[unit];
  const converted = Boolean(from && to && from !== to);
  const digits = Number.isInteger(precision) ? precision : converted ? to.precision : scale?.precision;
  if (!scale || (!converted && digits === scale.precision)) return scale;
  const convert = converted ? from.meters / to.meters : 1;
  return Object.freeze({ ...scale, ...makeScale({
    unit: converted ? to.id : scale.unit, unitLabel: converted ? '' : scale.unitLabel, areaLabel: converted ? '' : scale.areaLabel,
    factor: scale.factor * convert, areaFactor: scale.areaFactor * convert * convert, label: scale.label, precision: digits, source: scale.source,
  }) });
}

const sameFactor = (a, b) => a > 0 && b > 0 && Math.abs(a / b - 1) < 0.005;
/** How many metres one pt stands for; a unit we do not know compares by its bare factor. */
const metresPerPt = scale => Number(scale?.factor) * (MEASURE_UNITS[scale?.unit]?.meters || 1);

const effectiveScale = (state, point) => calibratedScale(scaleForPoint(state.viewports || [], point, defaultScale()), state.calibration);

// A ratio belongs to the drawing at the chosen point (null = paper). A calibration belongs to the whole page.
// Do not offer to rewrite measurements with unsupported units or a foreign detail's independent scale.
export function measurementsForScale(items, before, at = undefined) {
  const viewports = before.viewports || [];
  const target = viewportForPoint(viewports, at);
  return items.filter(item => {
    const point = item?.points?.[0];
    if (!item?.scale || !point || item.beyond) return false;
    if (at !== undefined && viewportForPoint(viewports, point) !== target) return false;
    return item.own || sameFactor(metresPerPt(item.scale), metresPerPt(effectiveScale(before, point)));
  });
}

/** Recalculate only the measurements explicitly included in this change, in their own units and precision. */
export function rescaledMeasurements(items = [], { before = {}, after = {} } = {}) {
  return measurementsForScale(items, before).flatMap(item => {
    const scale = styledScale(effectiveScale(after, item.points[0]), item.dimension);
    const same = scale.unitLabel === item.scale.unitLabel && scale.precision === item.scale.precision &&
      Math.abs(scale.factor / item.scale.factor - 1) < 1e-9 && scale.label === item.scale.label;
    return same ? [] : [{ item, scale }];
  });
}

/** "1.002", "0.9988", "500": the factor with four significant digits. */
export function formatCalibrationFactor(factor) {
  const value = Number(factor);
  if (!(value > 0) || !Number.isFinite(value)) return '';
  return String(Number(value.toPrecision(4)));
}

/**
 * What the options bar says about a page's scale: { scale, calibration }. "1:500" and "calibrated ×1.002"; a page
 * without a scale in the PDF that was calibrated shows the scale the calibration gives ("1:500") and "calibrated".
 */
export function scaleSummary(base, calibration) {
  const calibrated = isCalibrated(calibration);
  if (!base || base.source === 'default') {
    if (!calibrated) return { scale: '', calibration: '' };
    return { scale: calibratedScale(base, calibration).label, calibration: 'calibrated' };
  }
  return {
    scale: base.label,
    calibration: calibrated ? `calibrated ×${formatCalibrationFactor(calibration.factor)}` : '',
  };
}

function csvCell(value, separator) {
  const text = value == null ? '' : String(value);
  return /["\n\r]/u.test(text) || text.includes(separator) ? `"${text.replace(/"/gu, '""')}"` : text;
}

/**
 * CSV of all measurements. Where the locale writes decimal commas the separator is ";" (as spreadsheets in those
 * locales expect); numbers carry the locale's decimal mark and no grouping.
 */
export function measurementsToCsv(items = [], { locale = undefined, pageLabel = item => item.pageNumber } = {}) {
  let decimal = '.';
  try {
    decimal = new Intl.NumberFormat(locale).formatToParts(1.5).find(part => part.type === 'decimal')?.value || '.';
  } catch { /* default */ }
  const separator = decimal === ',' ? ';' : ',';
  const number = (value, digits) => Number.isFinite(value)
    ? Number(value).toFixed(Math.max(0, Math.min(6, digits))).replace('.', decimal) : '';
  const header = ['Page', 'Type', 'Value', 'Unit', 'Perimeter', 'Perimeter unit', 'Scale', 'Points', 'Author',
    'Modified', 'Label'];
  const rows = items.map(item => {
    const digits = item.scale?.precision ?? 2;
    return [
      pageLabel(item),
      MEASURE_LABELS[item.kind] || item.kind,
      // What Fernwork cannot work out stands as its program wrote it, in Label; a number of ours would be wrong.
      item.beyond ? '' : number(item.value, digits),
      item.beyond ? '' : item.unitLabel || '',
      item.kind === 'area' && !item.beyond ? number(item.perimeter, digits) : '',
      item.kind === 'area' && !item.beyond ? item.scale?.unitLabel || '' : '',
      item.scale?.label || '',
      item.points?.length || 0,
      item.author || '',
      item.modified || '',
      item.contents || '',
    ];
  });
  return [header, ...rows].map(row => row.map(cell => csvCell(cell, separator)).join(separator)).join('\r\n') + '\r\n';
}
