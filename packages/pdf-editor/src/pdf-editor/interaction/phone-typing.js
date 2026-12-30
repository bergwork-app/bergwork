// @ts-check
// Writing on a phone (mobile concept group A, "typing state"; Florian: beim Schreiben am Handy verdecken Tastatur und
// schwebende Leiste fast die ganze Seite). Three rules, one place:
//
// 1. On a phone the on-screen keyboard resizes the layout (`interactive-widget=resizes-content`): the window ends at
//    the keyboard, so a bar fixed to the bottom sits right on it and the page area is the part the user sees. Only on
//    a phone: a tablet held sideways would drop under the compact layout's height limit while the keyboard is open and
//    flip its layout. Browsers without the key (Safari, older WebViews) keep the visual-viewport measures.
// 2. While a field on the page has the focus, the editor's bars step aside (shell class `is-phone-typing`, CSS): the
//    one bar left is the typing bar of what is written (text card with Done, form bar, comment).
// 3. The field is kept in the free part of the view, between the top of the page area and that bar
//    (`typingFieldScroll`): sideways a phone with the keyboard open has about 70 px for line and bar.

/** A field the user writes into on the page (a text line or box, a form field, a comment). */
export const PHONE_TYPING_FIELD = [
  '.oo-pdf-viewport textarea',
  '.oo-pdf-viewport input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color])',
  '.oo-pdf-comment-popover textarea',
].join(', ');

/** Where text is written on the page itself: a line or frame of the page, a placed text, the text of a shape. */
export const PAGE_WRITING_FIELD = '.oo-pdf-textbox textarea, .oo-pdf-object textarea.oo-pdf-inline-textarea, ' +
  '.oo-pdf-object textarea.oo-pdf-shape-text-editor';

/** The size of the text written in a field, in points of the page: what its object says, else as the field shows it. */
export function writtenFontSize(field, zoom, win = window) {
  const own = Number(field.closest('[data-font-size]')?.dataset.fontSize);
  if (own > 0) return own;
  return zoom > 0 ? (Number.parseFloat(win.getComputedStyle(field).fontSize) || 0) / zoom : 0;
}

/** The bars that stay on the keyboard while writing; the field ends above the highest one shown (or beside it). */
export const PHONE_TYPING_BARS = '.oo-pdf-phone-card.is-typing, .oo-pdf-form-accessory';

const RESIZES_CONTENT = 'interactive-widget=resizes-content';

/** A phone, not a tablet: the shorter side of the screen is at most 520 CSS px and the pointer is a finger. */
export function isPhoneScreen(win = window) {
  const short = Math.min(Number(win.screen?.width) || 0, Number(win.screen?.height) || 0);
  return short > 0 && short <= 520 && Boolean(win.matchMedia?.('(pointer: coarse)').matches);
}

/**
 * Rule 1: adds `interactive-widget=resizes-content` to the page's viewport meta on a phone; returns an undo.
 * @param {Document} doc
 */
export function keyboardResizesLayout(doc = document, win = window) {
  if (!isPhoneScreen(win)) return () => {};
  const meta = /** @type {HTMLMetaElement | null} */ (doc.querySelector('meta[name="viewport"]'));
  if (!meta) return () => {};
  const before = meta.getAttribute('content') || '';
  if (/interactive-widget\s*=/.test(before)) return () => {};
  meta.setAttribute('content', before ? `${before}, ${RESIZES_CONTENT}` : RESIZES_CONTENT);
  return () => { if (meta.getAttribute('content')?.includes(RESIZES_CONTENT)) meta.setAttribute('content', before); };
}

/**
 * Rule 3: how far to scroll the page area so the field's line with the caret is in the free region.
 * All boxes in window coordinates. `field` is the field's box, `line` the height of one line in it (the caret line is
 * the last one when the caret is at the end, else the first); `region` the free part of the view. Returns the
 * scroll change `{ dx, dy }` (0 when the line is in view already with a margin).
 * @param {{ left: number, top: number, right: number, bottom: number }} field
 * @param {{ left: number, top: number, right: number, bottom: number }} region
 * `caretTop` is where the caret's line starts on screen when it is known (caretLine), else `caretAtEnd` picks the last
 * or the first line of the box.
 * @param {{ line?: number, caretAtEnd?: boolean, caretTop?: number | null, margin?: number }} [options]
 */
export function typingFieldScroll(field, region, { line = 0, caretAtEnd = true, caretTop = null, margin = 4 } = {}) {
  const height = Math.max(1, region.bottom - region.top);
  const width = Math.max(1, region.right - region.left);
  const lineHeight = Math.min(Math.max(1, line || field.bottom - field.top), field.bottom - field.top || 1);
  const lineTop = Number.isFinite(caretTop) ? /** @type {number} */ (caretTop) : caretAtEnd ? field.bottom - lineHeight : field.top;
  const lineBottom = lineTop + lineHeight;
  let dy = 0;
  if (lineTop < region.top + margin || lineBottom > region.bottom - margin) {
    // The whole field when it fits, else its caret line just above the bar.
    const fieldHeight = field.bottom - field.top;
    if (fieldHeight + 2 * margin <= height) dy = field.top - (region.top + (height - fieldHeight) / 2);
    else dy = lineBottom - (region.bottom - margin);
  }
  let dx = 0;
  if (field.left < region.left + margin || field.right > region.right - margin) {
    const fieldWidth = field.right - field.left;
    dx = fieldWidth + 2 * 8 <= width ? field.left - (region.left + (width - fieldWidth) / 2) : field.left - (region.left + 8);
  }
  return { dx: Math.round(dx), dy: Math.round(dy) };
}

/**
 * The caret's line of a field on screen: `{ top, line }` (the field may be scaled, a textarea may scroll inside). Soft
 * wraps are not counted: a long wrapped paragraph places by its hard lines.
 * @param {HTMLInputElement | HTMLTextAreaElement} field
 */
export function caretLine(field, win = window) {
  const box = field.getBoundingClientRect();
  const style = win.getComputedStyle(field);
  const scale = field.offsetHeight > 0 ? box.height / field.offsetHeight : 1;
  const line = (Number.parseFloat(style.lineHeight) || (Number.parseFloat(style.fontSize) || 16) * 1.25) * scale;
  const inset = ((Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.borderTopWidth) || 0)) * scale;
  const before = String(field.value || '').slice(0, field.selectionEnd ?? 0);
  const index = field.tagName === 'TEXTAREA' ? before.split('\n').length - 1 : 0;
  const top = box.top + inset + index * line - (field.scrollTop || 0) * scale;
  return { top: Math.max(box.top, Math.min(top, box.bottom - line)), line: Math.min(line, box.height || line) };
}

/**
 * The part of a field its letters stand in. Centred or right-aligned text in a field wider than the window (a large
 * shape) begins far from the field's left edge.
 * @param {{ left: number, top: number, right: number, bottom: number }} box
 * @param {{ align?: string, textWidth: number }} text widths on screen
 */
export function writtenPart(box, { align = 'left', textWidth }) {
  const width = Math.max(textWidth, 24);
  if (width >= box.right - box.left || !['center', 'right', 'end'].includes(align)) return box;
  if (align !== 'center') return { ...box, left: box.right - width };
  const middle = (box.left + box.right) / 2;
  return { ...box, left: middle - width / 2, right: middle + width / 2 };
}

let measure = null;
/** `writtenPart` of a textarea as it stands on the screen. */
export function writtenBox(field, win = window) {
  const { left, top, right, bottom } = field.getBoundingClientRect();
  const box = { left, top, right, bottom };
  const style = win.getComputedStyle(field);
  measure ||= win.document.createElement('canvas').getContext('2d');
  if (!measure || field.tagName !== 'TEXTAREA') return box;
  measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const scale = field.offsetWidth > 0 ? (right - left) / field.offsetWidth : 1;
  const textWidth = Math.max(...String(field.value || '').split('\n').map(line => measure.measureText(line).width)) * scale;
  return writtenPart(box, { align: style.textAlign, textWidth });
}

/**
 * The free region of the page area while writing: below the top of the view (and a top bar still shown), above the
 * window's end (the keyboard) and the highest typing bar.
 * @param {Element} viewport
 */
export function typingRegion(viewport, doc = document, win = window) {
  const view = viewport.getBoundingClientRect();
  const visual = win.visualViewport;
  let top = Math.max(view.top, visual ? visual.offsetTop : 0);
  let bottom = Math.min(view.bottom, visual ? visual.offsetTop + visual.height : win.innerHeight);
  let right = Math.min(view.right, visual ? visual.offsetLeft + visual.width : win.innerWidth);
  for (const bar of doc.querySelectorAll(PHONE_TYPING_BARS)) {
    const box = bar.getBoundingClientRect();
    if (!(box.height > 0) || !(box.top < bottom)) continue;
    // A bar at the side (very little height: only Done at the right end) narrows the region instead.
    if (box.width < view.width * 0.6 && box.left > view.left + view.width / 3) right = Math.min(right, box.left - 4);
    else if (box.top > top) bottom = box.top;
  }
  for (const bar of doc.querySelectorAll('.oo-pdf-topbar')) {
    const box = bar.getBoundingClientRect();
    if (box.height > 0 && getComputedStyle(bar).visibility !== 'hidden' && box.bottom > top && box.bottom < bottom) top = box.bottom;
  }
  return { left: Math.max(view.left, 0), right, top, bottom };
}

/**
 * Rule 3 applied: scrolls the page area so the focused field (not a form field: those place themselves) is in view.
 * @param {HTMLElement} viewport the page area (`.oo-pdf-viewport`)
 * @param {Element | null} field
 * @param {{ downOnly?: boolean }} [options] `downOnly` leaves the sideways place alone
 */
export function revealTypingField(viewport, field, { downOnly = false } = {}, doc = document, win = window) {
  if (!viewport || !(field instanceof win.HTMLElement) || !field.isConnected || !viewport.contains(field)) return false;
  const region = typingRegion(viewport, doc, win);
  if (!(region.bottom - region.top > 8)) return false;
  const box = writtenBox(field, win);
  const caret = caretLine(/** @type {HTMLTextAreaElement} */ (field), win);
  const { dx, dy } = typingFieldScroll(box, region, { line: caret.line, caretTop: caret.top });
  if (!dy && (downOnly || !dx)) return false;
  viewport.scrollTop += dy;
  if (!downOnly) viewport.scrollLeft += dx;
  return true;
}
