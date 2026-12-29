import { t as tr } from '../i18n.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { checkLabel, checkOnClose } from './contracts.js';
import { IconButton } from './button.jsx';
import { cx, UiIcon } from './icon.jsx';
import { isTopLayer, pushLayer } from './open-layers.js';
import { placePopover, rectOf } from './placement.js';

/** Chrome a popover must not cover: the editor's islands and anything marked `data-ui-avoid`. */
export const DEFAULT_AVOID = '.oo-pdf-island, [data-ui-avoid], header.fw-appbar';

function anchorElement(anchor) {
  if (!anchor) return null;
  if (typeof Element !== 'undefined' && anchor instanceof Element) return anchor;
  if (anchor.current && typeof Element !== 'undefined' && anchor.current instanceof Element) return anchor.current;
  return null;
}

function anchorRect(anchor) {
  const element = anchorElement(anchor);
  if (element) return element.isConnected ? rectOf(element.getBoundingClientRect()) : null;
  const value = typeof anchor === 'function' ? anchor() : anchor;
  if (!value) return null;
  if (Number.isFinite(value.x) && Number.isFinite(value.y)) return { left: value.x, top: value.y, right: value.x, bottom: value.y };
  if (Number.isFinite(value.left) && Number.isFinite(value.top)) return rectOf(value);
  return null;
}

function obstacleRects(selector, popover, anchor) {
  if (!selector || typeof document === 'undefined') return [];
  const rects = [];
  for (const node of document.querySelectorAll(selector)) {
    if (node === popover || popover?.contains(node) || node.contains(popover)) continue;
    // The chrome that holds the anchor is where the popover comes from, not something to avoid.
    if (anchor && node.contains(anchor)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden') rects.push(rectOf(rect));
  }
  return rects;
}

/** Where portaled layers go: the editor shell (it carries the theme tokens and the fullscreen stacking), else body. */
export function layerRoot(near) {
  if (typeof document === 'undefined') return null;
  return near?.closest?.('.oo-pdf-shell') || document.querySelector('.oo-pdf-shell') || document.body;
}

const SHEET_QUERY = '(max-width: 600px)';

/** True while the window is phone-narrow and the popover asked to become a bottom sheet there. */
function useSheetMode(sheet) {
  const [narrow, setNarrow] = useState(() => Boolean(sheet && typeof window !== 'undefined' && window.matchMedia?.(SHEET_QUERY).matches));
  useEffect(() => {
    if (!sheet || typeof window === 'undefined' || !window.matchMedia) { setNarrow(false); return undefined; }
    const query = window.matchMedia(SHEET_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, [sheet]);
  return narrow;
}

function viewportSize() {
  const root = document.documentElement;
  return { width: Math.min(window.innerWidth, root.clientWidth || Infinity), height: Math.min(window.innerHeight, root.clientHeight || Infinity) };
}

/**
 * A popover hung on an element (a ref or node) or on a point (`{ x, y }` in viewport pixels, or a function returning
 * a point or rect, e.g. a spot on the page that moves with zoom). Contract (PDF-F12): it stays inside the window and
 * out of the islands, whatever the anchor does — it follows the anchor every frame while open. Escape and a press
 * outside call `onClose`. `sheet` turns it into a flat sheet at the bottom edge of the window on a phone-narrow window
 * (up to 600 px), where a popover hung on a small anchor has no room.
 */
/**
 * A popover's height when nothing limits it. A panel scrolls inside its body, not as a whole: without the body's hidden
 * part a limited panel measured as fitting, lost its limit, overflowed and was limited again, on every frame.
 */
export function naturalHeight(node) {
  const hidden = part => (part ? Math.max(0, part.scrollHeight - part.clientHeight) : 0);
  return node.offsetHeight + hidden(node) + hidden(node.querySelector?.(':scope > .oo-ui-popover-body'));
}

export function AnchoredPopover({ anchor, onClose, open = true, side = 'bottom', align, label, role = 'dialog',
  avoid = DEFAULT_AVOID, closeOnOutside = true, container, sheet = false, className, style: extraStyle, children, onKeyDown, ...rest }) {
  checkOnClose('AnchoredPopover', onClose);
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [position, setPosition] = useState(null);
  const element = anchorElement(anchor);
  const resolvedAlign = align || (element ? 'start' : 'center');
  const sheetMode = useSheetMode(sheet);

  useLayoutEffect(() => {
    if (!open) return undefined;
    let frame = 0;
    let last = '';
    const update = () => {
      const node = ref.current;
      const rect = anchorRect(anchor);
      if (sheetMode) {
        // The sheet rests on the bottom edge, or on the chrome that sits there (the islands, the bar the anchor is in).
        const view = viewportSize();
        const chrome = obstacleRects(avoid, node, null);
        const bar = element?.closest?.('.oo-ui-bar');
        if (bar) chrome.push(rectOf(bar.getBoundingClientRect()));
        const bottom = Math.round(Math.max(0, ...chrome.filter(box => box.top > view.height / 2).map(box => view.height - box.top)));
        // ... and stays under the islands at the top; as tall as its content, scrolling inside when that is more.
        const top = Math.round(Math.max(0, ...chrome.filter(box => box.bottom < view.height / 2).map(box => box.bottom)));
        const maxHeight = Math.max(120, view.height - bottom - top - 8);
        const key = `sheet:${bottom}:${maxHeight}`;
        if (last !== key) { last = key; setPosition({ sheet: true, side: 'top', bottom, maxHeight }); }
      } else if (node && rect) {
        const next = placePopover({ anchor: rect, size: { width: node.offsetWidth, height: naturalHeight(node) }, // natural height, also while a limit scrolls it
          viewport: viewportSize(), obstacles: obstacleRects(avoid, node, element), side, align: resolvedAlign });
        const key = `${Math.round(next.left)}:${Math.round(next.top)}:${next.side}:${next.maxWidth}:${next.maxHeight}`;
        if (key !== last) { last = key; setPosition(next); }
      }
      frame = window.requestAnimationFrame(update);
    };
    update();
    return () => window.cancelAnimationFrame(frame);
  }, [open, anchor, element, side, resolvedAlign, avoid, sheetMode]);

  useEffect(() => {
    if (!open) return undefined;
    const entry = { close: reason => closeRef.current?.(reason) };
    const removeLayer = pushLayer(entry);
    // A press outside closes the popover once it is released, not when it starts: closing replaces DOM under the
    // pointer, and a button pressed in the same moment (the bar's Close) would lose its click.
    let outside = false;
    const press = event => {
      const target = event.target;
      outside = false;
      if (!closeOnOutside || ref.current?.contains(target) || element?.contains?.(target)) return;
      // A press inside a popover opened from this one (a menu in a panel) is not outside.
      if (target?.closest?.('.oo-ui-popover') && !isTopLayer(entry)) return;
      outside = true;
    };
    const release = () => {
      if (!outside) return;
      outside = false;
      window.setTimeout(() => closeRef.current?.('outside'), 0);
    };
    const cancel = () => { outside = false; };
    const key = event => {
      if (event.key !== 'Escape' || !isTopLayer(entry)) return;
      // The first Escape in a field with a pending edit only restores the field.
      if (event.target?.closest?.('[data-ui-draft]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current?.('escape');
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('keydown', key, true);
      removeLayer();
    };
  }, [open, element, closeOnOutside]);

  if (!open || typeof document === 'undefined') return null;
  const target = container || layerRoot(element);
  if (!target) return null;
  return createPortal(<div ref={ref} {...rest} role={role} aria-label={label}
    className={cx('oo-ui-popover', position?.sheet && 'is-sheet', className)} data-side={position?.side}
    style={position?.sheet ? { ...extraStyle, bottom: position.bottom, maxHeight: position.maxHeight } : { ...extraStyle, left: position?.left ?? 0, top: position?.top ?? 0,
      maxWidth: position?.maxWidth, maxHeight: position?.maxHeight, visibility: position ? undefined : 'hidden' }}
    onKeyDown={onKeyDown}>
    {children}
  </div>, target);
}

/**
 * The content of a popover with a head (title and a Close button), a body and a foot with the actions, for flows in
 * steps ("Calibrate · step 1 of 2"). `AnchoredPopover` places it; `PopoverPanel` is that popover with the panel
 * content in one. `footer` is the row of action buttons, right-aligned; `onClose` is the head's Close (and Escape).
 */
export function PopoverPanelContent({ title, onClose, closeLabel = tr("Close"), footer, children }) {
  const body = useRef(null);
  const [overflow, setOverflow] = useState({ start: false, end: false });
  useEffect(() => {
    // A body taller than its room scrolls; the side with more content fades out (as in a bar) instead of cutting a row.
    const node = body.current;
    if (!node) return undefined;
    const update = () => {
      const start = node.scrollTop > 1;
      const end = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      setOverflow(prev => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    for (const child of node.children) observer?.observe(child);
    return () => { node.removeEventListener('scroll', update); observer?.disconnect(); };
  }, [children]);
  return <>
    <div className="oo-ui-popover-head">
      <h3 className="oo-ui-popover-title">{title}</h3>
      {onClose && <IconButton icon="x" label={closeLabel} shortcut="Esc" size="sm" onClick={() => onClose('button')} />}
    </div>
    <div ref={body} className="oo-ui-popover-body" data-overflow-start={overflow.start ? 'true' : undefined}
      data-overflow-end={overflow.end ? 'true' : undefined}>{children}</div>
    {footer && <div className="oo-ui-popover-foot">{footer}</div>}
  </>;
}

export function PopoverPanel({ title, footer, closeLabel, onClose, width = 320, className, children, ...rest }) {
  return <AnchoredPopover sheet {...rest} label={rest.label || (typeof title === 'string' ? title : undefined)} onClose={onClose}
    className={cx('is-panel', className)} style={{ '--oo-ui-popover-w': `${width}px` }}>
    <PopoverPanelContent title={title} footer={footer} closeLabel={closeLabel} onClose={onClose}>{children}</PopoverPanelContent>
  </AnchoredPopover>;
}

/** The look of a popover panel without its placement, for the gallery. */
export function PopoverPanelSurface({ title, footer, closeLabel, onClose, width = 320, sheet = false, className, children, ...rest }) {
  return <div {...rest} role="dialog" aria-label={typeof title === 'string' ? title : undefined}
    className={cx('oo-ui-popover', 'is-static', 'is-panel', sheet && 'is-sheet-sample', className)}
    style={{ '--oo-ui-popover-w': `${width}px`, ...rest.style }}>
    <PopoverPanelContent title={title} footer={footer} closeLabel={closeLabel} onClose={onClose}>{children}</PopoverPanelContent>
  </div>;
}

/** The look of a popover without its placement: for the gallery and for panels that host the same content. */
export function PopoverSurface({ className, children, ...rest }) {
  return <div {...rest} className={cx('oo-ui-popover', 'is-static', className)}>{children}</div>;
}

/**
 * A menu of actions at an anchor (SplitButton, "more" buttons). Items: `{ id, label, onSelect, disabled, checked,
 * icon, danger, title }` or 'separator'; `checked` (true/false) makes it a check item; `title` says why a disabled item
 * is off (it stays in the menu). Arrow keys move, Enter or Space choose, Escape closes.
 */
export function Menu({ anchor, items = [], label, onClose, side = 'bottom', align = 'start' }) {
  checkLabel('Menu', label);
  const list = useRef(null);
  const focusItem = index => {
    const buttons = [...(list.current?.querySelectorAll('[role^="menuitem"]:not(:disabled)') || [])];
    if (!buttons.length) return;
    buttons[(index + buttons.length) % buttons.length].focus();
  };
  useEffect(() => { focusItem(0); }, []);
  const close = reason => {
    onClose?.(reason);
    if (reason === 'escape') anchorElement(anchor)?.focus?.();
  };
  return <AnchoredPopover anchor={anchor} onClose={close} role="menu" label={label} side={side} align={align}
    className="is-menu"
    onKeyDown={event => {
      const buttons = [...(list.current?.querySelectorAll('[role^="menuitem"]:not(:disabled)') || [])];
      const index = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') { event.preventDefault(); focusItem(index + 1); }
      if (event.key === 'ArrowUp') { event.preventDefault(); focusItem(index - 1); }
      if (event.key === 'Home') { event.preventDefault(); focusItem(0); }
      if (event.key === 'End') { event.preventDefault(); focusItem(buttons.length - 1); }
      if (event.key === 'Tab') close('tab');
    }}>
    <MenuList ref={list} items={items} onChoose={() => close('select')} />
  </AnchoredPopover>;
}

/** The rows of a menu; `Menu` puts them in a popover, the gallery shows them in a `PopoverSurface`. */
export const MenuList = React.forwardRef(function MenuList({ items = [], onChoose }, ref) {
  return <div ref={ref} className="oo-ui-menu">
    {items.map((item, index) => item === 'separator' || item?.separator
      ? <span key={`separator-${index}`} className="oo-ui-menu-separator" role="separator" />
      : <button key={item.id || item.label} type="button"
        role={typeof item.checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={typeof item.checked === 'boolean' ? String(item.checked) : undefined}
        className={cx('oo-ui-menu-item', item.danger && 'is-danger')} disabled={item.disabled} title={item.title}
        data-ui-force={item.force} data-command-id={item.commandId}
        onClick={() => { onChoose?.(item); item.onSelect?.(); }}>
        {/* One leading slot for every row (check mark or icon), so all labels start on one line. */}
        <span className={cx('oo-ui-menu-lead', item.checked && 'is-check')} aria-hidden="true">
          {typeof item.checked === 'boolean' ? (item.checked ? <UiIcon name="check" /> : null) : <UiIcon name={item.icon} />}
        </span>
        <span className="oo-ui-menu-label">{item.label}</span>
      </button>)}
  </div>;
});
