import { useLayoutEffect, useState, type RefObject } from 'react';

/** Floating surfaces keep this distance to the window edge (DESIGN-SYSTEM › floating surfaces). */
const MARGIN = 8;
/** A dropdown that flips above its field keeps the same gap as below it. */
const FIELD_GAP = 4;

/**
 * The element floating surfaces are portalled into and kept inside: the app marks its window
 * root with `data-ui-root`; without it the document body.
 */
export function uiRoot(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-ui-root]') ?? document.body;
}

export interface AnchorRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The window a floating surface is kept inside (the app's `data-ui-root`, else the viewport). */
export function windowBounds(el: Element): DOMRect {
  return (el.closest('[data-ui-root]') ?? document.documentElement).getBoundingClientRect();
}

/** Natural height of a surface, also while a `max-height` from an earlier placement still limits it. */
export function naturalHeight(el: HTMLElement): number {
  const style = getComputedStyle(el);
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) || 0;
  return Math.max(el.getBoundingClientRect().height, el.scrollHeight + border);
}

export interface Placement {
  left: number;
  top: number;
  /** Set only when the surface is taller than the room it gets: it then scrolls. */
  maxHeight?: number;
  overflowY?: 'auto';
}

/**
 * Menu placement like every desktop toolkit (copied from the lab's popupPlacement.ts; Floating UI's
 * flip/shift/size): a context menu opens at the pointer and flips above it / left of it at the
 * window edge; a dropdown stays at its field — above it at the bottom edge, right-aligned to it at
 * the right edge. Never leaves the window: a menu taller than the room it gets is limited to that
 * room and scrolls (a dropdown takes the side of its field with more room; a context menu the whole
 * window height) — 800 × 600 windows with long file menus (Windows check 21.11.2026). Measured
 * before paint, so nothing flickers.
 */
export function usePlacement(
  ref: RefObject<HTMLElement | null>,
  x: number,
  y: number,
  anchor?: AnchorRect,
  /** Off for a surface its owner positions (an attached menu). */
  enabled = true,
): Placement {
  const [position, setPosition] = useState<Placement>({ left: x, top: y });
  const anchorRight = anchor?.right;
  const anchorTop = anchor?.top;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const bounds = windowBounds(el);
    const width = el.getBoundingClientRect().width;
    const height = naturalHeight(el);
    const minTop = bounds.top + MARGIN;
    const maxBottom = bounds.bottom - MARGIN;
    let left = x;
    let top = y;
    let room = maxBottom - minTop;
    if (anchorRight !== undefined && anchorTop !== undefined) {
      const below = maxBottom - y;
      const above = anchorTop - FIELD_GAP - minTop;
      if (height > below && above > below) {
        room = above;
        top = anchorTop - FIELD_GAP - Math.min(height, above);
      } else room = below;
      if (left + width > bounds.right - MARGIN) left = anchorRight - width;
    } else {
      if (top + height > maxBottom) top = y - height;
      if (left + width > bounds.right - MARGIN) left = x - width;
    }
    const fitted = Math.min(height, room);
    left = Math.max(bounds.left + MARGIN, Math.min(left, bounds.right - MARGIN - width));
    top = Math.max(minTop, Math.min(top, maxBottom - fitted));
    const next: Placement = fitted < height ? { left, top, maxHeight: fitted, overflowY: 'auto' } : { left, top };
    setPosition((prev) =>
      prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next,
    );
  }, [ref, x, y, anchorRight, anchorTop, enabled]);
  return position;
}
