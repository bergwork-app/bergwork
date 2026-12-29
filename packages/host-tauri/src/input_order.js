// The page's side of input_order.rs, before any script of the page and in every frame.
(() => {
  const host = window.webkit?.messageHandlers;
  if (!host?.inputOrderKeys || window.__inputOrderPressed) return;
  const capture = { capture: true }, SHORT_PRESS_MS = 80;

  // The mark behind the keys: nobody else sees it.
  addEventListener('keyup', event => {
    if (event.keyCode !== 135 || event.code !== 'Unidentified' || event.key !== 'Unidentified') return;
    event.stopImmediatePropagation();
    event.preventDefault();
    host.inputOrderKeys.postMessage(0);
  }, capture);

  // Every key taken: the page is behind, but it moves on.
  addEventListener('keydown', () => host.inputOrderAlive.postMessage(0), capture);

  // The next key may come once every handler of this event has run. A press the page gives again by itself is none of ours.
  for (const type of ['pointerdown', 'pointerup']) addEventListener(type, event => {
    if (event.isTrusted) setTimeout(() => host.inputOrderClick.postMessage(0));
  }, capture);

  // A press that had to wait counts for the control it was made on. When another one lies there now (the page has moved, a dialog came), the whole
  // click is dropped: better a second click than a wrong Delete. By its meaning, not its element: the page draws its controls anew all the time.
  const CONTROL = 'button, a[href], input, select, textarea, summary, label, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], ' +
    '[role="option"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"]';
  // Buttons of the same name stand in every row of a list. The row says which one it is.
  const ROW = '[data-layer-key], [data-source-id], [data-key], [data-id], li, tr, [role="row"], [role="listitem"], [role="treeitem"]';
  const keyOf = row => { const { layerKey, sourceId, key, id } = row?.dataset ?? {}; return layerKey ?? sourceId ?? key ?? id ?? ''; };
  const meaning = node => {
    const control = node?.closest?.(CONTROL) ?? null;
    if (!control) return { control, says: '' };
    const field = control.matches('input, select, textarea'), row = control.closest(ROW);
    // The tooltip last: it often tells a state ("last saved now").
    const name = control.getAttribute('aria-label') || (field ? control.name || control.id || control.placeholder : control.textContent.trim()) || control.getAttribute('title') || '';
    return { control, says: `${control.localName} ${control.getAttribute('role') || control.type || ''} ${name.slice(0, 80)}`, row, key: keyOf(row), text: row?.textContent };
  };
  /** A key says it. Without one the row itself does (its text grows while a comment is written in it), or one drawn anew with the same text. */
  const isSameRow = (before, now) => before.key === now.key && (Boolean(now.key) || before.row === now.row || !before.row?.isConnected && before.text === now.text);
  const wordsOf = says => says.replace(/\d+/gu, '#');
  /**
   * Paper and paper: always. The same element: also when a number in its name has changed (the zoom, a count). Another one: only when the first was drawn anew;
   * while that is still there, somewhere else, this is not it.
   */
  const isSame = (before, now) => (before.control === now.control ? wordsOf(before.says) === wordsOf(now.says) : before.says === now.says && !before.control?.isConnected) &&
    (!now.control || isSameRow(before, now));

  // A window is moved while the button is down. After waiting it may be up, and the window would stick to the pointer: the click still leaves the field.
  const MOVES_WINDOW = '[data-tauri-drag-region]';
  const SAME_PLACE_PX = 2, AGAIN_MS = 750;
  // Every press that waits, in the order they were made: the app names each as it comes in, and says when none of them is left. Order and place tell which is
  // which, no clock: the one of the events and the one of the page differ by some milliseconds.
  const waiting = [];
  Object.defineProperty(window, '__inputOrderPressed', { value: (x, y) => {
    const under = document.elementFromPoint(x, y);
    // A frame hears the click itself, and this page does not.
    if (under?.localName !== 'iframe') waiting.push({ ...meaning(under), x, y });
  } });
  Object.defineProperty(window, '__inputOrderDone', { value: () => { waiting.length = 0; } });
  const isNear = (one, { clientX, clientY }) => Math.hypot(one.x - clientX, one.y - clientY) < SAME_PLACE_PX;
  /**
   * What `event` was made on, if it had to wait. Some never come here: in a frame that has opened, in a menu of the system, a second button while the first is
   * down. Those before the first that fits are among them.
   */
  const noted = event => {
    const index = waiting.findIndex(one => isNear(one, event));
    return index < 0 ? null : waiting.splice(0, index + 1)[index];
  };

  let press = null; // the press that is under way: { drops, moves }
  let last = null;  // the last one dropped: a second click at the same place soon after it was meant for the same, whether it had to wait or not
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']) addEventListener(type, event => {
    if (!event.isTrusted) return;
    if (type === 'pointerdown') {
      const before = noted(event), now = meaning(event.target), again = Boolean(last && isNear(last, event) && performance.now() - last.at < AGAIN_MS);
      const drops = again || Boolean(before && !isSame(before, now));
      press = { drops, moves: Boolean(before) && !now.control && performance.now() - event.timeStamp > SHORT_PRESS_MS && Boolean(event.target.closest?.(MOVES_WINDOW)) };
      last = drops ? { x: event.clientX, y: event.clientY, at: performance.now() } : null;
      if (drops) window.dispatchEvent(new CustomEvent('input-order-dropped', { detail: [before?.says, now.says] }));
    }
    // A click by a key has no detail.
    if (!press || (type === 'click' && event.detail === 0)) return;
    if (press.moves && (type === 'mousedown' || type === 'pointerdown' || type === 'dblclick')) event.stopImmediatePropagation();
    if (press.drops) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
    if (type !== 'pointerup') return;
    // mouseup and click follow in the same turn; then it is over.
    const over = press;
    setTimeout(() => { if (press === over) press = null; });
  }, capture);
  addEventListener('pointercancel', () => { press = null; }, capture);
})();
