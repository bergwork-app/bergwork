// Shell side of the inline text editor's PDFium preview (PDF-F1, the default; `?textEditRenderer=dom` turns
// it off).
//
// PDFium draws the line while it is typed (worker `textEditPreview`, which runs the text commit's own writer on a
// private page); the DOM only takes input, IME, caret and selection. This module keeps that work off React:
// - every key sends one request at once; the worker runs it ahead of tiles and inspections and drops a draft that a
//   newer one replaced while it was waiting;
// - one overlay canvas per tile under the line, with exactly that tile's CSS box and pixel size, so the browser
//   scales the preview as it scales the tile below (unchanged pixels stay identical). Where the browser can, the
//   overlays are handed to the worker (OffscreenCanvas) and the worker draws into them itself: the picture reaches
//   the screen without waiting for the main thread, which is busy with the key's React work;
// - caret and selection are an SVG this module updates directly from the caret stops the worker sends (from the
//   writer's own layout, so they sit on PDFium's glyphs, also with horizontal scaling `Tz`).
//
// `rasters()` returns the visible raster canvases of the page (tiles or the page canvas, `data-render-scale` and
// `data-tile-x/y` in page units); `scale()` the exact render scale of those rasters.

import { updateSelectionGrips } from '../ui/text-selection-grips.js';
import { selectionBars } from './selection-bars.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// How long, and how often, the picture looks for the tiles of a new zoom (a dense plan needs seconds).
const REFIT_LOOK_MS = 100, REFIT_LOOKS = 80;

export function offscreenOverlaysSupported() {
  return typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function' &&
    typeof OffscreenCanvas !== 'undefined';
}

/**
 * Index of the caret stop nearest to (x, y) along the baseline; stops are device pixels, `css` the factors. In a frame
 * of several lines (`caret.lines`) the nearest line wins first: the distance across the baseline counts more.
 */
export function caretOffsetAt(caret, css, x, y) {
  const stops = caret?.stops || [];
  if (!stops.length) return 0;
  // The baseline direction: across the whole line, or for several lines from the glyph height (`up`) turned a
  // quarter (stops of different lines do not lie on one line).
  const ux = caret.lines && caret.up ? -caret.up.y : stops.length > 1 ? stops[stops.length - 1].x - stops[0].x : 1;
  const uy = caret.lines && caret.up ? caret.up.x : stops.length > 1 ? stops[stops.length - 1].y - stops[0].y : 0;
  const length = Math.hypot(ux * css.x, uy * css.y) || 1;
  // Measured from the middle of the glyphs, not their baseline.
  const middle = caret.lines && caret.up ? { x: caret.up.x / 2, y: caret.up.y / 2 } : { x: 0, y: 0 };
  let best = 0;
  let bestDistance = Infinity;
  stops.forEach((stop, index) => {
    const dx = x - (stop.x + middle.x) * css.x;
    const dy = y - (stop.y + middle.y) * css.y;
    const along = Math.abs((dx * ux * css.x + dy * uy * css.y) / length);
    const across = caret.lines ? Math.abs((dy * ux * css.x - dx * uy * css.y) / length) : 0;
    const distance = along + across * 4;
    if (distance < bestDistance) { bestDistance = distance; best = index; }
  });
  return best;
}

export function createPdfiumTextEditPreview({
  editId,
  request,
  layer,
  caretLayer = null,
  touchField = null,
  rasters,
  scale,
  zoom,
  // The editor's box: overlays only over tiles near it (handing a canvas to the worker costs ~5 ms each).
  anchor = null,
  reach = 480,
  caretColor = 'currentColor',
  offscreen = offscreenOverlaysSupported(),
  onUnsupported = null,
  // Whether the picture shown came with a place for the caret; without one the field has to show its own.
  onCaretKnown = null,
  // Extra request fields for a draft (a draft with a paragraph carries the frame the commit will write).
  draftFields = null,
  onFirstPaint = null,
  // Called after every picture (the caret stops are current): the frame can follow the drawn line.
  onPainted = null,
  // The answer to the last draft sent before `close()` came back without a picture (see `pendingText`).
  onClosedMiss = null,
  // ... or it came with one: its result (the line's own width) for what still stands around it.
  onClosedPicture = null,
  log = null,
  // A line whose drafts cost the worker more than this per key (write + render, without the one-off font proof) on
  // two keys in a row is handed to the DOM editor: typing must not lag behind. On a slow machine a key may take 300 ms
  // (the user's limit, 2026-12-23); at 100 ms a laptop under load lost PDFium's picture in the middle of a word.
  slowKeyMs = 300,
}) {
  const state = {
    seq: 0,
    closed: false,
    supported: true,
    surfacesKey: '',
    overlays: [],
    caret: null,
    css: null,
    selection: { start: 0, end: 0 },
    // The IME composition (text offsets) while one is open: underlined on PDFium's glyphs, as the platform does.
    composition: null,
    painted: false,
    lastText: null,
    slowKeys: 0,
    stale: [],
    // The newest draft sent and not answered yet: `{ seq, text }`.
    pendingRender: null,
    refitting: 0,
  };
  const dropStale = () => {
    for (const canvas of state.stale.splice(0)) canvas.remove();
  };

  const near = () => {
    const box = anchor?.()?.getBoundingClientRect?.();
    if (!box) return () => true;
    return node => {
      const rect = node.getBoundingClientRect();
      return rect.right > box.left - reach && rect.left < box.right + reach &&
        rect.bottom > box.top - reach && rect.top < box.bottom + reach;
    };
  };
  const targetsAt = renderScale => rasters()
    .filter(node => Math.abs(Number(node.dataset.renderScale) - renderScale) < 0.0005)
    .filter(near())
    .map(node => ({
      node,
      x: node.dataset.tileX != null ? Math.round(Number(node.dataset.tileX) * renderScale) : 0,
      y: node.dataset.tileY != null ? Math.round(Number(node.dataset.tileY) * renderScale) : 0,
    }));

  const keyOf = (renderScale, targets) => {
    const origin = layer.getBoundingClientRect();
    // At the tile's own position and size on screen, not at its style (see below). The size too: the first tile of a page stands at 0,0
    // at every zoom, and at a small zoom its scale and its pixels are the same.
    return `${renderScale}|${targets.map(target => {
      const box = target.node.getBoundingClientRect();
      return `${target.x}:${target.y}:${target.node.width}x${target.node.height}:${box.left - origin.left},${box.top - origin.top},${Math.round(box.width)}x${Math.round(box.height)}`;
    }).join('|')}`;
  };
  // New overlays when the tile grid under the editor changed (first key, zoom, scrolling to new tiles).
  const syncOverlays = renderScale => {
    const targets = targetsAt(renderScale);
    const origin = layer.getBoundingClientRect();
    const key = keyOf(renderScale, targets);
    if (!targets.length || key === state.surfacesKey) return null;
    // At the same scale (other tiles under the line, e.g. of a newer revision) the previous overlays stay until the new
    // ones carry a picture: removed at once, the tiles below (maybe of an older revision) showed for a frame. After a
    // zoom they no longer fit and go at once.
    const sameScale = state.surfacesKey.split('|')[0] === String(renderScale);
    state.surfacesKey = key;
    if (sameScale) state.stale.push(...state.overlays.map(overlay => overlay.canvas));
    else for (const overlay of state.overlays) overlay.canvas.remove();
    // At the tile's own position on screen, not at its style: the tiles' container can sit a fraction (or a border)
    // off the editor's layer, and the browser snaps both canvases to device pixels from where they really are.
    state.overlays = targets.map(target => {
      const canvas = document.createElement('canvas');
      canvas.width = target.node.width;
      canvas.height = target.node.height;
      const box = target.node.getBoundingClientRect();
      // The layer itself has no size: a max-width of 100 % would collapse the overlay to nothing.
      Object.assign(canvas.style, { position: 'absolute', maxWidth: 'none', maxHeight: 'none',
        left: `${box.left - origin.left}px`, top: `${box.top - origin.top}px`,
        width: `${box.width}px`, height: `${box.height}px` });
      canvas.dataset.textEditOverlay = 'true';
      layer.append(canvas);
      return { canvas, x: target.x, y: target.y, offscreen: offscreen ? canvas.transferControlToOffscreen() : null };
    });
    // The worker cuts the picture at these tiles (and draws into them itself where it holds the canvas).
    return state.overlays.map(overlay => ({
      ...(overlay.offscreen ? { canvas: overlay.offscreen } : {}),
      x: overlay.x, y: overlay.y, width: overlay.canvas.width, height: overlay.canvas.height, scale: renderScale,
    }));
  };

  // Fallback without OffscreenCanvas: the pieces (one per tile) come back and are drawn here.
  const paintHere = pieces => {
    const byOverlay = new Map(pieces.map(piece => [piece.index, piece]));
    state.overlays.forEach((overlay, index) => {
      const piece = byOverlay.get(index);
      if (!piece && !overlay.dirty) return;
      const context = overlay.canvas.getContext('2d');
      if (!context) return;
      context.clearRect(0, 0, overlay.canvas.width, overlay.canvas.height);
      overlay.dirty = !!piece;
      if (!piece) return;
      const image = new ImageData(new Uint8ClampedArray(piece.pixels.buffer, piece.pixels.byteOffset,
        piece.stride * piece.height), piece.stride / 4, piece.height);
      context.putImageData(image, piece.x - overlay.x, piece.y - overlay.y);
    });
  };

  const drawCaret = () => {
    if (!caretLayer) return;
    const { caret, css, selection } = state;
    if (state.closed || !caret?.stops?.length || !css) {
      caretLayer.replaceChildren();
      return;
    }
    const at = index => caret.stops[Math.max(0, Math.min(caret.stops.length - 1, index))];
    const px = point => `${(point.x * css.x).toFixed(2)},${(point.y * css.y).toFixed(2)}`;
    const shift = (point, by) => ({ x: point.x + by.x, y: point.y + by.y });
    const start = at(selection.start);
    const end = at(selection.end);
    let shape = caretLayer.firstElementChild;
    const kind = selection.end > selection.start ? 'polygon' : 'polyline';
    if (!shape || shape.localName !== kind) {
      shape = document.createElementNS(SVG_NS, kind);
      shape.setAttribute('class', kind === 'polygon' ? 'oo-pdf-positioned-selection' : 'oo-pdf-positioned-caret');
      // The mark is opaque and multiplied over the line (CSS), so it is as visible as the reading layer's.
      if (kind !== 'polygon') shape.style.color = caretColor;
      if (caretLayer.firstElementChild) caretLayer.firstElementChild.replaceWith(shape);
      else caretLayer.append(shape);
    }
    const bar = ({ from, to }) => [shift(from, caret.down), shift(to, caret.down), shift(to, caret.up), shift(from, caret.up)].map(px).join(' ');
    const [first, ...further] = kind === 'polygon' ? selectionBars(caret, selection.start, selection.end) : [];
    shape.setAttribute('points', first ? bar(first) : [shift(start, caret.down), shift(start, caret.up)].map(px).join(' '));
    // A selection over several lines: the bars of the lines after the first.
    const drawn = [...caretLayer.querySelectorAll(':scope > .oo-pdf-positioned-selection')].filter(node => node !== shape);
    further.forEach((line, index) => {
      let node = drawn[index];
      if (!node) {
        node = document.createElementNS(SVG_NS, 'polygon');
        node.setAttribute('class', 'oo-pdf-positioned-selection');
        shape.after(node);
      }
      node.setAttribute('points', bar(line));
    });
    drawn.slice(further.length).forEach(node => node.remove());
    if (touchField) updateSelectionGrips(caretLayer, touchField, preview,
      kind === 'polygon' && !state.composition ? { start, end, caret, css } : null);
    // The composition: a line just under the baseline of the composed glyphs (between baseline and descent).
    let underline = caretLayer.querySelector(':scope > .oo-pdf-text-composition');
    const composition = state.composition;
    if (!composition || composition.end <= composition.start) {
      underline?.remove();
      return;
    }
    if (!underline) {
      underline = document.createElementNS(SVG_NS, 'polyline');
      underline.setAttribute('class', 'oo-pdf-text-composition');
      underline.style.color = caretColor;
      caretLayer.append(underline);
    }
    const below = { x: caret.down.x * 0.45, y: caret.down.y * 0.45 };
    underline.setAttribute('points', [shift(at(composition.start), below), shift(at(composition.end), below)].map(px).join(' '));
  };

  // One request for a picture: `fields` is { op: 'render', text } for a draft, { op: 'committed', ... } for a commit.
  const send = fields => {
    if (state.closed || !state.supported) return;
    const text = fields.text;
    const renderScale = scale();
    const surfaces = syncOverlays(renderScale);
    const seq = (state.seq += 1);
    const requestedAt = performance.now();
    if (fields.op === 'render') state.pendingRender = { seq, text };
    // The editor closed while this draft was on its way (Ctrl+Enter right after a key): its picture is the one the
    // commit writes, so it is still taken, without caret or callbacks (see `pendingText`).
    const answered = () => {
      const last = state.pendingRender?.seq === seq;
      if (last) state.pendingRender = null;
      return last && state.closed;
    };
    // A second request for a text already drawn (its face has loaded meanwhile) has nothing to lose: that picture stays.
    const missed = () => { if (answered() && !(state.painted && state.lastText === text)) onClosedMiss?.(); };
    Promise.resolve(request({ ...fields, editId, seq, scale: renderScale, ...(surfaces ? { surfaces } : {}) }))
      .then(result => {
        const late = state.closed && state.pendingRender?.seq === seq;
        if ((state.closed && !late) || !result || result.superseded) {
          log?.({ seq, text, requestedAt, receivedAt: performance.now(), superseded: !!result?.superseded });
          missed();
          return;
        }
        if (late) {
          if (!result.supported) { missed(); return; }
          answered();
          if (result.pieces?.length) paintHere(result.pieces);
          dropStale();
          state.lastText = result.text;
          state.painted = true;
          layer.style.visibility = 'visible';
          onClosedPicture?.(result);
          log?.({ seq, text: result.text, requestedAt, receivedAt: performance.now(), supported: true, late: true,
            route: result.route || '', timing: result.timing || null, drawnBy: result.painted ? 'worker' : 'main' });
          return;
        }
        answered();
        if (!result.supported) {
          dropStale();
          state.supported = false;
          log?.({ seq, text, requestedAt, receivedAt: performance.now(), supported: false, reason: result.reason || '' });
          onUnsupported?.(result.reason || 'unsupported');
          return;
        }
        const timing = result.timing || {};
        const cost = (Number(timing.writeMs) || 0) + (Number(timing.renderMs) || 0) - (Number(timing.proofMs) || 0);
        state.slowKeys = cost > slowKeyMs ? state.slowKeys + 1 : 0;
        if (state.slowKeys >= 2) {
          dropStale();
          state.supported = false;
          log?.({ seq, text, requestedAt, receivedAt: performance.now(), supported: false, reason: 'slow', costMs: cost,
            route: result.route || '' });
          onUnsupported?.('slow');
          return;
        }
        if (result.pieces?.length) paintHere(result.pieces);
        if (state.stale.length) {
          const stale = state.stale.splice(0);
          requestAnimationFrame(() => { for (const canvas of stale) canvas.remove(); });
        }
        const receivedAt = performance.now();
        state.lastText = result.text;
        state.caret = result.caret || null;
        onCaretKnown?.(Boolean(state.caret?.stops?.length));
        state.css = {
          x: zoom() * Number(result.displayWidth) / Number(result.fullWidth),
          y: zoom() * Number(result.displayHeight) / Number(result.fullHeight),
        };
        drawCaret();
        layer.style.visibility = 'visible';
        onPainted?.(result);
        const entry = { seq, text: result.text, requestedAt, receivedAt, supported: true, route: result.route || '',
          commitRejects: result.commitRejects === true, timing: result.timing || null, rect: result.rect || null,
          scale: result.scale || null, drawnBy: result.painted ? 'worker' : 'main', ...(result.standIn ? { standIn: true } : {}) };
        // When the worker drew, the picture was on its way before this reply: its own stamp is the draw time.
        if (result.timing?.paintedAtEpoch) entry.drawnAt = result.timing.paintedAtEpoch - performance.timeOrigin;
        log?.(entry);
        requestAnimationFrame(() => {
          entry.frameAt = performance.now();
          requestAnimationFrame(() => { entry.paintedAt = performance.now(); });
        });
        if (!state.painted) {
          state.painted = true;
          onFirstPaint?.(result);
        }
        // Drawn with a stand-in for a face still loading: the same text again with the right one, unless a later key asked.
        result.faceLoading?.then(face => {
          if (state.closed || state.seq !== seq) return;
          if (face) { send(fields); return; }
          state.supported = false;
          log?.({ seq, text, requestedAt, receivedAt: performance.now(), supported: false, reason: 'font-substitute-unavailable' });
          onUnsupported?.('font-substitute-unavailable');
        });
      }, error => {
        dropStale();
        log?.({ seq, text, requestedAt, receivedAt: performance.now(), supported: false, reason: String(error?.message || error) });
        missed();
      });
  };

  const preview = {
    get supported() { return state.supported; },
    get painted() { return state.painted; },
    get lastText() { return state.lastText; },
    /**
     * The newest draft sent and not answered yet, or null. Its picture comes even after `close()` (the worker draws
     * it); when it does not, `onClosedMiss` is called.
     */
    get pendingText() { return state.pendingRender?.text ?? null; },
    /** Sends the draft at once (from the input handler, before React renders). */
    update(text) { state.lastSent = text; send({ op: 'render', text, ...(draftFields?.(text) || {}) }); },
    /**
     * The page was zoomed: the pictures are cut for the tiles of the old zoom and go at once, the draft is drawn over the new ones. Those can come
     * after it (another scale is rendered first): for a while it is drawn again whenever they changed.
     */
    refit(text) {
      if (state.closed || !state.supported) return;
      preview.clear();
      preview.update(text);
      clearInterval(state.refitting);
      let looks = 0;
      state.refitting = setInterval(() => {
        if (state.closed || !state.supported || (looks += 1) > REFIT_LOOKS) { clearInterval(state.refitting); return; }
        const renderScale = scale(), targets = targetsAt(renderScale);
        if (targets.length && keyOf(renderScale, targets) !== state.surfacesKey) preview.update(state.lastSent);
      }, REFIT_LOOK_MS);
    },
    /** A drawn shape or mark (PDF-A15 step 2e): the commands its commit would send, run on the worker's copy. */
    draw(fields) { send({ op: 'commands', ...fields }); },
    /**
     * After a commit that changed how a line looks: PDFium draws `rects` (page boxes, points) from the committed page
     * of `revision` (worker `committed`, PDF-F6), and where the objects `stableIds` lie now (the commit's effects).
     * The overlays keep it until `clear()`. `hideAnnotations` ({ objectNumber, stableId }), `hiddenNativeStableIds` (page objects): the page without them;
     * `displayRects`: the boxes are of the page as shown (a page with /Rotate too).
     */
    showCommitted({ rects, revision, pageIndex, stableIds = [], hideAnnotations = [], hiddenNativeStableIds = [], displayRects = false }) {
      send({ op: 'committed', rects, revision, pageIndex, ...(stableIds.length ? { stableIds } : {}),
        ...(hideAnnotations.length ? { hideAnnotations } : {}), ...(hiddenNativeStableIds.length ? { hiddenNativeStableIds } : {}), ...(displayRects ? { displayRects } : {}) });
    },
    /** Caret or selection moved (selectionchange, keys, pointer). */
    select(start, end) {
      const next = { start: Number(start) || 0, end: Number(end) || 0 };
      if (next.start === state.selection.start && next.end === state.selection.end) return;
      state.selection = next;
      drawCaret();
    },
    /** IME composition range (text offsets), or null when it ended. */
    compose(range) {
      const next = range && Number(range.end) > Number(range.start)
        ? { start: Number(range.start) || 0, end: Number(range.end) || 0 } : null;
      if (next?.start === state.composition?.start && next?.end === state.composition?.end) return;
      state.composition = next;
      drawCaret();
    },
    get composition() { return state.composition; },
    /** Text offset under a client point, from PDFium's caret stops. Null before the first picture. */
    offsetAtClient(clientX, clientY) {
      if (!state.caret?.stops?.length || !state.css) return null;
      const box = (caretLayer || layer).parentElement?.getBoundingClientRect();
      if (!box) return null;
      return caretOffsetAt(state.caret, state.css, clientX - box.left, clientY - box.top);
    },
    /** Client x where the drawn line ends (its last caret stop), or 0 before the first picture. */
    endClientX() {
      if (!state.caret?.stops?.length || !state.css) return 0;
      const box = (caretLayer || layer).parentElement?.getBoundingClientRect();
      if (!box) return 0;
      return box.left + state.caret.stops[state.caret.stops.length - 1].x * state.css.x;
    },
    /**
     * Editing ended: the worker frees its page (`worker: false` leaves what the worker holds, a drawing tool's copy of
     * the document). The overlays keep the last picture until `clear()`.
     */
    close({ worker = true } = {}) {
      if (state.closed) return;
      state.closed = true;
      clearInterval(state.refitting);
      drawCaret();
      if (worker) Promise.resolve(request({ op: 'close', editId })).catch(() => {});
    },
    /** Removes the overlays (the committed page has painted, or the edit was cancelled). */
    clear() {
      dropStale();
      for (const overlay of state.overlays) overlay.canvas.remove();
      state.overlays = [];
      state.surfacesKey = '';
      caretLayer?.replaceChildren();
    },
  };
  return preview;
}
