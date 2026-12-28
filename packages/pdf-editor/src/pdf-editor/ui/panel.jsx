import React, { useId, useState } from 'react';
import { cx, UiIcon } from './icon.jsx';

/**
 * A section of a side panel (Position, Appearance, Text …): a title row, optional actions at its end, and its content
 * in a fixed rhythm (12 px between rows). `collapsible` makes the title a button that folds the content away
 * (`defaultOpen`, or `open` + `onOpenChange` to control it). Sections are separated by a hairline. `flush` drops the
 * side padding for a section inside a popover or dialog body, which has its own. `summary` is a short value line that
 * stands in for the content while the section is folded ("Arial · 16 pt", "100 %").
 */
export function PanelSection({ title, summary, actions, collapsible = false, defaultOpen = true, open, onOpenChange, flush = false, className, children, ...rest }) {
  const id = useId();
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const shown = !collapsible || (open ?? innerOpen);
  const toggle = () => { const next = !shown; if (open == null) setInnerOpen(next); onOpenChange?.(next); };
  return <section {...rest} className={cx('oo-ui-section', flush && 'is-flush', collapsible && 'is-collapsible', !shown && 'is-collapsed', className)}>
    <header className="oo-ui-section-head">
      {collapsible
        ? <button type="button" className="oo-ui-section-toggle" aria-label={summary && typeof title === 'string' ? title : undefined} aria-expanded={shown ? 'true' : 'false'} aria-controls={`${id}-body`} onClick={toggle}>
          <UiIcon name="chevron-down" className="oo-ui-section-chevron" /><span className="oo-ui-section-title">{title}</span>
          {!shown && summary && <span className="oo-ui-section-summary">{summary}</span>}
        </button>
        : <h3 className="oo-ui-section-title">{title}</h3>}
      {actions && <div className="oo-ui-section-actions">{actions}</div>}
    </header>
    {shown && <div id={`${id}-body`} className="oo-ui-section-body">{children}</div>}
  </section>;
}

/**
 * The head of a panel that shows one object (or a selection): its icon, its name, a second line (type, page, "3 objects")
 * and actions at the end (lock, delete). Long names end in "…" with the full name as the tooltip.
 */
export function ObjectHeader({ icon, title, subtitle, actions, className, ...rest }) {
  return <div {...rest} className={cx('oo-ui-object', className)}>
    {icon && <span className="oo-ui-object-icon" aria-hidden="true"><UiIcon name={icon} /></span>}
    <span className="oo-ui-object-text">
      <span className="oo-ui-object-title" title={typeof title === 'string' ? title : undefined}>{title}</span>
      {subtitle && <span className="oo-ui-object-subtitle" title={typeof subtitle === 'string' ? subtitle : undefined}>{subtitle}</span>}
    </span>
    {actions && <span className="oo-ui-object-actions">{actions}</span>}
  </div>;
}

/**
 * A grey placeholder where content is still loading, in the shape of what will come: a text line, a box (a control)
 * or a circle. It reads as "loading" to assistive technology only through the host's `aria-busy`; the shapes are
 * decorative.
 */
export function Skeleton({ shape = 'line', width, height, className, style, ...rest }) {
  const kind = shape === 'box' || shape === 'circle' ? shape : 'line';
  return <span {...rest} aria-hidden="true" className={cx('oo-ui-skeleton', `is-${kind}`, className)} style={{ width, height, ...style }} />;
}

const NOTE_ICONS = { warning: 'triangle-alert', danger: 'circle-x', success: 'check' };

/**
 * An explanation or a warning inside a panel, popover or dialog; it wraps (a bar's chip does not). Tones: muted
 * (plain small text), info, success, warning, danger. Errors that belong to one field go on the field instead.
 */
export function Note({ tone = 'muted', icon, className, children, ...rest }) {
  const name = icon === undefined ? NOTE_ICONS[tone] : icon;
  return <p role={tone === 'danger' ? 'alert' : undefined} {...rest} className={cx('oo-ui-note', `is-${tone}`, className)}>
    {name && <UiIcon name={name} />}
    <span className="oo-ui-note-text">{children}</span>
  </p>;
}

/** A read-only row in a panel: label (fixed width), value, and an action at the end ("Reset", "Draw again"). */
export function ValueRow({ label, actions, className, children, ...rest }) {
  return <div {...rest} className={cx('oo-ui-value-row', className)}>
    <span className="oo-ui-value-label">{label}</span>
    <span className="oo-ui-value-text">{children}</span>
    {actions && <span className="oo-ui-value-actions">{actions}</span>}
  </div>;
}

/** Fields side by side in a panel or popover body (a number and its unit); each takes the room its width asks for. */
export function FieldRow({ className, children, ...rest }) {
  return <div {...rest} className={cx('oo-ui-field-row', className)}>{children}</div>;
}
