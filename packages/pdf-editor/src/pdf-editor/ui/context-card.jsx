import { t as tr } from '../i18n.js';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton } from './button.jsx';
import { checkLabel } from './contracts.js';
import { cx, UiIcon } from './icon.jsx';
import { useOverflowEdges } from './overflow-edges.js';
import { layerRoot } from './popover.jsx';

const DETENTS = ['peek', 'half', 'full'];
// A phone held sideways (about 300 px high or less): the card at rest is one row, name beside its tools.
const ONE_ROW_QUERY = '(max-height: 520px) and (orientation: landscape) and (pointer: coarse)';

function useOneRow(forced) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(ONE_ROW_QUERY).matches));
  useLayoutEffect(() => {
    if (forced != null || typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia(ONE_ROW_QUERY);
    const update = () => setMatches(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, [forced]);
  return forced ?? matches;
}
const GAP = 8;
const DRAG_STEP = 48;

function visualBottom() {
  const view = window.visualViewport;
  return view ? view.offsetTop + view.height : window.innerHeight;
}

/**
 * Top edge of the lowest bar the card must stay above (the phone's bottom island), else the window's bottom. While
 * typing the card is the bar on the keyboard: the other bars step aside, and with a keyboard that resizes the layout
 * (`interactive-widget=resizes-content`) the window's bottom is the keyboard's top.
 */
function floorFor(avoid, typing = false) {
  const bottom = visualBottom();
  const keyboard = typing || window.innerHeight - bottom > 120;
  let floor = bottom;
  if (!keyboard && avoid) {
    for (const node of document.querySelectorAll(avoid)) {
      const rect = node.getBoundingClientRect();
      if (rect.height > 0 && rect.top > window.innerHeight / 2) floor = Math.min(floor, rect.top);
    }
  }
  return { floor, keyboard };
}

/**
 * The phone's one surface for a selection (PDF-F14): a card above the bottom island with the object's name, the stack
 * switcher and its quick tools in one row. Pulled up (grab handle, drag or the chevron) it becomes a sheet at half or
 * full height with `children` below the same head; on the on-screen keyboard it docks right above the keyboard.
 *
 * `row` (or `rowRef`, a host that something else renders into) is the tool row. `drill` (`{ title, onBack, id }`)
 * replaces the row's head in place for a sub-setting such as opacity: the row stays one row, nothing stacks over it.
 * `detent` is 'peek' | 'half' | 'full'; `onDetentChange` gets the next one (a host may open its own sheet instead).
 * `inline` renders in place (gallery).
 *
 * `oneRow` (default: a phone held sideways) lays the card at rest out as one row, the name beside the tools: sideways
 * a two-row card covered almost the whole page (5.7 % of a small phone's screen left, Android walk 2026-12-21).
 *
 * `onClose` (one row only) ends the selection: sideways the card takes the dock's place, its ✕ brings the dock back.
 *
 * `onDone` makes it the typing bar (mobile concept group C): while the user writes, the card is one row right above
 * the keyboard; `lead` (Save) stays at the start and Done at the end, only the tools between them scroll sideways, with
 * an arrow on each side that hides more; name, stack and grab are hidden. A press on the bar beside its controls leaves
 * the focus and the marked text in the field.
 *
 * Contract: one card, never two layers: the card keeps clear of the bars matched by `avoid` and of the keyboard, and
 * its head (name, stack) stays at the top when it grows. While typing, Done is always in reach.
 */
export function ContextCard({ label = tr("Selection"), title, icon, stack = null, detent = 'peek', onDetentChange, row,
  rowRef, drill = null, avoid = '.oo-pdf-toolbar, .oo-pdf-mobile-actionbar', inline = false, onDone = null, oneRow = null,
  onClose = null, lead = null, className, children, ...rest }) {
  checkLabel('ContextCard', label);
  const ref = useRef(null);
  const drag = useRef(null);
  const dragged = useRef(false);
  const [place, setPlace] = useState({ bottom: 0, keyboard: false });
  const typingNow = typeof onDone === 'function';
  const current = DETENTS.includes(detent) ? detent : 'peek';
  const step = direction => {
    const next = DETENTS[Math.max(0, Math.min(DETENTS.length - 1, DETENTS.indexOf(current) + direction))];
    if (next !== current) onDetentChange?.(next);
  };
  useLayoutEffect(() => {
    if (inline) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      const { floor, keyboard } = floorFor(avoid, typingNow);
      // Typing with little height (ui.css): the strip sits flush on the keyboard.
      const gap = typingNow && window.innerHeight <= 360 ? 0 : (current === 'peek' || keyboard ? GAP : 0);
      const bottom = Math.max(0, Math.round(window.innerHeight - floor + gap));
      setPlace(previous => (previous.bottom === bottom && previous.keyboard === keyboard ? previous : { bottom, keyboard }));
    };
    // The bar below may come back, and the page may take the room of the closed keyboard, a while after the window has said so
    // (a slow phone): the card stood in the middle of the page or under the bar. Looked at again until all of it is still.
    let again = [];
    const measure = () => { if (!frame) frame = requestAnimationFrame(update); };
    const schedule = () => {
      measure();
      for (const timer of again) window.clearTimeout(timer);
      again = [150, 400, 900].map(ms => window.setTimeout(measure, ms));
    };
    update();
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    for (const bar of avoid ? document.querySelectorAll(avoid) : []) {
      observer.observe(bar);
      if (bar.offsetParent) observer.observe(bar.offsetParent);
    }
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      for (const timer of again) window.clearTimeout(timer);
      observer.disconnect();
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [inline, avoid, current, typingNow]);

  const grab = {
    onPointerDown: event => {
      drag.current = { y: event.clientY, id: event.pointerId, moved: false };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
    },
    onPointerMove: event => {
      const press = drag.current;
      if (!press || press.id !== event.pointerId) return;
      if (Math.abs(event.clientY - press.y) > 8) press.moved = true;
    },
    onPointerUp: event => {
      const press = drag.current;
      drag.current = null;
      if (!press || !press.moved) return;
      dragged.current = true;
      const dy = event.clientY - press.y;
      if (Math.abs(dy) >= DRAG_STEP) step(dy < 0 ? 1 : -1);
      event.preventDefault();
    },
    onPointerCancel: () => { drag.current = null; },
  };
  const typing = typeof onDone === 'function';
  const tools = useRef(null);
  const hidden = useOverflowEdges(tools, null, { active: typing, deep: true });
  const setTools = useCallback(node => {
    tools.current = node;
    if (typeof rowRef === 'function') rowRef(node);
    else if (rowRef) rowRef.current = node;
  }, [rowRef]);
  // The arrow lies over a control that is cut off: a tap on it brings the hidden ones, never presses that control.
  const more = side => typing && hidden[side] && <span className={`oo-ui-card-more is-${side}`} aria-hidden="true"
    onClick={event => {
      event.stopPropagation();
      const node = tools.current;
      node?.scrollBy({ left: (side === 'end' ? 1 : -1) * node.clientWidth * 0.7,
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }}><UiIcon name={side === 'end' ? 'chevron-right' : 'chevron-left'} /></span>;
  const expanded = !typing && current !== 'peek';
  const sideways = useOneRow(oneRow) && !typing && !expanded;
  const card = <section ref={ref} {...rest} aria-label={label}
    className={cx('oo-ui-card', typing ? 'is-peek' : `is-${current}`, place.keyboard && 'is-on-keyboard', inline && 'is-inline',
      drill && 'is-drilled', typing && 'is-typing', sideways && 'is-one-row', className)}
    data-drill={drill?.id || undefined} data-stack-anchor=""
    style={inline ? undefined : { bottom: place.bottom }}>
    {!typing && <button type="button" className="oo-ui-card-grab" aria-label={expanded ? tr("Show less") : tr("Show properties")}
      onClick={() => {
        if (dragged.current) { dragged.current = false; return; }
        step(current === 'full' ? -2 : 1);
      }}
      {...grab}><span aria-hidden="true" /></button>}
    {!typing && <div className="oo-ui-card-head">
      <span className="oo-ui-card-title"><UiIcon name={icon || 'shapes'} /><span>{title || tr("Object")}</span></span>
      {stack}
      <IconButton icon={expanded ? 'chevron-down' : 'chevron-up'} label={expanded ? tr("Show less") : tr("Show properties")}
        onClick={() => onDetentChange?.(expanded ? 'peek' : 'half')} />
      {sideways && onClose && <IconButton icon="x" label={tr("Deselect")} onClick={onClose} />}
    </div>}
    <div className="oo-ui-card-row" onMouseDown={typing ? event => {
      if (!event.target.closest('button, input, select, textarea, label, [role="dialog"], [role="listbox"]')) event.preventDefault();
    } : undefined}>
      {drill && <span className="oo-ui-card-drill">
        <IconButton icon="chevron-left" label={tr("Back")} onClick={drill.onBack} />
        <span className="oo-ui-card-drill-title">{drill.title}</span>
      </span>}
      {typing && lead && <span className="oo-ui-card-lead">{lead}</span>}
      <div className="oo-ui-card-tools" ref={setTools}>{more('start')}{row}{more('end')}</div>
      {typing && <Button variant="primary" icon="check" className="oo-ui-card-done"
        onPointerDown={event => event.preventDefault()} onClick={onDone}>{tr("Done")}</Button>}
    </div>
    {expanded && children != null && <div className="oo-ui-card-body">{children}</div>}
  </section>;
  if (inline || typeof document === 'undefined') return card;
  const target = layerRoot(null);
  return target ? createPortal(card, target) : null;
}
