import { t as tr } from '../i18n.js';
import React, { useEffect, useRef, useState } from 'react';
import { IconButton } from './button.jsx';
import { reportContract } from './contracts.js';
import { cx, UiIcon } from './icon.jsx';
import { AnchoredPopover } from './popover.jsx';

/**
 * Objects stacked at one point (PDF-A17): a chip "Garage 3 / 5" with ↑ (object above) and ↓ (object below); the name
 * opens the list of every object at the point, topmost first. Pointing at a row (or focusing it) calls `onPreview(i)`
 * so the editor can outline that object on the page; `onPreview(null)` when the list is left.
 *
 * Items: `{ key, label, type, icon, note, position, preview, swatch }`: `label` is the object's name (from its geometry:
 * "Line", "Rectangle", "“GA”"), `type` the details under it that never repeat the name (size, stroke width, font);
 * `note` ("page image", "first hit"); `position` where the object is painted ("top", "bottom"); `preview`
 * (`{ d, w, h, stroke, fill }`, an SVG path in a w × h box) a small outline instead of the type icon; `swatch` its
 * colour. `index` is the selected one.
 * `compact` shows only "n / m" (the phone's selection card); its list opens upwards, hung on the nearest
 * `[data-stack-anchor]` (the card) so it covers none of it. `shortcuts` names Alt+click in the tooltips — only where
 * there is a keyboard and a mouse; touch texts never say "click".
 *
 * Contract: the arrows never wrap around (↑ is disabled on the top object, ↓ on the bottom one), the chip shows only
 * for two or more objects, and picking an object closes the list.
 */
export function StackSwitcher({ items = [], index = 0, onPick, onPreview, compact = false, shortcuts = true,
  label = tr("Objects at this point"), listLabel = tr("At this point"), className, ...rest }) {
  const group = useRef(null);
  const [open, setOpen] = useState(false);
  if (items.length < 2) return null;
  if (typeof onPick !== 'function') reportContract('StackSwitcher', 'needs onPick');
  const current = Math.max(0, Math.min(items.length - 1, Number(index) || 0));
  const item = items[current];
  const pick = next => {
    if (next < 0 || next >= items.length) return;
    setOpen(false);
    onPreview?.(null);
    if (next !== current) onPick?.(next, items[next]);
  };
  const close = () => { setOpen(false); onPreview?.(null); };
  const count = `${current + 1} / ${items.length}`;
  return <div ref={group} {...rest} role="group" aria-label={label}
    className={cx('oo-ui-stack', compact && 'is-compact', open && 'is-open', className)}>
    <IconButton icon="arrow-up" label={tr("Object above")} shortcut={shortcuts ? tr("Alt+Shift+click") : undefined}
      disabled={current === 0} onClick={() => pick(current - 1)} />
    <button type="button" className="oo-ui-stack-name" aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'}
      aria-label={tr("{v1}, {v2} of {v3}. Show all objects here", { v1: item?.label || tr("Object"), v2: current + 1, v3: items.length })}
      title={tr("All objects at this point")} onClick={() => { setOpen(value => !value); if (open) onPreview?.(null); }}>
      {!compact && <ObjectPreview entry={item} size={16} />}
      {!compact && <span className="oo-ui-stack-label">{item?.label || tr("Object")}</span>}
      <span className="oo-ui-stack-count">{count}</span>
      <UiIcon name="chevron-down" className="oo-ui-stack-chevron" />
    </button>
    <IconButton icon="arrow-down" label={tr("Object below")} shortcut={shortcuts ? tr("Alt+click") : undefined}
      disabled={current === items.length - 1} onClick={() => pick(current + 1)} />
    {open && <AnchoredPopover anchor={group.current?.closest('[data-stack-anchor]') || group} onClose={close} role="menu"
      label={listLabel} side={compact ? 'top' : 'bottom'} align="start"
      className="is-menu oo-ui-stack-list"
      onKeyDown={event => {
        const rows = [...event.currentTarget.querySelectorAll('[role="menuitemradio"]')];
        const at = rows.indexOf(document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next = rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
          next?.focus();
        }
      }}>
      <StackList items={items} index={current} title={`${listLabel} (${items.length})`} hint={shortcuts ? tr("Alt+click") : ''}
        onPick={pick} onPreview={onPreview} autoFocus />
    </AnchoredPopover>}
  </div>;
}

/** The rows of the stack list; the gallery shows them in a PopoverSurface. */
export function StackList({ items = [], index = 0, title, hint = '', onPick, onPreview, autoFocus = false }) {
  const rows = useRef(null);
  useEffect(() => {
    if (autoFocus) rows.current?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={rows} className="oo-ui-stack-rows" onPointerLeave={() => onPreview?.(null)}>
    <div className="oo-ui-stack-head" aria-hidden="true">
      <span>{title}</span>
      {hint && <kbd className="oo-ui-kbd">{hint}</kbd>}
    </div>
    {items.map((entry, row) => <button key={entry.key || row} type="button" role="menuitemradio"
      aria-checked={row === index ? 'true' : 'false'} className={cx('oo-ui-menu-item', 'oo-ui-stack-row', row === index && 'is-current')}
      data-stack-key={entry.key}
      onPointerEnter={() => onPreview?.(row)} onFocus={() => onPreview?.(row)}
      onClick={() => onPick?.(row)}>
      <span className={cx('oo-ui-menu-lead', row === index && 'is-check')} aria-hidden="true">
        {row === index ? <UiIcon name="check" /> : null}
      </span>
      <ObjectPreview entry={entry} size={24} />
      <span className="oo-ui-stack-row-text">
        <span className="oo-ui-stack-row-name">{entry.label || tr("Object")}</span>
        {(entry.type || entry.note) && <span className="oo-ui-stack-row-type">{[entry.type, entry.note].filter(Boolean).join(' · ')}</span>}
      </span>
      {entry.swatch && <span className="oo-ui-stack-swatch" style={{ '--_swatch': entry.swatch }} aria-hidden="true" />}
      <span className="oo-ui-stack-row-end" aria-hidden="true">{entry.position ?? (row === 0 ? tr("top") : row === items.length - 1 ? tr("bottom") : '')}</span>
    </button>)}
  </div>;
}

/** A small outline of the object (its own path, in its colours), or its kind's icon when there is no geometry. */
export function ObjectPreview({ entry, size = 24 }) {
  const preview = entry?.preview;
  if (!preview?.d) return <span className="oo-ui-stack-preview is-icon" style={{ width: size, height: size }} aria-hidden="true">
    <UiIcon name={entry?.icon || 'shapes'} />
  </span>;
  const pad = Math.max(preview.w, preview.h) * 0.06;
  return <svg className="oo-ui-stack-preview" width={size} height={size} aria-hidden="true" preserveAspectRatio="xMidYMid meet"
    viewBox={`${-pad} ${-pad} ${preview.w + 2 * pad} ${preview.h + 2 * pad}`}>
    <path d={preview.d} fill={preview.fill || 'none'} fillOpacity={preview.fill ? 0.45 : undefined}
      stroke={preview.stroke || (preview.fill ? 'none' : 'currentColor')} strokeWidth="1.5" vectorEffect="non-scaling-stroke"
      strokeLinejoin="round" strokeLinecap="round" />
  </svg>;
}
