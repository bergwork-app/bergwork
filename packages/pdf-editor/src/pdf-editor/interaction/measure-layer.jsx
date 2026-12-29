// Measuring on the page (Markup › Measure): distance, perimeter, area and calibration; and the
// comment markups drawn the same way (Markup › Comment): polyline, polygon, cloud, callout, stamp.
//
// The layer draws what is being measured, snaps to corners and line ends of the page's PDF paths (and of other
// measurements), constrains to 45° with Shift and shows the value at the pointer. In Edit PDF it makes the page's
// measurements selectable: drag a corner or the whole measurement, Delete removes it. The PDF itself is changed by
// the shell (see commitMeasureChange there): measurements are real PDF annotations with /Measure, so the layer only
// paints hit areas and handles over PDFium's rendering of their appearance. A page's scale (1:500) is the plan's and
// lives in its /VP; a calibration is only a correction factor the editor keeps per page (measureStore.calibrations,
// PDF-A20) and multiplies onto every new measurement.
//
// The shell publishes the document's measurements and its actions through `measureStore`, so this layer needs no
// props threaded through the page tree and re-renders only when measuring state changes.

import { t as tr, fmt, locale as pdfLocale } from '../i18n.js';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  calibratedScale, calibrationFromMeasurement, constrainTo45, defaultScale, formatCalibrationFactor, formatMeasure, formatNumber,
  isCalibrated, MEASURE_KINDS, MEASURE_LABELS, MEASURE_UNIT_IDS, MEASURE_UNITS, measurementsForScale, measureRawValue, measureValue, PT_IN_METERS, scaleForPoint, scaleSummary, scaleTarget,
} from '../model/pdf-measure.js';
import { dimensionLayout, dimensionOffset, dimensionStyle, kindWithPoints } from '../model/dimension.js';
import { createMeasureSnap, pathSegmentsFromObjects } from '../model/measure-snap.js';
import { DimensionStylePanel } from './dimension-style.jsx';
import { addPointGrip, placeMeasureChip } from './measure-chip-placement.js';
import { createAnnotationLift } from './annotation-lift.js';
import { MeasureLivePicture, measureEditPicture } from './measure-live-picture.jsx';
import { useCommentToolSettings } from './comment-tools.jsx';
import { DOUBLE_TAP_PX, isDoubleTap, publishPointDrawing, usePointDrawing } from './point-drawing.jsx';
import {
  Button, ColorWell, FieldRow, IconButton, Note, NumberField, PopoverPanel, Select, ToolOptionsBar as UiToolOptionsBar,
  ToolOptionsGroup, ToolOptionsStatus, ValueRow, PanelSection,
} from '../ui/index.js';
import { product } from '../brand.js';
// Pendel (heap): the layer's callbacks hold no render (each render holds the page's snap objects).
import { useScopeFreeCallback } from './scope-free-callback.js';

export const MEASURE_TOOL_IDS = Object.freeze(['measure-distance', 'measure-chain', 'measure-perimeter', 'measure-area', 'measure-calibrate']);
export const MEASURE_TOOL_SET = new Set(MEASURE_TOOL_IDS);
export const MEASURE_TOOLBAR_TOOLS = Object.freeze([
  { id: 'measure-distance', get label() { return tr("Distance"); }, icon: 'measure-distance' },
  { id: 'measure-chain', get label() { return tr("Dimension chain"); }, icon: 'measure-chain' },
  { id: 'measure-perimeter', get label() { return tr("Perimeter"); }, icon: 'measure-perimeter' },
  { id: 'measure-area', get label() { return tr("Area"); }, icon: 'measure-area' },
  { id: 'measure-calibrate', get label() { return tr("Calibrate scale"); }, icon: 'ruler' },
]);
const KIND_FOR_TOOL = { 'measure-distance': 'distance', 'measure-chain': 'chain', 'measure-perimeter': 'perimeter', 'measure-area': 'area',
  'measure-calibrate': 'calibrate' };
const MEASURE_KIND_SET = new Set(MEASURE_KINDS);
/** Dimensions: a straight line that moves parallel to its measured points (model/dimension.js). */
const DIMENSION_KINDS = new Set(['distance', 'chain']);
const MIN_POINTS = { area: 3, polygon: 3, cloud: 3 };
const TWO_POINT_KINDS = new Set(['distance', 'calibrate', 'callout']);
const CLOSED_KINDS = new Set(['area', 'polygon', 'cloud']);
const SHAPE_KIND_SET = new Set(['polyline', 'polygon', 'cloud']);
// Enough points for the kind's annotation (a measurement of length 0, the second click on the first point, is none:
// PDF-F19).
function previewablePoints(kind, points) {
  const minimum = CLOSED_KINDS.has(kind) ? 3 : kind === 'stamp' ? 1 : 2;
  if (points.length < minimum) return false;
  return !MEASURE_KIND_SET.has(kind) || measureRawValue(kind, points) > 1e-6;
}
const noUnit = () => tr("No unit in file");
/** A value worked out before the file's own scales are known, marked as not final. */
const stillReading = (text, reading) => (reading ? `${text} …` : text);
const MARKUP_LABELS = { get polyline() { return tr("Polyline"); }, get polygon() { return tr("Polygon"); }, get cloud() { return tr("Cloud"); }, get stamp() { return tr("Stamp"); }, get callout() { return tr("Callout"); } };

/** What a click with `tool` draws: a measure kind, a markup kind (from the comment tool settings) or ''. */
function kindForTool(tool, comment) {
  if (KIND_FOR_TOOL[tool]) return KIND_FOR_TOOL[tool];
  if (tool === 'markup-shape') return comment.shapeKind || 'polygon';
  if (tool === 'textbox' && comment.textboxStyle === 'callout') return 'callout';
  if (tool === 'stamp') return 'stamp';
  return '';
}

const DEFAULT_SETTINGS = Object.freeze({ color: '#e03131', width: 1, unit: 'm', dimension: dimensionStyle() });

function loadSettings() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(product().settings.measure) || 'null');
    const settings = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
    return { ...settings, dimension: dimensionStyle(settings.dimension) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Store shared by the shell (writer) and the page layers / options bar (readers).

let state = {
  docId: '',
  items: [],
  viewports: {},
  // Calibration factor per page id ({ factor, unit }), kept by the editor, not in the PDF (PDF-A20).
  calibrations: {},
  // The line drawn with the Calibrate tool, waiting for its real length in the options bar's popover (step 2):
  // { pageId, points: [pdf, pdf] } or null.
  calibrationDraft: null,
  activePageId: '',
  // Where the measurement chosen or drawn last on a page begins (page id → point): Set scale is for that drawing (scaleTarget).
  touched: {},
  selectedId: '',
  pending: 0,
  ready: false,
  reading: false, // the file's own measurements and scales are still being read
  settings: loadSettings(),
  actions: {},
};
const listeners = new Set();

export const measureStore = {
  get: () => state,
  set(patch) {
    const next = typeof patch === 'function' ? patch(state) : patch;
    if (!next || Object.keys(next).every(key => Object.is(state[key], next[key]))) return;
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setSettings(patch) {
    const settings = { ...state.settings, ...patch };
    try { globalThis.localStorage?.setItem(product().settings.measure, JSON.stringify(settings)); } catch { /* private mode */ }
    measureStore.set({ settings });
  },
};

const touch = (pageId, point) => { if (pageId && point) measureStore.set(({ touched }) => ({ touched: { ...touched, [pageId]: point } })); };

export function useMeasureState() {
  return useSyncExternalStore(measureStore.subscribe, measureStore.get, measureStore.get);
}

// ---------------------------------------------------------------------------------------------------------------
// Page geometry: display space is the rotated page in pt with the origin top left (the shell's `pageCoords`),
// PDF space the page's user space (y up), offset by its crop box.

function pageDisplaySize(page) {
  const rotated = Math.abs(Number(page?.rotation || 0)) % 180 === 90;
  return rotated ? { width: Number(page.height), height: Number(page.width) } : { width: Number(page.width), height: Number(page.height) };
}

function viewBoxOf(page) {
  return Array.isArray(page?.viewBox) && page.viewBox.length === 4
    ? page.viewBox.map(Number) : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
}

const normalized = degrees => ((Number(degrees || 0) % 360) + 360) % 360;

export function pdfToDisplay(page, point) {
  const box = viewBoxOf(page);
  const sx = Number(point.x) - box[0];
  const sy = box[3] - Number(point.y);
  const width = Number(page.width), height = Number(page.height);
  switch (normalized(page.rotation)) {
    case 90: return { x: height - sy, y: sx };
    case 180: return { x: width - sx, y: height - sy };
    case 270: return { x: sy, y: width - sx };
    default: return { x: sx, y: sy };
  }
}

/** PDF user space → the page as shown, as an SVG matrix (page points). */
function userSpaceMatrix(page) {
  const [o, x, y] = [[0, 0], [1, 0], [0, 1]].map(([px, py]) => pdfToDisplay(page, { x: px, y: py }));
  return [x.x - o.x, x.y - o.y, y.x - o.x, y.y - o.y, o.x, o.y];
}

export function displayToPdf(page, point) {
  const box = viewBoxOf(page);
  const width = Number(page.width), height = Number(page.height);
  const { x, y } = point;
  let sx = x, sy = y;
  switch (normalized(page.rotation)) {
    case 90: sx = y; sy = height - x; break;
    case 180: sx = width - x; sy = height - y; break;
    case 270: sx = width - y; sy = x; break;
    default: break;
  }
  return { x: box[0] + sx, y: box[3] - sy };
}

/** The line segments of the editor's own shapes on the page (rectangles, lines, arrows), in PDF user space. */
function shapeSegments(page, shapes, objects = []) {
  // A committed image's frame encloses its rotated picture. PDFium already knows the four actual corners.
  const images = new Map();
  if (shapes.some(shape => shape.type === 'image' && shape.liveStableId)) {
    for (const object of objects) {
      if (object.typeName === 'image' && object.pageQuad?.length === 4) images.set(object.stableId, object.pageQuad);
    }
  }
  return shapes.flatMap(shape => {
    const x = Number(shape.x || 0), y = Number(shape.y || 0), w = Number(shape.w || 0), h = Number(shape.h || 0);
    let corners;
    if (shape.type === 'arrow') {
      corners = [{ x: x + Number(shape.x1 || 0), y: y + Number(shape.y1 || 0) }, { x: x + Number(shape.x2 ?? w), y: y + Number(shape.y2 ?? h) }];
    } else if (shape.type === 'rect' || shape.type === 'image') {
      const image = shape.type === 'image';
      const quad = image && shape.liveStableId && images.get(shape.liveStableId);
      if (quad) return quad.map((a, i) => ({ a, b: quad[(i + 1) % 4] }));
      const turn = Math.abs(shape.angle) >= 0.01 ? Number(shape.angle) : 0;
      // Until committed, an image turns at the top left of its content (rotatedContentStyle).
      const swap = image && Math.abs(Math.sin(turn)) > 0.7;
      const width = swap ? h : w, height = swap ? w : h;
      const ox = image ? 0 : w / 2, oy = image ? 0 : h / 2;
      const cos = Math.cos(turn), sin = Math.sin(turn);
      corners = [[0, 0], [width, 0], [width, height], [0, height], [0, 0]].map(([u, v]) => ({
        x: x + ox + (swap ? w : 0) + (u - ox) * cos - (v - oy) * sin,
        y: y + oy + (u - ox) * sin + (v - oy) * cos,
      }));
    } else {
      return [];
    }
    const points = corners.map(point => displayToPdf(page, point));
    return points.slice(1).map((point, index) => ({ a: points[index], b: point }));
  });
}

/** The snap mark says what it caught, as in CAD: a square on an end, a cross on a crossing, a triangle on a midpoint. */
function SnapMark({ point, type, zoom }) {
  const x = point.x * zoom, y = point.y * zoom;
  const d = type === 'crossing' ? `M${x - 6} ${y - 6}L${x + 6} ${y + 6}M${x + 6} ${y - 6}L${x - 6} ${y + 6}`
    : type === 'middle' ? `M${x} ${y - 7}L${x + 7} ${y + 5}H${x - 7}Z`
      : type === 'line' ? `M${x - 6} ${y - 6}H${x + 6}L${x - 6} ${y + 6}H${x + 6}Z`
        : `M${x - 5} ${y - 5}h10v10h-10Z`;
  return <path className="oo-pdf-measure-snap" data-snap={type} d={d} />;
}

const isTypingTarget = target => Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"]'));

function itemDisplayPoints(page, item) {
  const points = item.kind === 'stamp' ? rectCorners(item.rect) : (item.points || []);
  return points.map(point => pdfToDisplay(page, point));
}

/**
 * Resolves once the page's tiles show `revision` (the page sets data-shown-revision when every visible tile of a
 * revision is painted), or after `timeout`. A write is drawn by PDFium in those tiles; until then the layer keeps
 * drawing it itself, so nothing blinks out between the commit and the repaint.
 */
function whenPagePainted(node, revision, timeout = 5000) {
  const sheet = node?.closest?.('.oo-pdf-sheet');
  const host = sheet?.dataset?.shownRevision != null ? sheet : sheet?.querySelector?.('[data-shown-revision]');
  if (!host || !Number.isFinite(Number(revision))) return Promise.resolve();
  return new Promise(resolve => {
    let timer = 0;
    const observer = new MutationObserver(() => check());
    const done = () => { observer.disconnect(); window.clearTimeout(timer); resolve(); };
    function check() { if (Number(host.dataset.shownRevision) >= Number(revision)) done(); }
    observer.observe(host, { attributes: true, attributeFilter: ['data-shown-revision'] });
    timer = window.setTimeout(done, timeout);
    check();
  });
}

function pathData(points, zoom, closed = false) {
  if (!points.length) return '';
  return points.map((point, index) => `${index ? 'L' : 'M'}${(point.x * zoom).toFixed(2)} ${(point.y * zoom).toFixed(2)}`)
    .join(' ') + (closed ? ' Z' : '');
}

// ---------------------------------------------------------------------------------------------------------------

const EMPTY_SHAPES = Object.freeze([]);

let changeCount = 0;

/**
 * What a released change makes of its measurement or markup, as fields to lay over the document's until the page shows it:
 * the next gesture starts from here, however long the write takes. Null: it is deleted.
 */
function changedFields(item, change) {
  if (change.removed) return null;
  if (change.dx != null) {
    const { dx, dy } = change;
    return { points: (item.points || []).map(point => ({ x: point.x + dx, y: point.y + dy })),
      ...(Array.isArray(item.rect) ? { rect: [item.rect[0] + dx, item.rect[1] + dy, item.rect[2] + dx, item.rect[3] + dy] } : {}) };
  }
  const kind = kindWithPoints(item.kind, change.points.length);
  return { kind, points: change.points, ...(change.offset != null ? { offset: change.offset } : {}),
    ...(MEASURE_KIND_SET.has(kind) && item.scale && !item.beyond ? measureValue(kind, change.points, item.scale) : {}) };
}
const withFields = (item, { offset, ...fields }) => ({ ...item, ...fields, ...(offset != null ? { dimension: { ...item.dimension, offset } } : {}) });

/** The measuring layer of one page. Renders nothing unless a measure tool is active or the page has measurements. */
export function MeasureLayer({ page, zoom, tool, snapObjects = [], snapShapes = EMPTY_SHAPES, selectable = false, commandsPreview = null, loadNativePreview = null }) {
  const measure = useMeasureState();
  const comment = useCommentToolSettings();
  const kind = kindForTool(tool, comment);
  const active = Boolean(kind) && measure.docId && measure.ready;
  // Changes let go of whose write is still on its way: { key, item (as it was taken), change, fields }.
  const [written, setWritten] = useState([]);
  const items = useMemo(() => written.reduce((list, { item, fields }) => (fields
    ? list.map(entry => (entry.id === item.id ? withFields(entry, fields) : entry)) : list.filter(entry => entry.id !== item.id)),
  [...measure.items, ...(measure.markups || [])].filter(item => item.pageId === page.id)), [measure.items, measure.markups, page.id, written]);
  const viewports = measure.viewports[page.id] || [];
  const svgRef = useRef(null);
  const [draft, setDraft] = useState(null); // { kind, points: [pdf], hover: pdf | null, snapped: bool, touch: bool }
  const [ghost, setGhost] = useState(null); // committed but not yet back from the PDF
  // The calibration line waits for its length in the options bar (measureStore.calibrationDraft), not in a dialog at the line.
  const calibration = measure.calibrationDraft?.pageId === page.id ? measure.calibrationDraft : null;
  const setCalibration = useScopeFreeCallback(next => measureStore.set({ calibrationDraft: next ? { pageId: page.id, points: next.points } : null }), [page.id]);
  const [calloutDraft, setCalloutDraft] = useState(null); // { points: [tip, anchor] } waiting for its text
  const [edit, showEdit] = useState(null); // { key, id, points } while dragging a measurement or one of its corners
  // The release reads the last step here: on a slow page it comes before that step is drawn.
  const editRef = useRef(null);
  const setEdit = next => { editRef.current = next; showEdit(next); };
  const [hoverPoint, setHoverPoint] = useState(null); // { point, snapped: '' | 'end' | 'crossing' | 'middle' | 'line', clientX, clientY }
  const [corner, setCorner] = useState(-1); // the selected measurement's picked point: Delete takes it out
  const gestureRef = useRef(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const size = pageDisplaySize(page);
  const selected = items.find(item => item.id === measure.selectedId) || null;

  const wantsSnap = active || Boolean(selected);
  const pageSegments = useMemo(() => (wantsSnap ? pathSegmentsFromObjects(snapObjects) : []), [wantsSnap, snapObjects]);
  // The measurement being edited does not snap to itself.
  const snapGrid = useMemo(() => (wantsSnap ? createMeasureSnap({
    segments: [...pageSegments, ...shapeSegments(page, snapShapes.filter(shape => shape.pageId === page.id), snapObjects)],
    points: items.flatMap(item => (item.id === selected?.id ? [] : item.points || [])),
  }) : null), [wantsSnap, items, page, pageSegments, selected?.id, snapShapes, snapObjects]);
  useEffect(() => setCorner(-1), [selected?.id]);

  // Cancel a half-drawn measurement when the tool changes or the page leaves.
  const firstRun = useRef(true);
  useEffect(() => {
    setDraft(null);
    setCalloutDraft(null);
    // The calibration line belongs to the options bar once drawn; only a change of tool or page (not mounting this
    // page's layer again after a scroll) drops it.
    if (firstRun.current) { firstRun.current = false; return; }
    if (measureStore.get().calibrationDraft?.pageId === page.id) measureStore.set({ calibrationDraft: null });
  }, [tool, page.id, kind]);

  const eventPoint = useScopeFreeCallback((event, anchor = null, { snap = true } = {}) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { point: null, snapped: '' };
    let display = { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
    let point = displayToPdf(page, display);
    let snapped = '';
    if (anchor && event.shiftKey) {
      // The 45° grid is in display space, so it follows what the user sees on rotated pages too.
      display = constrainTo45(pdfToDisplay(page, anchor), display);
      point = displayToPdf(page, display);
    } else if (snap && !event.altKey && !event.ctrlKey && !event.metaKey && snapGrid) { // Alt (or Ctrl/⌘) measures without snapping
      const target = snapGrid.nearest(point, 8 / Math.max(0.05, zoom));
      if (target) {
        point = { x: target.x, y: target.y };
        snapped = target.type;
      }
    }
    return { point, snapped };
  }, [page, snapGrid, zoom]);

  // The page's scale at the point (its viewport's, else 1:1), times the page's calibration factor.
  const pageCalibration = measure.calibrations?.[page.id] || null;
  const scaleAt = useScopeFreeCallback(point => calibratedScale(scaleForPoint(viewports, point, defaultScale()), pageCalibration),
    [pageCalibration, viewports]);

  // PDF-A15 step 2 (XC-9): PDFium draws the measurement or comment shape being drawn, from the commands its commit
  // will send (measureStore actions.prepare) run on the page's private document copy (draw-preview.js), and the stamp
  // a click places; the browser keeps only the controls (corner dots, snap mark, readout). After the last click the
  // picture stays until the page's tiles show the written annotation, so there is no browser frame in between.
  const previewRef = useRef(null); // the draft's draw preview; false: this draft has none (unsupported)
  const [pdfiumDrawn, setPdfiumDrawn] = useState(false);
  const commandsPreviewRef = useRef(commandsPreview);
  commandsPreviewRef.current = commandsPreview;
  const scaleAtRef = useRef(null);
  const startPreview = useScopeFreeCallback((previewKind, points) => {
    const action = MEASURE_KIND_SET.has(previewKind) ? 'measure' : previewKind === 'stamp' ? 'stamp'
      : SHAPE_KIND_SET.has(previewKind) ? 'shape' : '';
    if (!action || typeof commandsPreviewRef.current !== 'function') return null;
    const box = { points };
    const preview = commandsPreviewRef.current({
      // The caption and line ends reach past the corners; a stamp is centred on its point.
      area: () => {
        const shown = box.points.map(point => pdfToDisplay(page, point));
        const pad = action === 'stamp' ? 120 : 48;
        const x = Math.min(...shown.map(point => point.x)) - pad;
        const y = Math.min(...shown.map(point => point.y)) - pad;
        return { x, y, w: Math.max(...shown.map(point => point.x)) + pad - x, h: Math.max(...shown.map(point => point.y)) + pad - y };
      },
      commandsFor: async draft => {
        box.points = draft.points;
        const args = action === 'measure' ? { pageId: page.id, kind: draft.kind, points: draft.points, scale: scaleAtRef.current(draft.points[0]) }
          : action === 'stamp' ? { pageId: page.id, center: draft.points[0] } : { pageId: page.id, kind: draft.kind, points: draft.points };
        return (await measureStore.get().actions?.prepare?.(action, args)) || null;
      },
      onFirstPaint: shown => { if (previewRef.current === shown) setPdfiumDrawn(true); },
      onUnsupported: shown => {
        if (previewRef.current !== shown) return;
        shown.cancel();
        previewRef.current = false;
        setPdfiumDrawn(false);
      },
    });
    return preview || null;
  }, [page]);
  const dropPreview = useScopeFreeCallback((keep = false) => {
    if (previewRef.current) previewRef.current.cancel();
    previewRef.current = keep && previewRef.current === false ? false : null;
    setPdfiumDrawn(false);
  }, []);

  const finish = useScopeFreeCallback((points, drawnKind) => {
    const finishedKind = drawnKind === 'chain' && points.length === 2 ? 'distance' : drawnKind;
    // The draft's picture becomes the new annotation's until its tiles have painted (or goes, when nothing is placed).
    let held = previewRef.current || null;
    previewRef.current = null;
    setPdfiumDrawn(false);
    setDraft(null);
    if (finishedKind === 'calibrate') {
      touch(page.id, points[0]);
      setCalibration({ points });
      return;
    }
    if (finishedKind === 'callout') {
      setCalloutDraft({ points });
      return;
    }
    if (!previewablePoints(finishedKind, points)) {
      held?.cancel();
      return;
    }
    if (MEASURE_KIND_SET.has(finishedKind)) touch(page.id, points[0]);
    // A stamp's picture is asked for with the click, ahead of its commit in the worker's queue.
    if (finishedKind === 'stamp') held = startPreview('stamp', points);
    held?.update({ kind: finishedKind, points });
    if (held && !held.hold('', { waitForPaint: finishedKind === 'stamp' })) held = null;
    const run = MEASURE_KIND_SET.has(finishedKind)
      ? measure.actions.commit?.({ pageId: page.id, kind: finishedKind, points, scale: scaleAt(points[0]) })
      : finishedKind === 'stamp'
        ? measure.actions.commitStamp?.({ pageId: page.id, center: points[0] })
        : measure.actions.commitShape?.({ pageId: page.id, kind: finishedKind, points });
    let shown = null;
    if (finishedKind !== 'stamp' && !held?.painted) {
      setGhost(shown = { kind: finishedKind, points, caption: MEASURE_KIND_SET.has(finishedKind)
        ? stillReading(formatMeasure(finishedKind, points, scaleAt(points[0]), pdfLocale()), measure.reading) : '' });
    }
    Promise.resolve(run).then(result => whenPagePainted(svgRef.current, result?.committedRevision))
      .catch(() => {}).finally(() => { setGhost(current => (current === shown ? null : current)); held?.end(); });
  }, [measure.actions, measure.reading, page.id, scaleAt, startPreview]);
  scaleAtRef.current = scaleAt;

  // The draft changed: PDFium draws it as it would be placed now (the pointer's point counts as the next corner).
  // A preview keeps the zoom it was started with. Zoomed between two points, it is started again once the zoom rests; until
  // then the browser draws the points.
  const previewZoomRef = useRef(zoom);
  useEffect(() => {
    if (!draft) {
      previewZoomRef.current = zoom;
      if (previewRef.current !== null) dropPreview();
      return undefined;
    }
    const last = draft.points[draft.points.length - 1];
    const hover = draft.hover && !(Math.abs(draft.hover.x - last.x) < 1e-6 && Math.abs(draft.hover.y - last.y) < 1e-6)
      ? draft.hover : null;
    const points = [...draft.points, ...(hover ? [hover] : [])];
    if (draft.kind === 'calibrate' || !previewablePoints(draft.kind, points)) {
      dropPreview(true);
      return undefined;
    }
    if (previewRef.current === false) return undefined;
    const show = () => {
      if (!previewRef.current) previewRef.current = startPreview(draft.kind, points) || false;
      previewZoomRef.current = zoom;
      previewRef.current?.update?.({ kind: draft.kind, points });
    };
    if (previewZoomRef.current === zoom) { show(); return undefined; }
    if (previewRef.current) dropPreview();
    const timer = window.setTimeout(show, 150);
    return () => window.clearTimeout(timer);
  }, [draft, dropPreview, startPreview, zoom]);
  useEffect(() => () => { if (previewRef.current) previewRef.current.cancel(); }, []);

  const removeLastPoint = useScopeFreeCallback(() => {
    const current = draftRef.current;
    if (!current || current.points.length <= 1) setDraft(null);
    else setDraft({ ...current, points: current.points.slice(0, -1), ...(current.touch ? { hover: null } : {}) });
  }, []);

  // Keys while drawing: Enter finishes a perimeter or area, Backspace takes the last corner back, Escape cancels.
  // With a measurement selected: Delete removes it, Escape lets it go.
  useEffect(() => {
    if (!draft && !selected) return undefined;
    const key = event => {
      if (isTypingTarget(event.target)) return;
      const current = draftRef.current;
      if (current) {
        if (event.key === 'Escape') {
          setDraft(null);
        } else if (event.key === 'Enter' && !TWO_POINT_KINDS.has(current.kind)) {
          finish(current.points, current.kind);
        } else if (event.key === 'Backspace' || event.key === 'Delete') {
          removeLastPoint();
        } else {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === 'Escape' && gestureRef.current?.item) {
        // While dragging it takes this change back; the measurement stays chosen.
        event.preventDefault();
        event.stopPropagation();
        cancelEdit();
      } else if (selected && (event.key === 'Delete' || event.key === 'Backspace')) {
        event.preventDefault();
        event.stopPropagation();
        if (gestureRef.current?.item) return;
        if (corner >= 0) removePoint(selected, corner);
        else removeItem(selected);
      } else if (selected && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        measureStore.set({ selectedId: '' });
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [Boolean(draft), corner, finish, measure.actions, removeLastPoint, selected]);

  // A press anywhere outside the measurement UI lets the selected measurement go.
  useEffect(() => {
    if (!selected) return undefined;
    const down = event => {
      if (!event.target?.closest?.('[data-measure-ui], .oo-ui-popover')) measureStore.set({ selectedId: '' });
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [selected]);

  // --- drawing ------------------------------------------------------------------------------------------------
  const lastTapRef = useRef(null); // the finger's last tap while drawing, { x, y, at }: is the next one a double tap?
  const drawDown = event => {
    if (!active || calibration || calloutDraft || (event.button != null && event.button !== 0)) return;
    if (event.pointerType === 'touch' && !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    measureStore.set({ selectedId: '' });
    const current = draftRef.current;
    const anchor = current?.points[current.points.length - 1] || null;
    const { point, snapped } = eventPoint(event, anchor);
    if (!point) return;
    // preventDefault keeps the scale field focused until its popover closes. Enter already belongs to this drawing.
    if (isTypingTarget(document.activeElement)) document.activeElement.blur();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* synthetic pointer */ }
    gestureRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    const twoPoint = TWO_POINT_KINDS.has(kind);
    const byTouch = event.pointerType === 'touch';
    const doubleTap = byTouch && isDoubleTap(lastTapRef.current, event);
    lastTapRef.current = byTouch ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    if (kind === 'stamp') {
      finish([point], 'stamp');
      return;
    }
    if (!current) {
      setDraft({ kind, points: [point], hover: point, snapped, touch: byTouch });
      return;
    }
    if (twoPoint) {
      finish([current.points[0], point], kind);
      return;
    }
    if (doubleTap) { // a finger's second tap is never on the pixel of the first; too few points: the drawing goes on
      if (previewablePoints(kind, current.points)) finish(current.points, kind);
      return;
    }
    const last = current.points[current.points.length - 1];
    const lastDisplay = pdfToDisplay(page, last);
    const display = pdfToDisplay(page, point);
    const sameAsLast = Math.hypot(lastDisplay.x - display.x, lastDisplay.y - display.y) * zoom < 4;
    const firstDisplay = pdfToDisplay(page, current.points[0]);
    const onFirst = CLOSED_KINDS.has(kind) && current.points.length >= 3 &&
      Math.hypot(firstDisplay.x - display.x, firstDisplay.y - display.y) * zoom < (byTouch ? DOUBLE_TAP_PX : 8);
    if (onFirst) {
      finish(current.points, kind);
      return;
    }
    if (sameAsLast) return; // the second click of a double click; dblclick finishes
    setDraft({ ...current, points: [...current.points, point], hover: point, snapped, touch: byTouch });
  };

  const drawMove = event => {
    if (!active || calibration || calloutDraft) return;
    const current = draftRef.current;
    const anchor = current?.points[current.points.length - 1] || null;
    const { point, snapped } = eventPoint(event, anchor);
    if (!point) return;
    if (current) setDraft({ ...current, hover: point, snapped });
    setHoverPoint({ point, snapped, clientX: event.clientX, clientY: event.clientY });
  };

  const drawUp = event => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (!active || !gesture || gesture.id !== event.pointerId) return;
    const current = draftRef.current;
    // A lifted finger points at nothing any more: the picture shows what Done places.
    if (current?.touch && !TWO_POINT_KINDS.has(current.kind)) { setDraft({ ...current, hover: null }); return; }
    if (!current || current.points.length !== 1 || !TWO_POINT_KINDS.has(current.kind)) return;
    // Press, drag, release draws a distance in one gesture; a click without drag waits for the second click.
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 5) return;
    const { point } = eventPoint(event, current.points[0]);
    if (point) finish([current.points[0], point], current.kind);
  };

  const drawDoubleClick = event => {
    const current = draftRef.current;
    if (!active || !current || TWO_POINT_KINDS.has(current.kind)) return;
    event.preventDefault();
    event.stopPropagation();
    if (current.touch) return; // drawDown has judged the two taps; the browser counts taps far apart as a double tap too
    finish(current.points, current.kind);
  };

  // Drawn with a finger, the tool's options bar shows Done and "Remove last point" (point-drawing.jsx).
  const drawingByTouch = Boolean(draft?.touch) && !TWO_POINT_KINDS.has(draft.kind);
  const canFinish = drawingByTouch && previewablePoints(draft.kind, draft.points);
  useEffect(() => {
    publishPointDrawing(svgRef, drawingByTouch ? {
      canFinish,
      finish: () => { const current = draftRef.current; if (current) finish(current.points, current.kind); },
      back: () => removeLastPoint(),
    } : null);
  }, [canFinish, drawingByTouch, finish, removeLastPoint]);
  useEffect(() => () => publishPointDrawing(svgRef, null), []);

  /** Writes new points for an item (a distance with a third point becomes a chain, a chain of two a distance). */
  const writePoints = (item, points) => (MEASURE_KIND_SET.has(item.kind) ? measure.actions.update?.(item, points) : measure.actions.updateShape?.(item, points));
  /**
   * A change is on its way (`run`: its commit): it is shown and worked on from now on, until the page draws it. Refused, the
   * page shows what the file holds again; the commit says why.
   */
  const settle = (item, change, run, lift = null) => {
    const entry = { key: change.key, item, change, fields: changedFields(item, change) };
    setWritten(list => [...list, entry]);
    lift?.release();
    Promise.resolve(run).then(result => {
      if (result) lift?.accept(); else lift?.cancel();
      return whenPagePainted(svgRef.current, result?.committedRevision);
    }).catch(() => lift?.cancel()).finally(() => setWritten(list => list.filter(one => one !== entry)));
  };
  const removeItem = item => settle(item, { key: `change-${changeCount += 1}`, removed: true }, measure.actions.remove?.(item));
  const removePoint = (item, index) => {
    if (item.points.length <= (MIN_POINTS[item.kind] || 2)) { removeItem(item); return; }
    setCorner(-1);
    const points = item.points.filter((_, at) => at !== index);
    settle(item, { key: `change-${changeCount += 1}`, points, unseen: true }, writePoints(item, points)); // no picture: it was not dragged
  };

  // --- editing existing measurements (Edit PDF) ---------------------------------------------------------------
  // The dragged measurement itself follows the pointer, with its value: PDFium draws the page once without it
  // (annotation-lift.js), the browser draws what the commit will write.
  const pictureOf = (item, change) => measureEditPicture(item, change, { rotation: normalized(page.rotation),
    locale: navigator.language, measurement: MEASURE_KIND_SET.has(item.kind) });
  const boxOf = rect => {
    const [a, b] = [pdfToDisplay(page, { x: rect[0], y: rect[1] }), pdfToDisplay(page, { x: rect[2], y: rect[3] })];
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  };
  const liveRects = useRef(new Map()); // change key → where its picture is drawn now
  const liftItem = (item, key) => {
    const surface = svgRef.current?.closest('.oo-pdf-sheet')?.querySelector('.oo-pdf-page-surface');
    const own = item.kind === 'stamp' || !(item.points || []).length ? null : pictureOf(item, { points: item.points })?.rect;
    const drawn = [own, Array.isArray(item.rect) ? item.rect : null].filter(Boolean);
    if (!surface || !drawn.length) return null;
    return createAnnotationLift(surface, {
      annotations: [{ objectNumber: item.objectNumber, stableId: item.stableId || `annotation-object-${item.objectNumber}` }],
      nodes: () => [...(svgRef.current?.querySelectorAll(`[data-measure-live="${key}"]`) || [])],
      boxes: () => [...drawn, ...(liveRects.current.has(key) ? [liveRects.current.get(key)] : [])].map(boxOf),
    });
  };
  /** The gesture ends without a change: the page shows the measurement as it is. */
  const cancelEdit = () => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    gesture?.lift?.cancel();
    if (svgRef.current) svgRef.current.style.cursor = '';
    setEdit(null);
    setHoverPoint(null);
  };
  const editDown = (event, item, vertexIndex = -1, insertAt = -1) => {
    if (event.button != null && event.button !== 0) return;
    cancelEdit();
    event.preventDefault();
    event.stopPropagation();
    measure.actions.select?.(item);
    measureStore.set({ selectedId: item.id });
    if (MEASURE_KIND_SET.has(item.kind)) touch(page.id, item.points?.[0]);
    // The layer holds the pointer, never the grip: the grip for a new point goes with the first step, and the pointer went with it.
    // Off the line nothing of the layer takes the mouse, so the drag froze there and its release was never seen.
    svgRef.current.style.cursor = getComputedStyle(event.currentTarget).cursor;
    try { svgRef.current.setPointerCapture?.(event.pointerId); } catch { /* synthetic pointer */ }
    setCorner(insertAt < 0 ? vertexIndex : -1);
    const key = `change-${changeCount += 1}`;
    gestureRef.current = { key, lift: liftItem(item, key), id: event.pointerId, x: event.clientX, y: event.clientY, item, vertexIndex, insertAt,
      start: displayToPdf(page, {
        x: (event.clientX - svgRef.current.getBoundingClientRect().left) / zoom,
        y: (event.clientY - svgRef.current.getBoundingClientRect().top) / zoom,
      }),
      moved: false };
  };
  const editMove = event => {
    const gesture = gestureRef.current;
    if (!gesture?.item || gesture.id !== event.pointerId) return;
    [gesture.lastX, gesture.lastY] = [event.clientX, event.clientY];
    if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 3) return;
    // Another program's measurement Fernwork cannot work out: a new end would need a new number.
    if (gesture.item.beyond && (gesture.vertexIndex >= 0 || gesture.insertAt >= 0)) {
      cancelEdit();
      measure.actions.refuse?.(gesture.item);
      return;
    }
    gesture.moved = true;
    // Ctrl/⌘ held on a whole measurement of ours: the release drops a copy (as with every other object) and the original stays.
    gesture.copies = (event.ctrlKey || event.metaKey) && gesture.vertexIndex < 0 && gesture.insertAt < 0
      && MEASURE_KIND_SET.has(gesture.item.kind) && Boolean(gesture.item.own) && !gesture.item.beyond;
    gesture.lift?.start();
    gesture.lift?.keepSource(gesture.copies);
    const original = gesture.item.kind === 'stamp' ? rectCorners(gesture.item.rect) : gesture.item.points;
    if (gesture.insertAt >= 0) {
      const { point, snapped } = eventPoint(event, original[gesture.insertAt - 1]);
      if (!point) return;
      setEdit({ key: gesture.key, id: gesture.item.id, points: [...original.slice(0, gesture.insertAt), point, ...original.slice(gesture.insertAt)] });
      setHoverPoint({ point, snapped, clientX: event.clientX, clientY: event.clientY });
      return;
    }
    if (!gesture.copies && gesture.vertexIndex < 0 && DIMENSION_KINDS.has(gesture.item.kind) && !gesture.item.beyond) {
      // The dimension line moves parallel to itself only; it snaps to a point it should line up with.
      const { point, snapped } = eventPoint(event);
      if (!point) return;
      const grabbed = snapped ? 0 : dimensionOffset(original, gesture.start) - (gesture.item.dimension?.offset || 0);
      const offset = dimensionOffset(original, point) - grabbed;
      setEdit({ key: gesture.key, id: gesture.item.id, points: original, offset: Math.abs(offset) < 3 / zoom ? 0 : offset });
      setHoverPoint({ point, snapped, clientX: event.clientX, clientY: event.clientY });
      return;
    }
    let mark = {};
    if (gesture.vertexIndex >= 0) {
      const neighbour = original[gesture.vertexIndex - 1] || original[gesture.vertexIndex + 1] || null;
      const { point, snapped } = eventPoint(event, neighbour);
      if (!point) return;
      mark = { point, snapped };
      setEdit({ key: gesture.key, id: gesture.item.id, points: original.map((value, index) => (index === gesture.vertexIndex ? point : value)) });
    } else {
      const { point } = eventPoint(event, null, { snap: false });
      if (!point) return;
      const dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
      setEdit({ key: gesture.key, id: gesture.item.id, points: original.map(value => ({ x: value.x + dx, y: value.y + dy })), dx, dy, from: gesture.item.rect });
    }
    setHoverPoint({ ...mark, clientX: event.clientX, clientY: event.clientY });
  };
  const editUp = event => {
    if (!gestureRef.current?.item || gestureRef.current.id !== event.pointerId) return;
    // Where it was let go: the last steps may have come too fast to be seen.
    // Ctrl counts as it is then, also when it changed without a step of the mouse.
    if (event.clientX !== gestureRef.current.lastX || event.clientY !== gestureRef.current.lastY
      || (event.ctrlKey || event.metaKey) !== Boolean(gestureRef.current.copies)) editMove(event);
    const gesture = gestureRef.current, edit = editRef.current;
    if (!gesture?.moved || edit?.key !== gesture.key) { cancelEdit(); return; }
    gestureRef.current = null;
    svgRef.current.style.cursor = '';
    setEdit(null);
    setHoverPoint(null);
    const changed = edit.points;
    if (gesture.copies) {
      gesture.lift?.cancel();
      const { kind: copied, scale } = gesture.item, shown = { kind: copied, points: changed, caption: formatMeasure(copied, changed, scale, pdfLocale()) };
      setGhost(shown);
      Promise.resolve(measure.actions.paste?.(gesture.item, page.id, changed)).then(result => whenPagePainted(svgRef.current, result?.committedRevision))
        .catch(() => {}).finally(() => setGhost(current => (current === shown ? null : current)));
      return;
    }
    // A whole measurement of ours is rewritten (its caption follows); markups and another program's measurements move as
    // they are, a corner edit redraws them.
    const run = edit.offset != null
      ? measure.actions.update?.(gesture.item, changed, { offset: edit.offset })
      : gesture.insertAt >= 0 || (MEASURE_KIND_SET.has(gesture.item.kind) && (gesture.item.own || gesture.vertexIndex >= 0))
        ? writePoints(gesture.item, changed)
      : gesture.vertexIndex < 0
        ? measure.actions.translate?.(gesture.item, edit.dx, edit.dy)
        : measure.actions.updateShape?.(gesture.item, changed);
    settle(gesture.item, edit, run, gesture.lift);
  };
  // The tool or the page went while something was held.
  useEffect(() => () => { if (gestureRef.current?.item) cancelEdit(); }, [tool, page.id]);

  if (!active && !(selectable && items.length) && !ghost && !written.length) return null;

  const width = size.width * zoom;
  const height = size.height * zoom;
  const draftPoints = draft ? [...draft.points, ...(draft.hover ? [draft.hover] : [])] : [];
  const draftDisplay = draftPoints.map(point => pdfToDisplay(page, point));
  /** Where an item's line is drawn, and a dimension's extension lines (display space). */
  const drawnParts = (item, points, offset) => {
    if (!DIMENSION_KINDS.has(item.kind)) return { line: points.map(point => pdfToDisplay(page, point)), extensions: [] };
    const layout = dimensionLayout(points, { ...item.dimension, offset });
    return { line: layout.line.map(point => pdfToDisplay(page, point)), extensions: layout.extensions.map(pair => pair.map(point => pdfToDisplay(page, point))) };
  };
  // Drawn by the browser: what is held, and what was let go until the page draws it; of one measurement only its last change.
  const held = edit && gestureRef.current?.item ? [{ key: edit.key, item: gestureRef.current.item, change: edit }] : [];
  // One that was not dragged (`unseen`) needs a picture only where the change before has taken the ink off the page.
  const pictures = [...written, ...held].filter(({ item, change }, index, all) => !change.removed && !all.slice(index + 1).some(later => later.item.id === item.id) &&
    (!change.unseen || all.slice(0, index).some(earlier => earlier.item.id === item.id && !earlier.change.unseen)))
    .map(({ key, item, change }) => ({ key, item, picture: pictureOf(item, change) })).filter(({ picture }) => picture);
  liveRects.current = new Map(pictures.map(({ key, picture }) => [key, picture.rect]));
  const readoutPoints = edit ? edit.points : draftPoints;
  const readoutKind = edit ? (items.find(item => item.id === edit.id)?.kind || '') : draft?.kind || '';
  let readout = '';
  if (!MEASURE_KIND_SET.has(readoutKind) && readoutKind !== 'calibrate' && kind !== 'calibrate' && !MEASURE_KIND_SET.has(kind)) {
    readout = edit ? ''
      : kind === 'stamp' ? tr("Click to place the stamp")
        : draft && CLOSED_KINDS.has(draft.kind) ? (draft.touch ? tr("Tap the corners, then Done") : tr("Click the corners; Enter finishes"))
          : draft?.kind === 'polyline' ? (draft.touch ? tr("Tap the points, then Done") : tr("Click the points; Enter finishes"))
            : draft?.kind === 'callout' ? tr("Click where the text goes") : kind === 'callout' ? tr("Click what the callout points at") : '';
  } else if (readoutKind && readoutPoints.length >= 2) {
    if (readoutKind === 'calibrate') {
      const pt = Math.hypot(readoutPoints[1].x - readoutPoints[0].x, readoutPoints[1].y - readoutPoints[0].y);
      readout = tr("{v1} mm on the page", { v1: formatNumber(pt * PT_IN_METERS * 1000, 1, pdfLocale()) });
    } else {
      const scale = edit ? items.find(item => item.id === edit.id)?.scale || scaleAt(readoutPoints[0]) : scaleAt(readoutPoints[0]);
      readout = stillReading(formatMeasure(readoutKind, readoutPoints, scale, pdfLocale()), measure.reading && !edit);
      if (readoutKind === 'area' && readoutPoints.length < 3) readout = tr("{v1} the next corner", { v1: draft?.touch ? tr("Tap") : tr("Click") });
      if (scale.source === 'default' && !edit && !measure.reading) readout += tr(" (1:1, not calibrated)");
    }
  } else if (draft?.kind === 'area' || draft?.kind === 'perimeter') {
    readout = tr("{v1} the next corner", { v1: draft?.touch ? tr("Tap") : tr("Click") });
  }
  const snapType = (draft?.hover && draft.snapped) || hoverPoint?.snapped || '';
  const snapMarker = snapType ? pdfToDisplay(page, draft?.hover || hoverPoint.point) : null;
  const svgRect = svgRef.current?.getBoundingClientRect();
  let handles = null;

  return (
    <>
      <svg
        ref={svgRef}
        className={`oo-pdf-measure-layer ${active ? 'is-drawing' : ''}`}
        data-measure-ui=""
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ width, height }}
        onPointerDown={active ? drawDown : undefined}
        onPointerMove={active ? drawMove : editMove}
        onPointerUp={active ? drawUp : editUp}
        onPointerCancel={cancelEdit}
        onLostPointerCapture={event => { if (gestureRef.current?.item && gestureRef.current.id === event.pointerId) cancelEdit(); }}
        onPointerLeave={() => setHoverPoint(null)}
        onDoubleClick={active ? drawDoubleClick : undefined}
        aria-label={active ? tr("{v1}: click on the page", { v1: tr(MEASURE_LABELS[kind]) || MARKUP_LABELS[kind] || tr("Calibrate scale") }) : tr("Measurements and markups")}
      >
        {active && <rect className="oo-pdf-measure-capture" x="0" y="0" width={width} height={height} />}
        {items.map(item => {
          const points = edit?.id === item.id ? edit.points.map(point => pdfToDisplay(page, point)) : itemDisplayPoints(page, item);
          const isSelected = selected?.id === item.id;
          const interactive = selectable && !active;
          const closed = CLOSED_KINDS.has(item.kind);
          if (item.kind === 'stamp') {
            return (
              <g key={item.id} className={`oo-pdf-measure-item is-stamp ${isSelected ? 'is-selected' : ''}`} data-measure-id={item.id}>
                {interactive && <path className="oo-pdf-measure-hit is-area" d={pathData(points, zoom, true)} onPointerDown={event => editDown(event, item)} />}
                {(isSelected || edit?.id === item.id) && <path className="oo-pdf-measure-outline" d={pathData(points, zoom, true)} />}
              </g>
            );
          }
          const { line, extensions } = drawnParts(item, edit?.id === item.id ? edit.points : item.points || [],
            edit?.id === item.id && edit.offset != null ? edit.offset : item.dimension?.offset || 0);
          const path = [pathData(line, zoom, closed), ...extensions.map(pair => pathData(pair, zoom))].join(' ');
          // SVG hits the last painted target. Keep the paths in document order, with only the grips above them.
          if (interactive && isSelected) {
            const sides = closed ? points.length : points.length - 1;
            handles = <g key={item.id}>
              {!edit && Array.from({ length: sides }, (_, index) => {
                // A small plus beside the middle of each section: dragging it puts a new point in there. Not on the line: taken
                // there, the line itself is meant to move.
                const at = addPointGrip(line, index, { ...addPointRoom(item, zoom), width, height });
                return at && (
                  <g key={`add-${index}`} className="oo-pdf-measure-handle is-add" data-insert-at={index + 1} transform={`translate(${at.x} ${at.y})`}
                    onPointerDown={event => editDown(event, item, -1, index + 1)}>
                    <title>{tr("Add a point")}</title>
                    <circle className="oo-pdf-measure-add-reach" r="9" />
                    <circle r="6" />
                    <path d="M-3 0H3M0 -3V3" />
                  </g>
                );
              })}
              {points.map((point, index) => (
                <circle key={index} className={`oo-pdf-measure-handle ${corner === index ? 'is-picked' : ''}`} cx={point.x * zoom} cy={point.y * zoom} r="5"
                  onPointerDown={event => editDown(event, item, index)} />
              ))}
            </g>;
          }
          return (
            <g key={item.id} className={`oo-pdf-measure-item ${isSelected ? 'is-selected' : ''} ${DIMENSION_KINDS.has(item.kind) ? 'is-dimension' : ''}`} data-measure-id={item.id}>
              {interactive && (
                <path className="oo-pdf-measure-hit" d={path} style={{ cursor: DIMENSION_KINDS.has(item.kind) ? dimensionCursor(line) : undefined }}
                  onPointerDown={event => editDown(event, item)} />
              )}
              {(isSelected || edit?.id === item.id) && <path className="oo-pdf-measure-outline" d={path} />}
            </g>
          );
        })}
        {handles}
        {pictures.map(({ key, item, picture }) => <MeasureLivePicture key={key} id={key} picture={picture} matrix={userSpaceMatrix(page)} box={boxOf(picture.rect)} zoom={zoom}
          loadBitmap={() => loadNativePreview?.({ id: item.id, annotationObjectNumber: item.objectNumber, annotationIndex: item.annotationIndex })} />)}
        {ghost && (
          <path className="oo-pdf-measure-draft is-pending" style={{ stroke: measure.settings.color }}
            d={pathData(ghost.points.map(point => pdfToDisplay(page, point)), zoom, CLOSED_KINDS.has(ghost.kind))} />
        )}
        {ghost?.caption && (() => {
          // The measurement's value where its caption will be, until the page draws the written annotation.
          const shown = ghost.points.map(point => pdfToDisplay(page, point));
          const x = shown.reduce((sum, point) => sum + point.x, 0) / shown.length * zoom;
          const y = shown.reduce((sum, point) => sum + point.y, 0) / shown.length * zoom - 8;
          return <text className="oo-pdf-measure-ghost-caption" x={x} y={y} textAnchor="middle" style={{ fill: measure.settings.color }}>{ghost.caption}</text>;
        })()}
        {(calibration || calloutDraft) && (
          <path className="oo-pdf-measure-draft is-calibration"
            d={pathData((calibration || calloutDraft).points.map(point => pdfToDisplay(page, point)), zoom)} />
        )}
        {calibration && (() => {
          // The calibration line: blue, with its end points and what the plan says it measures (step 2 asks for the truth).
          const [a, b] = calibration.points.map(point => pdfToDisplay(page, point));
          const base = scaleForPoint(viewports, calibration.points[0], defaultScale());
          const length = Math.hypot(calibration.points[1].x - calibration.points[0].x, calibration.points[1].y - calibration.points[0].y);
          const text = `${formatNumber(length * base.factor, base.precision ?? 2, pdfLocale())} ${base.unitLabel || base.unit}`;
          const x = (a.x + b.x) / 2 * zoom + 10;
          const y = (a.y + b.y) / 2 * zoom;
          return (
            <g className="oo-pdf-calibration-mark">
              {[a, b].map((point, index) => <circle key={index} className="oo-pdf-calibration-end" cx={point.x * zoom} cy={point.y * zoom} r="5" />)}
              <rect className="oo-pdf-calibration-label" x={x} y={y - 10} width={text.length * 7 + 14} height="20" rx="4" />
              <text className="oo-pdf-calibration-text" x={x + 7} y={y + 4}>{text}</text>
            </g>
          );
        })()}
        {draft && draftDisplay.length >= 1 && (
          <>
            {!pdfiumDrawn && (draft.kind === 'area' || draft.kind === 'polygon') && draftDisplay.length >= 3 && (
              <path className="oo-pdf-measure-fill" style={{ fill: measure.settings.color }} d={pathData(draftDisplay, zoom, true)} />
            )}
            {!pdfiumDrawn && <path className={`oo-pdf-measure-draft ${draft.kind === 'calibrate' ? 'is-calibration' : ''}`}
              style={draft.kind === 'calibrate' ? undefined : { stroke: MEASURE_KIND_SET.has(draft.kind) ? measure.settings.color : comment.shapeColor }}
              d={pathData(draftDisplay, zoom, CLOSED_KINDS.has(draft.kind) && draftDisplay.length >= 3)} />}
            {draftDisplay.slice(0, draft.points.length).map((point, index) => (
              <circle key={index} className="oo-pdf-measure-vertex" cx={point.x * zoom} cy={point.y * zoom} r="3" />
            ))}
          </>
        )}
        {snapMarker && <SnapMark point={snapMarker} type={snapType} zoom={zoom} />}
      </svg>
      {readout && hoverPoint?.clientX != null && createPortal(
        <div className="oo-pdf-gesture-readout oo-pdf-measure-readout" role="status" aria-live="off"
          style={{ left: Math.min(hoverPoint.clientX + 16, window.innerWidth - 200), top: Math.min(hoverPoint.clientY + 18, window.innerHeight - 36) }}>
          {readout}
        </div>,
        document.body,
      )}
      {selected && !edit && svgRect && createPortal(
        <MeasureChip item={selected} page={page} zoom={zoom} layerRef={svgRef} onRemove={() => removeItem(selected)}
          onStyle={change => measure.actions.update?.(selected, selected.points, change)} />,
        document.body,
      )}
      {calloutDraft && svgRect && createPortal(
        <CalloutTextDialog
          anchor={(() => {
            const b = pdfToDisplay(page, calloutDraft.points[1]);
            return { x: svgRect.left + b.x * zoom, y: svgRect.top + b.y * zoom };
          })()}
          onCancel={() => setCalloutDraft(null)}
          onApply={async value => {
            await measure.actions.commitCallout?.({ pageId: page.id, tip: calloutDraft.points[0], anchor: calloutDraft.points[1], value });
            setCalloutDraft(null);
          }}
        />,
        document.body,
      )}
    </>
  );
}

/** The resize arrow across the dimension line: it moves only that way. */
function dimensionCursor(line) {
  const a = line[0], b = line[line.length - 1];
  const turn = ((Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI) % 180 + 180) % 180;
  return turn < 22.5 || turn >= 157.5 ? 'ns-resize' : turn < 67.5 ? 'nesw-resize' : turn < 112.5 ? 'ew-resize' : 'nwse-resize';
}

function rectCorners(rect) {
  if (!rect) return [];
  return [{ x: rect[0], y: rect[1] }, { x: rect[2], y: rect[1] }, { x: rect[2], y: rect[3] }, { x: rect[0], y: rect[3] }];
}

// These boxes are portals: React hands their presses on to the page, which captured the pointer for a selection frame, so
// a mouse click never reached their buttons.
const stopAtChip = event => event.stopPropagation();

function CalloutTextDialog({ anchor, onApply, onCancel }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const submit = async event => {
    event?.preventDefault();
    if (!value.trim()) { setError(tr("Type the callout text.")); return; }
    setBusy(true);
    try { await onApply(value); } catch (applyError) { setError(applyError?.message || tr("The callout could not be added.")); setBusy(false); }
  };
  return (
    <form className="oo-pdf-measure-calibrate oo-pdf-callout-dialog" data-measure-ui="" onPointerDown={stopAtChip} role="dialog" aria-label={tr("Callout text")}
      style={{ left: Math.max(8, Math.min(anchor.x - 20, window.innerWidth - 316)), top: Math.min(anchor.y + 14, window.innerHeight - 170) }}
      onSubmit={submit}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onCancel(); }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event);
      }}>
      <strong>{tr("Callout")}</strong>
      <textarea ref={inputRef} rows="3" aria-label={tr("Callout text")} value={value} placeholder={tr("Text")}
        onChange={event => { setValue(event.target.value); setError(''); }} />
      <div className="oo-pdf-measure-calibrate-row">
        <Button type="submit" variant="primary" busy={busy} title={tr("Ctrl+Enter")}>{tr("Add")}</Button>
        <Button onClick={onCancel}>{tr("Cancel")}</Button>
      </div>
      {error && <span className="oo-pdf-measure-error" role="alert">{error}</span>}
    </form>
  );
}

/** What the pluses of an item keep clear of (addPointGrip). */
function addPointRoom(item, zoom) {
  const straight = DIMENSION_KINDS.has(item.kind), style = straight ? dimensionStyle(item.dimension) : null;
  return { zoom, closed: CLOSED_KINDS.has(item.kind), straight, text: style?.textPosition, textHeight: style ? style.fontSize * 1.6 * zoom : 0 };
}

/** The page view, and the room in it that no bar takes (window pixels). */
function pageRoom(layer) {
  const box = layer.closest('.oo-pdf-viewport')?.getBoundingClientRect();
  const view = { left: Math.max(8, box?.left || 0), top: Math.max(8, box?.top || 0),
    right: Math.min(window.innerWidth - 8, box?.right || Infinity), bottom: Math.min(window.innerHeight - 8, box?.bottom || Infinity) };
  const area = { ...view };
  const middle = (area.top + area.bottom) / 2;
  for (const node of document.querySelectorAll('.oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-contextbar, .oo-pdf-mobile-actionbar')) {
    const bar = node.getBoundingClientRect();
    if (!(bar.width > 0 && bar.height > 0) || bar.height > 120) continue;
    if (bar.bottom < middle) area.top = Math.max(area.top, bar.bottom + 4); else if (bar.top > middle) area.bottom = Math.min(area.bottom, bar.top - 4);
  }
  return { view, area };
}

function MeasureChip({ item, page, zoom, layerRef, onRemove, onStyle }) {
  const styleRef = useRef(null), chipRef = useRef(null);
  const [styleOpen, setStyleOpen] = useState(false);
  // Clear of the whole drawing: a moved dimension line and its caption lie away from the measured points.
  const placeRef = useRef(null);
  placeRef.current = () => {
    const chip = chipRef.current, layer = layerRef.current;
    if (!chip || !layer) return;
    const origin = layer.getBoundingClientRect();
    const onScreen = point => ({ x: point.x * zoom + origin.left, y: point.y * zoom + origin.top });
    const points = itemDisplayPoints(page, item).map(onScreen);
    const layout = DIMENSION_KINDS.has(item.kind) ? dimensionLayout(item.points, { ...item.dimension }) : null;
    const line = layout ? layout.line.map(point => onScreen(pdfToDisplay(page, point))) : points;
    const pairs = line.slice(1).map((point, index) => [line[index], point]);
    if (CLOSED_KINDS.has(item.kind) && line.length > 2) pairs.push([line[line.length - 1], line[0]]);
    // The pluses for new points stay free as well.
    const shown = pageDisplaySize(page), closed = CLOSED_KINDS.has(item.kind);
    const inPage = (layout ? layout.line : item.points || []).map(point => pdfToDisplay(page, point));
    for (let index = 0; index < inPage.length - (closed ? 0 : 1); index += 1) {
      const grip = addPointGrip(inPage, index, { ...addPointRoom(item, zoom), width: shown.width * zoom, height: shown.height * zoom });
      if (grip) pairs.push([-9, 9].map(step => ({ x: grip.x + step + origin.left, y: grip.y + origin.top })));
    }
    const segments = [...pairs, ...(layout?.extensions || []).map(pair => pair.map(point => onScreen(pdfToDisplay(page, point))))];
    const all = [...points, ...line], caption = MEASURE_KIND_SET.has(item.kind) ? dimensionStyle(item.dimension).fontSize * 1.8 * zoom : 0;
    const place = placeMeasureChip({ segments, ...pageRoom(layer), size: { width: chip.offsetWidth, height: chip.offsetHeight },
      drawn: { left: Math.min(...all.map(point => point.x)) - (layout ? caption : 0), right: Math.max(...all.map(point => point.x)) + (layout ? caption : 0),
        top: Math.min(...all.map(point => point.y)) - caption, bottom: Math.max(...all.map(point => point.y)) + (layout ? caption : 6) } });
    chip.style.visibility = place ? 'visible' : 'hidden';
    if (place) { chip.style.left = `${Math.round(place.left)}px`; chip.style.top = `${Math.round(place.top)}px`; }
  };
  useLayoutEffect(() => placeRef.current());
  // It goes with the page: while scrolling it stood still and came to lie on the line it belongs to.
  useEffect(() => {
    let frame = 0;
    const follow = () => { frame ||= requestAnimationFrame(() => { frame = 0; placeRef.current(); }); };
    window.addEventListener('scroll', follow, { capture: true, passive: true });
    window.addEventListener('resize', follow);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow); };
  }, []);
  if (!MEASURE_KIND_SET.has(item.kind)) {
    return (
      <div ref={chipRef} className="oo-pdf-measure-chip" data-measure-ui="" onPointerDown={stopAtChip} role="toolbar" aria-label={MARKUP_LABELS[item.kind] || tr("Markup")}>
        <strong>{MARKUP_LABELS[item.kind] || tr("Markup")}</strong>
        {item.author && <span className="oo-pdf-measure-chip-kind">{item.author}</span>}
        <IconButton icon="trash-2" label={tr("Delete")} shortcut={tr("Del")} size="sm" onClick={onRemove} />
      </div>
    );
  }
  // What another program measured in a way Fernwork cannot: its own words, no number of ours.
  const value = item.beyond ? item.contents.split(/[\r\n]/u)[0] || tr("Measured by another program")
    : `${formatNumber(item.value, item.scale?.precision ?? 2, pdfLocale())} ${item.unitLabel}`;
  return (
    <div ref={chipRef} className="oo-pdf-measure-chip" data-measure-ui="" onPointerDown={stopAtChip} role="toolbar" aria-label={tr("{v1} measurement", { v1: tr(MEASURE_LABELS[item.kind]) })}>
      <span className="oo-pdf-measure-chip-kind">{tr(MEASURE_LABELS[item.kind])}</span>
      <strong>{value}</strong>
      {item.kind === 'area' && !item.beyond && Number.isFinite(item.perimeter) && (
        <span>· {formatNumber(item.perimeter, item.scale?.precision ?? 2, pdfLocale())} {item.scale?.unitLabel}</span>
      )}
      {item.scale && (item.scale.label.trim() || !item.unitLabel.trim()) && <span className="oo-pdf-measure-chip-scale">{item.scale.label.trim() || noUnit()}</span>}
      {!item.beyond && <IconButton ref={styleRef} icon="settings" label={tr("Measurement style")} size="sm" aria-expanded={styleOpen} onClick={() => setStyleOpen(open => !open)} />}
      {styleOpen && <div data-measure-ui="">
        <DimensionStylePanel anchor={styleRef} kind={item.kind} value={{ ...item.dimension, color: item.color, width: item.width }}
          scaleUnit={item.scale?.unit} ratio={item.scale?.ratio} onChange={onStyle} onClose={() => setStyleOpen(false)}
          onDefault={() => measureStore.setSettings({ color: item.color, width: item.width, dimension: dimensionStyle(item.dimension) })} />
      </div>}
      <IconButton icon="trash-2" label={tr("Delete measurement")} shortcut={tr("Del")} size="sm" onClick={onRemove} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

/** True while a media query matches (a phone-narrow window, a touch screen). */
function useMedia(query) {
  const [matches, setMatches] = useState(() => Boolean(globalThis.matchMedia?.(query).matches));
  useEffect(() => {
    const media = globalThis.matchMedia?.(query);
    if (!media) return undefined;
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

// A deviation above this is more likely a wrong scale than a distorted scan: Calibrate offers to change the scale.
const SCALE_MISMATCH = 0.03;

/** A scale ratio rounded the way plans are labelled: 561.7 reads 560, 12.34 reads 12.3. */
function roundRatio(ratio) {
  if (!(ratio > 0)) return 0;
  if (ratio >= 100) return Math.round(ratio / 10) * 10;
  if (ratio >= 10) return Math.round(ratio);
  return Number(ratio.toFixed(2));
}

const ratioLabel = text => String(text || '').replace(/^1\s*:\s*/u, '1 : ');
/** The calibration factor, always with three decimals ("×1.002"). */
const factorText = factor => `×${formatNumber(factor, 3, pdfLocale())}`;
/** "1:500", "1 : 500", "M 1:500", "Maßstab 1:500" read as 500 in the scale field. */
const ratioFromText = text => String(text ?? '').replace(/^\s*(?:m(?:a(?:ß|ss)stab|assstab|aßstab)?|scale)?\s*:?\s*1\s*:\s*/iu, '');

const UNIT_OPTIONS = MEASURE_UNIT_IDS.map(id => ({ value: id, label: MEASURE_UNITS[id].label }));

/**
 * The scale popover of the Distance bar (variant B of the design): scale and unit, the correction factor, and
 * Calibrate in two steps: draw a line of known length on the plan, then enter its length here. Calibrating and
 * changing the scale call the same shell actions as before; only their place changed.
 */
function MeasureScalePopover({ anchor, mode, measure, target, pageScale, calibration, calibrated, unit, onUnit, unsupported,
  touch, onClose, onCalibrate, onFinishCalibration }) {
  const pageId = measure.activePageId;
  const draft = measure.calibrationDraft?.pageId === pageId ? measure.calibrationDraft : null;
  const [real, setReal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => { setReal(null); setFailure(''); }, [draft?.points?.[0]?.x, draft?.points?.[0]?.y, draft?.points?.[1]?.x, draft?.points?.[1]?.y]);

  const [choice, setChoice] = useState(null);
  const de = pdfLocale() === 'de';
  const askScope = (title, apply, at) => {
    const items = measurementsForScale(measure.items.filter(item => item.pageId === pageId),
      { viewports: measure.viewports?.[pageId], calibration }, at);
    if (!items.length) return apply(new Set());
    setChoice({ title, apply, ids: new Set(items.map(item => item.id)) });
  };
  if (choice) {
    const count = choice.ids.size;
    const finish = ids => { setChoice(null); choice.apply(ids); };
    return <PopoverPanel anchor={anchor} align="start" title={choice.title} label={tr("Scale")} onClose={onClose}>
      <Button block variant="primary" autoFocus onClick={() => finish(new Set())}>
        {de ? 'Nur für neue Maße' : 'New measurements only'}
      </Button>
      <Button block onClick={() => finish(choice.ids)}>
        {de ? (count === 1 ? 'Auch das vorhandene Maß umrechnen' : `Auch die ${count} vorhandenen umrechnen`)
          : (count === 1 ? 'Also update the existing measurement' : `Also update the ${count} existing measurements`)}
      </Button>
    </PopoverPanel>;
  }
  const applyRatio = (ratio, nextUnit = unit, keepCalibration = false) => {
    if (!(ratio > 0)) return;
    const at = draft?.points[0] || target.at;
    askScope(`${tr("Scale 1 :")} ${fmt.number(ratio, { useGrouping: false, maximumSignificantDigits: 6 })} · ${MEASURE_UNITS[nextUnit].label}`, recalculate => {
      measureStore.setSettings({ unit: nextUnit });
      onUnit(nextUnit);
      measure.actions.setRatio?.({ pageId, ratio, unit: nextUnit, keepCalibration, target: at, recalculate });
      if (draft) onFinishCalibration();
    }, at);
  };

  if (mode === 'step1') {
    return <PopoverPanel anchor={anchor} align="start" title={tr("Calibrate · step 1 of 2")} label={tr("Calibrate scale")} closeOnOutside={false}
      onClose={onClose} footer={<Button onClick={() => onClose('button')}>{tr("Cancel")}</Button>}>
      <Note>{tr("Draw a line on the plan whose real length you know, for example a dimension or a boundary:")} {touch ? tr("tap") : tr("click")} {tr("its start, then its end.")}</Note>
    </PopoverPanel>;
  }

  if (mode === 'step2' && draft) {
    const [a, b] = draft.points;
    const lengthPt = Math.hypot(b.x - a.x, b.y - a.y);
    const base = scaleForPoint(measure.viewports?.[pageId] || [], a, defaultScale());
    const measured = `${formatNumber(lengthPt * base.factor, base.precision ?? 2, pdfLocale())} ${base.unitLabel || base.unit}`;
    const resultFor = value => {
      if (!(value > 0)) return null;
      try { return calibrationFromMeasurement(lengthPt, value, unit, base); } catch { return null; }
    };
    const result = resultFor(real);
    const deviation = result ? Math.abs(result.factor - 1) : 0;
    const impliedRatio = result ? roundRatio((real * MEASURE_UNITS[unit].meters) / (lengthPt * PT_IN_METERS)) : 0;
    const suggestScale = Boolean(result) && impliedRatio > 0 && (!pageScale || deviation > SCALE_MISMATCH);
    const error = real != null && !(real > 0) ? tr("Enter a length above 0.") : null;
    const apply = (value = real) => {
      if (busy || !resultFor(value)) return;
      askScope(de ? 'Kalibrierung anwenden' : 'Apply calibration', recalculate => calibrate(value, recalculate));
    };
    const calibrate = async (value, recalculate) => {
      setBusy(true);
      setFailure('');
      try {
        measureStore.setSettings({ unit });
        await measure.actions.calibrate?.({ pageId, points: draft.points, length: value, unit, recalculate });
        onFinishCalibration();
      } catch (applyError) {
        setFailure(applyError?.message || tr("The calibration could not be computed."));
        setBusy(false);
      }
    };
    return <PopoverPanel anchor={anchor} align="start" title={tr("Calibrate · step 2 of 2")} label={tr("Calibrate scale")} closeOnOutside={false}
      onClose={onClose}
      footer={<><Button onClick={() => onClose('button')}>{tr("Cancel")}</Button>
        <Button variant="primary" disabled={!result} busy={busy} onClick={() => apply()}>{tr("Apply")}</Button></>}>
      <ValueRow label={tr("Measured")} actions={<Button variant="quiet" size="sm" icon="rotate-ccw"
        onClick={() => measureStore.set({ calibrationDraft: null })}>{tr("Draw again")}</Button>}>{measured}</ValueRow>
      <FieldRow>
        <NumberField label={tr("Real length")} value={real} error={error || failure || undefined} placeholder={tr("e.g. 24.5")}
          onCommit={setReal} onDraft={value => setReal(Number.isFinite(value) ? value : null)}
          onSubmit={value => { setReal(value); void apply(value); }} autoFocus />
        <Select label={tr("Unit")} width="sm" value={unit} options={UNIT_OPTIONS}
          onChange={value => { onUnit(value); measureStore.setSettings({ unit: value }); }} />
      </FieldRow>
      {result && !suggestScale && <Note tone="success">{tr("Correction")} {factorText(result.factor)}{pageScale ? tr(" on {v1}", { v1: ratioLabel(pageScale.label) }) : ''}.</Note>}
      {result && suggestScale && <>
        <Note tone="warning">{pageScale
          ? tr("Deviates {v1} % from {v2}. This looks like a wrong scale, not a distorted scan.", { v1: Math.round(deviation * 100), v2: ratioLabel(pageScale.label) })
          : tr("No scale is set. A scale is usually better than a correction on 1 : 1.")}</Note>
        <Button block onClick={() => applyRatio(impliedRatio, unit)}>{tr("Set scale 1 : {ratio} instead", { ratio: fmt.number(impliedRatio, { useGrouping: false }) })}</Button>
      </>}
    </PopoverPanel>;
  }

  const ratio = pageScale?.ratio ? Number(pageScale.ratio.toPrecision(6)) : null;
  return <PopoverPanel anchor={anchor} align="start" title={tr("Scale")} label={tr("Scale")} onClose={onClose}>
    <FieldRow>
      <NumberField label={tr("Scale 1 :")} labelPosition="start" value={ratio} placeholder={tr("e.g. 500")} min={0.01}
        transform={ratioFromText} onCommit={value => applyRatio(value)} />
      <Select label={tr("Unit")} labelPosition="hidden" width="sm" value={unit} options={UNIT_OPTIONS}
        onChange={value => { if (ratio) applyRatio(ratio, value, true); else { onUnit(value); measureStore.setSettings({ unit: value }); } }} />
    </FieldRow>
    {!pageScale && !calibrated && <Note tone="warning">{tr("Without a scale the tool measures 1 : 1 in paper units.")}</Note>}
    {target.several && <Note>{target.chosen
      ? tr("This plan has several scales. This one is for the drawing you measured or chose last; the others keep theirs.")
      : tr("This plan has several scales. To change the scale of a drawing on it, measure in that drawing first.")}</Note>}
    {calibrated && !target.several && <Note>{tr("Changing the scale resets the calibration.")}</Note>}
    {unsupported && <Note tone="warning">{tr("This page also has a {v1} viewport, which {v2} cannot measure with.", { v1: unsupported.unsupported, v2: product().name })}</Note>}
    <PanelSection flush title={tr("Calibration")}>
      {calibrated
        ? <ValueRow label={tr("Correction")} actions={<Button variant="quiet" size="sm" icon="rotate-ccw"
          onClick={() => askScope(de ? 'Kalibrierung zurücksetzen' : 'Reset calibration',
            recalculate => measure.actions.resetCalibration?.({ pageId, recalculate }))}>{tr("Reset")}</Button>}>{factorText(calibration.factor)}</ValueRow>
        : <Note>{tr("Corrects distortion of scans and prints: draw a line of known length and enter it.")}</Note>}
      <Button block icon="ruler" onClick={onCalibrate}>{calibrated ? tr("Calibrate again") : tr("Calibrate")}</Button>
    </PanelSection>
  </PopoverPanel>;
}

/** The measurements popover: how many, line width (phones keep it out of the bar), CSV export. */
function MeasureListPopover({ anchor, measure, pageCount, narrow, onClose }) {
  const count = measure.items.length;
  return <PopoverPanel anchor={anchor} align="start" title={tr("Measurements")} label={tr("Measurements")} onClose={onClose} width={280}>
    <ValueRow label={tr("Document")}>{count}</ValueRow>
    <ValueRow label={tr("This page")}>{pageCount}</ValueRow>
    {narrow && <NumberField label={tr("Line width")} width="sm" value={measure.settings.width} unit="pt" min={0.25} max={20} step={0.25}
      onCommit={width => measureStore.setSettings({ width })} />}
    <Button block icon="download" disabled={!count} onClick={() => measure.actions.exportCsv?.()}>{tr("Export as CSV")}</Button>
  </PopoverPanel>;
}

/**
 * Options of the measure tools in the tool options bar (design variant B "compact"): the scale button shows the state
 * ("1 : 500 · ×1.002", or the warning "Scale not set") and opens a popover with scale, unit and Calibrate; then
 * colour, line width, and the measurements button (count, CSV export). Close puts the tool down (back to Pan).
 */
export function MeasureOptionsBar({ tool, onToolChange }) {
  const measure = useMeasureState();
  const viewports = measure.viewports[measure.activePageId] || [];
  const pageItems = measure.items.filter(item => item.pageId === measure.activePageId);
  // The scale Set writes and the measurements use (PDF-F10): of the drawing measured in last, else the page's.
  const target = scaleTarget(viewports, measure.touched[measure.activePageId]);
  const pageScale = target.scale;
  const calibration = measure.calibrations?.[measure.activePageId] || null;
  const calibrated = isCalibrated(calibration);
  const summary = scaleSummary(pageScale, calibration);
  const [unit, setUnit] = useState(MEASURE_UNITS[measure.settings.unit] ? measure.settings.unit : 'm');
  useEffect(() => {
    if (pageScale?.unit && MEASURE_UNITS[pageScale.unit]) setUnit(pageScale.unit);
  }, [measure.activePageId, pageScale?.factor]);
  const [openPanel, setOpenPanel] = useState(''); // '' | 'scale' | 'list'
  // Said only when the reading takes a while, so the text does not flash up on every file.
  const [slowReading, setSlowReading] = useState(false);
  useEffect(() => {
    if (!measure.reading) { setSlowReading(false); return undefined; }
    const timer = setTimeout(() => setSlowReading(true), 400);
    return () => clearTimeout(timer);
  }, [measure.reading]);
  const scaleRef = useRef(null);
  const listRef = useRef(null);
  const styleRef = useRef(null);
  const narrow = useMedia('(max-width: 480px)');
  const tight = useMedia('(max-width: 360px)'); // 320 px: no chevrons or ruler icon, the bar stays one row
  const touch = useMedia('(pointer: coarse)');
  const active = MEASURE_TOOLBAR_TOOLS.find(item => item.id === tool);
  const drawing = usePointDrawing();
  const calibrating = tool === 'measure-calibrate';
  const draft = measure.calibrationDraft?.pageId === measure.activePageId ? measure.calibrationDraft : null;
  const mode = calibrating ? (draft ? 'step2' : 'step1') : 'settings';
  const scaleOpen = calibrating || openPanel === 'scale';
  // Close puts the tool down (back to Pan), as Escape does in the shell once nothing is being drawn.
  const close = () => { measureStore.set({ calibrationDraft: null }); onToolChange?.('pan'); };
  // Leaving the Calibrate tool with Cancel or Apply goes back to measuring a distance; Escape puts the tool and its bar
  // away (back to Pan), as for Distance and Area (PDF-F46) and in Acrobat and PDF-XChange.
  const leaveCalibration = () => { measureStore.set({ calibrationDraft: null }); onToolChange?.('measure-distance'); };
  const unsupported = viewports.find(viewport => viewport.unsupported);
  // AutoCAD writes a factor without a unit or a name for the scale: the numbers are right, in drawing units.
  const scaleText = summary.scale.trim() ? ratioLabel(summary.scale) : pageScale ? noUnit() : '1 : 1';
  const several = target.several ? tr("This plan has several scales, each drawing on it its own.") : undefined;
  const title = several || !unsupported ? several : tr("This page also has a {v1} viewport, which {v2} cannot measure with.", { v1: unsupported.unsupported, v2: product().name });
  const count = measure.items.length;
  const countTitle = tr.plural("{n} measurement{v3}", "{n} measurements{v3}", count, { v3: pageItems.length !== count ? tr(" ({v1} on this page)", { v1: pageItems.length }) : '' });
  const toggleScale = () => (calibrating ? leaveCalibration() : setOpenPanel(value => (value === 'scale' ? '' : 'scale')));
  return (<>
    <UiToolOptionsBar label={tr("{v1} options", { v1: active?.label || tr("Measure") })} closeLabel={tr("Close measure tool")} onClose={close} {...drawing?.confirm}
      className={`oo-pdf-contextbar oo-pdf-measure-options tool-${tool}`}>
      <ToolOptionsGroup label={tr("Scale")}>
        {!pageScale && !calibrated
          ? <ToolOptionsStatus ref={scaleRef} tone="warning" icon="triangle-alert" iconEnd={tight ? undefined : 'chevron-down'} open={scaleOpen}
            title={title || tr("No scale is set: distances are measured 1 : 1 in paper units. Set a scale or calibrate.")}
            onClick={toggleScale}>{slowReading ? tr("Reading scale…") : narrow ? tr("No scale") : tr("Scale not set")}</ToolOptionsStatus>
          : <Button ref={scaleRef} variant="quiet" icon={tight ? undefined : 'ruler'} iconEnd={tight ? undefined : 'chevron-down'} open={scaleOpen}
            title={title || (calibrated ? tr("Scale and calibration ({v1})", { v1: factorText(calibration.factor) }) : tr("Scale and calibration"))}
            className="oo-pdf-measure-scale" onClick={toggleScale}>
            <b>{scaleText}</b>
            {calibrated && !narrow ? <span className="oo-pdf-measure-factor"> · {pageScale ? factorText(calibration.factor) : tr("calibrated")}</span> : null}
            {calibrated && narrow ? <span className="oo-pdf-measure-factor"> ✓</span> : null}
            {target.several && !target.chosen && !narrow ? <span className="oo-pdf-measure-factor"> {tr("· several scales")}</span> : null}
          </Button>}
      </ToolOptionsGroup>
      {drawing ? drawing.group : <ToolOptionsGroup label={tr("Line")}>
        <ColorWell label={tr("Measurement colour")} value={measure.settings.color} onChange={color => measureStore.setSettings({ color })} />
        {!narrow && <NumberField label={tr("Line width")} labelPosition="hidden" width="xs" value={measure.settings.width} unit="pt" min={0.25} max={20} step={0.25}
          onCommit={width => measureStore.setSettings({ width })} />}
        {!calibrating && <IconButton ref={styleRef} icon="settings" label={tr("Measurement style")} aria-expanded={openPanel === 'style'}
          onClick={() => setOpenPanel(value => (value === 'style' ? '' : 'style'))} />}
      </ToolOptionsGroup>}
      {!drawing && <ToolOptionsGroup label={tr("Measurements")}>
        <Button ref={listRef} variant="quiet" icon="list" iconEnd={tight ? undefined : 'chevron-down'} open={openPanel === 'list'} title={countTitle}
          aria-label={tr("Measurements: {countTitle}", { countTitle })} onClick={() => setOpenPanel(value => (value === 'list' ? '' : 'list'))}>
          <span className="oo-pdf-measure-count">{narrow ? count : tr.plural("{n} measurement", "{n} measurements", count)}</span>
        </Button>
      </ToolOptionsGroup>}
    </UiToolOptionsBar>
    {scaleOpen && <MeasureScalePopover key={`${measure.docId}:${measure.activePageId}:${mode}`} anchor={scaleRef} mode={mode} measure={measure} target={target} pageScale={pageScale} calibration={calibration}
      calibrated={calibrated} unit={unit} onUnit={setUnit} unsupported={unsupported} touch={touch}
      onClose={reason => (!calibrating ? setOpenPanel('') : reason === 'escape' ? close() : leaveCalibration())}
      onCalibrate={() => { setOpenPanel(''); onToolChange?.('measure-calibrate'); }}
      onFinishCalibration={leaveCalibration} />}
    {openPanel === 'style' && !drawing && <DimensionStylePanel anchor={styleRef} kind={KIND_FOR_TOOL[tool]} scaleUnit={pageScale?.unit}
      value={{ ...measure.settings.dimension, color: measure.settings.color, width: measure.settings.width }}
      onChange={({ color, width, ...change }) => measureStore.setSettings({ ...(color ? { color } : {}), ...(width ? { width } : {}),
        dimension: dimensionStyle({ ...measure.settings.dimension, ...change }) })} onClose={() => setOpenPanel('')} />}
    {openPanel === 'list' && !drawing && <MeasureListPopover anchor={listRef} measure={measure} pageCount={pageItems.length} narrow={narrow}
      onClose={() => setOpenPanel('')} />}
  </>);
}
