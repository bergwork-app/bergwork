import { t as tr } from '../i18n.js';
import React, { Children, forwardRef, isValidElement, useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './button.jsx';
import { checkToolOptionsBarProps } from './contracts.js';
import { cx, UiIcon } from './icon.jsx';

/**
 * The options of the active tool (Distance, Area, Text …) in one row. Contract (PDF-F10, PDF-F18): every control has
 * the same height, related controls sit in a `ToolOptionsGroup` with a divider between groups, a status is a
 * `ToolOptionsStatus` chip (no loose hint text), and the bar always ends with Close (and, when the tool needs it,
 * Confirm). Escape closes it. Without `onClose` it reports a contract error.
 * The editor docks a bar that also carries the class `oo-pdf-contextbar` under its top islands (shell layout).
 */
export function ToolOptionsBar({ label, onClose, onConfirm, confirmLabel = tr("Done"), closeLabel = tr("Close"), confirmDisabled = false,
  className, children, onKeyDown, ...rest }) {
  checkToolOptionsBarProps({ onClose, label });
  const groups = Children.toArray(children).filter(child => child != null && child !== false);
  const scroller = useRef(null);
  const [overflow, setOverflow] = useState({ start: false, end: false });
  useEffect(() => {
    // When the groups do not fit, they scroll (snapping at group edges) and the hidden side fades out.
    const node = scroller.current;
    if (!node) return undefined;
    const update = () => {
      const start = node.scrollLeft > 1;
      const end = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      setOverflow(prev => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    for (const child of node.children) observer?.observe(child);
    return () => { node.removeEventListener('scroll', update); observer?.disconnect(); };
  }, [groups.length]);
  return <div {...rest} role="toolbar" aria-label={label} className={cx('oo-ui-bar', className)}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose?.('escape');
    }}>
    <div ref={scroller} className="oo-ui-bar-groups" data-overflow-start={overflow.start ? 'true' : undefined}
      data-overflow-end={overflow.end ? 'true' : undefined}>
      {groups.map((group, index) => <React.Fragment key={isValidElement(group) && group.key != null ? group.key : index}>
        {index > 0 && <span className="oo-ui-bar-divider" aria-hidden="true" />}
        {group}
      </React.Fragment>)}
    </div>
    <ToolOptionsEnd closeLabel={closeLabel} onClose={() => onClose?.('button')}>
      {onConfirm && <Button variant="primary" onClick={onConfirm} disabled={confirmDisabled}>{confirmLabel}</Button>}
    </ToolOptionsEnd>
  </div>;
}

/**
 * The end of a tool's options bar: optional Confirm (`children`) and Close (✕, Esc). `ToolOptionsBar` ends with it;
 * the editor's older option rows (Text, Rect, Highlight, Stamp …, not yet rebuilt on the block, PDF-F18) end with it too,
 * so every bar can be closed. Close puts the tool down.
 */
export function ToolOptionsEnd({ closeLabel = tr("Close"), onClose, className, children }) {
  return <div className={cx('oo-ui-bar-end', className)}>
    {children}
    <IconButton icon="x" label={closeLabel} shortcut="Esc" onClick={() => onClose?.()} />
  </div>;
}

/** Related controls of a bar; `label` names the group for screen readers (and shows it when `showLabel`). */
export function ToolOptionsGroup({ label, showLabel = false, className, children, ...rest }) {
  return <div {...rest} role="group" aria-label={label} className={cx('oo-ui-bar-group', className)}>
    {showLabel && label && <span className="oo-ui-bar-group-label">{label}</span>}
    {children}
  </div>;
}

/**
 * A state of the tool shown in the bar ("Scale not set", "3 measurements"): a chip in the bar's height, never loose
 * text. Tones: neutral (framed, not filled: a grey fill reads as disabled), info, warning, danger, success. `onClick`
 * makes it a button (e.g. "Set scale…"; `open` marks one that opens a popover). `step` puts a step number in a circle
 * in front ("1" of a two-step flow). `onDismiss` adds a ✕ at the end ("×1.002 ✕" resets the correction).
 */
export const ToolOptionsStatus = forwardRef(function ToolOptionsStatus({ tone = 'neutral', icon, iconEnd, step, onClick, onDismiss,
  dismissLabel = tr("Dismiss"), open, title, className, children, ...rest }, ref) {
  const classes = cx('oo-ui-status', `is-${tone}`, onDismiss && 'has-dismiss', open && 'is-open', className);
  const content = <>
    {step != null ? <span className="oo-ui-status-step" aria-hidden="true">{step}</span> : <UiIcon name={icon} />}
    <span className="oo-ui-status-text">{children}</span>
    <UiIcon name={iconEnd} />
  </>;
  const dismiss = onDismiss && <button type="button" className="oo-ui-status-dismiss" aria-label={dismissLabel} title={dismissLabel}
    onClick={onDismiss}><UiIcon name="x" /></button>;
  if (onClick) {
    const main = <button type="button" {...(onDismiss ? {} : rest)} className="oo-ui-status-main" title={title} onClick={onClick}
      aria-expanded={open == null ? undefined : String(Boolean(open))} aria-haspopup={open == null ? undefined : 'dialog'}>{content}</button>;
    if (!onDismiss) return <span ref={ref} className={cx(classes, 'is-action')}>{main}</span>;
    return <span ref={ref} {...rest} className={cx(classes, 'is-action')}>{main}{dismiss}</span>;
  }
  return <span ref={ref} {...rest} className={classes} title={title} role="status">{content}{dismiss}</span>;
});
