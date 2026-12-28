// PDF-A15 step 2c (Rückmeldung 2026-11-12: beim Skalieren und Drehen das echte Ergebnis zeigen statt nur den Umriss): while a
// handle scales or turns an image, a path, a group or a text frame, the quick preview of today follows the pointer
// (the image bitmap, the outline, the CSS turn); when the pointer rests (TRANSFORM_REST_MS) PDFium draws the object
// with its new matrix, from the commands its commit sends (worker `transform`, on the drawing tools' private copy of
// the document), into overlays over the tiles: the ink of a path, the page's composition over and under the object.
// The next move hides that picture at once. When the pointer is let go where it rested, the picture stays until the
// page has painted the commit's (patched) tiles, so nothing changes at release.
//
// A page registers its factory (`registerTransformRestPreviewPage`); an object asks for a controller when a handle is
// pressed (`startTransformRestPreview`). Without a factory (no live document, the DOM text renderer) it is a no-op.

import { createPdfiumTextEditPreview } from '../text/pdfium-text-edit-preview.js';

export const TRANSFORM_REST_MS = 100;
// A hold that the commit never ends (no answer) goes after this.
const TRANSFORM_HOLD_MAX_MS = 15_000;
// The object's quick preview hides while PDFium's picture stands (theme: [data-transform-rest-preview]).
const SHOWN_ATTRIBUTE = 'transformRestPreview';

const pageFactories = new Map();

/** A page's factory `(options) => controller | null`; returns the unregister function. */
export function registerTransformRestPreviewPage(pageId, factory) {
  const key = String(pageId);
  pageFactories.set(key, factory);
  return () => {
    if (pageFactories.get(key) === factory) pageFactories.delete(key);
  };
}

const inert = Object.freeze({ update() {}, release() {}, cancel() {}, get shown() { return false; } });

/**
 * A handle was pressed on an object of page `pageId`: `{ kind, sourceId, element, gestureKind, base }`, where
 * `element` is the object's node or nodes (their quick preview hides while the exact picture shows: a text line's box
 * and the cover over its source) and `base` its box then. The controller takes every new geometry
 * (`update(edit)`), the release (`release(pendingCommit)`) or a cancel.
 */
export function startTransformRestPreview(pageId, options) {
  return pageFactories.get(String(pageId))?.(options) || inert;
}

// The geometry of an edit as its commit reads it: a rest picture belongs to exactly this.
function geometryKey(edit) {
  const pick = ['x', 'y', 'w', 'h', 'resizeScale', 'resizeScaleX', 'resizeScaleY', 'pendingRotationDegrees'];
  return JSON.stringify([...pick.map(key => edit?.[key] ?? null), edit?.resizeAnchorPdf ?? null]);
}

// The page box around boxes (points, top left); a turned box by the circle it turns in.
function areaOf(boxes) {
  const rects = boxes.filter(box => box && [box.x, box.y, box.w, box.h].every(value => Number.isFinite(Number(value))))
    .map(box => {
      const [x, y, w, h] = [box.x, box.y, box.w, box.h].map(Number);
      if (!Number(box.pendingRotationDegrees || 0)) return { x, y, w, h };
      const radius = Math.hypot(w, h) / 2;
      return { x: x + w / 2 - radius, y: y + h / 2 - radius, w: 2 * radius, h: 2 * radius };
    });
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 };
  const left = Math.min(...rects.map(rect => rect.x));
  const top = Math.min(...rects.map(rect => rect.y));
  return { x: left, y: top, w: Math.max(...rects.map(rect => rect.x + rect.w)) - left,
    h: Math.max(...rects.map(rect => rect.y + rect.h)) - top };
}

export function createTransformRestPreview({
  editId,
  request,
  layer,
  rasters,
  scale,
  zoom,
  // The object's box when the handle was pressed (points, top left of the page, as the edits' x/y/w/h).
  base,
  // async (edit) => the request for this geometry, or null (no preview for it): `{ op: 'transform', commands }` (the
  // commit's object.transform on the worker's copy) or `{ op: 'render', frame, text }` (a text frame's reflow, the
  // text editor's frame route).
  fieldsFor,
  // The worker's text edit preview is this preview's own (frame route): it goes with the gesture.
  closeWorker = false,
  // (pending, done) => holds until the page painted the commit of `pending`; returns { cancel }.
  holdUntilPainted,
  element = null,
  // A selector for what else hides while the picture stands, as a rule (a text line's box and cover are rendered
  // again when the line commits, without the attribute).
  hideSelector = '',
  restMs = TRANSFORM_REST_MS,
  log = null,
}) {
  // A layer of its own in the page's preview layer: its opacity hides the picture between rests (the overlays set
  // their layer visible after every picture).
  const host = document.createElement('div');
  host.className = 'oo-pdf-transform-rest-preview';
  const surface = document.createElement('div');
  surface.className = 'oo-pdf-transform-rest-preview-surface';
  host.append(surface);
  layer.append(host);
  const state = {
    key: '', edit: null, timer: 0, requestKey: '', shownKey: '', ended: false, released: false, hold: null,
    holdTimer: 0, supported: true,
  };
  const nodes = (Array.isArray(element) ? element : [element]).filter(Boolean);
  let hideRule = null;
  const show = shown => {
    host.style.opacity = shown ? '1' : '0';
    if (hideSelector && shown && !hideRule) {
      hideRule = document.createElement('style');
      hideRule.textContent = `${hideSelector} { visibility: hidden !important; }`;
      document.head.append(hideRule);
    } else if (!shown && hideRule) {
      hideRule.remove();
      hideRule = null;
    }
    for (const node of nodes) {
      if (shown) node.dataset[SHOWN_ATTRIBUTE] = 'shown';
      else delete node.dataset[SHOWN_ATTRIBUTE];
    }
  };
  show(false);
  const preview = createPdfiumTextEditPreview({
    editId,
    // Each answer carries the geometry it was asked for: only the newest rest's picture is shown.
    request: async payload => {
      const key = state.requestKey;
      const result = await request(payload);
      return result && typeof result === 'object' ? { ...result, restKey: key } : result;
    },
    layer: surface,
    rasters,
    scale,
    zoom,
    anchor: () => ({ getBoundingClientRect: () => {
      const origin = layer.getBoundingClientRect();
      const box = areaOf([base, state.edit]);
      const z = zoom();
      return { left: origin.left + box.x * z, top: origin.top + box.y * z,
        right: origin.left + (box.x + box.w) * z, bottom: origin.top + (box.y + box.h) * z };
    } }),
    reach: 240,
    slowKeyMs: Infinity,
    onPainted: result => {
      if (state.ended || result?.restKey !== state.key) return;
      state.shownKey = state.key;
      show(true);
    },
    onUnsupported: () => { state.supported = false; },
    log: log ? entry => log({ ...entry, transform: true }) : null,
  });
  // The worker copies the document and parses the page now, while the handle starts to move.
  if (!closeWorker) Promise.resolve(request({ op: 'transform', editId, commands: [] })).catch(() => {});

  const rest = async () => {
    state.timer = 0;
    const key = state.key;
    const edit = state.edit;
    if (state.ended || state.released || !state.supported || !edit) return;
    let fields = null;
    try {
      fields = await fieldsFor(edit);
    } catch (error) {
      log?.({ transform: true, supported: false, reason: String(error?.message || error) });
    }
    if (state.ended || key !== state.key) return;
    if (!fields) {
      log?.({ transform: true, requestedAt: performance.now(), supported: false, reason: 'no-command' });
      return;
    }
    state.requestKey = key;
    // `draw` spreads its fields over op `commands`.
    preview.draw(fields);
  };

  const end = ({ painted = false } = {}) => {
    if (state.ended) return;
    state.ended = true;
    clearTimeout(state.timer);
    clearTimeout(state.holdTimer);
    // After the commit painted, a text line's box and cover still carry the draft until React renders them again (a
    // frame later): the rule that hides them stays two more frames.
    const rule = painted ? hideRule : null;
    hideRule = null;
    show(false);
    if (rule) {
      const drop = () => rule.remove();
      const fallback = setTimeout(drop, 150);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(fallback); drop(); }));
    }
    // The worker keeps its copy for the next gesture until the document changes.
    preview.close({ worker: closeWorker });
    preview.clear();
    host.remove();
  };

  return {
    get shown() { return !state.ended && state.shownKey !== '' && state.shownKey === state.key; },
    /** The handle moved to this geometry: the exact picture hides, and comes again when the pointer rests. */
    update(edit) {
      if (state.ended || state.released) return;
      const key = geometryKey(edit);
      if (key === state.key) return;
      state.key = key;
      state.edit = edit;
      show(false);
      clearTimeout(state.timer);
      if (state.supported) state.timer = setTimeout(rest, restMs);
    },
    /**
     * The pointer was let go. Where it rested, the picture stays until the page painted the commit of `pending`
     * (false or an error ends it at once); after a move without a rest it goes now.
     */
    release(pending) {
      if (state.ended || state.released) return;
      state.released = true;
      clearTimeout(state.timer);
      if (!(state.shownKey && state.shownKey === state.key) || !pending || typeof pending.then !== 'function') {
        end();
        return;
      }
      state.holdTimer = setTimeout(() => state.hold?.cancel('timeout'), TRANSFORM_HOLD_MAX_MS);
      state.hold = holdUntilPainted(pending, reason => end({ painted: !reason || reason === 'painted' }));
    },
    cancel() {
      state.hold?.cancel('cancelled');
      end();
    },
  };
}
