// @ts-check
// What follows a tap waits until it can no longer become a double tap (phone-double-tap-opens-text): the first tap on a line
// selected it, its card came up and the page moved at once to make room, so the second tap fell on other text or on the card
// and the line did not open for writing.

/** A little longer than the 300 ms a second tap may take. */
const DOUBLE_TAP_MS = 320;
let lastTouchAt = -Infinity;
/** @type {Map<number, { x: number, y: number }>} */
const fingers = new Map();
/** Counts the drags, swipes and pinches: whoever waits sees that one came in between. */
let drags = 0;

/** What a double tap writes in: a line of the page, a text or a shape. */
const TAPPED = '.oo-pdf-textbox[data-selection-key], .oo-pdf-object[data-selection-key]';
/** How far the second tap may be from the first, and how far a finger may slip and still tap. */
const NEAR = 28;
const SLIP = 12;

/**
 * Recognises a double tap on an object by the times the fingers touched the screen, and gives it to the object the first tap
 * hit. The browser's own `dblclick` is not enough: it stays away when the first tap changed what lies under the finger (the
 * selection's frame and handles), and it goes to another line when the page has moved meanwhile. `press(event)`, `release(event)`
 * and `doubleClick(event)` take the events of the window in the capture phase; `open(node, point)` opens the object.
 * @param {{ open: (node: Element, point: { clientX: number, clientY: number }) => void, later?: (task: () => void) => void }} options
 */
export function createDoubleTap({ open, later = task => { window.setTimeout(task, 60); } }) {
  /** @type {null | { node: Element, x: number, y: number, at: number }} */
  let first = null;
  /** @type {null | { x: number, y: number, at: number, node: Element | null }} */
  let down = null;
  /** @type {null | { node: Element, point: { clientX: number, clientY: number }, done: boolean }} */
  let second = null;
  return {
    press(event) {
      if (event.isTrusted === false) return; // a press the editor gives again (it came before the page was ready) is the same finger
      if (event.pointerType !== 'touch' || event.isPrimary === false) { first = null; down = null; return; }
      second = null;
      down = { x: event.clientX, y: event.clientY, at: event.timeStamp, node: event.target?.closest?.(TAPPED) || null };
    },
    release(event) {
      if (event.isTrusted === false) return;
      const press = down;
      down = null;
      if (!press || event.pointerType !== 'touch') return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLIP) { first = null; return; }
      const again = first && press.at - first.at < DOUBLE_TAP_MS && Math.hypot(event.clientX - first.x, event.clientY - first.y) < NEAR;
      if (!again) {
        first = press.node && !press.node.querySelector('textarea') ? { node: press.node, x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
        return;
      }
      const current = { node: /** @type {any} */ (first).node, point: { clientX: /** @type {any} */ (first).x, clientY: /** @type {any} */ (first).y }, done: false };
      first = null;
      second = current;
      // The browser's double click, if it comes, comes right behind the finger.
      later(() => {
        if (second === current) second = null;
        if (current.done || !current.node.isConnected || current.node.querySelector('textarea')) return;
        open(current.node, current.point);
      });
    },
    doubleClick(event) {
      if (!event.isTrusted || !second || second.done) return;
      if (second.node.contains(event.target)) { second.done = true; return; }
      // It hit something else: the page or the card came under the finger.
      event.stopImmediatePropagation();
      event.preventDefault();
    },
  };
}

if (typeof window !== 'undefined') {
  const doubleTap = createDoubleTap({ open: (node, point) => {
    node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2, ...point }));
  } });
  window.addEventListener('pointerdown', doubleTap.press, { capture: true, passive: true });
  window.addEventListener('pointerup', doubleTap.release, { capture: true, passive: true });
  window.addEventListener('dblclick', doubleTap.doubleClick, true);
  const quiet = { capture: true, passive: true };
  const touch = (/** @type {(event: PointerEvent) => void} */ then) => (/** @type {PointerEvent} */ event) => {
    if (event.pointerType !== 'touch' || event.isTrusted === false) return;
    then(event);
  };
  window.addEventListener('pointerdown', touch(event => {
    lastTouchAt = performance.now();
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }), quiet);
  window.addEventListener('pointermove', touch(event => {
    const from = fingers.get(event.pointerId);
    if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) <= SLIP) return;
    drags += 1;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }), quiet);
  window.addEventListener('pointerup', touch(event => { lastTouchAt = performance.now(); fingers.delete(event.pointerId); }), quiet);
  // The browser took the finger for a swipe of its own.
  window.addEventListener('pointercancel', touch(event => { drags += 1; fingers.delete(event.pointerId); }), quiet);
}

/**
 * Runs `task` once no finger has touched the screen for the time of a double tap; at once after a mouse or a key.
 * `movesPage`: not at all when the finger drags meanwhile. The page would run away under the object being dragged, or after a swipe.
 * @param {() => void} task
 * @param {{ movesPage?: boolean }} [options]
 * @returns {() => void} calls it off
 */
export function afterTap(task, { movesPage = false } = {}) {
  let timer = 0;
  const before = drags;
  const wait = () => {
    if (movesPage && drags !== before) return;
    const left = fingers.size ? 50 : lastTouchAt + DOUBLE_TAP_MS - performance.now();
    if (left > 0) timer = window.setTimeout(wait, left);
    else task();
  };
  wait();
  return () => window.clearTimeout(timer);
}
