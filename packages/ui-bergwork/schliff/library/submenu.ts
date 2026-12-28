import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { naturalHeight, windowBounds, type Placement } from './placement.js';

type SubPlacement = Placement;

/** A length token (custom properties stay unresolved `calc()` text in getComputedStyle): measured once. */
function cssLength(host: HTMLElement, name: string): number {
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;visibility:hidden;height:0;width:var(${name})`;
  host.appendChild(probe);
  const px = probe.getBoundingClientRect().width;
  probe.remove();
  return px;
}

/** Floating surfaces keep this distance to the window edge. */
const MARGIN = 8;
/** Hover opens a submenu after this pause (macOS/Fluent). */
const OPEN_DELAY = 120;
/** Resting inside the safe triangle longer than this closes the submenu. */
const STALL = 400;

/** A finger or a pen: no hover, its `pointerenter`/`pointerleave` come with the tap itself. */
const noHover = (event: { pointerType?: string }): boolean => event.pointerType === 'touch' || event.pointerType === 'pen';

/** Is (x, y) inside triangle abc? */
export function pointInTriangle(
  x: number,
  y: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
): boolean {
  const side = (p: { x: number; y: number }, q: { x: number; y: number }) =>
    (x - q.x) * (p.y - q.y) - (p.x - q.x) * (y - q.y);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/**
 * One submenu's behaviour (macOS/Fluent; owner 2026-10-20 „hover muss reichen … mit Dreieck"):
 * hover opens it after a short pause; while the pointer moves from the row toward the submenu it
 * may cross other rows — inside the triangle between where it left the row and the submenu's near
 * edge the submenu stays (the safe triangle); it closes when the pointer leaves that triangle or
 * rests in it too long. Reaching the submenu cancels the close (owner 2026-11-06: „sogar wenn ich
 * über dem Child hovere verschwindet es"). It opens to the right when there is room, else to the
 * left. Vertically it starts beside its row — its first item on the row's line (macOS) — and
 * slides up only as far as the window's bottom needs, never above the window's top; taller than the
 * window it is limited to it and scrolls. Fixed to the window, so a scrolling parent never clips it.
 *
 * A click on the row opens it, as in Windows/macOS menus (#360, acceptance 0.1.83: hover had opened it
 * already, the click toggled it shut again). The click closes it only when an earlier click opened
 * it. A finger or a pen has no hover: its tap opens the submenu, its `pointerenter`/`pointerleave`
 * neither open nor close it; a press elsewhere closes it.
 */
export function useSubmenu() {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'left' | 'right'>('right');
  /** Fixed position beside its row; null until measured (first frame: hidden, see Menu.tsx) */
  const [place, setPlace] = useState<SubPlacement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const opening = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stall = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tracking = useRef<((event: globalThis.PointerEvent) => void) | null>(null);
  /** Opened (or kept open) by a click on its row: the next click closes it. */
  const byClick = useRef(false);

  const stopTracking = () => {
    if (tracking.current) document.removeEventListener('pointermove', tracking.current);
    tracking.current = null;
    if (stall.current) clearTimeout(stall.current);
    stall.current = null;
  };
  const close = () => {
    stopTracking();
    setOpen(false);
  };
  const enter = (event: PointerEvent<HTMLElement>) => {
    if (noHover(event)) return;
    stopTracking();
    if (opening.current) clearTimeout(opening.current);
    if (!open) opening.current = setTimeout(() => setOpen(true), OPEN_DELAY);
  };
  const leave = (event: PointerEvent<HTMLElement>) => {
    if (noHover(event)) return;
    if (opening.current) clearTimeout(opening.current);
    const box = panel.current;
    if (!box) {
      setOpen(false);
      return;
    }
    const exit = { x: event.clientX, y: event.clientY };
    stopTracking();
    stall.current = setTimeout(close, STALL);
    const track = (move: globalThis.PointerEvent) => {
      const r = box.getBoundingClientRect();
      if (
        move.clientX >= r.left &&
        move.clientX <= r.right &&
        move.clientY >= r.top &&
        move.clientY <= r.bottom
      ) {
        stopTracking();
        return;
      }
      const nearX = side === 'right' ? r.left : r.right;
      if (
        !pointInTriangle(
          move.clientX,
          move.clientY,
          exit,
          { x: nearX, y: r.top - MARGIN },
          { x: nearX, y: r.bottom + MARGIN },
        )
      ) {
        close();
        return;
      }
      if (stall.current) clearTimeout(stall.current);
      stall.current = setTimeout(close, STALL);
    };
    tracking.current = track;
    document.addEventListener('pointermove', track);
  };
  /** A click (or Enter/Space) on the row: opens; closes only what an earlier click opened. */
  const click = (): boolean => {
    if (opening.current) clearTimeout(opening.current);
    opening.current = null;
    stopTracking();
    if (open && byClick.current) {
      byClick.current = false;
      setOpen(false);
      return false;
    }
    byClick.current = true;
    setOpen(true);
    return true;
  };

  useEffect(() => {
    if (!open) {
      byClick.current = false;
      return;
    }
    // A press outside the row and its submenu closes it (a finger never leaves the row by hovering)
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return;
      close();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !panel.current || !anchor.current) return;
    const el = panel.current;
    const host = anchor.current.getBoundingClientRect();
    const bounds = windowBounds(anchor.current);
    const css = getComputedStyle(el);
    const gap = cssLength(el, '--ui-sub-gap');
    // Its first item on its row's line (macOS): padding and stroke above the row's top (--ui-sub-align).
    const align = -((parseFloat(css.paddingTop) || 0) + (parseFloat(css.borderTopWidth) || 0));
    const width = el.offsetWidth;
    const right = host.right + gap + width <= bounds.right - MARGIN;
    setSide(right ? 'right' : 'left');
    // Fixed to the window, not inside its parent: a parent menu that scrolls (a short window) would
    // otherwise clip it. Slides up only as far as the window's bottom needs; taller than the
    // window: limited to it and scrolls (like the menu itself, placement.ts).
    const height = naturalHeight(el);
    const room = bounds.bottom - bounds.top - 2 * MARGIN;
    const fitted = Math.min(height, room);
    const top = Math.max(bounds.top + MARGIN, Math.min(host.top + align, bounds.bottom - MARGIN - fitted));
    const left = Math.max(bounds.left + MARGIN, right ? host.right + gap : host.left - gap - width);
    const next: SubPlacement = fitted < height ? { left, top, maxHeight: fitted, overflowY: 'auto' } : { left, top };
    setPlace((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next));
  }, [open]);
  useEffect(
    () => () => {
      stopTracking();
      if (opening.current) clearTimeout(opening.current);
    },
    [],
  );

  return { open, setOpen, side, place, panel, anchor, enter, leave, click };
}
