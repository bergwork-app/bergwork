// Umbau U3a: where the mini toolbar goes, in one place. `MiniToolbarHost` measures the page (the bar, the anchor, the
// bars of the window, the context menu, the selection's handles and chips, the Properties panel) and this rule picks
// the spot; nothing else places the bar.
//
// The side (PDF-F42 S1, Rückmeldung 2026-11-30 15:30, variant C): with a mouse an object's bar sits 8 px above the text,
// as Word's and Acrobat's floating bars do, and only goes below it when there is no room above (window edge, top bars).
// Below, it never covers the selected line or the line after it: it sits under that next line. It never leaves the
// window and never lies over the open Properties panel. On touch it stays below the text (the system's selection bar
// sits above it); on phones it docks above the bottom bar.
//
// The same rule places the bar of a text selection in Pan (BW-UI-1, reason 'selection' without a key, no pin), and an
// annotation's bar (a comment's colours) takes the first spot that covers no text and not the open note.
//
// The pin (wave 20 (a)/(b)): the spot the bar took for the selected object is chosen once and kept while the same
// object stays selected or edited, also when Bold or a size change grows the frame. It moves with the object when the
// object itself moves (same height, other place) and is chosen anew only when it would cover the text, leave the window
// or the free area beside the panel, or lie more than 120 px from the text.

// A phone bar can fill the width. Keep its usual spot if possible, otherwise use the closest
// free band. Scan once after sorting, including paths with hundreds of points. If none fits,
// the caller retains its selected-point or menu placement.
function phoneBarTop(preferred, left, width, height, env, extra = []) {
  const end = Math.min(env.visualBottom, ...env.bottomBars.map(box => box.top)) - 8;
  const obstacles = [...env.handles, ...extra].filter(box => box.left < left + width && box.right > left)
    .sort((a, b) => a.top - b.top);
  let start = env.chromeBottom;
  let best = null;
  const consider = bottom => {
    if (bottom - start < height) return;
    const top = Math.min(bottom - height, Math.max(start, preferred));
    if (best == null || Math.abs(top - preferred) < Math.abs(best - preferred)) best = top;
  };
  for (const box of obstacles) {
    if (box.top >= end + 4) break;
    consider(Math.min(end, box.top - 4));
    start = Math.max(start, box.bottom + 4);
  }
  consider(end);
  return best ?? preferred;
}

/**
 * @param {object} toolbar  { reason: 'object'|'selection'|'context'|'path', key, touch, pointX, pointY, pointR }
 * @param {object} anchor   { x, y, bottom } the frame (or the pointer for 'context') in window pixels
 * @param {object} rect     the bar's own { width, height }
 * @param {object} env      measured page: { fine, phone, innerWidth, innerHeight, visualBottom, chromeBottom,
 *                          bottomBars: [{top}], menu: rect|null, handles: [rect], blockers: [rect],
 *                          panelLeft?: left edge of the open Properties panel, lineAfter?: (left, right) => rect|null
 *                          (the text line right under the anchor within that span, read only when needed),
 *                          textLines?: (left, right, top, bottom) => [rect] (text boxes of the page in that band),
 *                          measures?: (left, right, top, bottom) => [rect] (measurements in that band, for an annotation's bar),
 *                          notes?: [rect] (the open comment note, which an annotation's bar keeps clear of),
 *                          notices?: [rect] (messages that ask for a decision; an object's bar keeps clear of them) }
 * @param {object|null} pin the bar's pin for this object (or null)
 * @returns {{ position: {left, top, docked?, maxWidth?}, pin: object|null|undefined }} `pin` undefined: leave it as it
 *          is; `maxWidth` when the bar is wider than the room left of the panel (it scrolls sideways there, one row)
 */
export function placeMiniToolbar(toolbar, anchor, rect, env, pin = null) {
  const objectBar = toolbar.reason === 'object' || toolbar.reason === 'selection';
  const pinKey = objectBar && !toolbar.touch && toolbar.key ? toolbar.key : null;
  // With a mouse the frame turns from its corners and the round rotation handle is hidden, so the toolbar sits right
  // above the frame; on touch it clears the round handle above the frame. A drawn shape is turned at its upper corners as
  // in PowerPoint, and so is an image: its bar stays clear of those zones (24 px outside the frame) and took the press there before.
  const gap = objectBar ? (env.fine ? (toolbar.turns ? 28 : 8) : 40) : 10;
  const { chromeBottom } = env;
  let top = anchor.y - rect.height - gap;
  // The path editor's bar takes the first spot that is in the window and clear of the selected point: above the
  // object, below it, then docked inside the window at its top or bottom edge (large or edge objects).
  if (toolbar.reason === 'path') {
    const minTop = chromeBottom;
    const maxTop = Math.min(env.visualBottom, ...env.bottomBars.map(box => box.top)) - rect.height - 8;
    const fitLeft = at => Math.min(Math.max(8, at), Math.max(8, env.innerWidth - rect.width - 8));
    const r = toolbar.pointR || 0;
    const hitsPoint = (at, x) => toolbar.pointX != null && toolbar.pointX + r > x && toolbar.pointX - r < x + rect.width &&
      toolbar.pointY + r > at && toolbar.pointY - r < at + rect.height;
    const lefts = [fitLeft(anchor.x), fitLeft(toolbar.pointX + r + 4), fitLeft(toolbar.pointX - r - 4 - rect.width)];
    const slots = [anchor.y - rect.height - gap, anchor.bottom + gap, minTop, maxTop];
    let spot = null;
    for (const at of slots) {
      const x = at >= minTop && at <= maxTop ? lefts.find(candidate => !hitsPoint(at, candidate)) : undefined;
      if (x !== undefined) { spot = { left: x, top: at }; break; }
    }
    if (spot && env.phone) {
      const point = toolbar.pointX == null ? [] : [{ left: toolbar.pointX - r, right: toolbar.pointX + r,
        top: toolbar.pointY - r, bottom: toolbar.pointY + r }];
      spot.top = phoneBarTop(spot.top, spot.left, rect.width, rect.height, env, point);
    }
    // In a window too short for any slot the bar stays fully visible (Done/Cancel reachable), over the top bars if needed.
    return { position: spot ? { left: spot.left, top: Math.max(8, spot.top) }
      : { left: lefts[0], top: Math.max(8, Math.min(minTop, env.visualBottom - rect.height - 8)) } };
  }
  // On a touch screen the system's selection bar sits above the text; the toolbar goes below it.
  if (toolbar.touch && anchor.bottom) top = anchor.bottom + 16;
  else if (top < chromeBottom) top = (anchor.bottom || anchor.y) + gap;
  // The free width: the window, or the part left of the open Properties panel (the bar never lies over the panel).
  const right = Math.min(env.innerWidth, env.panelLeft ?? Infinity) - 8;
  const maxWidth = right - 8 < rect.width - 0.5 && !env.phone ? Math.max(120, right - 8) : undefined;
  const width = Math.min(rect.width, maxWidth ?? Infinity);
  let left = Math.min(Math.max(8, anchor.x - (toolbar.reason === 'context' ? 12 : 0)), Math.max(8, right - width));
  // With the context menu open the toolbar sits right above it (below it when there is no room), as in Word.
  const menu = toolbar.reason === 'context' ? env.menu : null;
  if (menu) {
    top = menu.top - rect.height - 6 >= 64 ? menu.top - rect.height - 6 : menu.bottom + 6;
    left = Math.min(Math.max(8, menu.left), Math.max(8, right - width));
  }
  if (env.phone && menu) {
    const preferred = Math.max(8, Math.min(top, env.visualBottom - rect.height - 8));
    return { position: { left, top: phoneBarTop(preferred, left, width, rect.height, env, [menu]) } };
  }
  // On phones the toolbar docks above the bottom bar (Canva), full width and scrolling sideways, so it never covers the
  // text being formatted; with the on-screen keyboard open it sits above the keyboard.
  if (env.phone && !menu) {
    const above = Math.min(env.visualBottom, ...env.bottomBars.map(box => box.top));
    const dock = Math.max(8, above - rect.height - 8);
    return { position: { left: 8, top: toolbar.reason === 'context'
      ? phoneBarTop(dock, 8, env.innerWidth - 16, rect.height, env) : dock, docked: true } };
  }
  const lowestTop = Math.min(env.visualBottom ?? env.innerHeight, env.innerHeight, ...env.bottomBars.map(box => box.top)) - rect.height - 8;
  // An object's bar with a mouse (PDF-F42 S1, variant C): above the text, 8 px over the frame and clear of the handles
  // in its span; below only without room above, and then under the line after the selected one, so neither the selected
  // line nor the next one is covered (Word: above the selection, below it at the top of the window).
  let below = null;
  if (objectBar && !toolbar.touch) {
    const inSpan = box => box.left < left + width && box.right > left;
    const frameTop = anchor.y;
    const frameBottom = anchor.bottom || anchor.y;
    const handleTop = Math.min(frameTop - gap + 3, ...env.handles.filter(inSpan).map(box => box.top));
    let above = Math.min(frameTop - gap, handleTop - 3) - rect.height;
    // The bar's lower edge never cuts a line of text above the selection (Rückmeldung 2026-11-30: a half covered line looks
    // unfinished): when it would, the bar moves up to 2 px over that line, which then shows whole. In a tight paragraph
    // the gap right over the selected line holds its frame and corner handles, so the bar does not snap down into it.
    for (let pass = 0; pass < 4; pass += 1) {
      const edge = above + rect.height;
      const cut = (env.textLines?.(left, left + width, edge - 1, edge + 1) || [])
        .find(box => box.top < edge - 1 && box.bottom > edge + 1);
      if (!cut) break;
      above = cut.top - 2 - rect.height;
    }
    const next = env.lineAfter?.(left, left + width) || null;
    // Below too it leaves the lower corners' turning zones free.
    below = Math.max(frameBottom, ...env.handles.map(box => box.bottom)) + (toolbar.turns ? 28 : 8);
    if (next && next.top < below + rect.height) below = Math.max(below, next.bottom + 4);
    // Below as well, the upper edge cuts no line: it moves down to 2 px under a line it would cut.
    for (let pass = 0; pass < 4 && above < chromeBottom; pass += 1) {
      const cut = (env.textLines?.(left, left + width, below - 1, below + 1) || [])
        .find(box => box.top < below - 1 && box.bottom > below + 1);
      if (!cut) break;
      below = cut.bottom + 2;
    }
    // No room above and none below (a short window): over the top bars rather than over the text.
    top = above >= chromeBottom || below > lowestTop ? above : below;
    // BW-UI-1: an annotation's bar (a comment's colours, a markup's) is no text bar: the text around it is the page's,
    // not its own. As the path bar does, it takes the first spot that covers nothing: above, below, under the open
    // comment note (`notes`); the text lines and the note count. With no such spot it stays where the rule above put it.
    if (String(toolbar.key || '').startsWith('annotation:') && env.textLines) {
      const notes = env.notes || [];
      const measures = at => env.measures?.(left, left + width, at - 4, at + rect.height + 4) || [];
      const clear = at => at >= chromeBottom && at <= lowestTop && !measures(at).length &&
        !env.textLines(left, left + width, at, at + rect.height).length &&
        !notes.some(box => box.left < left + width && box.right > left && box.top < at + rect.height && box.bottom > at);
      if (!clear(top)) {
        // Under a dimension that lies where the bar would go, it can still be taken; over it only the bar could.
        const underMeasures = Math.max(below, ...measures(below).map(box => box.bottom + 8));
        const spot = [above, below, underMeasures, ...notes.filter(inSpan).map(box => box.bottom + 8)].find(clear);
        if (spot !== undefined) top = spot;
        else if (notes.length) {
          // No spot free of both (a short window, the note open beside the marker): the note is the comment's own
          // content and stays whole, the page's text may be covered; over the note rather than on its head.
          const free = at => at >= chromeBottom && at <= lowestTop &&
            !notes.some(box => box.left < left + width && box.right > left && box.top < at + rect.height && box.bottom > at);
          const fallback = [top, above, below, ...notes.filter(inSpan).flatMap(box => [box.bottom + 8, box.top - 8 - rect.height])]
            .find(free);
          if (fallback !== undefined) top = fallback;
        }
      }
    }
  } else if (objectBar) {
    // On touch a handle of the selection is never covered: the bar goes under the lowest handle, 8 px clear.
    const covers = at => env.handles.some(box => box.left < left + width && box.right > left && box.top < at + rect.height && box.bottom > at);
    if (covers(top)) top = Math.max(anchor.bottom || anchor.y, ...env.handles.map(box => box.bottom)) + 8;
  }
  // Clear of the selection's own chips above the frame ("Edit path points") and the stack chip.
  if (toolbar.reason === 'object') {
    for (let pass = 0; pass < 3; pass += 1) {
      const box = { left, right: left + width, top, bottom: top + rect.height };
      const blocker = env.blockers.find(other => other.width && other.left < box.right && other.right > box.left &&
        other.top < box.bottom && other.bottom > box.top);
      if (!blocker) break;
      if (blocker.top - rect.height - 6 >= chromeBottom) top = blocker.top - rect.height - 6;
      else {
        // No room above the chips: below the selection (under the next line), never over the object (PDF-A18 review).
        top = below ?? (anchor.bottom || anchor.y) + 8;
        break;
      }
    }
  }
  // A message that asks for a decision ("Your text was not applied", its line still selected) is read whole: the bar moves
  // beside it at its own height, else to a spot above or below it that leaves the object free too. Without one it stays.
  const notices = env.notices || [];
  const coversNotice = (x, at) => notices.some(box => box.left < x + width && box.right > x && box.top < at + rect.height && box.bottom > at);
  if (objectBar && coversNotice(left, top)) {
    const frameBottom = anchor.bottom || anchor.y;
    const spot = [top, below, ...notices.flatMap(box => [box.bottom + 8, box.top - 8 - rect.height])]
      .filter(at => at != null && at >= chromeBottom && at <= lowestTop && (at + rect.height <= anchor.y || at >= frameBottom))
      .flatMap(at => [left, ...notices.flatMap(box => [box.right + 8, box.left - 8 - width])].map(x => ({ x, at })))
      .find(({ x, at }) => x >= 8 && x + width <= right && !coversNotice(x, at));
    if (spot) { left = spot.x; top = spot.at; }
  }
  const fresh = { left, top: Math.min(Math.max(8, top), Math.max(8, lowestTop)), ...(maxWidth ? { maxWidth } : null) };
  if (!pinKey) return { position: fresh };
  const frame = { x: anchor.x, y: anchor.y, bottom: anchor.bottom || anchor.y };
  const kept = pin?.key === pinKey ? pin : null;
  if (kept) {
    // The object moved (drag, nudge, scroll: same height, other place): the bar moves along. A style change that grows
    // or shrinks the frame keeps the bar where it is.
    const moved = Math.abs((kept.frame.bottom - kept.frame.y) - (frame.bottom - frame.y)) <= 1 &&
      (Math.abs(kept.frame.x - frame.x) > 1 || Math.abs(kept.frame.y - frame.y) > 1);
    const spot = moved
      ? { left: kept.left + frame.x - kept.frame.x, top: kept.top + frame.y - kept.frame.y } : { left: kept.left, top: kept.top };
    if (maxWidth) spot.maxWidth = maxWidth;
    const clearOfText = spot.top + rect.height <= frame.y || spot.top >= frame.bottom;
    // Whole in the window and left of the Properties panel (opened while the object stays selected: PDF-F51 keeps the
    // page in place, so the bar would stay over the panel).
    const inWindow = spot.top >= Math.min(chromeBottom, fresh.top) && spot.top + rect.height <= env.innerHeight - 8 &&
      spot.left >= 0 && spot.left + width <= right + 8.5;
    const near = spot.top + rect.height >= frame.y - 120 && spot.top <= frame.bottom + 120;
    // A comment's note that opened after the spot was chosen (it opens a frame after the click, in a narrow window left
    // of the marker, under the bar): the spot is chosen anew (BW-UI-1 follow-up, 900×700 with Properties open).
    const clearOfNotes = !coversNotice(spot.left, spot.top) && !(env.notes || []).some(box => box.left < spot.left + width && box.right > spot.left &&
      box.top < spot.top + rect.height && box.bottom > spot.top);
    const clearOfMeasures = !String(toolbar.key || '').startsWith('annotation:') ||
      !(env.measures?.(spot.left, spot.left + width, spot.top, spot.top + rect.height) || []).length;
    if (clearOfText && inWindow && near && clearOfNotes && clearOfMeasures) return { position: spot, pin: { ...kept, ...spot, frame } };
  }
  return { position: fresh, pin: { key: pinKey, ...fresh, frame } };
}
