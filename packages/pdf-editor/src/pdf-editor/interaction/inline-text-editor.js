// Umbau U5b3: the inline text editor on the page (textarea): focus once, caret at the double-click point, no native
// text drag, the editor's growing and horizontally scaled style. Moved verbatim out of pdf-tools-shell.jsx.
import { useEffect, useRef } from 'react';
import { hasTextAppearanceOverride } from './text-item-render-mode.js';
import { wordRangeAt } from './positioned-text-editor.js';

// The autoFocus attribute lets the browser scroll the new editor into view. An
// editor that (re)opens while the user has scrolled or panned elsewhere would
// yank the view back to it, so inline editors take focus without scrolling,
// once per mounted node.
const focusedInlineEditors = new WeakSet();

export function focusInlineEditorOnce(node) {
  if (!node || focusedInlineEditors.has(node)) return;
  focusedInlineEditors.add(node);
  try { node.focus({ preventScroll: true }); } catch { node.focus(); }
}

// Umbau U3b1: a mouse press inside the marked text of a plain editor field started the browser's text drag and drop,
// which moved the marked words through the text (silently, after typing a line writes with this field). The mark is
// lifted first: the press places the caret and a drag marks from there, as in any editor; Shift+press keeps extending,
// Ctrl+press keeps the mark (on a Mac it opens the context menu for it).
export function collapseMarkBeforePress(event) {
  const area = event.currentTarget;
  if (event.pointerType === 'touch' || event.button !== 0 || event.shiftKey || event.ctrlKey) return;
  if (!(area instanceof HTMLTextAreaElement) || area.selectionStart === area.selectionEnd) return;
  area.setSelectionRange(area.selectionStart, area.selectionStart);
}

/** No text drag and drop out of an on-page editor field (it would move words through the text). */
export function preventTextDrag(event) {
  event.preventDefault();
}

// A double-click starts editing where the user clicked, like a slide editor.
// Synthetic double-clicks (F2, typing) carry no position and keep the caret at the end.
export function caretPointFromDoubleClick(event) {
  if (!event?.isTrusted && !(Number(event?.clientX) > 0 || Number(event?.clientY) > 0)) return null;
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
  if (event.clientX === 0 && event.clientY === 0) return null;
  return { x: event.clientX, y: event.clientY };
}

function placeTextareaCaretAtPoint(textarea, point) {
  if (!textarea || !point) return false;
  const value = textarea.value || '';
  let offset = null;
  try {
    const position = document.caretPositionFromPoint?.(point.x, point.y);
    if (position && (position.offsetNode === textarea || textarea.contains(position.offsetNode))) offset = position.offset;
  } catch {}
  if (offset == null && !value.includes('\n')) {
    // Single line: walk the measured advance widths.
    const box = textarea.getBoundingClientRect();
    const computed = getComputedStyle(textarea);
    const scale = textarea.offsetWidth > 0 ? box.width / textarea.offsetWidth : 1;
    const context = document.createElement('canvas').getContext('2d');
    if (context && box.width > 0) {
      context.font = `${computed.fontStyle} ${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}`;
      const spacing = Number.parseFloat(computed.letterSpacing) || 0;
      const target = (point.x - box.left) / (scale || 1) - (Number.parseFloat(computed.paddingLeft) || 0);
      offset = value.length;
      for (let index = 1; index <= value.length; index += 1) {
        const width = context.measureText(value.slice(0, index)).width + spacing * index;
        if (width >= target) {
          const previous = context.measureText(value.slice(0, index - 1)).width + spacing * (index - 1);
          offset = target - previous < width - target ? index - 1 : index;
          break;
        }
      }
    }
  }
  if (offset == null) return false;
  const clamped = Math.max(0, Math.min(value.length, offset));
  try { textarea.setSelectionRange(clamped, clamped); } catch { return false; }
  return true;
}

export function useCaretAtDoubleClickPoint(textareaRef, editing, draft) {
  const pointRef = useRef(null);
  useEffect(() => {
    if (!editing) { pointRef.current = null; return; }
    const point = pointRef.current;
    const textarea = textareaRef.current;
    if (!point || !textarea || textarea.value !== draft || !draft) return;
    pointRef.current = null;
    if (!placeTextareaCaretAtPoint(textarea, point)) return;
    // The double click that opened the editor marks the word under it, as in every text field and as the PDFium-drawn
    // editor does (PDF-F44); a line after a typing commit opened with a caret only (caret-after-paste-and-double-click-word).
    const [start, end] = wordRangeAt(textarea.value, textarea.selectionStart);
    try { textarea.setSelectionRange(start, end); } catch {}
  }, [editing, draft]);
  return pointRef;
}

// A single source line keeps its frame width while typing, so longer text was
// clipped at the frame edge. Where the browser can size a field to its content
// the editor grows with the text and never gets narrower than the frame.
export const FIELD_SIZING_SUPPORTED = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');

// The horizontal scale (Tz) a shaped text frame draws its glyphs at (block.horizontalScale, kept by the worker).
export function textFrameHorizontalScale(textLike) {
  const scale = Number(textLike?.block?.horizontalScale);
  return textLike?.textFrame === true && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

// The edit field of such a frame lays its text out at width / scale and is scaled back, so it wraps (and Home/End
// move) where the page's lines do; at its full width the unscaled browser text wrapped a CAD label after "788.".
export function horizontallyScaledEditStyle(textLike, editStyle) {
  const scale = textFrameHorizontalScale(textLike);
  if (scale === 1 || !Number.isFinite(editStyle?.width)) return editStyle;
  return { ...editStyle, width: editStyle.width / scale, transformOrigin: 'top left',
    transform: `${editStyle.transform || ''} scaleX(${scale})`.trim() };
}

export function growingSingleLineEditorStyle(textLike, editStyle) {
  if (!FIELD_SIZING_SUPPORTED || textLike?.textBlock || !Number.isFinite(editStyle?.width)) return {};
  return { fieldSizing: 'content', width: 'auto', minWidth: editStyle.width };
}

export function preserveSourceTextPreview(current, patch, nextText, sourceText, requested) {
  return Boolean(requested) &&
    nextText === sourceText &&
    !hasTextAppearanceOverride(current, patch);
}
