import { t as tr } from '../i18n.js';
import React, { forwardRef, useRef, useState } from 'react';
import { checkLabel, checkToggleProps, nextToggleState } from './contracts.js';
import { cx, UiIcon, UiSpinner } from './icon.jsx';
import { Menu } from './popover.jsx';

const VARIANTS = new Set(['primary', 'secondary', 'quiet', 'danger']);
const SIZES = new Set(['sm', 'md', 'lg']);
const variantClass = variant => `is-${VARIANTS.has(variant) ? variant : 'secondary'}`;
const sizeClass = size => `is-${SIZES.has(size) ? size : 'md'}`;

/**
 * A text button. Variants: primary (the one action that finishes a step), secondary (default, framed), quiet (no
 * frame until hovered, for bars and lists), danger (deletes or discards). Sizes: sm 28 px, md 32 px, lg 40 px on
 * desktop; every size is 44 px on touch screens. `busy` shows a spinner and blocks clicks. `open` (true/false) is for
 * a button that opens a popover: while it is open the button keeps a calm fill (not the accent of a pressed tool) and
 * says `aria-expanded`.
 */
export const Button = forwardRef(function Button({ variant = 'secondary', size = 'md', icon, iconEnd, busy = false, disabled = false,
  type = 'button', block = false, open, className, children, ...rest }, ref) {
  return <button ref={ref} type={type} {...rest}
    className={cx('oo-ui-button', variantClass(variant), sizeClass(size), block && 'is-block', busy && 'is-busy', open && 'is-open', className)}
    disabled={disabled || busy} aria-busy={busy || undefined}
    aria-expanded={open == null ? rest['aria-expanded'] : String(Boolean(open))}
    aria-haspopup={open == null ? rest['aria-haspopup'] : (rest['aria-haspopup'] ?? 'dialog')}>
    {busy ? <UiSpinner /> : <UiIcon name={icon} />}
    {children != null && children !== false && <span className="oo-ui-button-label">{children}</span>}
    <UiIcon name={iconEnd} />
  </button>;
});

/** An icon-only button. `label` is required: it is the tooltip and the accessible name. */
export function IconButton({ label, icon, shortcut, variant = 'quiet', size = 'md', busy = false, disabled = false,
  className, title, ...rest }) {
  checkLabel('IconButton', label);
  return <button type="button" {...rest} aria-label={label} title={title ?? (shortcut ? `${label} (${shortcut})` : label)}
    className={cx('oo-ui-button', 'is-icon', variantClass(variant), sizeClass(size), busy && 'is-busy', className)}
    disabled={disabled || busy} aria-busy={busy || undefined}>
    {busy ? <UiSpinner /> : <UiIcon name={icon} />}
  </button>;
}

/**
 * A button that switches a mode on and off. The second click switches it off again; that is the contract (PDF-F8).
 * Only a mode that another control ends may opt out with `sticky="<why>"`: then a click on the pressed button keeps
 * it pressed. With no children it is icon-only and `label` names it. `setting` makes it a checkbox for assistive technology
 * (a lock for "keep proportions") instead of a pressed mode button.
 */
export function ToggleButton({ pressed = false, onPressedChange, sticky, label, icon, shortcut, size = 'md',
  variant = 'quiet', disabled = false, className, children, onClick, title, setting = false, ...rest }) {
  checkToggleProps({ sticky, onPressedChange });
  const iconOnly = children == null || children === false;
  if (iconOnly) checkLabel('ToggleButton', label);
  return <button type="button" {...rest} role={setting ? 'checkbox' : rest.role}
    aria-pressed={setting ? undefined : (pressed ? 'true' : 'false')} aria-checked={setting ? (pressed ? 'true' : 'false') : undefined}
    aria-label={iconOnly ? label : rest['aria-label']} title={title ?? (iconOnly ? (shortcut ? `${label} (${shortcut})` : label) : undefined)}
    data-sticky={sticky ? 'true' : undefined}
    className={cx('oo-ui-button', 'is-toggle', iconOnly && 'is-icon', variantClass(variant), sizeClass(size),
      pressed && 'is-pressed', className)}
    disabled={disabled}
    onClick={event => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      const next = nextToggleState(pressed, sticky);
      if (next !== pressed) onPressedChange?.(next);
    }}>
    <UiIcon name={icon} />
    {!iconOnly && <span className="oo-ui-button-label">{children}</span>}
  </button>;
}

/**
 * A main action with a menu of variants: the left part runs `onClick`, the arrow opens `items`
 * (`{ id, label, onSelect, disabled, checked, icon }`). `pressed` marks a mode button (a tool) as on.
 */
export function SplitButton({ label, icon, onClick, items = [], menuLabel, pressed, variant = 'secondary', size = 'md',
  disabled = false, className, children, ...rest }) {
  const toggle = useRef(null);
  const [open, setOpen] = useState(false);
  checkLabel('SplitButton', label);
  const iconOnly = children == null || children === false;
  const name = menuLabel || tr("{label} options", { label });
  return <span {...rest} className={cx('oo-ui-split', variantClass(variant), sizeClass(size), pressed && 'is-pressed',
    disabled && 'is-disabled', className)}>
    <button type="button" className={cx('oo-ui-button', 'oo-ui-split-main', iconOnly && 'is-icon', variantClass(variant),
      sizeClass(size), pressed && 'is-pressed')} disabled={disabled}
      aria-pressed={pressed == null ? undefined : (pressed ? 'true' : 'false')}
      aria-label={iconOnly ? label : undefined} title={iconOnly ? label : undefined} onClick={onClick}>
      <UiIcon name={icon} />
      {!iconOnly && <span className="oo-ui-button-label">{children}</span>}
    </button>
    <button ref={toggle} type="button" className={cx('oo-ui-button', 'oo-ui-split-toggle', variantClass(variant),
      sizeClass(size), pressed && 'is-pressed')} disabled={disabled} aria-label={name} title={name}
      aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'} onClick={() => setOpen(value => !value)}>
      <UiIcon name="chevron-down" />
    </button>
    {open && <Menu label={name} anchor={toggle} items={items} onClose={() => setOpen(false)} />}
  </span>;
}
