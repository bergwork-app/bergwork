// A drawn shape follows the pointer (Rückmeldung 2026-12-22: shapes should behave like PowerPoint). The committed shape is
// painted by PDFium in the page's tiles, so while it was moved, turned or resized only its frame moved and the shape
// jumped at release (drawn-shape-stays-behind-while-dragged).
//
// Now the shape is lifted off the page for the gesture: PDFium draws the page once without it (worker `committed` with
// `hideAnnotations`, the tiles pixel for pixel) into an overlay over the tiles, and the browser's own picture of the
// shape, which lies in the selected object, moves over it. The worker is asked once per gesture, not per move. After the
// release the lifted picture stays until PDFium's picture of the committed page is up (showCommittedPicture) or the
// page's tiles have painted, so no frame shows the shape at its old place, twice or not at all.
//
// The draft runtime calls this for every gesture (move, resize, turn, group, two fingers). An object takes part when it
// carries `pdfLift` ({ objectNumber, stableId, live }) and its shape is the tiles' to draw (`is-live-committed`). A text box
// (`moveOnly`) takes part in a move only: resized, its text breaks anew. Written as page content it has a `contentId` instead of an annotation.

import { hideCommittedBrowserPicture, holdUntilCommitPainted, pageBoxesOfNode, showCommittedPicture } from '../rendering/commit-paint-handoff.js';

// The object's own picture shows while this is set (theme: [data-annotation-lift]).
const LIFTED = 'annotationLift';
// Stroke, arrow heads and antialiasing reach past the object's box (page points).
const LIFT_PAD = 4;
const RETRIES = 6;
// The picture inside an object.
const PICTURE = ':scope > :is(svg, canvas, img, .oo-pdf-shape-fill, .oo-pdf-object-content)';

/**
 * Whether `node` really shows its shape: a shape without a picture of ours would be gone while it is dragged. A canvas
 * (PDFium's picture of another program's shape, a stamp) counts once it is painted (`data-painted`).
 */
function hasPicture(node) {
  if (!node.isConnected || node.querySelector('canvas:not([data-painted])')) return false;
  return node.matches('.oo-pdf-object') ? Boolean(node.querySelector(PICTURE)) : node.childElementCount > 0;
}

// The browser puts an element's picture on whole device pixels, the page's tiles draw a shape at its exact place: the
// edge moved by up to half a pixel at release. The picture is shifted by the part the browser rounds away.
function alignToPage(node, origin, ratio) {
  const picture = node.querySelector?.(PICTURE);
  if (!picture) return;
  const [left, top] = [node.style.left, node.style.top].map(value => Number.parseFloat(value));
  const rest = (start, offset) => {
    const snap = value => Math.round(value * ratio) / ratio;
    return Math.round((snap(start) + offset - snap(start + offset)) * 1000) / 1000;
  };
  if (![left, top].every(Number.isFinite)) { picture.style.translate = ''; return; }
  const x = rest(origin.left, left), y = rest(origin.top, top);
  // A turned object is put on whole pixels first and turned then: the shift is taken back into its own axes.
  const turn = styleTurn(node.style.transform), cos = Math.cos(turn), sin = Math.sin(turn);
  picture.style.translate = `${(x * cos + y * sin).toFixed(3)}px ${(y * cos - x * sin).toFixed(3)}px`;
}

/** The turn of a style's `rotate(…)`s in radians. */
export function styleTurn(transform = '') {
  return [...String(transform).matchAll(/rotate\(\s*(-?[\d.]+(?:e[-+]?\d+)?)(rad|deg)\s*\)/giu)]
    .reduce((sum, [, value, unit]) => sum + Number(value) * (unit.toLowerCase() === 'deg' ? Math.PI / 180 : 1), 0);
}

const primed = new WeakMap();
let nextId = 0;

const liftable = (node, move = false) => Boolean(node?.pdfLift && (node.pdfLift.moveOnly ? move : node.classList?.contains('is-live-committed')));
const boxesOf = (nodes, zoom) => nodes.filter(node => node.isConnected).flatMap(node => {
  const pad = LIFT_PAD + 3 * Math.max(0, Number(node.pdfLift?.strokeWidth) || 0);
  return pageBoxesOfNode(node, zoom).map(box => ({ x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad }));
});

/**
 * Lifts `annotations` ({ objectNumber, stableId }) of the page `surface` off it: `nodes()` are the browser's pictures of
 * them (marked while they show), `boxes()` where they are drawn now (page points). Null when the page has no overlay.
 */
export function createAnnotationLift(surface, { annotations, nodes, boxes }) {
  if (typeof surface?.pdfAnnotationLift !== 'function' || !annotations.length) return null;
  const id = `lift-${nextId += 1}`;
  const pageId = surface.closest?.('.oo-pdf-sheet')?.dataset?.pageId || '';
  const source = boxes();
  if (!source.length) return null;
  const stableIds = new Set(annotations.map(annotation => String(annotation.stableId || '')).filter(Boolean));
  const state = { wanted: false, keep: false, started: false, released: false, landed: false, ended: false, tries: 0, hold: null };
  const marked = new Set();
  let origin = null;
  const picture = surface.pdfAnnotationLift({ boxes: source, annotations });
  if (!picture) return null;
  const mark = () => {
    for (const node of nodes()) {
      if (!node.isConnected || node.dataset[LIFTED] === id) continue;
      node.dataset[LIFTED] = id;
      marked.add(node);
    }
  };
  const unmark = () => {
    for (const node of marked) if (node.dataset[LIFTED] === id) delete node.dataset[LIFTED];
    marked.clear();
  };
  // The page changed under the gesture (an earlier commit landed): the page without the shapes is drawn again.
  const onCommitted = event => {
    const detail = event.detail || {};
    if (state.ended || detail.runtime !== surface.pdfReleaseRuntime || !detail.pageIds?.includes(pageId)) return;
    if (state.released && [...(detail.stableIds || [])].some(stableId => stableIds.has(String(stableId)))) {
      answered(detail);
    } else if (!state.released && state.tries < RETRIES) {
      state.tries += 1;
      picture.redraw();
    }
  };
  const land = () => {
    if (state.landed) return;
    state.landed = true;
    for (const node of marked) node.querySelector?.(PICTURE)?.style.removeProperty('translate');
    unmark();
    picture.clear();
  };
  // The commit's own picture (PDFium, the committed page) takes over in the task that drops the browser's.
  const answered = ({ revision, stableIds: changed }) => {
    if (state.landed) return;
    showCommittedPicture(pageId, { revision, stableIds: changed || [] }, () => [...source, ...boxes()], {
      hide: () => {
        const undo = hideCommittedBrowserPicture(nodes());
        land();
        return undo;
      },
    });
  };
  const end = () => {
    if (state.ended) return;
    state.ended = true;
    window.removeEventListener('fernwork:pdf-committed', onCommitted);
    land();
  };
  window.addEventListener('fernwork:pdf-committed', onCommitted);
  const follow = () => {
    if (!state.started || state.ended) return;
    origin ||= surface.getBoundingClientRect();
    for (const node of marked) alignToPage(node, origin, window.devicePixelRatio || 1);
  };
  const begin = () => {
    if (state.started || state.released || state.ended) return;
    const pictures = nodes();
    // Not drawn yet (or never): until then the page keeps the shape and its outline moves.
    if (!pictures.length || !pictures.every(hasPicture)) { window.requestAnimationFrame(begin); return; }
    state.started = true;
    mark();
    picture.show(!state.keep);
    follow();
  };
  return {
    get id() { return id; },
    /** The first move: the browser's picture shows, over the page without the shape as soon as PDFium has drawn it. */
    start() {
      if (state.wanted || state.ended) return;
      state.wanted = true;
      begin();
    },
    /** After every step of the gesture: the pictures stand where the page will draw them. */
    follow,
    /** The page was zoomed: its origin is read again. */
    moved() { origin = null; },
    /** Ctrl held while moving: the release drops a copy, so the page keeps the shape where it is. */
    keepSource(keep) {
      state.keep = Boolean(keep);
      if (state.started && !state.released && !state.ended) picture.show(!keep);
    },
    /** The pointer was let go and a commit is on its way. */
    release() {
      if (!state.started) { end(); return; }
      state.released = true;
      // Dropped onto another page, the object is mounted there anew: its browser picture shows there until then.
      let frames = 0;
      const follow = () => {
        if (state.landed || state.ended || (frames += 1) > 4) return;
        mark();
        window.requestAnimationFrame(follow);
      };
      follow();
    },
    /** The commit is in the model: the lifted picture stays until the page has painted it. */
    accept() {
      if (state.ended || state.hold) return;
      if (!state.released) { end(); return; }
      state.hold = holdUntilCommitPainted(pageId, true, end);
    },
    /** Cancelled or refused: the page shows the shape where it was. */
    cancel() {
      state.hold = null;
      end();
    },
  };
}

function objectLift(nodes, can = liftable) {
  const own = nodes.filter(node => can(node));
  const surface = own[0]?.closest('.oo-pdf-page-surface');
  if (!surface) return null;
  const members = own.filter(node => surface.contains(node));
  const ids = members.map(node => node.dataset.annotationId).filter(Boolean);
  const zoom = () => Number(surface.pdfPageZoom) || 1;
  const current = () => ids.flatMap(annotationId => [
    ...document.querySelectorAll(`.oo-pdf-object[data-annotation-id="${CSS.escape(annotationId)}"]`)]);
  return createAnnotationLift(surface, {
    annotations: members.map(node => ({ objectNumber: node.pdfLift.objectNumber, stableId: node.pdfLift.stableId, contentId: node.pdfLift.contentId })),
    nodes: current,
    boxes: () => boxesOf(current().filter(node => surface.contains(node)), zoom()),
  });
}

/** The pointer went down on `node`: PDFium draws the page without it now, before the first move. */
export function primeAnnotationLift(node, move = false) {
  if (!liftable(node, move)) return;
  dropPrimedAnnotationLift(node);
  const lift = objectLift([node], one => liftable(one, move));
  if (lift) primed.set(node, lift);
}

/** The press ended without a gesture. */
export function dropPrimedAnnotationLift(node) {
  const lift = node && primed.get(node);
  if (!lift) return;
  primed.delete(node);
  lift.cancel();
}

/** The shape `node` is written in: it shows its own picture already, so nothing says that the page draws it as well. */
export const liftWrittenShape = node => objectLift([node], one => Boolean(one?.pdfLift?.objectNumber != null || one?.pdfLift?.stableId));

/** The lift of a gesture on `elements` (the draft runtime), or null when none of them is a shape the tiles draw. */
export function liftAnnotations(elements, move = false) {
  const nodes = elements.filter(node => liftable(node, move));
  if (!nodes.length) return null;
  const ready = nodes.length === 1 ? primed.get(nodes[0]) : null;
  if (ready) {
    primed.delete(nodes[0]);
    return ready;
  }
  return objectLift(nodes, node => liftable(node, move));
}
